# tools/router.py v2 —— 检索路由：意图识别 -> 多层召回 -> 统一 Hit 格式
# 多层召回策略（P0-2）：
#   ① 精确名称匹配（name = target）  >
#   ② 别名/前缀 LIKE（name LIKE 'target%' 或 alias LIKE '%target%'）  >
#   ③ Contentless FTS5 bigram（拿 rowid 反查基表取原文）
# 同名穴位按经络消歧：若查询中含经络名，先按 meridian 过滤。
# 结果 Hit 统一携带 chunk_id（= 结构化表 rowid，或 chunk loc），供 verify.py 引用白名单核验。
import re
import sqlite3
from dataclasses import dataclass
from typing import List, Optional, Literal
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from config import DB_PATH
from retrieve import normalize_for_fts

IntentType = Literal["herb", "formula", "acupoint", "prescription", "tiaowen", "case", "semantic", "mixed"]

# 经络关键词（用于同名穴位消歧）
MERIDIAN_KEYWORDS = [
    "足太阴", "足阳明", "足少阴", "足太阳", "足少阳", "足厥阴",
    "手太阴", "手阳明", "手少阴", "手太阳", "手少阳", "手厥阴",
    "任脉", "督脉", "冲脉", "经外奇穴",
    "肝经", "胆经", "脾经", "胃经", "心经", "小肠经", "肺经", "大肠经",
    "肾经", "膀胱经", "心包经", "三焦经",
]

@dataclass
class SearchPlan:
    intent: IntentType
    target: str
    source: Optional[str] = None
    top: int = 8
    meridian: Optional[str] = None  # 穴位消歧用
    raw_query: Optional[str] = None  # 用户原始输入：按 name 与 raw_query 关系分级赋分

STRUCTURED_PATTERNS = [
    (r"^(?:问药|药材|中药|本草|药性|功效|主治|炮制|用量)\s*[:：]?\s*(.+)$", "herb", 1),
    (r"^(?:问方|方剂|处方|汤方|散剂|丸剂|汤剂)\s*[:：]?\s*(.+)$", "formula", 1),
    (r"^(?:问穴|穴位|针灸|经穴|奇穴|灸|针)\s*[:：]?\s*(.+)$", "acupoint", 1),
    (r"^(?:问处方|问方子|处方集|穴位处方)\s*[:：]?\s*(.+)$", "prescription", 1),
    (r"^(?:原文|条文|伤寒|金匮|内经|本草经|针灸讲义)\s*[:：]?\s*(.+)$", "tiaowen", 1),
    (r"^(?:医案|病案|案例|问医案)\s*[:：]?\s*(.+)$", "case", 1),
]

_ENTITY_CACHE = {"herb": set(), "formula": set(), "acupoint": set()}


def load_entity_cache(con: sqlite3.Connection):
    global _ENTITY_CACHE
    if _ENTITY_CACHE["herb"]:
        return
    _ENTITY_CACHE["herb"] = {r[0] for r in con.execute("SELECT name FROM herb")}
    _ENTITY_CACHE["formula"] = {r[0] for r in con.execute("SELECT name FROM formula")}
    _ENTITY_CACHE["acupoint"] = {r[0] for r in con.execute("SELECT name FROM acupoint")}


def _detect_meridian(q: str) -> Optional[str]:
    for kw in MERIDIAN_KEYWORDS:
        if kw in q:
            return kw
    return None


def detect_intent(query: str, con: sqlite3.Connection) -> List[SearchPlan]:
    q = query.strip()
    plans: List[SearchPlan] = []

    # 1) 显式前缀匹配
    for pattern, intent, grp in STRUCTURED_PATTERNS:
        m = re.match(pattern, q)
        if m:
            target = m.group(grp).strip()
            meridian = None
            if intent == "acupoint":
                meridian = _detect_meridian(q)
                # 去掉所有经络关键词，只保留穴位名（按长度降序，避免短词先替换残留）
                for kw in sorted(MERIDIAN_KEYWORDS, key=len, reverse=True):
                    target = target.replace(kw, "")
                target = target.strip()
            if target:
                plans.append(SearchPlan(intent=intent, target=target, top=5, meridian=meridian, raw_query=q))
                return plans

    # 2) 语义查询中识别实体名（双向包含：name in q 或 q in name，长度≥2）
    #    命中方向区分（修复"桂枝汤"被长词截断）：
    #      - name === q：精确匹配，最高优先级，永不被截断；
    #      - name.includes(q)（搜"桂枝汤"同时命中"桂枝汤/柴胡桂枝汤"）：短→长，本方优先于加味方；
    #      - q.includes(name)（长句提取实体）：长→短。
    load_entity_cache(con)
    found = {"herb": [], "formula": [], "acupoint": []}
    for ent_type, names in _ENTITY_CACHE.items():
        for name in names:
            if len(name) < 2:
                continue
            if name == q:
                found[ent_type].append((name, 0, "exact"))
            elif name in q:
                found[ent_type].append((name, 1, "contains_q"))
            elif q in name:
                found[ent_type].append((name, 2, "in_name"))

    def _entity_sort(item):
        name, direction, _ = item
        # 方向小者优先；同方向内：contains_q 按名称短→长，in_name 按名称长→短
        if direction == 1:
            return (direction, len(name))
        return (direction, -len(name))

    for ent_type in found:
        found[ent_type] = [n for n, _, _ in sorted(set(found[ent_type]), key=_entity_sort)[:5]]

    if any(found.values()):
        meridian = _detect_meridian(q)
        for ent_type, names in found.items():
            for name in names:
                plans.append(SearchPlan(intent=ent_type, target=name, top=3, meridian=meridian, raw_query=q))
        plans.append(SearchPlan(intent="semantic", target=q, top=8, raw_query=q))
        return plans

    plans.append(SearchPlan(intent="semantic", target=q, top=8, raw_query=q))
    return plans


