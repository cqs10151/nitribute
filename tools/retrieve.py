# tools/retrieve.py —— 检索基线 + 口语画像增强（FTS5 bigram + 多信号打分）
# 依赖：build_kb.py >= 0.2.0（chunk 表含 tokens 列）
# 用法:
#   python tools\retrieve.py "怕冷 无汗 脖子疼"
#   python tools\retrieve.py "口渴 小便多" --source 金匮要略
#   python tools\retrieve.py "生附子和炮附子有什么区别" --source 神农本草经
import sys, re, json, sqlite3, argparse
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).parent))
from config import DB_PATH
DB = DB_PATH

NEG = ("无", "没有", "不", "未", "非", "别", "免", "少")

SYNONYMS = {
    "怕冷": ["恶寒", "恶风", "畏寒"], "怕风": ["恶风", "恶寒"],
    "发烧": ["发热", "身热"], "感冒": ["伤寒", "中风", "太阳病"],
    "没有汗": ["无汗"], "没汗": ["无汗"],
    "无汗": ["无汗", "汗不出", "不得汗"], "有汗": ["汗出", "自汗"],
    "出汗": ["汗出", "自汗", "盗汗"],
    "脖子": ["项", "颈"], "脖子后面": ["项背", "项"],
    "后背": ["背", "项背"], "后背疼": ["项背强", "背痛"],
    "头疼": ["头痛"], "恶心": ["干呕", "呕", "欲呕"],
    "口干": ["口渴", "消渴", "欲饮水"], "口渴": ["消渴", "欲饮水"],
    "拉肚子": ["下利", "泄泻"], "拉稀": ["下利"],
    "便秘": ["不大便", "大便硬", "燥屎", "腹满痛"],
    "睡不着": ["不得眠", "不得卧"],
    "水肿": ["水气", "小便不利", "浮肿"], "尿频": ["小便数", "小便频"],
    "手脚冰凉": ["手足厥逆", "四逆", "厥"], "手脚冷": ["手足厥逆", "四逆", "厥"],
    "心慌": ["心悸", "心下悸"],
}

STOP_WORDS = {
    "什么", "为什么", "怎么", "如何", "是否", "以及", "而且", "但是",
    "因为", "所以", "如果", "虽然", "然后", "现在", "可以", "就是",
    "都是", "这个", "那个", "一个", "区别", "有什", "什么区", "么区",
    "有什么", "什么区别",
    "我", "你", "他", "她", "它", "们", "这", "那", "其", "之", "乎",
    "者", "也", "矣", "焉", "哉", "和", "与", "及", "或", "有", "没",
    "了", "吗", "呢", "啊", "吧", "把", "被", "让", "使", "以", "于",
    "而", "为", "则", "亦", "不", "是", "在", "到", "会", "能",
}


def normalize_for_fts(text):
    """与 build_kb.py 完全一致的 bigram 归一化（写入/查询必须同构）"""
    out = []
    for seg in re.findall(r"[\u4e00-\u9fa5]+|[a-zA-Z0-9]+", text or ""):
        if re.fullmatch(r"[\u4e00-\u9fa5]+", seg):
            if len(seg) == 1:
                out.append(seg)
            else:
                out.extend(seg[i:i + 2] for i in range(len(seg) - 1))
        else:
            out.append(seg.lower())
    return out


def tokenize(q):
    parts = re.split(r"[\s,，、。；;：:！!？?（）()\[\]{}「」『』【】]+", q.strip())
    raw = []
    for p in parts:
        if not p:
            continue
        if re.fullmatch(r"[\u4e00-\u9fa5]+", p):
            # 整段仅作展示，不抑制其滑窗产物（"生附子和炮附子有什么区别"
            # 必须同时产出 "生附子"/"炮附子"，否则 bigram 检索凑不齐词）
            if p not in STOP_WORDS and len(p) >= 2:
                raw.append(p)
            for n in (4, 3, 2):
                for i in range(len(p) - n + 1):
                    g = p[i:i + n]
                    if g not in STOP_WORDS:
                        raw.append(g)
        elif p not in STOP_WORDS:
            raw.append(p)
    out = []
    for t in raw:
        if len(t) <= 3 and any(t != o and t in o for o in raw if len(o) > len(t)):
            continue
        if t not in out:
            out.append(t)
    return out


def expand(toks):
    weighted = []
    for t in toks:
        weighted.append((t, 1.0))
        for s in SYNONYMS.get(t, []):
            weighted.append((s, 0.6))
    return weighted


def has_neg(text, term, win=4):
    for m in re.finditer(re.escape(term), text):
        head = text[max(0, m.start() - win):m.start()]
        if any(head.endswith(n) for n in NEG):
            return True
    return False


