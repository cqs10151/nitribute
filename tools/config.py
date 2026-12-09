# tools/config.py —— 统一路径配置，支持环境变量覆盖
import os
from pathlib import Path

# 项目根目录：可通过 NITRIBUTE_ROOT 环境变量指定，默认取本文件的上级目录
ROOT = Path(os.getenv("NITRIBUTE_ROOT", Path(__file__).parent.parent)).resolve()

# 上游数据源（只读）。2026-12-09 起已从工作副本移除（见 SOURCES.yaml 的 repo+commit），
# 仅保留产出物 data/kb.sqlite3；如需重建知识库，先按 SOURCES.yaml 重新克隆到原路径。
NIHAIXIA_APP = ROOT / "nihaixia-app"
NIHAIXIA = ROOT / "nihaixia"
NIHAIXIA_AI = ROOT / "nihaixia_ai"

# 资产目录（结构化 JSON、原始 MD、口语画像等）
ASSETS_DIR = NIHAIXIA_APP / "assets"

# 知识库数据库
DB_PATH = ROOT / "data" / "kb.sqlite3"

# 关键数据文件
FORMULAS_JSON = ASSETS_DIR / "data" / "formulas.json"
HERBS_JSON = ASSETS_DIR / "data" / "herbs.json"
ACUPOINTS_JSON = ASSETS_DIR / "data" / "acupoints.json"
PRESCRIPTIONS_JSON = ASSETS_DIR / "data" / "prescriptions.json"
DISEASE_ALIAS_JSON = ASSETS_DIR / "data" / "disease_alias_index.json"
FORMULA_ORAL_HINTS = ASSETS_DIR / "data" / "formula_oral_hints.json"
CASES_TABLE_MD = ASSETS_DIR / "medical_cases" / "cases_table.md"

# 条文目录
SHANGHAN_DIR = ASSETS_DIR / "shanghan"
JINGUI_DIR = ASSETS_DIR / "jingui"
NEIJING_DIR = ASSETS_DIR / "neijing"
ZHENJIU_DIR = ASSETS_DIR / "zhenjiu_lecture"
BENCAO_DIR = ASSETS_DIR / "bencao_lecture"
CRITICAL_DIR = ASSETS_DIR / "critical_illness"
GUIJI_DIR = ASSETS_DIR / "guji"

# Schema 版本
SCHEMA_VERSION = "0.3.0"

# 运行时自检
def assert_paths():
    missing = []
    for name, path in [
        ("ASSETS_DIR", ASSETS_DIR),
        ("FORMULAS_JSON", FORMULAS_JSON),
        ("HERBS_JSON", HERBS_JSON),
        ("ACUPOINTS_JSON", ACUPOINTS_JSON),
        ("CASES_TABLE_MD", CASES_TABLE_MD),
        ("SHANGHAN_DIR", SHANGHAN_DIR),
        ("JINGUI_DIR", JINGUI_DIR),
    ]:
        if not path.exists():
            missing.append(f"{name}={path}")
    if missing:
        raise FileNotFoundError("关键路径不存在:\n  " + "\n  ".join(missing))

if __name__ == "__main__":
    print(f"ROOT={ROOT}")
    print(f"ASSETS_DIR={ASSETS_DIR}")
    print(f"DB_PATH={DB_PATH}")
    assert_paths()
    print("[OK] 所有关键路径存在")