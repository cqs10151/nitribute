# tools/build_kb.py —— 构建 kb.sqlite3（结构化表 + FTS5 bigram + 映射）
# 特性：原子构建（写临时库，校验通过才覆盖正式库）+ 医案按序号归组 + <md:N> 溯源保留
# 注意：chunk 表新增 tokens 列（bigram 归一化），供 FTS5 索引；text 列仍为原文用于展示
# v0.3.0：新增 formula_fts / herb_fts / acupoint_fts 虚表，支持结构化直查
import sys, os, json, gzip, re, sqlite3, hashlib
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).parent))
from config import ROOT, ASSETS_DIR, DB_PATH, SCHEMA_VERSION
A = ASSETS_DIR
OUT = DB_PATH
OUT.parent.mkdir(parents=True, exist_ok=True)
TMP = OUT.with_suffix(".sqlite3.tmp")

# ---------- 工具函数 ----------
def read_md(p):
    return Path(p).read_bytes().decode("utf-8", errors="replace")

def rd(p, gz=False):
    p = Path(p)
    raw = gzip.decompress(p.read_bytes()) if gz else p.read_bytes()
    return raw.decode("utf-8", errors="replace")

def jload(p, gz=False):
    return json.loads(rd(p, gz))

def sha(o):
    s = o if isinstance(o, str) else json.dumps(o, ensure_ascii=False, sort_keys=True)
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:12]

def normalize_for_fts(text):
    """FTS5 适配：连续汉字 → 重叠二元字串(bigram)，ASCII 数字保留整词小写。
    写入侧与查询侧(retrieve.py)必须共用同一逻辑，否则切法漂移必然零命中。"""
    out = []
    for seg in re.findall(r"[\u4e00-\u9fa5]+|[a-zA-Z0-9]+", text or ""):
        if re.fullmatch(r"[\u4e00-\u9fa5]+", seg):
            if len(seg) == 1:
                out.append(seg)
            else:
                out.extend(seg[i:i + 2] for i in range(len(seg) - 1))
        else:
            out.append(seg.lower())
    return " ".join(out)

for _p in (TMP, Path(str(TMP) + "-wal"), Path(str(TMP) + "-shm")):
    if _p.exists():
        _p.unlink()

con = sqlite3.connect(TMP)
con.executescript("""
PRAGMA journal_mode=WAL;
DROP TABLE IF EXISTS formula; DROP TABLE IF EXISTS herb;
DROP TABLE IF EXISTS acupoint; DROP TABLE IF EXISTS case_;
DROP TABLE IF EXISTS tiaowen; DROP TABLE IF EXISTS prescription;
DROP TABLE IF EXISTS alias; DROP TABLE IF EXISTS chunk;
DROP TABLE IF EXISTS meta;

CREATE TABLE formula(id TEXT PRIMARY KEY, name TEXT, alias TEXT, meridian TEXT,
  category TEXT, components TEXT, indication TEXT, contraindication TEXT,
  dosage_raw TEXT, explanation TEXT, keywords TEXT, oral_profile TEXT,
  source_path TEXT, loc TEXT, content_hash TEXT);
CREATE TABLE herb(name TEXT PRIMARY KEY, original TEXT, action TEXT, dosage_raw TEXT,
  clinical_notes TEXT, nature_category TEXT, flavor TEXT, meridians TEXT,
  category TEXT, historical_notes TEXT, herb_comparisons TEXT, nature TEXT,
  source_path TEXT, content_hash TEXT);
CREATE TABLE acupoint(name TEXT PRIMARY KEY, meridian TEXT, attribute TEXT,
  description TEXT, location_raw TEXT, needling_raw TEXT, moxibustion_raw TEXT,
  clinical_notes TEXT, contraindication TEXT, source_path TEXT);
CREATE TABLE case_(no INTEGER PRIMARY KEY, date TEXT, patient TEXT, tcm_diagnosis TEXT,
  pathogenesis TEXT, western_bg TEXT, formula_text TEXT, acupoint_text TEXT,
  treatment_principle TEXT, outcome TEXT, life_advice TEXT, nihaixia_view TEXT,
  sidecare TEXT, source_markers TEXT, source_path TEXT);
CREATE TABLE tiaowen(id INTEGER PRIMARY KEY AUTOINCREMENT, no INTEGER, book TEXT,
  songben_no INTEGER, heading TEXT, text TEXT, formula_hint TEXT, source_path TEXT);
CREATE TABLE prescription(category TEXT, name TEXT, main_points TEXT,
  supplement_points TEXT, notes TEXT, explanation TEXT);
CREATE TABLE alias(a TEXT PRIMARY KEY, m TEXT, al TEXT, k TEXT, note TEXT, src TEXT, n INT);

-- chunk 基表：存储原文与定位（不参与分词）
CREATE TABLE chunk_base(
  rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT, heading TEXT, text TEXT, loc TEXT, entity_refs TEXT
);
-- chunk Contentless FTS5：仅索引 bigram tokens，不重复存原文
-- 查询时先 chunk_fts MATCH 拿 rowid，再反查 chunk_base 取原文
CREATE VIRTUAL TABLE chunk_fts USING fts5(
  tokens,
  content='', tokenize='unicode61 remove_diacritics 2'
);
-- 结构化表全文检索（v0.4.0：Contentless FTS5，仅索引 bigram tokens，不重复存原始列）
-- 查询时先 FTS MATCH 拿 rowid，再反查基表 formula / herb / acupoint 取原文
CREATE VIRTUAL TABLE formula_fts USING fts5(
  name, alias, category, components, indication, keywords,
  content='', tokenize='unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE herb_fts USING fts5(
  name, original, action, category, flavor, meridians,
  content='', tokenize='unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE acupoint_fts USING fts5(
  name, meridian, description, location_raw, clinical_notes,
  content='', tokenize='unicode61 remove_diacritics 2'
);
CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
""")

