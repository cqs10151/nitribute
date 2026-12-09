# tools/export_spec.py —— 从 tools/ 代码中提取规则，导出 spec/*.json 契约
# 单一事实源：规则只在 Python 侧维护，本脚本把它们序列化为 JSON，
# 供 Web(TS) 与未来 iOS(Swift) 端只读消费，保证双端行为严格一致。
import sys, json, hashlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from pathlib import Path as _P

ROOT = _P(__file__).parent.parent
SPEC_DIR = ROOT / "spec"
SPEC_DIR.mkdir(parents=True, exist_ok=True)

from slots import SLOTS, NEG_PREFIX
from retrieve import SYNONYMS, NEG as RETRIEVE_NEG
from consult import TOXIC, TOXIC_NOTICE, DISCLAIMER
from router import STRUCTURED_PATTERNS


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    h.update(p.read_bytes())
    return h.hexdigest()


def write_json(name: str, obj):
    p = SPEC_DIR / name
    # newline="\n"：Windows 下禁止 text 模式把 \n 转成 \r\n。
    # 契约文件必须全局 LF 字节稳定，否则 sha256/字节数校验在 CI/Linux 检出后必然失败。
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return p


def export_slots():
    """slots.json：v3 多值枚举 + 判定词表（阳性/阴性/口语触发），供双端严格同构"""
    slots_out = []
    for s in SLOTS:
        slots_out.append({
            "key": s["key"],
            "name": s["name"],
            "required": s["required"],
            "match": s.get("match", False),
            "ask": s.get("ask", ""),
            "values": s.get("values", []),
            "neg_phrases": s.get("neg_phrases", []),
            "pos_phrases": s.get("pos_phrases", []),
            "oral_triggers": s.get("oral_triggers", []),
        })
    queries_out = {}
    for s in SLOTS:
        if not s.get("match"):
            continue
        queries_out[s["key"]] = {
            "pos": s.get("pos_phrases", []),
            "neg": s.get("neg_phrases", []),
            "oral": s.get("oral_triggers", []),
        }
    return {
        "version": "1.0.0",
        "slots": slots_out,
        "queries": queries_out,
        "neg_prefix": list(NEG_PREFIX),
        "note": "slots v3：多值枚举 + 最长否定短语掩码/局部否定检查，Web/iOS 必须消费同一份契约。",
    }


def export_synonyms():
    """synonyms.json：口语→古文术语同义词，供检索扩展"""
    return {
        "version": "1.0.0",
        "synonyms": SYNONYMS,
        "note": "检索时用于口语查询向古文术语的扩展（权重 0.6）。",
    }


def export_negation():
    """negation.json：否定掩码词表 + 作用域规则"""
    return {
        "version": "1.0.0",
        "neg_prefix": list(NEG_PREFIX),
        "retrieve_neg": list(RETRIEVE_NEG),
        "note": "匹配算法：最长否定短语优先匹配并从文本中掩码剔除，再匹配肯定词，防 '无汗' 误触发 '汗'。",
    }


def export_contraindications():
    """contraindications.json：确定性禁忌护栏"""
    return {
        "version": "1.0.0",
        "toxic_materials": list(TOXIC),
        "toxic_notice": TOXIC_NOTICE,
        "disclaimer": DISCLAIMER,
        "hard_rules": [
            {"id": "no_dosage_output", "description": "不输出剂量数字，仅保留原文 _raw 单位并附单位提示"},
            {"id": "toxic_material_banner", "description": "命中附子/乌头/草乌/天雄强制显示毒性提示横幅"},
            {"id": "disclaimer_every_reply", "description": "任何回复都必须带免责声明"},
            {"id": "no_fabricated_clause", "description": "AI 引用必须绑定本地检索返回的 chunk_id/clause_id，客户端校验真实存在后才渲染跳转链接"},
        ],
        "note": "代码级确定性护栏，在 AI 自证阶段联合校验。",
    }


def export_prompts():
    """prompts.json：人工维护的 AI 自证契约，导出脚本负责幂等写回并纳入 manifest"""
    p = SPEC_DIR / "prompts.json"
    if not p.exists():
        raise FileNotFoundError("spec/prompts.json 缺失；M2 起必须纳入 7 契约 manifest")
    return json.loads(p.read_text(encoding="utf-8"))


def export_intent():
    """intent.json：意图分流规则（辨证问诊 vs 问药/问穴/研读）"""
    rules = []
    for pattern, intent, grp in STRUCTURED_PATTERNS:
        rules.append({
            "pattern": pattern,
            "intent": intent,
            "group": grp,
        })
    return {
        "version": "1.0.0",
        "rules": rules,
        "default_intent": "semantic",
        "note": "显式前缀（问药/问方/问穴/原文/医案）→ 直达结构化表；纯症状描述 → 多轮问诊；实体名+疑问词 → 直达+条文佐证。",
    }


def main():
    files = {}
    files["slots.json"] = export_slots()
    files["synonyms.json"] = export_synonyms()
    files["negation.json"] = export_negation()
    files["contraindications.json"] = export_contraindications()
    files["units.json"] = json.loads((SPEC_DIR / "units.json").read_text(encoding="utf-8"))
    files["prompts.json"] = export_prompts()
    files["intent.json"] = export_intent()

    manifest = {"version": "1.0.0", "files": {}}
    for name, obj in files.items():
        p = write_json(name, obj)
        manifest["files"][name] = {"sha256": sha256_file(p), "bytes": p.stat().st_size}

    write_json("manifest.json", manifest)
    print(f"[OK] spec 已导出到 {SPEC_DIR}（7 契约 + manifest）")
    for name in sorted(manifest["files"]):
        print(f"  {name:24s} {manifest['files'][name]['bytes']:6d} B  sha256={manifest['files'][name]['sha256'][:12]}...")


if __name__ == "__main__":
    main()