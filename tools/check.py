# tools/check_kb.py —— 构建产物体检（只读）
import sys, sqlite3
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(__import__("pathlib").Path(__file__).parent))
from config import DB_PATH

con = sqlite3.connect(DB_PATH)

print("=== case_ 序号分布 ===")
dup = con.execute(
    "SELECT no, COUNT(*) FROM case_ GROUP BY no HAVING COUNT(*)>1 ORDER BY no"
).fetchall()
print("重复序号组数:", len(dup))
print("样例:", dup[:8])
print("最大序号:", con.execute("SELECT MAX(no) FROM case_").fetchone()[0])
blank = con.execute(
    "SELECT COUNT(*) FROM case_ WHERE "
    "(patient='' OR patient IS NULL) AND (tcm_diagnosis='' OR tcm_diagnosis IS NULL)"
).fetchone()[0]
print("空患者且空诊断的行数:", blank)
print("有第13列四诊的行数:", con.execute(
    "SELECT COUNT(*) FROM case_ WHERE sidecare LIKE '%主诉%'"
).fetchone()[0])
print("带溯源标记 <md:N> 的行数:", con.execute(
    "SELECT COUNT(*) FROM case_ WHERE source_markers != '[]'"
).fetchone()[0])

print("\n=== chunk_base 按来源分布 ===")
for src, n in con.execute(
    "SELECT source, COUNT(*) FROM chunk_base GROUP BY source ORDER BY COUNT(*) DESC"
):
    print(f"  {src:22s} {n}")

print("\n=== chunk_base 长度 ===")
print("最长:", con.execute("SELECT MAX(length(text)) FROM chunk_base").fetchone()[0])
print("平均:", round(con.execute("SELECT AVG(length(text)) FROM chunk_base").fetchone()[0] or 0))

print("\n=== FTS5 冒烟测试 (chunk_fts Contentless) ===")
for q in ["怕风", "桂枝汤", "消渴", "四肢厥逆", "灸三毛", "恶寒"]:
    n = con.execute("SELECT COUNT(*) FROM chunk_fts WHERE chunk_fts MATCH ?", (q,)).fetchone()[0]
    print(f"  {q:8s} 命中 {n}")

print("\n=== 结构化表 FTS5 冒烟测试 ===")
for q in ["黄芩", "桂枝汤", "麻黄", "附子", "三毛", "隐白"]:
    nf = con.execute("SELECT COUNT(*) FROM formula_fts WHERE formula_fts MATCH ?", (q,)).fetchone()[0]
    nh = con.execute("SELECT COUNT(*) FROM herb_fts WHERE herb_fts MATCH ?", (q,)).fetchone()[0]
    na = con.execute("SELECT COUNT(*) FROM acupoint_fts WHERE acupoint_fts MATCH ?", (q,)).fetchone()[0]
    print(f"  {q:8s} formula={nf:3d} herb={nh:3d} acupoint={na:3d}")

print("\n=== 结构化表抽样 ===")
for r in con.execute(
    "SELECT name, meridian, category FROM formula WHERE name LIKE '%桂枝%' LIMIT 4"
):
    print("  ", r)
con.close()
print("\n体检完成。")