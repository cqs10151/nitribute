# tools/consult.py —— 多轮问诊状态机 v2
# 修正：全句抽槽、极性映射正确、阴性词覆盖口语、选填槽未采集不进检索
# 硬约束：不输出剂量数字；命中附子/乌头/草乌强制毒性提示；任何回复都带免责声明
import sys, sqlite3
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).parent))

from config import DB_PATH
from retrieve import retrieve
from slots import SLOTS, extract_all_slots, missing_required, build_query, describe

TOXIC = ("附子", "乌头", "草乌", "天雄")
TOXIC_NOTICE = (
    "【温馨提示】本方/本药涉及附子（或乌头类）等温阳峻药，传统经方应用中非常讲究炮制规范"
    "（生熟之别）及先煎、久煎等煎煮法度；学习了解其药理与禁忌即可，"
    "实际临证用药请务必由执业中医师面诊辨证后处方。"
)
DISCLAIMER = (
    "【免责声明】本内容为经典原文检索与结构化整理，仅供学习研究参考，"
    "不构成诊断、处方或治疗建议，不可替代执业医师面诊。身体不适请及时线下就医。"
)


def has_toxic(text: str) -> bool:
    return any(t in (text or "") for t in TOXIC)


def consult_turn(user_text: str, state: dict, con, is_first: bool = False, top: int = 5):
    """
    单轮问诊处理。
    state 结构：{
        "chief": str,
        "cold_heat": (polarity, hit_term),  # polarity: 1=阳, -1=阴
        "sweat": (polarity, hit_term),
        ...
        "_retrieved": [Hit, ...],  # 上轮检索结果，供多轮验证用
    }
    返回：(lines: List[str], new_state: dict, done: bool)
    """
    t = (user_text or "").strip()
    if not t:
        return (["请输入症状描述。", DISCLAIMER], state, False)

    # 1) 首轮记录主诉
    if is_first and "chief" not in state:
        state["chief"] = t[:60]

    # 2) 全句抽取所有槽位（已采集的不覆盖）
    updates = extract_all_slots(t, state)
    for k, v in updates.items():
        state[k] = v

    # 3) 检查必填槽是否齐全
    miss = missing_required(state)
    if miss:
        s = miss[0]
        return ([f"（还差一项）{s['ask']}", "", DISCLAIMER], state, False)

    # 4) 组装检索词并检索
    query = build_query(state)
    base, _ = retrieve(con, query, top=top)

    # 5) 口语画像增强（失败不阻断）
    try:
        from oral_match import FormulaMatcher
        results = FormulaMatcher(con).enhance(query, base, top=top)
    except Exception:
        results = base

    # 6) 组装回复
    lines = []
    lines.append(f"【主诉】{state.get('chief', '')}")
    lines.append(f"【辨证线索】寒热={describe(state, 'cold_heat')} 汗={describe(state, 'sweat')} "
                 f"渴={describe(state, 'thirst')} 二便={describe(state, 'urine_stool')} "
                 f"痛={describe(state, 'pain')} （检索词：{query}）")
    lines.append("【候选条文 / 方证】")

    toxic_hit = False
    # 精准触发：用户主动提及附子/乌头等药材（而非仅召回列表偶然出现）即提示。
    if has_toxic(t):
        toxic_hit = True
    for i, r in enumerate(results, 1):
        head = r.get("heading", "")
        txt = r.get("text", "")
        if has_toxic(head) or has_toxic(txt):
            toxic_hit = True
        score = r.get("final_score", r.get("score", 0))
        lines.append(f"{i}. [{score}] {r.get('source', '')} · {head}")
        lines.append(f"   {txt[:120].replace(chr(10), ' ')}")
        lines.append(f"   溯源: {r.get('loc', '')}")
        if r.get("treatment"):
            lines.append(f"   治法(参考): {r['treatment']}")

    if toxic_hit:
        lines.append("")
        lines.append(TOXIC_NOTICE)

    lines.append("")
    lines.append("以上为原文检索结果，具体辨证与用药须由执业医师面诊决定。"
                 "有汗用桂枝、无汗用麻黄，是太阳病分证的关键，切勿自行对号入座。")
    lines.append(DISCLAIMER)

    # 保存本轮检索结果，供后续多轮验证使用
    state["_retrieved"] = results
    return (lines, state, True)


def main():
    con = sqlite3.connect(DB_PATH)
    state = {}
    first = True
    print("（问诊开始。输入 q 退出。本工具仅作学习参考，不提供诊断与剂量。）\n")
    while True:
        try:
            u = input("你：").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if u.lower() in ("q", "quit", "exit"):
            break
        lines, state, done = consult_turn(u, state, con, is_first=first)
        first = False
        for l in lines:
            print(l)
        if done:
            break
    con.close()


if __name__ == "__main__":
    main()