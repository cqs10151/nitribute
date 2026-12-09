// 引用核验器：AI 结构化输出 -> 白名单核验 -> 可跳转 URL
import type { Citation, SearchHit } from './types';

export interface RawCitation {
  chunk_id: string;
  clause_id?: string;
  quote: string;
}

export interface VerifiedCitation extends RawCitation {
  verified: boolean;
  matched_hit?: SearchHit;
  reason?: string;
}

/** 生成站内相对路由（禁止拼接 BASE_URL：BrowserRouter basename 已自动加前缀，
 *  拼接会变成 /nitribute/nitribute/... 导致路由失配跳回首页）。 */
function routeBase(): string {
  return '/';
}

/** 核验并清洗引用；verified=false 的引用不得渲染为可跳转链接。 */
export function verifyCitations(
  raw: RawCitation[],
  evidenceHits: SearchHit[],
  dbClauseIds: Set<string> = new Set(),
): VerifiedCitation[] {
  const evidenceMap = new Map(evidenceHits.map((h) => [h.chunk_id, h]));
  const seen = new Set<string>();
  const results: VerifiedCitation[] = [];

  for (const c of raw) {
    const key = `${c.chunk_id}::${c.clause_id ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const hit = c.chunk_id ? evidenceMap.get(c.chunk_id) : undefined;
    if (!hit) {
      results.push({ ...c, verified: false, reason: 'chunk_id 不在本地证据白名单' });
      continue;
    }
    if (c.clause_id && !dbClauseIds.has(c.clause_id)) {
      results.push({ ...c, verified: false, reason: 'clause_id 在数据库中不存在' });
      continue;
    }
    results.push({ ...c, verified: true, matched_hit: hit });
  }
  return results;
}

function stripCodeFences(text: string): string {
  return text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const candidates = [text, stripCodeFences(text)];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // 继续尝试截取 JSON 片段。
    }
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

function asString(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function mapJsonCitation(item: unknown): RawCitation | null {
  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, unknown>;
  const chunkId = asString(obj.chunk_id ?? obj.chunkId ?? obj.id).trim();
  if (!chunkId) return null;
  const clauseId = asString(obj.clause_id ?? obj.clauseId).trim();
  const quote = asString(obj.quote ?? obj.text).trim();
  return { chunk_id: chunkId, clause_id: clauseId || undefined, quote };
}

function parsePatternCitation(raw: string): RawCitation | null {
  const fields = new Map<string, string>();
  for (const m of raw.matchAll(/(chunk_id|clause_id|quote)\s*[:=]\s*([^\]|,]+)/g)) {
    fields.set(m[1], m[2].trim());
  }
  const chunkId = (fields.get('chunk_id') ?? '').replace(/^["']|["']$/g, '');
  if (!chunkId) return null;
  const clauseId = (fields.get('clause_id') ?? '').replace(/^["'|]$/g, '');
  const quote = (fields.get('quote') ?? '').replace(/^["']|["']$/g, '');
  return { chunk_id: chunkId, clause_id: clauseId || undefined, quote };
}

/** 从 AI 文本提取引用：优先解析结构化 JSON，其次解析显式键值模式。 */
export function extractCitationsFromText(text: string): RawCitation[] {
  const parsed = parseJsonObject(text);
  const citations = parsed?.citations ?? parsed?.references ?? parsed?.evidence;
  if (Array.isArray(citations)) {
    const mapped = citations.map(mapJsonCitation).filter((c): c is RawCitation => Boolean(c));
    if (mapped.length > 0) return mapped;
  }

  const results: RawCitation[] = [];
  const seen = new Set<string>();
  const patterns = [
    /\[\s*chunk_id\s*[:=][^\]]+\]/gi,
    /\{\s*"chunk_id"\s*:[^}]+\}/gi,
  ];
  for (const pattern of patterns) {
    for (const m of text.matchAll(pattern)) {
      const citation = parsePatternCitation(m[0]);
      if (citation && !seen.has(`${citation.chunk_id}::${citation.clause_id ?? ''}`)) {
        seen.add(`${citation.chunk_id}::${citation.clause_id ?? ''}`);
        results.push(citation);
      }
    }
  }
  return results;
}

/** 生成引用跳转 URL；未匹配实体统一回退检索页，不渲染虚假条文号。 */
export function buildCitationUrl(hit: Pick<SearchHit, 'type' | 'loc' | 'chunk_id' | 'heading'>): string {
  const base = routeBase();
  const { type, loc, chunk_id, heading } = hit;
  switch (type) {
    case 'herb':
      return `${base}entity/herb/${encodeURIComponent(chunk_id.split(':')[1] || heading || '')}`;
    case 'formula':
      return `${base}entity/formula/${encodeURIComponent(chunk_id.split(':')[1] || heading || '')}`;
    case 'acupoint':
      return `${base}entity/acupoint/${encodeURIComponent(chunk_id.split(':')[1] || heading || '')}`;
    case 'case':
      return `${base}case/${encodeURIComponent(chunk_id.split(':')[1] || heading || '')}`;
    case 'tiaowen':
      // loc 含 '/' 与 '#'，禁止作为路径参数（React Router 会失配跳回首页），
      // 统一改为查询参数形式 /source?loc=...
      return `${base}source?loc=${encodeURIComponent(loc)}`;
    case 'chunk':
      if (chunk_id.startsWith('formula_oral_hints:') || loc.startsWith('formula_oral_hints:')) {
        return `${base}search?q=${encodeURIComponent(heading || chunk_id)}`;
      }
      return `${base}source?loc=${encodeURIComponent(loc)}`;
    default:
      return `${base}search?q=${encodeURIComponent(loc || heading || chunk_id)}`;
  }
}

export function filterVerified(citations: VerifiedCitation[]): VerifiedCitation[] {
  return citations.filter((c) => c.verified);
}
