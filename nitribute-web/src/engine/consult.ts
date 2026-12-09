// Consult 状态机：多轮抽槽 -> 必填校验 -> 检索/自证 -> 结论卡（与 tools/consult.py 对齐）
import type { Citation, ConsultState, SearchHit, SlotValue, VerifyOutput } from './types';
import { describeSlot, extractAllSlots, buildQuery, missingRequired } from './slots';
import { findToxicMaterials, getToxicNotice } from './guardrails';
import { getDisclaimer, getSlots } from './contracts';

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
  const toxicHitText = `${hits.map((hit) => `${hit.heading}\n${hit.text}`).join('\n')}`;
  const toxicMaterials = findToxicMaterials(toxicHitText);
  if (toxicMaterials.length > 0) {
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
  if (data.reasoning_chain) lines.push(`【自证推理】${data.reasoning_chain}`);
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