def fts_search(con, terms, source=None, limit=800):
    if not terms:
        return []
    grams = []
    for t in terms:
        grams.extend(normalize_for_fts(t))
    seen = set()
    grams = [g for g in grams if not (g in seen or seen.add(g))]
    if not grams:
        return []
    expr = " OR ".join('"{}"'.format(g) for g in grams)

    # 第一步：Contentless FTS5 仅返回 rowid 与 bm25 排名（不存原文，不可在 FTS 侧过滤 source）
    fetch_limit = limit if not source else max(limit * 10, 200)
    sql_fts = ("SELECT rowid, bm25(chunk_fts) AS rank "
               "FROM chunk_fts WHERE chunk_fts MATCH ? "
               "LIMIT ?")
    params = [expr, fetch_limit]
    try:
        fts_rows = con.execute(sql_fts, params).fetchall()
    except sqlite3.OperationalError as e:
        print("  !! MATCH 失败:", e, "| expr =", expr[:200])
        return []
    if not fts_rows:
        return []

    rowids = [r[0] for r in fts_rows]
    rank_map = {r[0]: r[1] for r in fts_rows}

    # 第二步：反查 chunk_base 取原文；source 过滤在此处进行
    placeholders = ",".join("?" * len(rowids))
    sql_base = (f"SELECT rowid, source, heading, text, loc, entity_refs "
                f"FROM chunk_base WHERE rowid IN ({placeholders})")
    params_base = list(rowids)
    if source:
        sql_base += " AND source = ?"
        params_base.append(source)
    sql_base += " LIMIT ?"
    params_base.append(limit)

    base_rows = con.execute(sql_base, params_base).fetchall()

    # 重组为 score_row 期望的 (source, heading, text, loc, entity_refs, rank)
    results = []
    for r in base_rows:
        rank = rank_map.get(r[0], 0.0)
        results.append((r[1], r[2], r[3], r[4], r[5], rank))
    return results


def score_row(row, weighted):
    source, heading, text, loc, entity_refs, rank = row
    head_txt = heading or ""
    body = text or ""
    hit_terms, hit_freq, title_hits = [], 0, 0
    s = 0.0
    input_concepts = set()  # 命中的用户输入概念（原词或其同义扩展词命中均算）
    current_concept = ""
    for term, w in weighted:
        # 单字查询（如"附""麻"）需保留计分；tokenize 已过滤停用词，FTS5 已保证命中
        n_body = body.count(term)
        n_head = head_txt.count(term)
        if not (n_body or n_head):
            continue
        if n_body and has_neg(body, term):
            continue
        hit_terms.append(term)
        # 原词权重 1.0，同义扩展词 0.6：真实输入关键词贡献更高
        s += w
        hit_freq += (n_body + n_head * 2) * w
        title_hits += n_head * w
        if w >= 1.0:
            current_concept = term
            if n_body or n_head:
                input_concepts.add(term)
        elif current_concept and (n_body or n_head):
            input_concepts.add(current_concept)
    if not hit_terms:
        return None
    s += min(hit_freq, 10) * 0.15
    s += min(title_hits, 3) * 0.3
    # Coverage Bonus：命中多个独立用户输入概念（如“怕冷”经同义词“恶风/恶寒”命中，
    # 且同时命中“无汗”）明显加权，让无汗表实的麻黄汤类方证优先浮现。
    if len(input_concepts) >= 2:
        s += 1.2
    if len(input_concepts) >= 3:
        s += 1.0
    if source in ("伤寒论", "金匮要略"):
        s += 0.2
	# 方证主干加权：标题/原文含「XX汤主之」「宜XX汤」者，是方剂落点条款
    for m in re.finditer(r"([\u4e00-\u9fa5]{2,6}(?:汤|散|丸))主之", head_txt + " " + body):
        s += 0.8
        hit_terms.append(m.group(1))
    for m in re.finditer(r"宜([\u4e00-\u9fa5]{2,6}(?:汤|散|丸))", body):
        s += 0.5
        hit_terms.append(m.group(1))
    return {
        "score": round(s, 3), "source": source, "heading": head_txt,
        "text": body[:400], "loc": loc, "entity_refs": entity_refs,
        "hit_terms": sorted(set(hit_terms)), "bm25": rank,
    }


def retrieve(con, query, source=None, top=8):
    toks = tokenize(query)
    # 1字查询兜底：tokenize 对单字返回空，此时用原始查询作为单一 term，走 FTS5 单字匹配
    if not toks and query and query.strip():
        toks = [query.strip()]
    weighted = expand(toks)
    rows = fts_search(con, [t for t, _ in weighted], source=source)
    scored = [x for x in (score_row(r, weighted) for r in rows) if x]
    scored.sort(key=lambda x: (-x["score"], x["bm25"]))
    return scored[:top], toks


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("query")
    ap.add_argument("--top", type=int, default=8)
    ap.add_argument("--source", default=None,
                    help="伤寒论/金匮要略/黄帝内经/神农本草经/人纪针灸/倪师闭门课")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    if not DB.exists():
        print("!! 找不到 kb.sqlite3，请先跑 build_kb.py")
        return
    con = sqlite3.connect(DB)
    results, toks = retrieve(con, a.query, source=a.source, top=a.top)

    # 口语画像增强（失败不阻断基线结果）
    try:
        from oral_match import FormulaMatcher
        results = FormulaMatcher(con).enhance(a.query, results, top=a.top)
    except Exception as e:
        print("  (口语增强跳过:", e, ")")

    if a.json:
        print(json.dumps({"query": a.query, "tokens": toks, "results": results},
                         ensure_ascii=False, indent=2))
    else:
        print("\n查询: {}".format(a.query))
        print("切词: {}\n".format(" ".join(toks)))
        if not results:
            print("（无命中）资料里没有——不编造。")
        for i, r in enumerate(results, 1):
            tag = " [口语增强]" if r.get("is_oral_hit") else ""
            print("[{}] score={}  {} · {}{}".format(
                i, r.get("final_score", r["score"]), r["source"], r["heading"], tag))
            if r.get("matched_segs"):
                print("    口语命中: {} | 治法: {}".format(
                    "、".join(r["matched_segs"][:3]), r.get("treatment", "")))
            print("    {}".format(r["text"][:180].replace("\n", " ")))
            print("    命中: {}   loc={}\n".format("/".join(r["hit_terms"]), r["loc"]))
    con.close()


if __name__ == "__main__":
    main()