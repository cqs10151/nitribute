# tools/verify.py —— 在线 AI 多轮自我验证（参考实现/Oracle）
# Web(TS) 与 iOS(Swift) 端各自实现同等逻辑，但共同消费 spec/prompts.json、
# spec/contraindications.json 与本地检索证据，保证行为一致。
# 仅在配置了 OpenAI 兼容 base_url/key/model 时启用；无 key 时降级为离线检索。
import sys, json, re, uuid
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from config import ROOT

SPEC_DIR = ROOT / "spec"
PROMPTS_PATH = SPEC_DIR / "prompts.json"
CONTRA_PATH = SPEC_DIR / "contraindications.json"

try:
    import urllib.request
    _HAS_URLLIB = True
except Exception:
    _HAS_URLLIB = False


def _load_json(p: Path, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


PROMPTS = _load_json(PROMPTS_PATH, {})
CONTRA = _load_json(CONTRA_PATH, {})

TOXIC = CONTRA.get("toxic_materials", ["附子", "乌头", "草乌", "天雄"])
DISCLAIMER = CONTRA.get("disclaimer",
    "【免责声明】本内容为经典原文检索与结构化整理，仅供学习研究参考，"
    "不构成诊断、处方或治疗建议，不可替代执业医师面诊。身体不适请及时线下就医。")


def build_prompt(symptoms: str, evidence_chunks: list, slots: dict, round_idx: int, max_rounds: int) -> str:
    """组装自证 Prompt。evidence_chunks 为本地检索返回的 Hit 列表。"""
    schema = json.dumps(PROMPTS.get("output_schema", {}), ensure_ascii=False, indent=2)
    evidence_lines = []
    for i, c in enumerate(evidence_chunks):
        cid = c.get("chunk_id") or c.get("loc") or f"chunk-{i}"
        clause = c.get("clause_id") or c.get("entity_refs", "") or ""
        evidence_lines.append(
            f"[{i}] id={cid} | source={c.get('source','')} | loc={c.get('loc','')} | quote={c.get('text','')[:200]}"
        )
    evidence_text = "\n".join(evidence_lines) if evidence_lines else "(无本地检索证据)"
    slots_text = json.dumps(slots, ensure_ascii=False, indent=2) if slots else "{}"
    tmpl = PROMPTS.get("user_template", "")
    return tmpl.format(
        symptoms=symptoms,
        evidence=evidence_text,
        slots=slots_text,
        round=round_idx,
        max_rounds=max_rounds,
        schema=schema,
    )


def call_llm(prompt: str, base_url: str, api_key: str, model: str, timeout: int = 60):
    """调用 OpenAI 兼容 /v1/chat/completions（非流式）。返回文本或 None。"""
    if not _HAS_URLLIB or not base_url or not api_key or not model:
        return None
    url = base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": PROMPTS.get("system_prompt", "")},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.3,
        "max_tokens": 1500,
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
        obj = json.loads(body)
        return obj["choices"][0]["message"]["content"]
    except Exception as e:
        print(f"  !! LLM 调用失败: {e}")
        return None


def _extract_json(text: str):
    """从 LLM 输出中提取第一个 JSON 对象。"""
    text = text.strip()
    # 去除可能的 markdown 代码块标记
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end < start:
        return None
    try:
        return json.loads(text[start:end + 1])
    except Exception:
        return None


def verify_output(llm_text: str, evidence_white_list: list, db_chunk_ids: set) -> dict:
    """
    代码级核验：解析 LLM JSON，核验引用白名单，检查禁忌护栏。
    evidence_white_list: 本地检索返回的 chunk_id 集合（允许引用的 id）。
    db_chunk_ids: 数据库中真实存在的 chunk_id 集合（防编造条文号）。
    返回：{"ok": bool, "data": dict|None, "reasons": [str]}
    """
    reasons = []
    data = _extract_json(llm_text)
    if data is None:
        reasons.append("LLM 输出非法 JSON，未通过结构化解析")
        return {"ok": False, "data": None, "reasons": reasons}

    # 1) 引用白名单核验
    citations = data.get("citations", [])
    rules = PROMPTS.get("citation_rules", {})
    max_citations = rules.get("max_citations", 5)
    valid_citations = []
    for c in citations[:max_citations]:
        quote = c.get("quote", "")
        cid = c.get("chunk_id", "")
        clause = c.get("clause_id", "")
        # chunk_id 必须 ∈ 本地证据白名单
        if cid and cid not in evidence_white_list:
            reasons.append(f"引用 chunk_id {cid} 不在本地检索证据中，已剔除")
            continue
        # clause_id 若提供，必须 ∈ 数据库真实存在
        if clause and clause not in db_chunk_ids:
            reasons.append(f"引用 clause_id {clause} 在数据库中不存在（可能为编造条文号），已剔除")
            continue
        valid_citations.append({"chunk_id": cid, "clause_id": clause, "quote": quote})
    data["citations"] = valid_citations

    # 2) 禁忌护栏：不输出剂量（由前端/客户端再检查文本，这里只标记）
    # 3) 毒性药材标记
    all_text = json.dumps(data, ensure_ascii=False)
    toxic_hit = [t for t in TOXIC if t in all_text]
    if toxic_hit:
        data["_toxic_materials"] = toxic_hit

    data["_verified"] = True
    return {"ok": True, "data": data, "reasons": reasons}


def needs_more_rounds(data: dict, max_rounds: int, current_round: int) -> bool:
    """判断是否需要继续追问。"""
    if current_round >= max_rounds:
        return False
    if data.get("confidence", 0) >= 0.8 and not data.get("needed_slots"):
        return False
    return True


def build_disclaimer() -> str:
    return DISCLAIMER


if __name__ == "__main__":
    # 自测：不调用真实 LLM，只验证 verify_output 的引用核验
    sample_llm = '''{
      "six_jing": "太阳",
      "eight_gang": {"biao_li": "表", "han_re": "寒", "xu_shi": "实", "yin_yang": "阳"},
      "bingji": "风寒束表，卫阳不固",
      "candidate_formulas": ["麻黄汤"],
      "confidence": 0.9,
      "needed_slots": [],
      "citations": [
        {"chunk_id": "chunk-0", "clause_id": "伤寒论-035", "quote": "头痛，发热，身疼，...无汗而喘者，「麻黄汤」主之。"},
        {"chunk_id": "chunk-99999", "clause_id": "伤寒论-9999", "quote": "编造的条文"}
      ]
    }'''
    white_list = {"chunk-0"}
    db_ids = {"伤寒论-035"}  # chunk-99999 不在白名单，伤寒论-9999 不在数据库
    res = verify_output(sample_llm, white_list, db_ids)
    print("ok:", res["ok"])
    print("citations:", res["data"]["citations"])
    print("reasons:", res["reasons"])
    print("toxic:", res["data"].get("_toxic_materials"))