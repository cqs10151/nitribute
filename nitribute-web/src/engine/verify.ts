// AI 自证：prompt 组装、JSON 抽取、schema/白名单/禁忌核验（与 spec/prompts.json 对齐）
import type { BindableValue } from '@sqlite.org/sqlite-wasm';
import type { Citation, DbExecutor, DifferentialEntry, SearchHit, SlotValue, VerifyOutput } from './types';
import { getPrompts, getSlots } from './contracts';
import { detectDosageOutput, findToxicMaterials, getToxicNotice } from './guardrails';
import { execQuery } from '../services/db';

const EIGHT_GANG_KEYS = ['biao_li', 'han_re', 'xu_shi', 'yin_yang'] as const;
const SIX_JING_VALUES = ['太阳', '阳明', '少阳', '太阴', '少阴', '厥阴', '未定'];
const EIGHT_GANG_VALUES = ['表', '里', '未定', '寒', '热', '虚', '实', '阴', '阳'];

export function formatEvidence(evidence: SearchHit[]): string {
  if (evidence.length === 0) return '（本地检索无命中；不得编造引用）';
  return evidence.map((hit, index) => {
    const text = String(hit.text || '').replace(/\s+/g, ' ').slice(0, 240);
    return `[${index + 1}] source=${hit.source} | heading=${hit.heading} | chunk_id=${hit.chunk_id} | loc=${hit.loc}\n${text}`;
  }).join('\n\n');
}

export function formatSlots(slots: Record<string, SlotValue | undefined>): string {
  const lines = getSlots().map((slot) => {
    const entry = slots[slot.key];
    return `${slot.key}=${entry ? `${entry.label}（${entry.value_id}）` : '未问'}`;
  });
  return lines.join('\n');
}

export function buildUserPrompt(
  symptoms: string,
  evidence: SearchHit[],
  slots: Record<string, SlotValue | undefined>,
  round: number,
  maxRounds: number,
): string {
  const prompts = getPrompts();
  const schema = JSON.stringify(prompts.output_schema, null, 2);
  const prompt = prompts.user_template
    .replaceAll('{symptoms}', symptoms)
    .replaceAll('{evidence}', formatEvidence(evidence))
    .replaceAll('{slots}', formatSlots(slots))
    .replaceAll('{round}', String(round))
    .replaceAll('{max_rounds}', String(maxRounds))
    .replaceAll('{schema}', schema)
    .replaceAll('{retrieval_terms}', '');
  return prompt;
}

export function buildSystemPrompt(): string {
  return getPrompts().system_prompt;
}

