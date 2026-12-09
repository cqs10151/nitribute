# tools/slots.py —— 症状槽位 v3：多值枚举 + 否定掩码（修复 P0-3 二元极性缺陷）
# 每个 match 槽位定义 values 枚举（id/label/match_terms），禁止压成阳/阴。
# 抽取算法：最长否定短语优先匹配并从文本中掩码剔除，再匹配肯定词/口语触发词，
# 防止 "无汗" 误触发 "汗"、"不发热" 误触发 "发热"。
NEG_PREFIX = ("无", "没有", "不", "未", "非", "没", "别", "免", "少")

SLOTS = [
    {"key": "chief",       "name": "主诉", "required": True,  "match": False,
     "ask": "你最主要哪里不舒服？多久了？"},
    {"key": "cold_heat",   "name": "寒热", "required": True,  "match": True,
     "ask": "怕冷还是怕热？有没有发烧？一阵冷一阵热吗？",
     "values": [
         {"id": "aishan_wure",   "label": "恶寒无热",
          "match_terms": ["恶寒", "畏寒", "怕冷", "怕风", "发高烧", "发烧"], "query_terms": ["恶寒", "无热"]},
         {"id": "aishan_fare",   "label": "恶寒发热并见",
          "match_terms": ["恶寒发热", "寒热并见", "发热恶寒"], "query_terms": ["恶寒", "发热"]},
         {"id": "danre_buhan",   "label": "但热不寒",
          "match_terms": ["但热不寒", "发热不恶寒", "只发热不怕冷", "不怕冷", "发烧不怕冷"], "query_terms": ["发热", "不寒"]},
         {"id": "hanre_wanglai", "label": "寒热往来",
          "match_terms": ["寒热往来", "一阵冷一阵热", "壮热寒战"], "query_terms": ["往来寒热", "胸胁苦满"]},
     ],
     "neg_phrases": ["不恶寒", "不怕冷", "不发热", "无热", "不寒热"],
     "pos_phrases": ["恶寒", "发热", "身热", "畏寒", "怕冷", "怕风", "发烧", "发冷"],
     "oral_triggers": ["怕冷", "怕风", "发烧", "发冷", "身热", "畏寒", "一阵冷一阵热"]},
    {"key": "sweat",       "name": "汗",   "required": True,  "match": True,
     "ask": "有出汗吗？白天动一动就出，还是晚上睡着才出？",
     "values": [
         {"id": "youhan",  "label": "有汗",  "match_terms": ["汗出", "自汗", "盗汗", "出汗", "有汗"], "query_terms": ["汗出", "自汗"]},
         {"id": "wuhan",   "label": "无汗",  "match_terms": ["无汗", "汗不出", "没汗", "没有汗", "不出汗"], "query_terms": ["无汗", "汗不出"]},
     ],
     "neg_phrases": ["无汗", "汗不出", "没汗", "没有汗", "不出汗"],
     "pos_phrases": ["汗出", "自汗", "盗汗", "汗", "出汗", "有汗"],
     "oral_triggers": ["出汗", "有汗", "动一动就出", "睡着出汗"]},
    {"key": "thirst",      "name": "口渴", "required": False, "match": True,
     "ask": "口渴吗？喜欢喝冷水还是热水？漱水不欲咽吗？",
     "values": [
         {"id": "buker",        "label": "不渴",        "match_terms": ["不渴", "口不渴", "不想喝水", "不喝水"], "query_terms": ["不渴"]},
         {"id": "xihengleng",   "label": "喜冷饮",      "match_terms": ["喜冷饮", "喜冰水", "想喝冷水", "口渴想喝冷水", "喜喝冰水"], "query_terms": ["冷水"]},
         {"id": "xihengre",     "label": "喜热饮",      "match_terms": ["喜热饮", "想喝热水", "喜温饮"], "query_terms": ["热水"]},
         {"id": "shuibu buran", "label": "漱水不欲咽", "match_terms": ["漱水不欲咽", "漱水不吞", "口干欲漱", "不欲饮", "口渴不欲饮"], "query_terms": ["漱水", "欲咽"]},
     ],
     "neg_phrases": ["不渴", "口不渴", "不想喝水", "不喝水"],
     "pos_phrases": ["口渴", "消渴", "欲饮水", "口干", "想喝水", "渴"],
     "oral_triggers": ["口干", "想喝水", "渴", "喝水"]},
    {"key": "urine_stool", "name": "二便", "required": False, "match": True,
     "ask": "大便成形还是稀？小便正常吗？",
     "values": [
         {"id": "dabian_sui", "label": "大便稀溏", "match_terms": ["大便稀", "大便溏", "泄泻", "下利", "拉肚子", "拉稀", "吐利"], "query_terms": ["下利", "泄泻"]},
         {"id": "dabian_bianmi", "label": "大便秘结", "match_terms": ["大便秘", "便秘", "燥屎", "不大便", "大便秘结"], "query_terms": ["便秘", "燥屎"]},
         {"id": "xiaobian_buli", "label": "小便不利", "match_terms": ["小便不利", "小便少", "小便频"], "query_terms": ["小便不利"]},
         {"id": "xiaobian_ke",   "label": "小便自可",  "match_terms": ["小便自可", "小便正常"], "query_terms": ["小便自可"]},
     ],
     "neg_phrases": ["小便自可", "大便正常", "小便正常", "二便正常"],
     "pos_phrases": ["小便不利", "下利", "大便", "泄泻", "溏泄", "便秘", "燥屎", "小便", "大便"],
     "oral_triggers": ["拉肚子", "拉稀", "尿", "小便", "大便", "排便"]},
    {"key": "pain",        "name": "疼痛", "required": False, "match": True,
     "ask": "有没有头痛、脖子后背僵、身上关节痛？",
     "values": [
         {"id": "touTeng",   "label": "头痛",   "match_terms": ["头痛", "头疼"], "query_terms": ["头痛"]},
         {"id": "xiabei",    "label": "项背强", "match_terms": ["项背强", "脖子僵", "后背僵", "脖子后面疼"], "query_terms": ["项背强"]},
         {"id": "shenTeng",  "label": "身疼",   "match_terms": ["身疼", "身痛", "全身疼", "腹痛", "疼痛", "脘腹疼痛"], "query_terms": ["身疼"]},
     ],
     "neg_phrases": [],
     "pos_phrases": ["头痛", "项背强", "骨节疼痛", "腰痛", "腹痛"],
     "oral_triggers": ["头疼", "脖子", "后背", "关节痛", "僵硬", "发僵", "身痛", "疼"]},
    {"key": "tongue",      "name": "舌象", "required": False, "match": False,
     "ask": "舌苔是白是黄？舌头干不干？（看不到可跳过）"},
    {"key": "pulse",       "name": "脉象", "required": False, "match": False,
     "ask": "脉跳得快还是慢？有力还是无力？（摸不到可跳过）"},
]


