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

/** AI 引导阶段的单个追问问题（结构化选框）。 */
export interface GuideQuestion {
  id: string;
  label: string;
  multi?: boolean;
  options?: string[];
}

/** AI 引导阶段解析：{ action: 'ask', questions } 或 { action: 'diagnose', retrieval_terms }。 */
export interface AiGuideStep {
  action: 'ask' | 'diagnose';
  questions?: string[] | GuideQuestion[];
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

/** AI 引导追问 prompt（spec/prompts.json guide_template）：只问最缺的 2–3 个鉴别点。 */
export function buildAiGuideUserPrompt(symptoms: string, slots: Record<string, SlotValue | undefined>): string {
  const template = getPrompts().guide_template ?? '';
  return template
    .replaceAll('{symptoms}', symptoms || '（未提供）')
    .replaceAll('{slots}', formatSlots(slots));
}

/** System Prompt（与 verify.ts 共用同一份 spec 契约）。 */
export function buildSystemPrompt(): string {
  return getPrompts().system_prompt;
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
  // 离线检索方向总结：正则提取命中条文里的 XX汤/散/丸并统计频次
  const formulaCounts = new Map<string, number>();
  for (const hit of hits) {
    const probe = `${hit.heading}\n${hit.text}`;
    for (const m of probe.matchAll(/([\u4e00-\u9fa5]{2,6}(?:汤|散|丸))主之|宜([\u4e00-\u9fa5]{2,6}(?:汤|散|丸))/g)) {
      const name = (m[1] || m[2] || '').replace(/[「」『』"']/g, '');
      if (name) formulaCounts.set(name, (formulaCounts.get(name) ?? 0) + 1);
    }
    for (const m of probe.matchAll(/「([^「」]{2,8}(?:汤|散|丸))」/g)) {
      const name = m[1].replace(/[「」『』"']/g, '');
      if (name) formulaCounts.set(name, (formulaCounts.get(name) ?? 0) + 1);
    }
  }
  if (formulaCounts.size > 0) {
    const top = [...formulaCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([name, count]) => `${name}（${count}次）`);
    lines.push(`【离线检索方向总结】高频命中方证方向：${top.join('、')}`);
    lines.push('');
  }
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
    `鉴别=${(data.differential ?? []).map((entry) => `${entry.formula}:${entry.diff_point}/${entry.switch_condition}`).join('；')}`,
    `自查=${(data.self_check ?? []).join('；')}`,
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
  if ((data.differential ?? []).length > 0) {
    lines.push('【同症异方鉴别】');
    (data.differential ?? []).forEach((entry, index) => {
      lines.push(`${index + 1}. ${entry.formula || '对比方'}：${entry.diff_point}${entry.switch_condition ? `｜转方条件：${entry.switch_condition}` : ''}`);
    });
  }
  if (data.reasoning_chain) lines.push(`【辨证思路】${data.reasoning_chain}`);
  if ((data.self_check ?? []).length > 0) {
    lines.push('【自我审视与禁忌边界】');
    (data.self_check ?? []).forEach((item, index) => lines.push(`${index + 1}. ${item}`));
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