export function extractJsonFromText(text: string): unknown {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  const candidates = [
    trimmed,
    trimmed.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim(),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // fall through
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

interface SchemaNode {
  type?: string;
  enum?: unknown[];
  properties?: Record<string, SchemaNode>;
  required?: string[];
  items?: SchemaNode;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  maxItems?: number;
}

function validateNode(value: unknown, schema: SchemaNode, path: string, reasons: string[]): void {
  if (schema.enum && !schema.enum.includes(value)) {
    reasons.push(`${path} 不在 schema enum 内: ${schema.enum.join('/')}`);
    return;
  }
  if (schema.type === 'string' && typeof value !== 'string') {
    reasons.push(`${path} 必须是 string`);
    return;
  }
  if (schema.type === 'string' && typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) {
    reasons.push(`${path} 超过 maxLength=${schema.maxLength}`);
    return;
  }
  if (schema.type === 'number') {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      reasons.push(`${path} 必须是 number`);
      return;
    }
    if (schema.minimum !== undefined && value < schema.minimum) reasons.push(`${path} 小于 minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) reasons.push(`${path} 大于 maximum`);
    return;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      reasons.push(`${path} 必须是 array`);
      return;
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      reasons.push(`${path} 超过 maxItems=${schema.maxItems}`);
    }
    value.forEach((item, index) => validateNode(item, schema.items ?? {}, `${path}[${index}]`, reasons));
    return;
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      reasons.push(`${path} 必须是 object`);
      return;
    }
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in obj)) reasons.push(`${path} 缺少必填字段 ${key}`);
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in obj) validateNode(obj[key], child, `${path}.${key}`, reasons);
    }
  }
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : [];
}

export interface ValidateResult {
  ok: boolean;
  data: VerifyOutput | null;
  reasons: string[];
  warnings: string[];
}

/** 宽容降级：AI 偶发返回字符串形态时，按行拆分为结构化条目，不阻断结论。 */
function coerceDifferential(value: unknown): DifferentialEntry[] {
  if (Array.isArray(value)) return value as DifferentialEntry[];
  if (typeof value !== 'string') return [];
  return value
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ formula: '', diff_point: line, switch_condition: '' }));
}

function coerceSelfCheck(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  if (typeof value !== 'string') return [];
  return value
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * 校验 LLM 的 VerifyOutput：schema 枚举、引用白名单/数据库存在性、剂量/毒性。
 * 无效引用会被剔除而不是渲染；剂量数字与必填 schema 错误会阻断最终结论。
 */
export function validateVerifyOutput(
  raw: unknown,
  evidenceWhitelist: Set<string>,
  dbClauseIds: Set<string>,
  options: { round?: number; maxRounds?: number; evidenceHits?: SearchHit[] } = {},
): ValidateResult {
  const prompts = getPrompts();
  const reasons: string[] = [];
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { ok: false, data: null, reasons: ['AI 输出不是 JSON 对象'], warnings };
  }

  const obj = raw as Record<string, unknown>;
  // differential/self_check 宽容降级：字符串按行拆分，保证 schema 演进不阻断结论。
  // （先归一再校验，避免字符串形态被误判为 schema 非法而阻断整份结论。）
  if ('differential' in obj && typeof obj.differential !== 'undefined' && !Array.isArray(obj.differential)) {
    if (typeof obj.differential === 'string' && obj.differential.trim()) {
      warnings.push('differential 为字符串，已按行拆分为结构化对比条目');
    }
  }
  if ('self_check' in obj && typeof obj.self_check !== 'undefined' && !Array.isArray(obj.self_check)) {
    if (typeof obj.self_check === 'string' && obj.self_check.trim()) {
      warnings.push('self_check 为字符串，已按行拆分为短要点');
    }
  }
  const objForSchema = { ...obj, differential: Array.isArray(obj.differential) ? obj.differential : coerceDifferential(obj.differential), self_check: Array.isArray(obj.self_check) ? obj.self_check : coerceSelfCheck(obj.self_check) };
  validateNode(objForSchema, prompts.output_schema as SchemaNode, 'verify_output', reasons);
  const citations = Array.isArray(obj.citations) ? obj.citations : [];
  const validCitations: Citation[] = [];
  const evidenceHits = options.evidenceHits ?? [];
  for (const item of citations) {
    if (!item || typeof item !== 'object') {
      warnings.push('引用条目不是对象，已剔除');
      continue;
    }
    const citation = item as Partial<Citation> & { index?: number; no?: number; loc?: string };
    const rawId = citation.chunk_id ?? citation.index ?? citation.no;
    let chunkId = String(rawId ?? '').trim();
    // 引用关联修复：AI 可直接填证据编号（1 起，与 prompt 中 [n] 编号一致），
    // 也可填 chunk_id/loc；编号自动映射回本地证据并核验。
    if (chunkId && /^\d+$/.test(chunkId)) {
      const hit = evidenceHits[Number(chunkId) - 1];
      if (hit?.chunk_id) {
        chunkId = hit.chunk_id;
      } else {
        warnings.push(`引用编号 "${chunkId}" 超出本地证据范围，已剔除`);
        continue;
      }
    } else if (!chunkId && citation.loc && evidenceWhitelist.has(citation.loc)) {
      chunkId = citation.loc;
    }
    const clauseId = String(citation.clause_id ?? '').trim();
    if (!chunkId || !evidenceWhitelist.has(chunkId)) {
      warnings.push(`引用 chunk_id "${chunkId}" 不在本地证据白名单，已剔除`);
      continue;
    }
    if (clauseId && !dbClauseIds.has(clauseId)) {
      warnings.push(`引用 clause_id "${clauseId}" 在数据库中不存在，已剔除`);
      continue;
    }
    validCitations.push({
      chunk_id: chunkId,
      clause_id: clauseId || undefined,
      quote: String(citation.quote ?? ''),
    });
  }

  const maxCitations = prompts.citation_rules.max_citations;
  if (validCitations.length > maxCitations) {
    validCitations.length = maxCitations;
    warnings.push(`引用数超过 ${maxCitations}，已截断`);
  }

  // 宽容策略：缺失字段给安全默认值（未定/空/0），不因缺个次要字段全盘拒收；
  // 仅「存在但非法」（枚举越界、剂量违规）才阻断。
  const candidateFormulas = asStringArray(obj.candidate_formulas).slice(0, 8);
  const neededSlots = asStringArray(obj.needed_slots).filter((key) =>
    getSlots().some((slot) => slot.key === key),
  );
  const reasoning = typeof obj.reasoning_chain === 'string' ? obj.reasoning_chain : '';
  const bingji = typeof obj.bingji === 'string' ? obj.bingji : '';
  const differential = (Array.isArray(obj.differential) ? obj.differential : coerceDifferential(obj.differential)).map((entry) => ({
    formula: String(entry.formula ?? ''),
    diff_point: String(entry.diff_point ?? ''),
    switch_condition: String(entry.switch_condition ?? ''),
  }));
  const selfCheck = Array.isArray(obj.self_check) ? obj.self_check.map((item) => String(item)) : coerceSelfCheck(obj.self_check);
  const prose = [
    bingji,
    reasoning,
    candidateFormulas.join('\n'),
    ...differential.map((entry) => `${entry.formula} ${entry.diff_point} ${entry.switch_condition}`),
    ...selfCheck,
  ].join('\n');
  if (detectDosageOutput(prose)) {
    reasons.push('AI 结论/推理中出现剂量数字，违反 no_dosage_output');
  }
  const toxic = findToxicMaterials(prose);
  if (toxic.length > 0) warnings.push(getToxicNotice());
  const sixJing = obj.six_jing;
  const eightGang = (obj.eight_gang ?? {}) as Record<string, unknown>;
  const data: VerifyOutput = {
    six_jing: SIX_JING_VALUES.includes(sixJing as string) ? sixJing as VerifyOutput['six_jing'] : '未定',
    eight_gang: {
      biao_li: EIGHT_GANG_VALUES.includes(eightGang.biao_li as string) ? eightGang.biao_li as VerifyOutput['eight_gang']['biao_li'] : '未定',
      han_re: EIGHT_GANG_VALUES.includes(eightGang.han_re as string) ? eightGang.han_re as VerifyOutput['eight_gang']['han_re'] : '未定',
      xu_shi: EIGHT_GANG_VALUES.includes(eightGang.xu_shi as string) ? eightGang.xu_shi as VerifyOutput['eight_gang']['xu_shi'] : '未定',
      yin_yang: EIGHT_GANG_VALUES.includes(eightGang.yin_yang as string) ? eightGang.yin_yang as VerifyOutput['eight_gang']['yin_yang'] : '未定',
    },
    bingji,
    candidate_formulas: candidateFormulas,
    reasoning_chain: typeof obj.reasoning_chain === 'string' ? obj.reasoning_chain : '',
    differential,
    self_check: selfCheck,
    confidence: typeof obj.confidence === 'number' && obj.confidence >= 0 && obj.confidence <= 1 ? obj.confidence : 0,
    needed_slots: neededSlots,
    citations: validCitations,
    _verified: true,
    _toxic_materials: toxic,
  };

  if (data.confidence < 0 || data.confidence > 1) reasons.push('confidence 必须在 [0,1]');
  return { ok: reasons.length === 0, data, reasons, warnings };
}

export function needsMoreRounds(data: VerifyOutput, round: number, maxRounds: number): boolean {
  if (round >= maxRounds) return false;
  return !(data.confidence >= 0.8 && data.needed_slots.length === 0);
}

/** 收集数据库真实 clause_id：chunk loc、结构化实体 id/name、条文 source_path、医案号。 */
export async function collectDbClauseIds(exec: DbExecutor = execQuery): Promise<Set<string>> {
  const ids = new Set<string>();
  const addRows = async (sql: string, params: BindableValue[] = []) => {
    for (const row of await exec(sql, params)) {
      for (const value of Object.values(row)) {
        if (typeof value === 'string' && value) ids.add(value);
        if (typeof value === 'number') ids.add(String(value));
      }
    }
  };
  await addRows('SELECT loc FROM chunk_base');
  await addRows('SELECT source_path FROM tiaowen');
  await addRows('SELECT id FROM formula');
  await addRows('SELECT name FROM herb');
  await addRows('SELECT name FROM acupoint');
  await addRows('SELECT name, category FROM prescription');
  await addRows('SELECT no, source_path FROM case_');
  return ids;
}

export function getEvidenceWhitelist(hits: SearchHit[]): Set<string> {
  return new Set(hits.flatMap((hit) => [hit.chunk_id, hit.loc].filter(Boolean)));
}