def _entity_score(name: str, raw_query: str) -> float:
    """实体名与用户原始输入的关系分级赋分：精确 20 > 前缀 14 > 包含 11 > 被包含 9 > 别名/FTS 7。"""
    if name == raw_query:
        return 20.0
    if name.startswith(raw_query):
        return 14.0
    if raw_query in name:
        return 11.0
    if name in raw_query:
        return 9.0
    return 7.0


def _fts_bigram_expr(t: str) -> str:
    """FTS5 bigram 表达式：必须先 normalize_for_fts 转二元组，否则 3 字以上实体永远查不到。"""
    return " OR ".join('"{}"'.format(g) for g in normalize_for_fts(t))


def _row_to_dict(row: sqlite3.Row, keys: list) -> dict:
    return {k: row[k] for k in keys}


def _get_rowid(r: sqlite3.Row):
    """兼容 INTEGER PRIMARY KEY 别名（tiaowen.id / case_.no）与独立 rowid，取整数行 ID。"""
    for k in ("_rowid", "rowid", "id", "no"):
        if k in r.keys():
            return r[k]
    return None


def search_structured(con: sqlite3.Connection, plan: SearchPlan) -> List[dict]:
    """多层召回结构化表。返回 Hit 列表，每条带 chunk_id。"""
    con.row_factory = sqlite3.Row
    hits: List[dict] = []
    t = plan.target.strip()
    if not t:
        return hits

    if plan.intent == "herb":
        keys = ["name", "original", "action", "dosage_raw", "clinical_notes",
                "nature_category", "flavor", "meridians", "category",
                "historical_notes", "herb_comparisons", "nature", "source_path"]
        raw = plan.raw_query or t
        # 层1 精确 → 层2 双端 LIKE（%t% 覆盖“六味地黄丸”类）→ 层3 FTS bigram
        rows = con.execute(f"SELECT rowid, {', '.join(keys)} FROM herb WHERE name = ?", (t,)).fetchall()
        if not rows:
            rows = con.execute(
                f"SELECT rowid, {', '.join(keys)} FROM herb WHERE name LIKE ? OR original LIKE ? LIMIT ?",
                (f"%{t}%", f"%{t}%", plan.top * 3)).fetchall()
        if not rows:
            expr = _fts_bigram_expr(t)
            fts = con.execute("SELECT rowid FROM herb_fts WHERE herb_fts MATCH ? LIMIT ?", (expr, plan.top * 3)).fetchall()
            fts_ids = [r[0] for r in fts]
            if fts_ids:
                ph = ",".join("?" * len(fts_ids))
                rows = con.execute(f"SELECT rowid, {', '.join(keys)} FROM herb WHERE rowid IN ({ph})", fts_ids).fetchall()
        scored = sorted(((r, _entity_score(r["name"], raw)) for r in rows), key=lambda x: -x[1])[:plan.top]
        for r, score in scored:
            hits.append({
                "source": "中药", "chunk_id": f"herb:{_get_rowid(r)}",
                "heading": r["name"], "text": (r["action"] or "")[:400],
                "loc": r["source_path"] or "herb", "score": score, "type": "herb",
                "entity_refs": f'[{{"type":"herb","name":"{r["name"]}"}}]',
                "detail": _row_to_dict(r, keys),
            })

    elif plan.intent == "formula":
        keys = ["name", "alias", "meridian", "category", "components", "indication",
                "contraindication", "dosage_raw", "explanation", "keywords", "oral_profile", "source_path"]
        raw = plan.raw_query or t
        # 层1 精确 → 层2 双端 LIKE（name/alias/indication/keywords/components）→ 层3 FTS bigram
        rows = con.execute("SELECT rowid, id, " + ", ".join(keys) + " FROM formula WHERE name = ?", (t,)).fetchall()
        if not rows:
            rows = con.execute(
                "SELECT rowid, id, " + ", ".join(keys) +
                " FROM formula WHERE name LIKE ? OR alias LIKE ? OR indication LIKE ? OR keywords LIKE ? OR components LIKE ? LIMIT ?",
                (f"%{t}%", f"%{t}%", f"%{t}%", f"%{t}%", f"%{t}%", plan.top * 3)).fetchall()
        if not rows:
            expr = _fts_bigram_expr(t)
            fts = con.execute("SELECT rowid FROM formula_fts WHERE formula_fts MATCH ? LIMIT ?", (expr, plan.top * 3)).fetchall()
            fts_ids = [r[0] for r in fts]
            if fts_ids:
                ph = ",".join("?" * len(fts_ids))
                rows = con.execute(f"SELECT rowid, id, {', '.join(keys)} FROM formula WHERE rowid IN ({ph})", fts_ids).fetchall()
        scored = sorted(((r, _entity_score(r["name"], raw)) for r in rows), key=lambda x: -x[1])[:plan.top]
        for r, score in scored:
            hits.append({
                "source": "方剂", "chunk_id": f"formula:{r['id']}",
                "heading": r["name"], "text": (r["indication"] or "")[:400],
                "loc": f"formula:{r['id']}", "score": score, "type": "formula",
                "entity_refs": f'[{{"type":"formula","id":"{r["id"]}","name":"{r["name"]}"}}]',
                "detail": {"id": r["id"], **_row_to_dict(r, keys)},
            })

    elif plan.intent == "acupoint":
        keys = ["name", "meridian", "attribute", "description", "location_raw",
                "needling_raw", "moxibustion_raw", "clinical_notes", "contraindication", "source_path"]
        meridian = plan.meridian
        raw = plan.raw_query or t
        # 层1 精确（可带经络过滤）→ 层2 双端 LIKE（%t%）→ 层3 FTS bigram
        if meridian:
            rows = con.execute(
                f"SELECT rowid, {', '.join(keys)} FROM acupoint WHERE name = ? AND meridian LIKE ?",
                (t, f"%{meridian}%")).fetchall()
        else:
            rows = con.execute(f"SELECT rowid, {', '.join(keys)} FROM acupoint WHERE name = ?", (t,)).fetchall()
        if not rows:
            if meridian:
                rows = con.execute(
                    f"SELECT rowid, {', '.join(keys)} FROM acupoint WHERE name LIKE ? AND meridian LIKE ? LIMIT ?",
                    (f"%{t}%", f"%{meridian}%", plan.top * 3)).fetchall()
            else:
                rows = con.execute(
                    f"SELECT rowid, {', '.join(keys)} FROM acupoint WHERE name LIKE ? LIMIT ?",
                    (f"%{t}%", plan.top * 3)).fetchall()
        if not rows:
            expr = _fts_bigram_expr(t)
            fts = con.execute("SELECT rowid FROM acupoint_fts WHERE acupoint_fts MATCH ? LIMIT ?", (expr, plan.top * 3)).fetchall()
            fts_ids = [r[0] for r in fts]
            if fts_ids:
                ph = ",".join("?" * len(fts_ids))
                if meridian:
                    rows = con.execute(
                        f"SELECT rowid, {', '.join(keys)} FROM acupoint WHERE rowid IN ({ph}) AND meridian LIKE ?",
                        [*fts_ids, f"%{meridian}%"]).fetchall()
                else:
                    rows = con.execute(f"SELECT rowid, {', '.join(keys)} FROM acupoint WHERE rowid IN ({ph})", fts_ids).fetchall()
        scored = sorted(((r, _entity_score(r["name"], raw)) for r in rows), key=lambda x: -x[1])[:plan.top]
        for r, score in scored:
            hits.append({
                "source": "穴位", "chunk_id": f"acupoint:{_get_rowid(r)}",
                "heading": r["name"], "text": (r["description"] or "")[:400],
                "loc": r["source_path"] or "acupoint", "score": score, "type": "acupoint",
                "entity_refs": f'[{{"type":"acupoint","name":"{r["name"]}"}}]',
                "detail": _row_to_dict(r, keys),
            })

    elif plan.intent == "prescription":
        keys = ["category", "name", "main_points", "supplement_points", "notes", "explanation"]
        rows = con.execute(
            f"SELECT rowid, {', '.join(keys)} FROM prescription WHERE name = ? OR main_points = ?", (t, t)).fetchall()
        if not rows:
            rows = con.execute(
                f"SELECT rowid, {', '.join(keys)} FROM prescription WHERE name LIKE ? OR main_points LIKE ? LIMIT ?",
                (f"%{t}%", f"%{t}%", plan.top)).fetchall()
        for r in rows:
            hits.append({
                "source": "处方", "chunk_id": f"prescription:{_get_rowid(r)}",
                "heading": r["name"], "text": (r["explanation"] or r["main_points"] or "")[:400],
                "loc": f"prescription:{r['category']}:{r['name']}", "score": 9.0, "type": "prescription",
                "entity_refs": "[]",
                "detail": _row_to_dict(r, keys),
            })

    elif plan.intent == "tiaowen":
        keys = ["book", "heading", "text", "source_path"]
        like = f"%{t}%"
        rows = con.execute(
            f"SELECT rowid, {', '.join(keys)} FROM tiaowen WHERE book LIKE ? OR heading LIKE ? OR text LIKE ? LIMIT ?",
            (like, like, like, plan.top)).fetchall()
        for r in rows:
            hits.append({
                "source": r["book"], "chunk_id": f"tiaowen:{_get_rowid(r)}",
                "heading": r["heading"], "text": (r["text"] or "")[:400],
                "loc": r["source_path"], "score": 8.0, "type": "tiaowen",
                "entity_refs": f'[{{"book":"{r["book"]}"}}]',
                "detail": _row_to_dict(r, keys),
            })

    elif plan.intent == "case":
        keys = ["no", "patient", "tcm_diagnosis", "formula_text", "acupoint_text",
                "treatment_principle", "outcome", "source_path"]
        # 拆分 target 为词项，逐词 OR 匹配（患者/诊断字段）
        terms = [x for x in t.split() if x]
        if not terms:
            return hits
        where_clauses = []
        params = []
        for term in terms:
            like = f"%{term}%"
            where_clauses.append("(patient LIKE ? OR tcm_diagnosis LIKE ?)")
            params.extend([like, like])
        where_sql = " OR ".join(where_clauses)
        params.append(plan.top)
        rows = con.execute(
            f"SELECT rowid, {', '.join(keys)} FROM case_ WHERE {where_sql} LIMIT ?",
            params).fetchall()
        for r in rows:
            hits.append({
                "source": "医案", "chunk_id": f"case:{_get_rowid(r)}",
                "heading": f"第{r['no']}例 {r['patient'] or ''}",
                "text": (r["formula_text"] or r["acupoint_text"] or "")[:400],
                "loc": r["source_path"], "score": 7.0, "type": "case",
                "entity_refs": f'[{{"case_no":{r["no"]}}}]',
                "detail": _row_to_dict(r, keys),
            })

    return hits


