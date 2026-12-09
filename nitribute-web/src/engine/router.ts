// 检索路由：意图识别 -> 多层召回 -> 统一 Hit（与 tools/router.py v2 严格同构）
import type { BindableValue } from '@sqlite.org/sqlite-wasm';
import type { DbExecutor, EntityCache, IntentRules, OralHints, SearchHit, SearchPlan } from './types';
import { getIntentRules } from './contracts';
import { execQuery } from '../services/db';
import { retrieve, normalizeForFts } from './retrieve';
import { FormulaMatcher, loadOralHints } from './oral_match';

export type IntentType =
  | 'herb' | 'formula' | 'acupoint' | 'prescription'
  | 'tiaowen' | 'case' | 'semantic' | 'mixed';

const STRUCTURED_PATTERNS: Array<{ regex: RegExp; intent: IntentType; group: number }> = [];
let intentRulesInitialized = false;

/** 初始化意图规则（从 contracts 加载；重复调用幂等）。 */
export function initIntentRules(rules: IntentRules): void {
  STRUCTURED_PATTERNS.length = 0;
  for (const r of rules.rules) {
    STRUCTURED_PATTERNS.push({
      regex: new RegExp(r.pattern),
      intent: r.intent as IntentType,
      group: r.group,
    });
  }
  intentRulesInitialized = true;
}

function patterns() {
  if (!intentRulesInitialized) initIntentRules(getIntentRules());
  return STRUCTURED_PATTERNS;
}

const MERIDIAN_KEYWORDS = [
  '足太阴', '足阳明', '足少阴', '足太阳', '足少阳', '足厥阴',
  '手太阴', '手阳明', '手少阴', '手太阳', '手少阳', '手厥阴',
  '任脉', '督脉', '冲脉', '经外奇穴',
  '肝经', '胆经', '脾经', '胃经', '心经', '小肠经', '肺经', '大肠经',
  '肾经', '膀胱经', '心包经', '三焦经',
];

function detectMeridian(q: string): string | undefined {
  for (const kw of MERIDIAN_KEYWORDS) if (q.includes(kw)) return kw;
  return undefined;
}

function str(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return value === null || value === undefined ? '' : String(value);
}

/** 意图识别 -> 执行计划列表（实体名双向包含 + 经络消歧）。 */
export function detectIntent(query: string, entityCache: EntityCache): SearchPlan[] {
  const q = query.trim();
  const plans: SearchPlan[] = [];

  for (const { regex, intent, group } of patterns()) {
    const m = q.match(regex);
    if (m) {
      let target = (m[group] ?? '').trim();
      let meridian: string | undefined;
      if (intent === 'acupoint') {
        meridian = detectMeridian(q);
        for (const kw of [...MERIDIAN_KEYWORDS].sort((a, b) => b.length - a.length)) {
          target = target.replace(kw, '');
        }
        target = target.trim();
      }
      if (target) {
        plans.push({ intent, target, top: 5, meridian, rawQuery: q });
        return plans;
      }
    }
  }

  const found: Record<string, string[]> = { herb: [], formula: [], acupoint: [] };
  for (const [entType, names] of Object.entries(entityCache)) {
    for (const name of names) {
      if (name.length < 2) continue;
      if (name === q) {
        found[entType].push(name); // 精确匹配：最高优先级，永不被截断
      } else if (name.includes(q)) {
        found[entType].push(name); // q 是 name 子串（如搜"桂枝汤"同时命中"柴胡桂枝汤"）
      } else if (q.includes(name)) {
        found[entType].push(name); // name 是 q 子串（长句提取实体）
      }
    }
  }
  // 排序：精确 > name.includes(q) 按名称短→长（本方优先于加味方）> q.includes(name) 按名称长→短；
  // 扩大切片上限到 5，确保本方永不丢失。
  for (const entType of Object.keys(found)) {
    found[entType] = [...new Set(found[entType])].sort((a, b) => {
      const aExact = a === q ? 0 : a.includes(q) ? 1 : 2;
      const bExact = b === q ? 0 : b.includes(q) ? 1 : 2;
      if (aExact !== bExact) return aExact - bExact;
      if (aExact === 1) return a.length - b.length;   // 短→长
      if (aExact === 2) return b.length - a.length;   // 长→短
      return 0;
    }).slice(0, 5);
  }

  if (Object.values(found).some((arr) => arr.length > 0)) {
    const meridian = detectMeridian(q);
    for (const [entType, names] of Object.entries(found)) {
      for (const name of names) plans.push({ intent: entType as IntentType, target: name, top: 3, meridian, rawQuery: q });
    }
    plans.push({ intent: 'semantic', target: q, top: 8, rawQuery: q });
    return plans;
  }

  plans.push({ intent: 'semantic', target: q, top: 8, rawQuery: q });
  return plans;
}