def _neg_prefix_head(text: str, idx: int, win: int = 4) -> bool:
    """检查位置 idx 前 win 字内是否以否定词结尾（局部否定作用域）。"""
    head = text[max(0, idx - win):idx]
    return any(head.endswith(n) for n in NEG_PREFIX)


def _mask_neg_phrases(text: str, slot: dict) -> str:
    """把本槽位否定短语按长度优先掩码为等长空格，防止肯定子词误命中。"""
    out = text
    for term in sorted(slot.get("neg_phrases", []), key=len, reverse=True):
        if not term:
            continue
        out = out.replace(term, " " * len(term))
    return out


def _is_explicit_negative_value(slot: dict, term: str) -> bool:
    """命中枚举里的阴性值（如 无汗/不渴/小便正常）时应直接返回该阴性值。"""
    return term in slot.get("neg_phrases", [])


def match_slot(text: str, key: str):
    """
    单槽位匹配 v3。
    算法：收集所有候选匹配词 → 按长度降序取最长 → 检查该词前是否有否定前缀 →
    若命中 values 中的某值，直接返回该值；否则兜底映射到首个 value。
    返回：{"value_id": str, "label": str, "hit_terms": [str]} 或 None
    """
    t = (text or "").strip()
    if not t:
        return None
    slot = next((s for s in SLOTS if s["key"] == key), None)
    if slot is None:
        return None

    # 1) 阴性枚举值优先："无汗/不渴/小便正常" 等本身就是答案，不能被掩码剔除
    negative_values = []
    for val in slot.get("values", []):
        for term in val.get("match_terms", []):
            if term and term in t and _is_explicit_negative_value(slot, term):
                negative_values.append((term, len(term), val))
    if negative_values:
        negative_values.sort(key=lambda x: -x[1])
        term, _, val = negative_values[0]
        return {"value_id": val["id"], "label": val["label"], "hit_terms": [term]}

    # 2) 先掩码本槽位否定短语，再在剩余文本中收集肯定候选
    masked = _mask_neg_phrases(t, slot)
    candidates = []
    for val in slot.get("values", []):
        for term in val.get("match_terms", []):
            if term and term in masked:
                candidates.append((term, len(term), "value", val))
    for kw in slot.get("pos_phrases", []) + slot.get("oral_triggers", []):
        if kw in masked:
            candidates.append((kw, len(kw), "phrase", None))

    if not candidates:
        return None

    # 3) 按匹配词长度降序，优先取最长匹配（"没有汗"优先于单字"汗"）
    candidates.sort(key=lambda x: -x[1])
    for term, _, ctype, val in candidates:
        idx = masked.find(term)
        if _neg_prefix_head(masked, idx):
            continue
        if ctype == "value" and val is not None:
            return {"value_id": val["id"], "label": val["label"], "hit_terms": [term]}
        val0 = slot["values"][0] if slot.get("values") else None
        return {"value_id": val0["id"] if val0 else key,
                "label": val0["label"] if val0 else term,
                "hit_terms": [term]}
    return None


