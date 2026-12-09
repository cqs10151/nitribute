// 检索基线 + bigram FTS5 + 多信号打分（与 tools/retrieve.py 严格同构）
import type { BindableValue } from '@sqlite.org/sqlite-wasm';
import type { DbExecutor, SearchHit } from './types';
import { getNegationRules, getSynonyms } from './contracts';
import { execQuery } from '../services/db';

const RETRIEVE_NEG = () => getNegationRules().retrieve_neg;
const SYNONYMS = () => getSynonyms();

/** 与 build_kb.py 完全一致的 bigram 归一化（写入/查询必须同构）。 */
export function normalizeForFts(text: string): string[] {
  const out: string[] = [];
  for (const seg of String(text || '').match(/[\u4e00-\u9fa5]+|[a-zA-Z0-9]+/g) || []) {
    if (/^[\u4e00-\u9fa5]+$/.test(seg)) {
      if (seg.length === 1) out.push(seg);
      else for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2));
    } else {
      out.push(seg.toLowerCase());
    }
  }
  return out;
}

export function tokenize(query: string): string[] {
  const q = String(query || '').trim();
  const parts = q.split(/[\s,，、。；;：:！!？?（）()\[\]{}「」『』【】]+/);
  const raw: string[] = [];
  for (const p of parts) {
    if (!p) continue;
    if (/^[\u4e00-\u9fa5]+$/.test(p)) {
      if (!STOP_WORDS.has(p) && p.length >= 2) raw.push(p);
      for (const n of [4, 3, 2]) {
        for (let i = 0; i + n <= p.length; i++) {
          const g = p.slice(i, i + n);
          if (!STOP_WORDS.has(g)) raw.push(g);
        }
      }
    } else if (!STOP_WORDS.has(p)) {
      raw.push(p);
    }
  }

  const out: string[] = [];
  for (const t of raw) {
    const shadowed = t.length <= 3 && raw.some((o) => o.length > t.length && t !== o && o.includes(t));
    if (shadowed) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

export function expand(tokens: string[]): Array<[string, number]> {
  const weighted: Array<[string, number]> = [];
  const synonyms = SYNONYMS();
  for (const t of tokens) {
    weighted.push([t, 1.0]);
    for (const s of synonyms[t] ?? []) weighted.push([s, 0.6]);
  }
  return weighted;
}

export function hasNeg(text: string, term: string, win = 4): boolean {
  const neg = RETRIEVE_NEG();
  for (let i = 0; ; i++) {
    const idx = text.indexOf(term, i);
    if (idx < 0) break;
    const head = text.slice(Math.max(0, idx - win), idx);
    if (neg.some((n) => head.endsWith(n))) return true;
    i = idx;
  }
  return false;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',');
}

/** Contentless FTS5 只拿 rowid/bm25，再反查 chunk_base；source 过滤在基表侧进行。 */
export async function ftsSearch(
  exec: DbExecutor,
  terms: string[],
  source?: string,
  limit = 800,
): Promise<Array<Record<string, unknown>>> {
  if (terms.length === 0) return [];
  const seen = new Set<string>();
  const grams: string[] = [];
  for (const term of terms) {
    for (const g of normalizeForFts(term)) {
      if (!seen.has(g)) {
        seen.add(g);
        grams.push(g);
      }
    }
  }
  if (grams.length === 0) return [];

  const expr = grams.map((g) => `"${g.replace(/"/g, '')}"`).join(' OR ');
  const fetchLimit = source ? Math.max(limit * 10, 200) : limit;
  const ftsRows = await exec(
    'SELECT rowid, bm25(chunk_fts) AS rank FROM chunk_fts WHERE chunk_fts MATCH ? LIMIT ?',
    [expr, fetchLimit],
  );
  if (ftsRows.length === 0) return [];

  const rowids = ftsRows.map((r) => Number(r.rowid));
  const rankMap = new Map(rowids.map((id, idx) => [id, Number(ftsRows[idx].rank ?? 0)]));
  let sql = `SELECT rowid, source, heading, text, loc, entity_refs FROM chunk_base WHERE rowid IN (${placeholders(rowids.length)})`;
  const params: BindableValue[] = [...rowids];
  if (source) {
    sql += ' AND source = ?';
    params.push(source);
  }
  sql += ' LIMIT ?';
  params.push(limit);
  const baseRows = await exec(sql, params);
  // 把 FTS5 bm25 排名回写到行 rank 字段，scoreRow 的 bm25 次级排序才能真正生效。
  return baseRows.map((row) => ({
    ...row,
    rank: rankMap.get(Number(row.rowid)) ?? 0,
  }));
}

interface ScoreRow {
  source?: unknown;
  heading?: unknown;
  text?: unknown;
  loc?: unknown;
  entity_refs?: unknown;
  rank?: unknown;
}

/** 汗出方向互斥词表：检索词命中“无汗”侧时主打“汗出/汗自出/自汗”的条文降权，反之亦然。 */
const NO_SWEAT_TERMS = ['无汗', '汗不出', '不得汗'];
const YES_SWEAT_TERMS = ['汗出', '汗自出', '自汗', '自汗出'];

function containsTerm(text: string, term: string, win = 4): boolean {
  return countOccurrences(text, term, win) > 0;
}

/** 统计非否定语境下的出现次数（否定实例不计入主导方向判定）。 */
function countOccurrences(text: string, term: string, win = 4): number {
  let count = 0;
  for (let i = 0; ; i++) {
    const idx = text.indexOf(term, i);
    if (idx < 0) break;
    const head = text.slice(Math.max(0, idx - win), idx);
    if (!RETRIEVE_NEG().some((n) => head.endsWith(n))) count += 1;
    i = idx;
  }
  return count;
}

export function scoreRow(row: ScoreRow, weighted: Array<[string, number]>): SearchHit | null {
  const source = String(row.source ?? '');
  const heading = String(row.heading ?? '');
  const body = String(row.text ?? '');
  const loc = String(row.loc ?? '');
  const entityRefs = String(row.entity_refs ?? '[]');
  const rank = Number(row.rank ?? 0);

  const hitTerms: string[] = [];
  let hitFreq = 0;
  let titleHits = 0;
  let score = 0;
  const inputConcepts = new Set<string>(); // 命中的用户输入概念（原词或其同义扩展词命中均算）
  let currentConcept = '';
  for (const [term, weight] of weighted) {
    const nBody = body.split(term).length - 1;
    const nHead = heading.split(term).length - 1;
    if (!nBody && !nHead) continue;
    if (nBody && hasNeg(body, term)) continue;
    hitTerms.push(term);
    // 原词权重 1.0，同义扩展词 0.6：真实输入关键词贡献更高
    score += weight;
    hitFreq += (nBody + nHead * 2) * weight;
    titleHits += nHead * weight;
    if (weight >= 1) {
      currentConcept = term;
      if (nBody || nHead) inputConcepts.add(term);
    } else if (currentConcept && (nBody || nHead)) {
      inputConcepts.add(currentConcept);
    }
  }
  if (hitTerms.length === 0) return null;

  score += Math.min(hitFreq, 10) * 0.15;
  score += Math.min(titleHits, 3) * 0.3;
  // Coverage Bonus：命中多个独立用户输入概念（如“怕冷”经同义词“恶风/恶寒”命中，
  // 且同时命中“无汗”）明显加权，让无汗表实的麻黄汤类方证优先浮现。
  if (inputConcepts.size >= 2) score += 1.2;
  if (inputConcepts.size >= 3) score += 1.0;
  if (source === '伤寒论' || source === '金匮要略') score += 0.2;

  const probe = `${heading} ${body}`;
  for (const m of probe.matchAll(/([\u4e00-\u9fa5]{2,6}(?:汤|散|丸))主之/g)) {
    score += 0.8;
    hitTerms.push(m[1]);
  }
  for (const m of body.matchAll(/宜([\u4e00-\u9fa5]{2,6}(?:汤|散|丸))/g)) {
    score += 0.5;
    hitTerms.push(m[1]);
  }

  // 汗出方向互斥加权：输入“无汗/汗不出”时，含“无汗”条文 +1.5，主打“汗出/自汗”条文 -1.5；
  // 输入“自汗”方向时反之亦然。按命中次数定主导方向（避免解读里一句
  // “如果无汗就不是桂枝汤证”式对比说明干扰主导症状判定），确保“无汗”
  // 检索时麻黄汤类条文稳居桂枝汤之上。
  const inputNoSweat = weighted.some(([term]) => NO_SWEAT_TERMS.includes(term));
  const inputYesSweat = weighted.some(([term]) => YES_SWEAT_TERMS.includes(term));
  if (inputNoSweat || inputYesSweat) {
    const countNoSweat = NO_SWEAT_TERMS.reduce((sum, term) => sum + countOccurrences(probe, term), 0);
    const countYesSweat = YES_SWEAT_TERMS.reduce((sum, term) => sum + countOccurrences(probe, term), 0);
    if (inputNoSweat) {
      if (countNoSweat > 0 && countNoSweat >= countYesSweat) score += 1.5;
      if (countYesSweat > countNoSweat) score -= 1.5;
    }
    if (inputYesSweat) {
      if (countYesSweat > 0 && countYesSweat >= countNoSweat) score += 1.5;
      if (countNoSweat > countYesSweat) score -= 1.5;
    }
  }

  return {
    score: round(score, 3),
    source,
    heading,
    text: body.slice(0, 400),
    loc,
    entity_refs: entityRefs,
    hit_terms: [...new Set(hitTerms)].sort(),
    bm25: rank,
    chunk_id: loc,
    type: 'chunk',
  };
}

export async function retrieve(
  exec: DbExecutor,
  query: string,
  source?: string,
  top = 8,
): Promise<{ results: SearchHit[]; tokens: string[] }> {
  const q = String(query || '').trim();
  let tokens = tokenize(q);
  if (tokens.length === 0 && q) tokens = [q];
  const weighted = expand(tokens);
  const rows = await ftsSearch(exec, weighted.map(([term]) => term), source);
  const scored = rows
    .map((row) => scoreRow(row, weighted))
    .filter((hit): hit is SearchHit => Boolean(hit));
  scored.sort((a, b) => (b.score - a.score) || (a.bm25 ?? 0) - (b.bm25 ?? 0));
  return { results: scored.slice(0, top), tokens };
}

/** 浏览器默认执行器；vitest 可注入 node:sqlite 适配器以保持 0-diff。 */
export async function retrieveInBrowser(query: string, source?: string, top = 8) {
  return retrieve(execQuery, query, source, top);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const STOP_WORDS = new Set([
  '什么', '为什么', '怎么', '如何', '是否', '以及', '而且', '但是',
  '因为', '所以', '如果', '虽然', '然后', '现在', '可以', '就是',
  '都是', '这个', '那个', '一个', '区别', '有什', '什么区', '么区',
  '有什么', '什么区别',
  '我', '你', '他', '她', '它', '们', '这', '那', '其', '之', '乎',
  '者', '也', '矣', '焉', '哉', '和', '与', '及', '或', '有', '没',
  '了', '吗', '呢', '啊', '吧', '把', '被', '让', '使', '以', '于',
  '而', '为', '则', '亦', '不', '是', '在', '到', '会', '能',
]);
