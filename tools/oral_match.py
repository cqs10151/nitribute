# tools/oral_match.py —— 口语画像增强层（FormulaMatcher）
# 口径：indicators 权重 0.4 / oral 权重 0.15；语料按「、」与句读切片段；
#       过滤否定词；增强分上限 enhancementCap = 0.9（严格 <1，保证基线不被打乱）
import sys, re, json, sqlite3
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).parent))
from config import DB_PATH, FORMULA_ORAL_HINTS
DB = DB_PATH
HINTS = FORMULA_ORAL_HINTS

W_INDICATORS = 0.4
W_ORAL = 0.15
ENHANCEMENT_CAP = 0.9
MIN_SEG = 2
NEG = ("无", "没有", "不", "未", "非", "别", "免", "少")


def split_segments(text):
    """语料切片段：按顿号/逗号/句号等断开，去空去重保序"""
    if not text:
        return []
    parts = re.split(r"[、，,。；;：:！!？?\n\r/]+", text)
    out = []
    for p in parts:
        s = p.strip()
        if len(s) >= MIN_SEG and s not in out:
            out.append(s)
    return out


def has_neg(text, term, win=4):
    """term 前 win 字内出现否定词 → 否定语境，不计命中"""
    for m in re.finditer(re.escape(term), text):
        head = text[max(0, m.start() - win):m.start()]
        if any(head.endswith(n) for n in NEG):
            return True
    return False


def _grams(s, n=2):
    return [s[i:i + n] for i in range(len(s) - n + 1)] if len(s) >= n else [s]


def match_corpus(query, corpus, weight):
    """对单段语料打分：命中片段占比 × 权重，封顶 weight"""
    if not corpus:
        return 0.0, []
    segs = split_segments(corpus)
    if not segs:
        return 0.0, []
    hit = []
    for s in segs:
        if s in query or query in s:
            hit.append(s)
        elif len(s) >= 3 and s[:3] in query:
            hit.append(s)
        elif not has_neg(query, s) and any(len(g) >= 2 and g in query for g in _grams(s)):
            hit.append(s)
    if not hit:
        return 0.0, []
    ratio = len(hit) / len(segs)
    return min(weight, round(ratio * weight * 2, 4)), hit


def load_hints():
    if not HINTS.exists():
        return {}
    d = json.loads(HINTS.read_bytes().decode("utf-8", errors="replace"))
    return d.get("hints", {})


def _norm(s):
    return re.sub(r"[\s_\-]", "", (s or "")).lower()


def _fid_aliases(fid, prof):
    """生成 fid 的中文别名集合：guizhi_tang -> 桂枝汤 / 桂枝"""
    body = fid
    for suf in ("_tang", "_san", "_wan", "_decoction", "_jiawei"):
        body = body.replace(suf, "")
    aliases = set()
    if body:
        aliases.add(body)
        aliases.add(body.replace("_", ""))
        aliases.add(body.replace("_", "") + "汤")
    st = (prof.get("sourceText") or "").strip()
    if st:
        aliases.add(st[:6])
        aliases.add(st[:12])
    return {a for a in aliases if len(a) >= 2}


def match_fid_in_text(text, hints):
    """判断一段标题/原文里出现的是哪个方（严格：≥3字别名或≥6字sourceText）"""
    t = _norm(text)
    if not t:
        return None
    best, best_len = None, 0
    for fid, prof in hints.items():
        for al in _fid_aliases(fid, prof):
            a = _norm(al)
            if len(a) < 3 or a not in t:
                continue
            if len(a) > best_len:
                best, best_len = fid, len(a)
    return best