def extract_all_slots(text: str, state: dict) -> dict:
    """
    全句遍历所有可匹配槽位，返回 {key: {value_id, label, hit_terms}} 的增量。
    已采集的槽位不再覆盖（first-win）。
    """
    updates = {}
    for s in SLOTS:
        key = s["key"]
        if not s.get("match") or key in state:
            continue
        res = match_slot(text, key)
        if res is not None:
            updates[key] = res
    return updates


def missing_required(state: dict):
    return [s for s in SLOTS if s["required"] and s["key"] not in state]


def build_query(state: dict) -> str:
    """
    组装检索词：收集所有已采集槽位的 hit_terms（去重、保序）。
    未采集的选填槽：完全跳过，不猜阴性。
    """
    parts = []
    seen = set()
    for s in SLOTS:
        key = s["key"]
        if not s.get("match"):
            continue
        if key not in state:
            continue
        entry = state[key]
        for term in entry.get("hit_terms", []):
            if term and term not in seen:
                parts.append(term)
                seen.add(term)
    return " ".join(parts) if parts else "不适"


def describe(state: dict, key: str) -> str:
    """给【辨证线索】显示：未采集=未问，已采集=显示 value label"""
    if key not in state:
        return "未问"
    entry = state[key]
    return entry.get("label", key)


if __name__ == "__main__":
    # 自测
    tests = [
        "怕冷，没有汗",
        "怕冷无汗头痛",
        "口不渴，小便正常",
        "恶寒发热并见，胸胁苦满",
        "但热不寒，不恶寒",
        "寒热往来，一阵冷一阵热",
        "手脚冰凉，没有汗",
        "很怕冷，想蜷着",
        "喜冷饮，口渴想喝冰水",
        "漱水不欲咽",
    ]
    for t in tests:
        state = {}
        updates = extract_all_slots(t, state)
        for k, v in updates.items():
            state[k] = v
        print(f"输入: {t}")
        print(f"  状态: {state}")
        print(f"  检索词: {build_query(state)}")
        print()