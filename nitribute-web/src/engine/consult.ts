// Consult 状态机：多轮抽槽 -> 必填校验 -> 检索/自证 -> 结论卡（与 tools/consult.py 对齐）
import type { Citation, ConsultState, SearchHit, SlotValue, VerifyOutput } from './types';
import { describeSlot, extractAllSlots, buildQuery, missingRequired } from './slots';
import { findToxicMaterials, getToxicNotice } from './guardrails';
import { getDisclaimer, getSlots, getPrompts } from './contracts';

export function createConsultState(verifyMode: ConsultState['verifyMode'] = 'off'): ConsultState {
  return {
    chief: '',
    slots: {},
    retrieved: [],
    round: 0,
    verifyRound: 0,
    turns: 0,
    done: false,
    verifyMode,
  };
}

/** AI 引导阶段解析：{ action: 'ask', questions } 或 { action: 'diagnose', retrieval_terms }。 */
export interface AiGuideStep {
  action: 'ask' | 'diagnose';
  questions?: string[];
  retrieval_terms?: string[];
}

export function parseAiGuideStep(text: string): AiGuideStep | null {
  const candidates = [
    text,
    text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim(),
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Partial<AiGuideStep>;
      if (parsed && (parsed.action === 'ask' || parsed.action === 'diagnose')) {
        return { action: parsed.action, questions: parsed.questions, retrieval_terms: parsed.retrieval_terms };
      }
    } catch {
      // fall through
    }
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Partial<AiGuideStep>;
      if (parsed && (parsed.action === 'ask' || parsed.action === 'diagnose')) {
        return { action: parsed.action, questions: parsed.questions, retrieval_terms: parsed.retrieval_terms };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/** AI 引导追问 prompt：只问当前最缺的 2–3 个鉴别信息（System Prompt 已含十问歌与六经思维）。 */
export function buildAiGuideUserPrompt(symptoms: string, slots: Record<string, SlotValue | undefined>): string {
  return [
    `用户描述：${symptoms || '（未提供）'}`,
    '',
    '已识别槽位：',
    formatSlots(slots),
    '',
    '请以 JSON 输出（不要输出其他文字）：',
    '{"action":"ask","questions":["问题1","问题2"]}',
    '',
    '规则：',
    '1. 依据倪师《十问歌》思维，只追问当前最缺的 2–3 个鉴别信息（如汗出情况、口渴喜冷、大便质地、寒热并见与否），已提供的信息绝不重复提问；',
    '2. 若用户描述已足够辨证，直接输出 {"action":"diagnose","retrieval_terms":["恶寒 无汗","麻黄汤"]}（2–4 个精准中医检索词）；',
    '3. questions 用温和口语（如“出汗多吗？”），禁止机械背诵式追问。',
  ].join('\n');
}

/** AI 最终辨证 prompt：本地真实证据 + 要求同症异方鉴别与自我审视。 */
export function buildAiFinalUserPrompt(
  symptoms: string,
  evidence: SearchHit[],
  retrievalTerms: string[],
): string {
  const prompts = getPrompts();
  const schema = JSON.stringify(prompts.output_schema, null, 2);
  return prompts.user_template
    .replaceAll('{symptoms}', symptoms)
    .replaceAll('{evidence}', formatEvidence(evidence))
    .replaceAll('{slots}', '（AI 引导采集）')
    .replaceAll('{round}', '1')
    .replaceAll('{max_rounds}', '1')
    .replaceAll('{schema}', schema)
    .replaceAll('{retrieval_terms}', retrievalTerms.join('、'));
}

function formatEvidence(evidence: SearchHit[]): string {
  if (evidence.length === 0) return '（本地检索无命中；不得编造引用）';
  return evidence.map((hit, index) => {
    const text = String(hit.text || '').replace(/\s+/g, ' ').slice(0, 240);
    return `[${index + 1}] source=${hit.source} | heading=${hit.heading} | chunk_id=${hit.chunk_id} | loc=${hit.loc}\n${text}`;
  }).join('\n\n');
}

function formatSlots(slots: Record<string, SlotValue | undefined>): string {
  const lines = getSlots().map((slot) => {
    const entry = slots[slot.key];
    return `${slot.key}=${entry ? `${entry.label}（${entry.value_id}）` : '未问'}`;
  });
  return lines.join('\n');
}

/** 用户输入先进槽位抽取；已采集槽位 first-win，不被后文覆盖。
 * chief 同步写入 slots（value_id='chief'），消除 missingRequired 死循环；
 * 每一轮用户对话推进 turns 交互轮次，禁止永远显示 0/1。 */
export function applyUserTurn(previous: ConsultState, userText: string): ConsultState {
  const text = userText.trim();
  const next: ConsultState = {
    ...previous,
    chief: previous.chief || text.slice(0, 60),
    slots: { ...previous.slots },
    retrieved: previous.retrieved,
    turns: previous.turns + 1,
  };
  if (text && !Object.prototype.hasOwnProperty.call(next.slots, 'chief')) {
    next.slots.chief = { value_id: 'chief', label: text.slice(0, 60), hit_terms: [] };
  }
  const updates = extractAllSlots(text, next.slots);
  for (const [key, value] of Object.entries(updates)) {
    if (!Object.prototype.hasOwnProperty.call(next.slots, key)) next.slots[key] = value;
  }
  return next;
}

export function requiredSlots(state: ConsultState) {
  return missingRequired(state.slots);
}

export function buildRetrieveQuery(state: ConsultState): string {
  return buildQuery(state.slots);
}

export function neededSlotAsks(keys: string[]): string[] {
  const slotMap = new Map(getSlots().map((slot) => [slot.key, slot]));
  return keys
    .filter((key) => slotMap.has(key))
    .slice(0, 3)
    .map((key) => slotMap.get(key)?.ask || '');
}

function appendDisclaimer(text: string): string {
  const disclaimer = getDisclaimer();
  if (text.includes('免责声明')) return text;
  return `${text.replace(/\s+$/, '')}\n\n${disclaimer}`;
}

export function formatAskReply(text: string): string {
  return appendDisclaimer(text);
}

export function slotSummary(state: ConsultState): string {
  return getSlots()
    .filter((slot) => slot.match)
    .map((slot) => `${slot.name}=${describeSlot(state.slots, slot.key)}`)
    .join(' ');
}

export function formatOfflineReply(state: ConsultState, hits: SearchHit[], query: string): string {
  const lines: string[] = [];
  lines.push(`【主诉】${state.chief}`);
  lines.push(`【辨证线索】${slotSummary(state)}（检索词：${query}）`);
  lines.push('【候选条文 / 方证】');
  hits.slice(0, 5).forEach((hit, index) => {
    const score = Number(hit.final_score ?? hit.score ?? 0);
    lines.push(`${index + 1}. [${score.toFixed(1)}] ${hit.source} · ${hit.heading}`);
    lines.push(`   ${String(hit.text || '').slice(0, 120)}...`);
    lines.push(`   溯源: ${hit.loc}`);
    if (hit.treatment) lines.push(`   治法(参考): ${hit.treatment}`);
  });
  // 精准触发：用户主诉主动提及附子/乌头等药材（而非仅召回列表偶然出现）即提示。
  const toxicFromUser = findToxicMaterials(state.chief);
  const toxicFromHits = findToxicMaterials(hits.map((hit) => `${hit.heading}\n${hit.text}`).join('\n'));
  if (toxicFromUser.length > 0 || toxicFromHits.length > 0) {
    lines.push('', getToxicNotice());
  }
  lines.push('', '以上为原文检索结果，具体辨证与用药须由执业医师面诊决定。有汗用桂枝、无汗用麻黄，是太阳病分证的关键，切勿自行对号入座。');
  return appendDisclaimer(lines.join('\n'));
}

export function buildVerifyProse(data: VerifyOutput): string {
  return [
    `六经=${data.six_jing}`,
    `八纲=${JSON.stringify(data.eight_gang)}`,
    `病机=${data.bingji}`,
    `候选方证=${data.candidate_formulas.join('、')}`,
    `推理链=${data.reasoning_chain}`,
  ].join('\n');
}

export function formatVerifiedReply(data: VerifyOutput, citations: Citation[]): string {
  const lines: string[] = [];
  lines.push('【六经定位】' + (data.six_jing || '未定'));
  lines.push(`【八纲定位】表里=${data.eight_gang.biao_li} 寒热=${data.eight_gang.han_re} 虚实=${data.eight_gang.xu_shi} 阴阳=${data.eight_gang.yin_yang}`);
  lines.push(`【病机】${data.bingji || '未定'}`);
  if (data.candidate_formulas.length > 0) {
    lines.push(`【候选方证】${data.candidate_formulas.join('、')}`);
  }
  if (data.differential) {
    lines.push(`【同症异方鉴别】${data.differential}`);
  }
  if (data.reasoning_chain) lines.push(`【辨证思路】${data.reasoning_chain}`);
  if (data.self_check) {
    lines.push(`【自我审视与禁忌边界】${data.self_check}`);
  }
  lines.push(`【置信度】${Math.round((data.confidence ?? 0) * 100)}%`);
  if (citations.length > 0) {
    lines.push('【可核验引用】');
    citations.forEach((citation, index) => {
      lines.push(`${index + 1}. chunk_id=${citation.chunk_id}${citation.clause_id ? ` clause_id=${citation.clause_id}` : ''}${citation.quote ? ` 原文：“${citation.quote}”` : ''}`);
    });
  } else {
    lines.push('【可核验引用】本地证据不足，未渲染任何引用链接。');
  }
  return appendDisclaimer(lines.join('\n'));
}

export function nextVerifyRound(state: ConsultState): ConsultState {
  return { ...state, verifyRound: state.verifyRound + 1 };
}

export function withRetrieved(state: ConsultState, hits: SearchHit[]): ConsultState {
  return { ...state, retrieved: hits };
}

export function withSlotState(previous: ConsultState, slots: Record<string, SlotValue>): ConsultState {
  return { ...previous, slots: { ...previous.slots, ...slots } };
}