/** 实体名与用户原始输入的关系分级赋分：精确 20 > 前缀 14 > 包含 11 > 被包含 9 > 别名/FTS 7。 */
function entityScore(name: string, rawQuery: string): number {
  if (name === rawQuery) return 20;
  if (name.startsWith(rawQuery)) return 14;
  if (name.includes(rawQuery)) return 11;
  if (rawQuery.includes(name)) return 9;
  return 7;
}

/** FTS5 bigram 表达式：必须先 normalizeForFts 转二元组，否则 3 字以上实体永远查不到。 */
function ftsBigramExpr(t: string): string {
  return normalizeForFts(t).map((g) => `"${g.replace(/"/g, '')}"`).join(' OR ');
}

/** 多层召回结构化表：精确 > 前缀/别名 LIKE > Contentless FTS5 bigram。 */
export async function searchStructured(exec: DbExecutor, plan: SearchPlan): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];
  const t = plan.target.trim();
  if (!t) return hits;

  if (plan.intent === 'herb') {
    const keys = ['name', 'original', 'action', 'dosage_raw', 'clinical_notes',
      'nature_category', 'flavor', 'meridians', 'category',
      'historical_notes', 'herb_comparisons', 'nature', 'source_path'];
    const raw = plan.rawQuery ?? t;
    // 层1 精确 → 层2 双端 LIKE（%t% 覆盖“六味地黄丸”类包含关键词实体）→ 层3 FTS bigram
    let rows = await exec(`SELECT rowid, ${keys.join(',')} FROM herb WHERE name = ?`, [t]);
    if (rows.length === 0) {
      rows = await exec(`SELECT rowid, ${keys.join(',')} FROM herb WHERE name LIKE ? OR original LIKE ? LIMIT ?`,
        [`%${t}%`, `%${t}%`, plan.top * 3]);
    }
    if (rows.length === 0) {
      const expr = ftsBigramExpr(t);
      const fts = await exec('SELECT rowid FROM herb_fts WHERE herb_fts MATCH ? LIMIT ?', [expr, plan.top * 3]);
      if (fts.length) {
        const ids = fts.map((r) => Number(r.rowid));
        rows = await exec(`SELECT rowid, ${keys.join(',')} FROM herb WHERE rowid IN (${placeholders(ids.length)})`, ids);
      }
    }
    // 按 name 与用户原始输入的关系分级赋分（精确 20 > 前缀 14 > 包含 11 > 被包含 9 > 别名/FTS 7）
    const scored = rows.map((r) => ({ r, s: entityScore(str(r, 'name'), raw) })).sort((a, b) => b.s - a.s).slice(0, plan.top);
    for (const { r, s } of scored) {
      hits.push({
        chunk_id: `herb:${Number(r.rowid)}`,
        source: '中药',
        heading: str(r, 'name'),
        text: str(r, 'action').slice(0, 400),
        loc: str(r, 'source_path') || 'herb',
        score: s,
        type: 'herb',
        entity_refs: JSON.stringify([{ type: 'herb', name: str(r, 'name') }]),
        detail: r,
      });
    }
  } else if (plan.intent === 'formula') {
    const keys = ['name', 'alias', 'meridian', 'category', 'components', 'indication',
      'contraindication', 'dosage_raw', 'explanation', 'keywords', 'oral_profile', 'source_path'];
    const raw = plan.rawQuery ?? t;
    // 层1 精确 → 层2 双端 LIKE（name/alias/indication/keywords/components，%t% 覆盖“地黄丸”类）→ 层3 FTS bigram
    let rows = await exec(`SELECT rowid, id, ${keys.join(',')} FROM formula WHERE name = ?`, [t]);
    if (rows.length === 0) {
      rows = await exec(`SELECT rowid, id, ${keys.join(',')} FROM formula WHERE name LIKE ? OR alias LIKE ? OR indication LIKE ? OR keywords LIKE ? OR components LIKE ? LIMIT ?`,
        [`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`, plan.top * 3]);
    }
    if (rows.length === 0) {
      const expr = ftsBigramExpr(t);
      const fts = await exec('SELECT rowid FROM formula_fts WHERE formula_fts MATCH ? LIMIT ?', [expr, plan.top * 3]);
      if (fts.length) {
        const ids = fts.map((r) => Number(r.rowid));
        rows = await exec(`SELECT rowid, id, ${keys.join(',')} FROM formula WHERE rowid IN (${placeholders(ids.length)})`, ids);
      }
    }
    const scored = rows.map((r) => ({ r, s: entityScore(str(r, 'name'), raw) })).sort((a, b) => b.s - a.s).slice(0, plan.top);
    for (const { r, s } of scored) {
      const id = str(r, 'id');
      hits.push({
        chunk_id: `formula:${id}`,
        source: '方剂',
        heading: str(r, 'name'),
        text: str(r, 'indication').slice(0, 400),
        loc: `formula:${id}`,
        score: s,
        type: 'formula',
        entity_refs: JSON.stringify([{ type: 'formula', id, name: str(r, 'name') }]),
        detail: r,
      });
    }
  } else if (plan.intent === 'acupoint') {
    const keys = ['name', 'meridian', 'attribute', 'description', 'location_raw',
      'needling_raw', 'moxibustion_raw', 'clinical_notes', 'contraindication', 'source_path'];
    const meridian = plan.meridian;
    const raw = plan.rawQuery ?? t;
    // 层1 精确（可带经络过滤）→ 层2 双端 LIKE（%t%）→ 层3 FTS bigram
    let rows: Record<string, unknown>[] = [];
    if (meridian) {
      rows = await exec(`SELECT rowid, ${keys.join(',')} FROM acupoint WHERE name = ? AND meridian LIKE ?`, [t, `%${meridian}%`]);
    } else {
      rows = await exec(`SELECT rowid, ${keys.join(',')} FROM acupoint WHERE name = ?`, [t]);
    }
    if (rows.length === 0) {
      rows = meridian
        ? await exec(`SELECT rowid, ${keys.join(',')} FROM acupoint WHERE name LIKE ? AND meridian LIKE ? LIMIT ?`, [`%${t}%`, `%${meridian}%`, plan.top * 3])
        : await exec(`SELECT rowid, ${keys.join(',')} FROM acupoint WHERE name LIKE ? LIMIT ?`, [`%${t}%`, plan.top * 3]);
    }
    if (rows.length === 0) {
      const expr = ftsBigramExpr(t);
      const fts = await exec('SELECT rowid FROM acupoint_fts WHERE acupoint_fts MATCH ? LIMIT ?', [expr, plan.top * 3]);
      if (fts.length) {
        const ids = fts.map((r) => Number(r.rowid));
        rows = meridian
          ? await exec(`SELECT rowid, ${keys.join(',')} FROM acupoint WHERE rowid IN (${placeholders(ids.length)}) AND meridian LIKE ?`, [...ids, `%${meridian}%`])
          : await exec(`SELECT rowid, ${keys.join(',')} FROM acupoint WHERE rowid IN (${placeholders(ids.length)})`, ids);
      }
    }
    const scored = rows.map((r) => ({ r, s: entityScore(str(r, 'name'), raw) })).sort((a, b) => b.s - a.s).slice(0, plan.top);
    for (const { r, s } of scored) {
      hits.push({
        chunk_id: `acupoint:${Number(r.rowid)}`,
        source: '穴位',
        heading: str(r, 'name'),
        text: str(r, 'description').slice(0, 400),
        loc: str(r, 'source_path') || 'acupoint',
        score: s,
        type: 'acupoint',
        entity_refs: JSON.stringify([{ type: 'acupoint', name: str(r, 'name') }]),
        detail: r,
      });
    }
  } else if (plan.intent === 'prescription') {
    const keys = ['category', 'name', 'main_points', 'supplement_points', 'notes', 'explanation'];
    let rows = await exec(`SELECT rowid, ${keys.join(',')} FROM prescription WHERE name = ? OR main_points = ?`, [t, t]);
    if (rows.length === 0) {
      rows = await exec(`SELECT rowid, ${keys.join(',')} FROM prescription WHERE name LIKE ? OR main_points LIKE ? LIMIT ?`, [`%${t}%`, `%${t}%`, plan.top]);
    }
    for (const r of rows) {
      hits.push({
        chunk_id: `prescription:${Number(r.rowid)}`,
        source: '处方',
        heading: str(r, 'name'),
        text: (str(r, 'explanation') || str(r, 'main_points')).slice(0, 400),
        loc: `prescription:${str(r, 'category')}:${str(r, 'name')}`,
        score: 9,
        type: 'prescription',
        entity_refs: '[]',
        detail: r,
      });
    }
  } else if (plan.intent === 'tiaowen') {
    const keys = ['rowid', 'book', 'heading', 'text', 'source_path'];
    const like = `%${t}%`;
    const rows = await exec(`SELECT ${keys.join(',')} FROM tiaowen WHERE book LIKE ? OR heading LIKE ? OR text LIKE ? LIMIT ?`, [like, like, like, plan.top]);
    for (const r of rows) {
      hits.push({
        chunk_id: `tiaowen:${Number(r.rowid)}`,
        source: str(r, 'book'),
        heading: str(r, 'heading'),
        text: str(r, 'text').slice(0, 400),
        loc: str(r, 'source_path'),
        score: 8,
        type: 'tiaowen',
        entity_refs: JSON.stringify({ book: str(r, 'book') }),
        detail: r,
      });
    }
  } else if (plan.intent === 'case') {
    const keys = ['rowid', 'no', 'patient', 'tcm_diagnosis', 'formula_text', 'acupoint_text',
      'treatment_principle', 'outcome', 'source_path'];
    const terms = plan.target.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return hits;
    const where = terms.map(() => '(patient LIKE ? OR tcm_diagnosis LIKE ?)').join(' OR ');
    const params: BindableValue[] = terms.flatMap((term) => [`%${term}%`, `%${term}%`]);
    params.push(plan.top);
    const rows = await exec(`SELECT ${keys.join(',')} FROM case_ WHERE ${where} LIMIT ?`, params);
    for (const r of rows) {
      hits.push({
        chunk_id: `case:${Number(r.rowid)}`,
        source: '医案',
        heading: `第${str(r, 'no')}例 ${str(r, 'patient')}`,
        text: (str(r, 'formula_text') || str(r, 'acupoint_text')).slice(0, 400),
        loc: str(r, 'source_path'),
        score: 7,
        type: 'case',
        entity_refs: JSON.stringify({ case_no: Number(r.no) }),
        detail: r,
      });
    }
  }

  return hits;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