def ins(sql, rows):
    if not rows:
        print("  (空) 跳过")
        return
    con.executemany(sql, rows)
    print(f"  {sql.split()[2]:12s} +{len(rows)}")

# ---------- 1. 结构化表 ----------
print("[1/4] 结构化表")
f = jload(A / "data/formulas.json")
oral = jload(A / "data/formula_oral_hints.json").get("hints", {})
rows = []
for x in f["formulas"]:
    rows.append((x["id"], x["name"], x.get("alias", ""), x.get("meridian", ""),
        x.get("category", ""), json.dumps(x.get("components", []), ensure_ascii=False),
        x.get("indication", ""), x.get("contraindication", ""),
        x.get("dosage", ""), x.get("explanation", ""),
        json.dumps(x.get("keywords", []), ensure_ascii=False),
        json.dumps(oral.get(x["id"], {}), ensure_ascii=False),
        "data/formulas.json", "", sha(x)))
ins("INSERT OR REPLACE INTO formula VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)

h = jload(A / "data/herbs.json")
ins("INSERT OR REPLACE INTO herb VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    [(x["name"], x.get("original", ""), x.get("action", ""), x.get("dosage", ""),
      x.get("clinical_notes", ""), x.get("nature_category", ""), x.get("flavor", ""),
      json.dumps(x.get("meridians", []), ensure_ascii=False), x.get("category", ""),
      x.get("historical_notes", ""),
      json.dumps(x.get("herb_comparisons", []), ensure_ascii=False),
      x.get("nature", ""), "data/herbs.json", sha(x))
     for x in h["herbs"]])

ap = jload(A / "data/acupoints.json")
ins("INSERT OR REPLACE INTO acupoint VALUES(?,?,?,?,?,?,?,?,?,?)",
    [(x["name"], x.get("meridian", ""), x.get("attribute", ""), x.get("description", ""),
      x.get("location", ""), x.get("needling", ""), x.get("moxibustion", ""),
      x.get("clinicalNotes", ""), x.get("contraindication", ""), "data/acupoints.json")
     for x in ap["acupoints"]])

pc = jload(A / "data/prescriptions.json")
ins("INSERT INTO prescription VALUES(?,?,?,?,?,?)",
    [(c["name"], e["name"], e.get("mainPoints", ""), e.get("supplementPoints", ""),
      e.get("notes", ""), e.get("explanation", ""))
     for c in pc["categories"] for e in c.get("entries", [])])

al = jload(A / "data/disease_alias_index.json")
ins("INSERT OR REPLACE INTO alias VALUES(?,?,?,?,?,?,?)",
    [(x["a"], json.dumps(x.get("m", []), ensure_ascii=False),
      json.dumps(x.get("al", []), ensure_ascii=False), x.get("k", ""),
      x.get("note", ""), json.dumps(x.get("src", []), ensure_ascii=False), x.get("n", 0))
     for x in al["entries"]])

# ---------- 结构化表 FTS5 同步重建（Contentless） ----------
print("[FTS] 结构化表全文索引重建（Contentless）")
con.execute("""INSERT INTO formula_fts(rowid, name, alias, category, components, indication, keywords)
               SELECT rowid, name, alias, category, components, indication, keywords FROM formula""")
con.execute("""INSERT INTO herb_fts(rowid, name, original, action, category, flavor, meridians)
               SELECT rowid, name, original, action, category, flavor, meridians FROM herb""")
