// 槽位引擎 v3：多值枚举 + 否定掩码（与 tools/slots.py 严格同构）
import type { SlotDef, SlotValue, SlotEnumValue } from './types';
import { getSlots, getNegationRules } from './contracts';

/** 局部否定检查：匹配词前 win 字内是否以否定词结尾（否定作用域兜底）。 */
export function hasNegPrefix(text: string, idx: number, win = 4): boolean {
  const head = text.slice(Math.max(0, idx - win), idx);
  const negPrefix = getNegationRules().neg_prefix;
  return negPrefix.some((n) => head.endsWith(n));
}

/** 把本槽位否定短语按长度优先掩码为等长空格，防止肯定子词误命中。 */
function maskNegPhrases(text: string, slot: SlotDef): string {
  let out = text;
  const phrases = [...(slot.neg_phrases ?? [])].sort((a, b) => b.length - a.length);
  for (const term of phrases) {
    if (!term) continue;
    out = out.replaceAll(term, ' '.repeat(term.length));
  }
  return out;
}

/** 命中枚举里的阴性值（如 无汗/不渴/小便正常）时应直接返回该阴性值。 */
function isExplicitNegativeValue(slot: SlotDef, term: string): boolean {
  return (slot.neg_phrases ?? []).includes(term);
}

interface SlotCandidate {
  term: string;
  len: number;
  type: 'value' | 'phrase';
  val?: SlotEnumValue;
}

/** 单槽位匹配 v3：阴性枚举优先 → 否定短语掩码 → 最长肯定候选。 */
export function matchSlot(text: string, slot: SlotDef): SlotValue | null {
  const t = (text || '').trim();
  if (!t) return null;

  // 1) 阴性枚举值优先：它们本身就是答案，不能被掩码剔除。
  const negativeValues: Array<{ term: string; len: number; val: SlotEnumValue }> = [];
  for (const val of slot.values ?? []) {
    for (const term of val.match_terms ?? []) {
      if (term && t.includes(term) && isExplicitNegativeValue(slot, term)) {
        negativeValues.push({ term, len: term.length, val });
      }
    }
  }
  if (negativeValues.length > 0) {
    negativeValues.sort((a, b) => b.len - a.len);
    const top = negativeValues[0];
    return { value_id: top.val.id, label: top.val.label, hit_terms: [top.term] };
  }

  // 2) 先掩码本槽位否定短语，再在剩余文本中收集肯定候选。
  const masked = maskNegPhrases(t, slot);
  const candidates: SlotCandidate[] = [];
  for (const val of slot.values ?? []) {
    for (const term of val.match_terms ?? []) {
      if (term && masked.includes(term)) {
        candidates.push({ term, len: term.length, type: 'value', val });
      }
    }
  }
  for (const kw of [...(slot.pos_phrases ?? []), ...(slot.oral_triggers ?? [])]) {
    if (kw && masked.includes(kw)) {
      candidates.push({ term: kw, len: kw.length, type: 'phrase' });
    }
  }
  if (candidates.length === 0) return null;

  // 3) 按匹配词长度降序，跳过仍处于局部否定作用域内的候选。
  candidates.sort((a, b) => b.len - a.len);
  for (const candidate of candidates) {
    const idx = masked.indexOf(candidate.term);
    if (hasNegPrefix(masked, idx)) continue;
    if (candidate.type === 'value' && candidate.val) {
      return { value_id: candidate.val.id, label: candidate.val.label, hit_terms: [candidate.term] };
    }
    const fallback = slot.values?.[0];
    return {
      value_id: fallback?.id ?? slot.key,
      label: fallback?.label ?? candidate.term,
      hit_terms: [candidate.term],
    };
  }
  return null;
}

/** 全句遍历所有可匹配槽位；返回合并态（state + 新 updates），已采集槽位 first-win 不覆盖。
 * 与 tools/consult.py 的 updates + state 合并语义一致，Web 状态机直接以返回值为新状态。 */
export function extractAllSlots(text: string, state: Record<string, SlotValue> = {}): Record<string, SlotValue> {
  const merged: Record<string, SlotValue> = { ...state };
  for (const slot of getSlots()) {
    if (!slot.match || Object.prototype.hasOwnProperty.call(merged, slot.key)) continue;
    const res = matchSlot(text, slot);
    if (res) merged[slot.key] = res;
  }
  return merged;
}

/** 组装检索词：收集已采集槽位的 hit_terms（去重、保序）。 */
export function buildQuery(state: Record<string, SlotValue | undefined>): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const slot of getSlots()) {
    if (!slot.match) continue;
    const entry = state[slot.key];
    if (!entry) continue;
    for (const term of entry.hit_terms ?? []) {
      if (term && !seen.has(term)) {
        parts.push(term);
        seen.add(term);
      }
    }
  }
  return parts.join(' ') || '不适';
}

export function getSlotDefs(): SlotDef[] {
  return getSlots();
}

export function getSlotDef(key: string): SlotDef | undefined {
  return getSlots().find((slot) => slot.key === key);
}

export function getRequiredSlotKeys(): string[] {
  return getSlots().filter((slot) => slot.required).map((slot) => slot.key);
}

/** 必填槽未采集列表（chief 也算必填槽，与 Python consult_turn 一致）。 */
export function missingRequired(state: Record<string, SlotValue | undefined>): SlotDef[] {
  return getSlots().filter((slot) => slot.required && !Object.prototype.hasOwnProperty.call(state, slot.key));
}

/** 给【辨证线索】显示：未采集=未问，已采集=显示 value label。 */
export function describeSlot(state: Record<string, SlotValue | undefined>, key: string): string {
  const entry = state[key];
  return entry ? entry.label : '未问';
}
