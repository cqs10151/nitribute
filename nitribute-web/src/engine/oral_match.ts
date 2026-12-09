// 口语画像增强层（与 tools/oral_match.py 严格同构）。
// 基线失败不阻断；增强分上限 0.9，严格小于 1，不打乱基线排序。
import type { DbExecutor, OralHintProfile, OralHints, SearchHit } from './types';

export const W_INDICATORS = 0.4;
export const W_ORAL = 0.15;
export const ENHANCEMENT_CAP = 0.9;
export const MIN_SEG = 2;
const NEG = ('无 没有 不 未 非 别 免 少'.split(' '));

export function splitSegments(text: string): string[] {
  const out: string[] = [];
  for (const part of String(text || '').split(/[、，,。；;：:！!？?\n\r/]+/)) {
    const s = part.trim();
    if (s.length >= MIN_SEG && !out.includes(s)) out.push(s);
  }
  return out;
}

export function hasNegInCorpus(text: string, term: string, win = 4): boolean {
  for (let i = 0; ; i++) {
    const idx = text.indexOf(term, i);
    if (idx < 0) break;
    const head = text.slice(Math.max(0, idx - win), idx);
    if (NEG.some((n) => head.endsWith(n))) return true;
    i = idx;
  }
  return false;
}

function grams(s: string, n = 2): string[] {
  if (s.length >= n) {
    return Array.from({ length: s.length - n + 1 }, (_, i) => s.slice(i, i + n));
  }
  return [s];
}

export function matchCorpus(query: string, corpus: string, weight: number): { score: number; hits: string[] } {
  if (!corpus) return { score: 0, hits: [] };
  const segs = splitSegments(corpus);
  if (segs.length === 0) return { score: 0, hits: [] };
  const hits: string[] = [];
  for (const seg of segs) {
    if (query.includes(seg) || seg.includes(query)) {
      hits.push(seg);
    } else if (seg.length >= 3 && query.includes(seg.slice(0, 3))) {
      hits.push(seg);
    } else if (!hasNegInCorpus(query, seg) && grams(seg).some((g) => g.length >= 2 && query.includes(g))) {
      hits.push(seg);
    }
  }
  if (hits.length === 0) return { score: 0, hits: [] };
  const ratio = hits.length / segs.length;
  return { score: Math.min(weight, round(ratio * weight * 2, 4)), hits };
}

function norm(s: string): string {
  return String(s || '').replace(/[\s_\-]/g, '').toLowerCase();
}

function fidAliases(fid: string, prof: OralHintProfile): string[] {
  let body = fid;
  for (const suffix of ['_tang', '_san', '_wan', '_decoction', '_jiawei']) {
    body = body.replace(suffix, '');
  }
  const aliases = new Set<string>();
  if (body) {
    aliases.add(body);
    aliases.add(body.replace(/_/g, ''));
    aliases.add(`${body.replace(/_/g, '')}汤`);
  }
  const sourceText = (prof.sourceText || '').trim();
  if (sourceText) {
    aliases.add(sourceText.slice(0, 6));
    aliases.add(sourceText.slice(0, 12));
  }
  return [...aliases].filter((a) => a.length >= 2);
}

export function matchFidInText(text: string, hints: OralHints): string | null {
  const t = norm(text);
  if (!t) return null;
  let best: string | null = null;
  let bestLen = 0;
  for (const [fid, prof] of Object.entries(hints)) {
    for (const alias of fidAliases(fid, prof)) {
      const a = norm(alias);
      if (a.length < 3 || !t.includes(a)) continue;
      if (a.length > bestLen) {
        best = fid;
        bestLen = a.length;
      }
    }
  }
  return best;
}

interface FormulaRow {
  id?: unknown;
  name?: unknown;
  oral_profile?: unknown;
}

function parseHintProfile(raw: unknown): OralHintProfile | null {
  try {
    return JSON.parse(String(raw ?? '{}')) as OralHintProfile;
  } catch {
    return null;
  }
}

export class FormulaMatcher {
  private exec: DbExecutor;
  private hints: OralHints;
  private cache = new Map<string, FormulaRow | null>();

  constructor(exec: DbExecutor, hints: OralHints) {
    this.exec = exec;
    this.hints = hints;
  }

