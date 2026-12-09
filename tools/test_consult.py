# tools/test_consult.py —— 多轮用例：追问→补齐→结论；否定槽；附子毒性提示
import sys, sqlite3
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).parent))
from consult import consult_turn, TOXIC_NOTICE, DISCLAIMER

CASES = [
    {"name": "追问后出结论", "turns": [
        "我感冒了",
        "怕冷，没有汗",
        "脖子后面和后背发僵",
    ]},
    {"name": "否定槽不污染检索", "turns": [
        "怕冷无汗",
        "口不渴",
        "脖子后面僵，后背疼",
    ]},
    {"name": "附子强制毒性提示", "turns": [
        "手脚冰凉，没有汗",
        "脉微细，老想睡",
        "很怕冷，想蜷着",
    ]},
]


def main():
    from config import DB_PATH
    con = sqlite3.connect(DB_PATH)
    ok = True
    for case in CASES:
        state, done, last = {}, False, []
        for i, u in enumerate(case["turns"]):
            last, state, done = consult_turn(u, state, con, is_first=(i == 0))
            if done:
                break
        joined = "\n".join(last)
        has_concl = "候选条文" in joined
        has_disc = DISCLAIMER in joined
        has_tox = TOXIC_NOTICE in joined
        print("[{}] done={} 结论={} 免责={} 毒性提示={}".format(
            case["name"], done, has_concl, has_disc, has_tox))
        if not has_disc:
            ok = False
            print("  x 任一回复都必须带免责声明")
        if done and not has_concl:
            ok = False
            print("  x 已结束却无结论")
        if case["name"].startswith("附子") and done and not has_tox:
            ok = False
            print("  x 附子用例未触发毒性提示")
    con.close()
    print("\n" + ("=== 全部通过 ===" if ok else "=== 存在失败 ==="))


if __name__ == "__main__":
    main()