con.execute("""INSERT INTO acupoint_fts(rowid, name, meridian, description, location_raw, clinical_notes)
               SELECT rowid, name, meridian, description, location_raw, clinical_notes FROM acupoint""")

# ---------- 2. 医案：按序号归组（同序号续行合并）+ 13 列 + 保留 <md:N> ----------
print("[2/4] 医案")
src_case = A / "medical_cases" / "cases_table.md"
lines = read_md(src_case).splitlines()
TABLE_LINES = [l for l in lines if l.strip().startswith("|")]

def split13(row):
    parts = [c.strip() for c in row.strip().strip("|").split("|")]
    if len(parts) > 13:
        parts = parts[:12] + [" ".join(parts[12:])]
    parts += [""] * (13 - len(parts))
    return parts[:13]

groups = []
for ln in TABLE_LINES:
    cells = split13(ln)
    m = re.match(r"^\d+", cells[0])
    if m:
        groups.append([int(m.group()), [ln]])
    else:
        if groups:
            groups[-1][1].append(ln)
print(f"  表格行 {len(TABLE_LINES)} → 序号组 {len(groups)} 条")

cases = []
for no, grp in groups:
    rows = [split13(x) for x in grp]
    main = max(rows, key=len)
    blob = "\n".join(grp)
    markers = re.findall(r"<md:(\d+)>", blob)
    sidecare_raw = main[12] if len(main) > 12 and main[12] else blob
    sc = {"chief": "", "inquiry": "", "inspection": "", "pulse": ""}
    for tag, key in [("主诉", "chief"), ("问诊", "inquiry"),
                     ("望诊", "inspection"), ("脉诊", "pulse")]:
        m = re.search(rf"【{tag}】\s*(.*?)(?=【|$)", sidecare_raw, re.S)
        if m:
            sc[key] = re.sub(r"\s+", " ", m.group(1)).strip()[:2000]
    cases.append((no, main[1], main[2], main[3], main[4],
                  main[5], main[6], main[7], main[8], main[9],
                  main[10], main[11],
                  json.dumps(sc, ensure_ascii=False),
                  json.dumps(markers, ensure_ascii=False),
                  "medical_cases/cases_table.md"))

dedup = {}
for c in cases:
    if c[0] not in dedup:
        dedup[c[0]] = c
cases = list(dedup.values())
ins("INSERT OR REPLACE INTO case_ VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", cases)
n_chief = sum(1 for c in cases if json.loads(c[12])["chief"])
print(f"  去重后 {len(cases)} 条；有第13列四诊的 {n_chief} 条")

# ---------- 3. 条文 + chunk 切块（tokens 列存 bigram） ----------
print("[3/4] 条文与切块")
tw, ch = [], []

def add_dir(d, book):
    dp = A / d
    if not dp.exists():
        print("  !! 跳过不存在的目录:", d)
        return
    files = sorted(dp.glob("*.md"))
    for p in files:
        t = read_md(p)
        m = re.search(r"clause_(\d+)\.md", p.name)
        no = int(m.group(1)) if m else None
        title = re.search(r"^#+\s*(.+)$", t, re.M)
        tw.append((no, book, no, (title.group(1) if title else p.stem)[:120],
                   t[:20000], "", f"{d}/{p.name}"))
        parts = re.split(r"^(#{2,4}\s+.+)$", t, flags=re.M)
        head = "前言"
        for i, seg in enumerate(parts):
            if seg.startswith("#"):
                head = seg.lstrip("# ").strip()[:80]
            elif seg.strip():
                for j in range(0, len(seg), 800):
                    body = seg[j:j + 800]
                    toks = normalize_for_fts(f"{book} {head} {body}")
                    ch.append((book, head, body, f"{d}/{p.name}#p{i}",
                               json.dumps([{"book": book, "no": no}], ensure_ascii=False),
                               toks))
    print(f"  {d:18s} {len(files):4d} 文件")

add_dir("shanghan", "伤寒论")
add_dir("jingui", "金匮要略")
for d, src in [("neijing", "黄帝内经"), ("zhenjiu_lecture", "人纪针灸"),
               ("bencao_lecture", "神农本草经"), ("critical_illness", "倪师闭门课")]:
    add_dir(d, src)

ins("INSERT INTO tiaowen(no,book,songben_no,heading,text,formula_hint,source_path) "
    "VALUES(?,?,?,?,?,?,?)", tw)