class FormulaMatcher:
    """把口语画像叠加到基线结果上：同方增强 + 有主题约束的兜底召回"""

    def __init__(self, con, hints=None):
        self.con = con
        self.hints = hints if hints is not None else load_hints()
        self._cache = {}

    def _formula_row(self, fid):
        if fid not in self._cache:
            row = self.con.execute(
                "SELECT id,name,oral_profile FROM formula WHERE id=?", (fid,)
            ).fetchone()
            self._cache[fid] = row
        return self._cache[fid]

    def enhance(self, query, baseline_results, top=8):
        out = []
        for r in baseline_results:
            item = dict(r)
            item["enhance_score"] = 0.0
            item["matched_segs"] = []
            item["is_oral_hit"] = False
            out.append(item)

        # 1) 同方增强：标题/原文能对上具体方名时，才叠加该方画像
        for item in out:
            probe = "{} {}".format(item.get("heading", ""), item.get("text", "")[:200])
            fid = match_fid_in_text(probe, self.hints)
            if not fid:
                continue
            row = self._formula_row(fid)
            if not row or not row[2] or row[2] == "{}":
                continue
            try:
                prof = json.loads(row[2])
            except (ValueError, TypeError):
                prof = self.hints.get(fid, {})
            s1, h1 = match_corpus(query, prof.get("indicators", ""), W_INDICATORS)
            s2, h2 = match_corpus(query, prof.get("oral", ""), W_ORAL)
            if s1 + s2 <= 0:
                continue
            item["enhance_score"] = round(min(ENHANCEMENT_CAP, s1 + s2), 4)
            item["matched_segs"] = h1 + h2
            item["is_oral_hit"] = True
            item["treatment"] = prof.get("treatment", "")
            item["final_score"] = round(
                item["score"] + min(item["enhance_score"], ENHANCEMENT_CAP), 4
            )

        # 2) 兜底召回：基线无、但画像强命中，且必须与查询有实义交集
        baseline_fids = {
            match_fid_in_text("{} {}".format(x.get("heading", ""), x.get("text", "")[:200]),
                              self.hints)
            for x in out
        }
        qseg = set(split_segments(query))
        for fid, prof in self.hints.items():
            if fid in baseline_fids:
                continue
            cseg = set(split_segments(str(prof.get("oral", "")) + str(prof.get("indicators", ""))))
            # 门槛：查询片段与画像片段必须有交集，否则不召回
            # （避免"拉肚子"的甘草泻心汤窜进"生附子/炮附子"查询）
            if not (qseg & cseg):
                continue
            s1, h1 = match_corpus(query, prof.get("indicators", ""), W_INDICATORS)
            s2, h2 = match_corpus(query, prof.get("oral", ""), W_ORAL)
            total = s1 + s2
            if total <= 0:
                continue
            row = self._formula_row(fid)
            name = row[1] if row and row[1] else prof.get("treatment", fid)
            out.append({
                "score": 0.0,
                "final_score": round(min(ENHANCEMENT_CAP, total), 4),
                "source": "口语画像",
                "heading": name,
                "text": str(prof.get("oral") or "")[:400],
                "loc": "formula_oral_hints:{}".format(fid),
                "entity_refs": "[]",
                "hit_terms": [],
                "bm25": 0.0,
                "enhance_score": round(min(ENHANCEMENT_CAP, total), 4),
                "matched_segs": h1 + h2,
                "is_oral_hit": True,
                "treatment": prof.get("treatment", ""),
                "source_text": prof.get("sourceText", ""),
            })

        out.sort(key=lambda x: (-x.get("final_score", x.get("score")), x.get("bm25", 0)))
        return out[:top]


if __name__ == "__main__":
    con = sqlite3.connect(DB)
    q = sys.argv[1] if len(sys.argv) > 1 else "我感冒了怕冷没有汗脖子后面疼"
    fm = FormulaMatcher(con)
    res = fm.enhance(q, [], top=5)
    for i, r in enumerate(res, 1):
        print("[{}] final={}  {} · {}".format(i, r["final_score"], r["source"], r["heading"]))
        print("    命中片段: {}".format(r["matched_segs"][:4]))
        if r.get("treatment"):
            print("    治法: {}".format(r["treatment"]))
    con.close()