async function semanticSearch(exec: DbExecutor, query: string, top: number, hints: OralHints): Promise<SearchHit[]> {
  const { results } = await retrieve(exec, query, undefined, top);
  try {
    return await new FormulaMatcher(exec, hints).enhance(query, results, top);
  } catch (err) {
    console.warn('[Router] 口语画像增强失败，返回基线结果:', err);
    return results;
  }
}

export interface UnifiedSearchOptions {
  exec?: DbExecutor;
  hints?: OralHints;
  typeFilter?: string;
}

/** 统一检索入口。生产默认 execQuery；测试注入 Node SQLite 执行器以保持 0-diff。 */
export async function unifiedSearch(
  query: string,
  top = 8,
  entityCache?: EntityCache,
  options: UnifiedSearchOptions = {},
): Promise<SearchHit[]> {
  const exec = options.exec ?? execQuery;
  const cache = entityCache ?? (await getEntityCache());
  let plans = detectIntent(query, cache);

  const typeFilter = options.typeFilter ?? 'all';
  if (typeFilter && typeFilter !== 'all') {
    const matchesType = (plan: SearchPlan) => (typeFilter === 'chunk' ? plan.intent === 'semantic' : plan.intent === typeFilter);
    const matching = plans.filter(matchesType);
    // detectIntent 未生成该类型的计划时补兜底检索计划（formula/herb/acupoint 自动走
    // FTS/LIKE 查主治/功效/描述），避免分类筛选下搜症状被过滤成空数组。
    plans = matching.length > 0 ? matching : [{ intent: typeFilter as SearchPlan['intent'], target: query, top }];
  }

  const allHits: SearchHit[][] = [];
  for (const plan of plans) {
    if (plan.intent !== 'semantic') allHits.push(await searchStructured(exec, plan));
  }
  const semanticPlan = plans.find((p) => p.intent === 'semantic');
  if (semanticPlan) {
    const hints = options.hints ?? await loadOralHints();
    allHits.push(await semanticSearch(exec, semanticPlan.target, semanticPlan.top, hints));
  }
  // 双通道保底（与 Python unified_search 同构）：结构化实体命中优先展示，语义（chunk）
  // 命中不被高分结构化结果挤出——单字/症状查询依赖 chunk 兑底。
  const mergedAll = mergeHits(allHits);
  const structured = mergedAll.filter((h) => h.type !== 'chunk').slice(0, top);
  const semantic = mergedAll.filter((h) => h.type === 'chunk').slice(0, top);
  return structured.concat(semantic);
}