# ---------- 4. FTS5 ----------
print("[4/4] FTS5 索引（chunk_base 原文 + chunk_fts Contentless）")
ins("INSERT INTO chunk_base(source,heading,text,loc,entity_refs) VALUES(?,?,?,?,?)",
    [(c[0], c[1], c[2], c[3], c[4]) for c in ch])
# Contentless FTS：按 rowid 顺序与 ch 列表对齐，只插入 tokens 列建立 bigram 索引
con.executemany("INSERT INTO chunk_fts(rowid, tokens) VALUES(?, ?)",
                [(i + 1, c[5]) for i, c in enumerate(ch)])

con.execute("INSERT OR REPLACE INTO meta VALUES('schema_version',?)", (SCHEMA_VERSION,))
con.execute("INSERT OR REPLACE INTO meta VALUES('built_from',?)", (str(A),))
con.commit()

# ---------- 自检 ----------
n_formula = con.execute("SELECT COUNT(*) FROM formula").fetchone()[0]
n_herb = con.execute("SELECT COUNT(*) FROM herb").fetchone()[0]
n_acu = con.execute("SELECT COUNT(*) FROM acupoint").fetchone()[0]
n_case = con.execute("SELECT COUNT(*) FROM case_").fetchone()[0]
n_tw = con.execute("SELECT COUNT(*) FROM tiaowen").fetchone()[0]
n_chunk = con.execute("SELECT COUNT(*) FROM chunk_base").fetchone()[0]
n_md = con.execute("SELECT COUNT(*) FROM case_ WHERE source_markers != '[]'").fetchone()[0]
# 关键回归：bigram 后两字/长句都必须命中
hits = {q: con.execute("SELECT COUNT(*) FROM chunk_fts WHERE chunk_fts MATCH ?", (q,)).fetchone()[0]
        for q in ["恶寒", "桂枝汤", "附子", "生附子"]}
# 结构化表 FTS5 验证
fts_hits = {
    "formula_fts 黄芩": con.execute("SELECT COUNT(*) FROM formula_fts WHERE formula_fts MATCH ?", ("黄芩",)).fetchone()[0],
    "herb_fts 黄芩": con.execute("SELECT COUNT(*) FROM herb_fts WHERE herb_fts MATCH ?", ("黄芩",)).fetchone()[0],
    "acupoint_fts 三毛": con.execute("SELECT COUNT(*) FROM acupoint_fts WHERE acupoint_fts MATCH ?", ("三毛",)).fetchone()[0],
}
print("\n[自检]")
for k, v in [("formula", n_formula), ("herb", n_herb), ("acupoint", n_acu),
             ("case_", n_case), ("tiaowen", n_tw), ("chunk", n_chunk),
             ("带溯源标记", n_md)]:
    print(f"  {k:10s} {v}")
print("  FTS5(bigram) 命中:", hits)
print("  结构化FTS 命中:", fts_hits)

assert n_formula >= 300, f"方剂数异常: {n_formula}"
assert n_herb >= 400, f"本草数异常: {n_herb}"
assert n_case >= 1200, f"医案数异常: {n_case}"
assert n_tw >= 1200, f"条文数异常: {n_tw}"
assert n_chunk >= 3000, f"chunk 数异常: {n_chunk}"
assert n_md >= 500, f"溯源标记丢失: {n_md}"
assert hits["恶寒"] >= 1 and hits["附子"] >= 1, f"bigram 命中异常: {hits}"
assert fts_hits["formula_fts 黄芩"] >= 1, f"formula_fts 未命中黄芩"
assert fts_hits["herb_fts 黄芩"] >= 1, f"herb_fts 未命中黄芩"
assert fts_hits["acupoint_fts 三毛"] >= 1, f"acupoint_fts 未命中三毛"
# 压缩临时库，减少碎片与页浪费（替换到正式库后即为最终体积）
con.execute("VACUUM")
# WAL 模式会写进文件头并被跨端持久：WAL 库在浏览器 sqlite3_deserialize 后首次查询
# 会尝试打开配套 WAL 文件 → SQLITE_CANTOPEN（静态托管无边车文件）。
# 只读知识库统一用 DELETE journal，收尾前固化（同时会 checkpoint 并清除 -wal/-shm）。
mode = con.execute("PRAGMA journal_mode=DELETE").fetchone()
assert mode and str(mode[0]).lower() == "delete", f"journal_mode 转换失败: {mode}"
con.commit()
con.close()

if OUT.exists():
    bak = ROOT / "data" / "kb.sqlite3.bak"
    if bak.exists():
        os.remove(bak)
    os.replace(OUT, bak)
os.replace(TMP, OUT)
print(f"\n[OK] 校验通过，已写入: {OUT}  {OUT.stat().st_size // 1024 // 1024} MB")