def merge_hits(plans_hits: List[List[dict]]) -> List[dict]:
    seen = {}
    for hits in plans_hits:
        for h in hits:
            key = h.get("chunk_id") or h.get("loc") or h.get("heading")
            if key not in seen or h.get("score", 0) > seen[key].get("score", 0):
                seen[key] = h
    merged = list(seen.values())
    merged.sort(key=lambda x: -x.get("score", 0))
    return merged


def unified_search(query: str, top: int = 8) -> List[dict]:
    con = sqlite3.connect(DB_PATH)
    try:
        plans = detect_intent(query, con)
        all_hits: List[List[dict]] = []

        for plan in plans:
            if plan.intent != "semantic":
                all_hits.append(search_structured(con, plan))

        semantic_plan = next((p for p in plans if p.intent == "semantic"), None)
        if semantic_plan:
            from retrieve import retrieve
            base, _ = retrieve(con, semantic_plan.target, source=semantic_plan.source, top=semantic_plan.top)
            for r in base:
                r["type"] = "chunk"
                r["chunk_id"] = r.get("chunk_id") or r.get("loc") or f"chunk-{abs(hash(r.get('text','')))}"
                r["entity_refs"] = r.get("entity_refs", "[]")
            all_hits.append(base)

        merged = merge_hits(all_hits)
        # 双通道保底：结构化实体命中优先展示，语义（chunk）命中不被高分结构化结果
        # 挤出——单字/症状查询（如 ret-009 "麻"）依赖 chunk 兑底，不能被 10 条实体结果挤空。
        structured = [h for h in merged if h.get("type") != "chunk"][:top]
        semantic = [h for h in merged if h.get("type") == "chunk"][:top]
        return structured + semantic
    finally:
        con.close()


if __name__ == "__main__":
    import json
    q = sys.argv[1] if len(sys.argv) > 1 else "黄芩"
    hits = unified_search(q, top=10)
    print(f"查询: {q}")
    print(f"命中: {len(hits)} 条\n")
    for i, h in enumerate(hits, 1):
        print(f"[{i}] {h.get('source','')} · {h.get('heading','')} (type={h.get('type','')}) score={h.get('score',0)} chunk_id={h.get('chunk_id','')}")
        print(f"    {h.get('text','')[:120]}")
        print(f"    loc={h.get('loc','')}")
        print()