export function mergeHits(allHits: SearchHit[][]): SearchHit[] {
  const seen = new Map<string, SearchHit>();
  for (const hits of allHits) {
    for (const h of hits) {
      const key = h.chunk_id || h.loc || h.heading;
      const existing = seen.get(key);
      if (!existing || h.score > existing.score) seen.set(key, h);
    }
  }
  return [...seen.values()].sort((a, b) => b.score - a.score);
}

let entityCachePromise: Promise<EntityCache> | null = null;

export function loadEntityCache(exec: DbExecutor = execQuery): Promise<EntityCache> {
  if (!entityCachePromise) {
    entityCachePromise = (async () => {
      const [herbs, formulas, acupoints] = await Promise.all([
        exec('SELECT name FROM herb'),
        exec('SELECT name FROM formula'),
        exec('SELECT name FROM acupoint'),
      ]);
      return {
        herb: herbs.map((r) => str(r, 'name')),
        formula: formulas.map((r) => str(r, 'name')),
        acupoint: acupoints.map((r) => str(r, 'name')),
      };
    })();
  }
  return entityCachePromise;
}

export function resetEntityCache(): void {
  entityCachePromise = null;
}

export async function getEntityCache(): Promise<EntityCache> {
  return loadEntityCache();
}

export type { IntentRules, SearchPlan };
