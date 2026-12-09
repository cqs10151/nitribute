import { beforeAll, describe, expect, it } from 'vitest';
import { buildCitationUrl, extractCitationsFromText, verifyCitations, type VerifiedCitation } from '../citation';
import type { SearchHit } from '../types';
import { loadContractsForTests } from '../../test/contracts';

const CLAUSE_ID = 'shanghan/clause_001.md#p2';

beforeAll(async () => {
  await loadContractsForTests();
});

const hit: SearchHit = {
  chunk_id: 'chunk:123',
  source: '伤寒论',
  heading: '桂枝汤证',
  text: '太阳病，头痛发热，汗出恶风，桂枝汤主之。',
  loc: CLAUSE_ID,
  score: 10,
  type: 'chunk',
  entity_refs: '[]',
};

describe('citation：AI 引用必须经白名单/数据库核验后才可跳转', () => {
  it('从结构化 JSON（含 code fence）提取引用', () => {
    const text = `\`\`\`json\n{"citations":[{"chunk_id":"chunk:123","clause_id":"${CLAUSE_ID}","quote":"桂枝汤主之"}]}\n\`\`\``;
    const parsed = extractCitationsFromText(text);
    expect(parsed).toEqual([{ chunk_id: 'chunk:123', clause_id: CLAUSE_ID, quote: '桂枝汤主之' }]);
  });

  it('键值模式兜底也能提取引用', () => {
    const parsed = extractCitationsFromText(`证据 [chunk_id=chunk:123 | clause_id=${CLAUSE_ID} | quote=桂枝汤主之]`);
    expect(parsed[0].chunk_id).toBe('chunk:123');
    expect(parsed[0].clause_id).toBe(CLAUSE_ID);
  });

  it('核验通过才标记 verified，伪造 chunk_id 不得渲染链接', () => {
    const result: VerifiedCitation[] = verifyCitations(
      [
        { chunk_id: 'chunk:123', clause_id: CLAUSE_ID, quote: '桂枝汤主之' },
        { chunk_id: 'fabricated:999', clause_id: 'made-up', quote: '编造条文' },
      ],
      [hit],
      new Set([CLAUSE_ID]),
    );
    expect(result[0].verified).toBe(true);
    expect(result[0].matched_hit?.chunk_id).toBe('chunk:123');
    expect(result[1].verified).toBe(false);
    expect(result[1].reason).toContain('不在本地证据白名单');
  });

  it('clause_id 不在数据库真实集合时不得通过', () => {
    const result = verifyCitations([{ chunk_id: 'chunk:123', clause_id: 'made-up', quote: 'x' }], [hit], new Set([CLAUSE_ID]));
    expect(result[0].verified).toBe(false);
    expect(result[0].reason).toContain('clause_id');
  });

  it('buildCitationUrl 为不同命中类型生成可溯源路由', () => {
    expect(buildCitationUrl(hit)).toContain(`/source?loc=${encodeURIComponent(CLAUSE_ID)}`);
    expect(buildCitationUrl({ ...hit, type: 'herb', chunk_id: 'herb:附子' })).toBe('/entity/herb/%E9%99%84%E5%AD%90');
    expect(buildCitationUrl({ ...hit, type: 'formula', chunk_id: 'formula:guizhi-tang' })).toBe('/entity/formula/guizhi-tang');
  });

  it('站内路由禁止拼接 BASE_URL（防 basename 二次前缀跳回首页）', () => {
    const herbUrl = buildCitationUrl({ ...hit, type: 'herb', chunk_id: 'herb:1' });
    const formulaUrl = buildCitationUrl({ ...hit, type: 'formula', chunk_id: 'formula:1' });
    const sourceUrl = buildCitationUrl(hit);
    expect(herbUrl.startsWith('/entity/')).toBe(true);
    expect(formulaUrl.startsWith('/entity/')).toBe(true);
    expect(sourceUrl.startsWith('/source?loc=')).toBe(true);
    for (const url of [herbUrl, formulaUrl, sourceUrl]) {
      expect(url).not.toContain('/nitribute/');
    }
  });
});
