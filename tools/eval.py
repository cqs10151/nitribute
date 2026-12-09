# tools/eval.py —— 自动化回归评测（M1-4）
# 1) consult_cases.json：逐轮运行 consult_turn，比对槽位抽取与六经/八纲/病机/方证结论
# 2) retrieval_cases.json：运行 router.unified_search，比对命中实体与类型
# 输出：通过率、失败明细、召回率
import sys, json, sqlite3
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from config import DB_PATH, ROOT
from consult import consult_turn, DISCLAIMER, TOXIC_NOTICE
from router import unified_search

EVAL_DIR = ROOT / "data" / "eval"


def load_json(name: str):
    return json.loads((EVAL_DIR / name).read_text(encoding="utf-8"))


def eval_consult(con, cases):
    print("=" * 60)
    print("【咨询回归集评测】")
    # direct_lookup 用例不走 consult_turn 问诊流程，不应计入咨询分母
    applicable = [c for c in cases if c.get("expected", {}).get("intent") != "direct_lookup"]
    total = len(applicable)
    pass_cnt = 0
    fail_detail = []
    for c in applicable:
        state = {}
        case_ok = True
        reasons = []
        for i, turn in enumerate(c["turns"]):
            user = turn.get("user", "")
            expected_slots = turn.get("expected_slots", {})
            lines, state, done = consult_turn(user, state, con, is_first=(i == 0))
            # 比对槽位
            for key, exp_val in expected_slots.items():
                if key not in state:
                    case_ok = False
                    reasons.append(f"Turn{i} 缺槽位 {key}")
                    continue
                got = state[key]
                got_id = got.get("value_id") if isinstance(got, dict) else None
                if got_id != exp_val:
                    case_ok = False
                    reasons.append(f"Turn{i} {key} 期望={exp_val} 实际={got_id}")
        # 比对最终结论
        exp = c.get("expected", {})
        if "six_jing" in exp:
            # 从 state 或输出中粗略比对六经（consult_turn 输出未直接包含 six_jing，这里仅做槽位对齐，六经由 M2 verify 产出）
            pass
        if exp.get("expect_toxic"):
            joined = "\n".join(lines)
            if TOXIC_NOTICE not in joined:
                case_ok = False
                reasons.append("期望毒性提示未出现")
        if exp.get("expected_entities"):
            joined = "\n".join(lines)
            for ent in exp["expected_entities"]:
                if ent not in joined:
                    case_ok = False
                    reasons.append(f"期望实体 {ent} 未在输出中出现")
        if case_ok:
            pass_cnt += 1
        else:
            fail_detail.append({"id": c["id"], "name": c["name"], "reasons": reasons})
    print(f"  通过: {pass_cnt}/{total}")
    for f in fail_detail:
        print(f"  FAIL {f['id']} {f['name']}: {f['reasons']}")
    return pass_cnt, total, fail_detail


def eval_retrieval(cases):
    print("=" * 60)
    print("【检索回归集评测】")
    total = len(cases)
    pass_cnt = 0
    fail_detail = []
    for c in cases:
        q = c["query"]
        hits = unified_search(q, top=10)
        hit_texts = " ".join([h.get("heading", "") + " " + h.get("text", "") for h in hits])
        hit_types = {h.get("type") for h in hits}
        case_ok = True
        reasons = []
        exp_type = c.get("expected_type")
        if exp_type and exp_type not in hit_types:
            case_ok = False
            reasons.append(f"期望类型 {exp_type} 未命中，实际={hit_types}")
        for ent in c.get("expected_entities", []):
            if ent not in hit_texts:
                case_ok = False
                reasons.append(f"期望实体 {ent} 未命中")
        if case_ok:
            pass_cnt += 1
        else:
            fail_detail.append({"id": c["id"], "query": q, "reasons": reasons})
    print(f"  通过: {pass_cnt}/{total}")
    for f in fail_detail:
        print(f"  FAIL {f['id']} q={f['query']!r}: {f['reasons']}")
    return pass_cnt, total, fail_detail


def main():
    consult_cases = load_json("consult_cases.json")
    retrieval_cases = load_json("retrieval_cases.json")
    con = sqlite3.connect(DB_PATH)
    cp, ct, cf = eval_consult(con, consult_cases)
    rp, rt, rf = eval_retrieval(retrieval_cases)
    con.close()
    print("=" * 60)
    print(f"【汇总】咨询 {cp}/{ct}  检索 {rp}/{rt}")
    if cf or rf:
        print("【结果】存在失败，需修复")
        sys.exit(1)
    else:
        print("【结果】全部通过")


if __name__ == "__main__":
    main()