  private async formulaRow(fid: string): Promise<FormulaRow | null> {
    if (this.cache.has(fid)) return this.cache.get(fid) ?? null;
    const rows = await this.exec('SELECT id,name,oral_profile FROM formula WHERE id=?', [fid]);
    const row = (rows[0] as FormulaRow | undefined) ?? null;
    this.cache.set(fid, row);
    return row;
  }

  async enhance(query: string, baselineResults: SearchHit[], top = 8): Promise<SearchHit[]> {
    const out: SearchHit[] = baselineResults.map((r) => ({
      ...r,
      enhance_score: 0,
      matched_segs: [] as string[],
      is_oral_hit: false,
    }));

    // 1) 同方增强：标题/原文能对上具体方名时，才叠加该方画像。
    for (const item of out) {
      const probe = `${item.heading || ''} ${String(item.text || '').slice(0, 200)}`;
      const fid = matchFidInText(probe, this.hints);
      if (!fid) continue;
      const row = await this.formulaRow(fid);
      if (!row || !row.oral_profile || String(row.oral_profile) === '{}') continue;
      const prof = parseHintProfile(row.oral_profile) ?? this.hints[fid];
      const s1 = matchCorpus(query, prof?.indicators ?? '', W_INDICATORS);
      const s2 = matchCorpus(query, prof?.oral ?? '', W_ORAL);
      if (s1.score + s2.score <= 0) continue;
      item.enhance_score = Math.min(ENHANCEMENT_CAP, s1.score + s2.score);
      item.matched_segs = [...s1.hits, ...s2.hits];
      item.is_oral_hit = true;
      item.treatment = prof?.treatment ?? '';
      item.final_score = round(item.score + Math.min(item.enhance_score ?? 0, ENHANCEMENT_CAP), 4);
    }

    // 2) 兜底召回：基线无、但画像强命中，且必须与查询有实义交集。
    const baselineFids = new Set(
      out
        .map((x) => matchFidInText(`${x.heading || ''} ${String(x.text || '').slice(0, 200)}`, this.hints))
        .filter((fid): fid is string => Boolean(fid)),
    );
    const querySegs = new Set(splitSegments(query));
    for (const [fid, prof] of Object.entries(this.hints)) {
      if (baselineFids.has(fid)) continue;
      const corpusSegs = new Set(splitSegments(`${prof.oral || ''}${prof.indicators || ''}`));
      if (!hasIntersection(querySegs, corpusSegs)) continue;
      const s1 = matchCorpus(query, prof.indicators ?? '', W_INDICATORS);
      const s2 = matchCorpus(query, prof.oral ?? '', W_ORAL);
      const total = s1.score + s2.score;
      if (total <= 0) continue;
      const row = await this.formulaRow(fid);
      const name = row?.name ? String(row.name) : (prof.treatment || fid);
      out.push({
        chunk_id: `formula_oral_hints:${fid}`,
        source: '口语画像',
        heading: name,
        text: String(prof.oral || '').slice(0, 400),
        loc: `formula_oral_hints:${fid}`,
        score: 0,
        type: 'chunk',
        entity_refs: JSON.stringify([{ type: 'formula', id: fid }]),
        hit_terms: [],
        bm25: 0,
        enhance_score: Math.min(ENHANCEMENT_CAP, total),
        matched_segs: [...s1.hits, ...s2.hits],
        is_oral_hit: true,
        treatment: prof.treatment ?? '',
        final_score: Math.min(ENHANCEMENT_CAP, total),
      });
    }

    out.sort((a, b) => (b.final_score ?? b.score) - (a.final_score ?? a.score) || (a.bm25 ?? 0) - (b.bm25 ?? 0));
    return out.slice(0, top);
  }
}

let oralHintsCache: OralHints | null = null;

/** 浏览器侧加载 170 方口语画像；vitest 可直接注入 hints 以保持 Node 可测。 */
export async function loadOralHints(): Promise<OralHints> {
  if (oralHintsCache) return oralHintsCache;
  const url = `${import.meta.env.BASE_URL || '/'}assets/formula_oral_hints.json`.replace(/\/\/?$/, '/');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`口语画像加载失败: HTTP ${res.status}`);
  const data = (await res.json()) as { hints?: OralHints };
  if (!data.hints) throw new Error('formula_oral_hints.json 缺少 hints 字段');
  oralHintsCache = data.hints;
  return oralHintsCache;
}

function hasIntersection(a: Set<string>, b: Set<string>): boolean {
  for (const item of a) if (b.has(item)) return true;
  return false;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
