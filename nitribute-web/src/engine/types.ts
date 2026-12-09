// 核心类型定义 - 与 spec/*.json 契约严格对应
import type { BindingSpec } from '@sqlite.org/sqlite-wasm';

/** 槽位抽取结果 */
export interface SlotValue {
  value_id: string;
  label: string;
  hit_terms: string[];
}

/** 槽位枚举值（slots v3） */
export interface SlotEnumValue {
  id: string;
  label: string;
  match_terms: string[];
  query_terms: string[];
}

/** 槽位定义（对应 spec/slots.json v3） */
export interface SlotDef {
  key: string;
  name: string;
  required: boolean;
  match: boolean;
  ask: string;
  values?: SlotEnumValue[];
  neg_phrases?: string[];
  pos_phrases?: string[];
  oral_triggers?: string[];
}

/** 否定规则（对应 spec/negation.json） */
export interface NegationRules {
  neg_prefix: string[];
  retrieve_neg: string[];
}

/** 同义词（对应 spec/synonyms.json） */
export interface SynonymsMap {
  [oral: string]: string[];
}

/** 禁忌护栏（对应 spec/contraindications.json） */
export interface Contraindications {
  toxic_materials: string[];
  toxic_notice: string;
  disclaimer: string;
  hard_rules: HardRule[];
}

export interface HardRule {
  id: string;
  description: string;
}

/** AI 自证 Prompt（对应 spec/prompts.json） */
export interface PromptConfig {
  system_prompt: string;
  guide_template?: string;
  user_template: string;
  output_schema: object;
  citation_rules: CitationRules;
  contraindication_check: ContraindicationCheck;
}

export interface CitationRules {
  must_exist_in_local_evidence: boolean;
  must_exist_in_database: boolean;
  forbid_fabricated_clause_no: boolean;
  max_citations: number;
}

export interface ContraindicationCheck {
  toxic_materials: string[];
  forbid_dosage_output: boolean;
  mandatory_disclaimer: boolean;
}

/** 意图分流（对应 spec/intent.json） */
export interface IntentRules {
  rules: IntentRule[];
  default_intent: string;
}

export interface IntentRule {
  pattern: string;
  intent: string;
  group: number;
}

/** 单位体系（对应 spec/units.json） */
export interface UnitsConfig {
  systems: UnitSystem[];
}

export interface UnitSystem {
  id: string;
  name: string;
  desc: string;
  conversion?: Record<string, string>;
  applies_to?: string[];
  note: string;
  units?: string[];
  items?: UnitItem[];
}

export interface UnitItem {
  name: string;
  warning: string;
}

/** 完整契约清单 */
export interface Manifest {
  version: string;
  files: Record<string, { sha256: string; bytes: number }>;
}

/** 数据库执行器抽象：浏览器 Worker 与 Node vitest 共用同一检索/问诊测试口径 */
export type DbExecutor = (sql: string, params?: BindingSpec) => Promise<Record<string, unknown>[]>;

/** 检索命中结果（统一 Hit 格式） */
export interface SearchHit {
  chunk_id: string;
  source: string;
  heading: string;
  text: string;
  loc: string;
  score: number;
  type: 'herb' | 'formula' | 'acupoint' | 'prescription' | 'tiaowen' | 'case' | 'chunk';
  entity_refs: string;
  detail?: Record<string, any>;
  /** retrieve.py / oral_match.py 评分字段 */
  hit_terms?: string[];
  bm25?: number;
  final_score?: number;
  enhance_score?: number;
  is_oral_hit?: boolean;
  treatment?: string;
  matched_segs?: string[];
}

/** 口语画像提示（formula_oral_hints.json） */
export interface OralHintProfile {
  oral?: string;
  indicators?: string;
  treatment?: string;
  sourceText?: string;
}

export type OralHints = Record<string, OralHintProfile>;

/** 问诊状态 */
export interface ConsultState {
  chief: string;
  slots: Record<string, SlotValue>;
  retrieved: SearchHit[];
  round: number;
  verifyRound: number;
  /** 用户对话轮次：每经过一轮用户输入 +1，禁止永远显示 0/1。 */
  turns: number;
  /** 已追问过的槽位 key（绝不重复提问已问过或已采集的槽位）。 */
  askedSlots?: string[];
  done: boolean;
  verifyMode: 'off' | 'ai';
  six_jing?: string;
  eight_gang?: EightGang;
  bingji?: string;
  candidate_formulas?: string[];
  reasoning_chain?: string;
  confidence?: number;
  needed_slots?: string[];
  citations?: Citation[];
  toxic_materials?: string[];
  verifyError?: string;
}

export interface EightGang {
  biao_li: '表' | '里' | '未定';
  han_re: '寒' | '热' | '未定';
  xu_shi: '虚' | '实' | '未定';
  yin_yang: '阴' | '阳' | '未定';
}

/** 同症异方对比条目（spec/prompts.json output_schema.differential）。 */
export interface DifferentialEntry {
  formula: string;
  diff_point: string;
  switch_condition: string;
}

/** AI 自证输出 */
export interface VerifyOutput {
  six_jing: '太阳' | '阳明' | '少阳' | '太阴' | '少阴' | '厥阴' | '未定';
  eight_gang: EightGang;
  bingji: string;
  candidate_formulas: string[];
  reasoning_chain: string;
  /** 同症异方鉴别：结构化对比条目（最多 3 条），每条含对比方名与核心区别/转方条件。 */
  differential?: DifferentialEntry[];
  /** 自我审视与禁忌边界：3 条短要点（每条 ≤ 35 字）。 */
  self_check?: string[];
  confidence: number;
  needed_slots: string[];
  citations: Citation[];
  _verified?: boolean;
  _toxic_materials?: string[];
}

export interface Citation {
  chunk_id: string;
  clause_id?: string;
  quote: string;
}

/** LLM 配置（代理开关在 Settings 中维护） */
export interface LLMConfig {
  base_url: string;
  api_key: string;
  model: string;
  proxy_url?: string;
  worker_proxy_enabled?: boolean;
}

/** 实体缓存 */
export interface EntityCache {
  herb: string[];
  formula: string[];
  acupoint: string[];
}

/** 搜索计划 */
export interface SearchPlan {
  intent: 'herb' | 'formula' | 'acupoint' | 'prescription' | 'tiaowen' | 'case' | 'semantic' | 'mixed';
  target: string;
  top: number;
  meridian?: string;
  source?: string;
  /** 用户原始输入：结构化命中按 name 与 rawQuery 的关系分级赋分（精确 20 > 前缀 14 > 包含 11 > 被包含 9 > 别名/FTS 7）。 */
  rawQuery?: string;
}
