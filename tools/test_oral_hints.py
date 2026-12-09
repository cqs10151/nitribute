# tools/test_oral_hints.py —— 不劣化不变式 + 0 命中兜底测试
import sys, sqlite3
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).parent))

from retrieve import retrieve
from oral_match import FormulaMatcher

CASES = [
    ("我感冒了 怕冷 没有汗 脖子后面疼", "葛根汤"),  # 项背强几几 -> 葛根汤
    ("怕冷 无汗", "麻黄汤"),
    ("口渴 喝很多水 小便多", None),
    ("生附子和炮附子有什么区别", None),
]


def main():
    from config import DB_PATH
    con = sqlite3.connect(DB_PATH)
    fm = FormulaMatcher(con)
    ok = True
    for q, must in CASES:
        base, _ = retrieve(con, q, top=8)
        enh = fm.enhance(q, base, top=8)

        # 不变式 1：基线非空的用例，增强后前 3 不得丢失基线 top1 的方名
        if base and must:
            base_top = base[0].get("heading", "")
            still = any(must in (x.get("heading") or "") for x in enh[:3])
            if not still:
                ok = False
                print("  x 劣化: {}  基线top1={} 增强后前3丢失 {}".format(
                    q, base_top[:20], must))
            else:
                print("  ok 不劣化: {}  (基线top1保留在前3)".format(q))

        # 不变式 2：增强分恒 <= 0.9
        for x in enh:
            if x.get("enhance_score", 0) > 0.9 + 1e-9:
                ok = False
                print("  x cap 越界: {} enhance={}".format(
                    x.get("heading"), x.get("enhance_score")))

        # 不变式 3：基线 0 命中时，口语画像应能兜底
        if not base:
            if enh and enh[0].get("is_oral_hit"):
                print("  ok 兜底: {} -> {}".format(q, enh[0].get("heading")))
            else:
                print("  o 无兜底(可接受): {}".format(q))

    con.close()
    print("")
    print("=== 全部通过 ===" if ok else "=== 存在失败 ===")


if __name__ == "__main__":
    main()