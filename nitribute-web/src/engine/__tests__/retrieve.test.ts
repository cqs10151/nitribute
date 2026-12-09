// 检索回归：用 node:sqlite 打开与浏览器同一份 public/assets/kb.sqlite3，
// 对 data/eval/retrieval_cases.json 逐条运行 Web 版 router，保持与 tools/eval.py 同一断言口径。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initIntentRules, loadEntityCache, resetEntityCache, unifiedSearch } from '../router';
import { scoreRow } from '../retrieve';
import type { EntityCache, SearchHit } from '../types';
import { loadOralHints } from '../oral_match';
import { loadContractsForTests } from '../../test/contracts';
import { createNodeDb, loadOralHintsSync } from '../../test/nodeSqlite';
import retrievalCases from '../../../../data/eval/retrieval_cases.json';

interface RetrievalCase {
  id: string;
  query: string;
  expected_type: string;
  expected_entities: string[];
}

const cases = retrievalCases as RetrievalCase[];
const nodeDb = createNodeDb();
let cache: EntityCache;
const hints = loadOralHintsSync();

beforeAll(async () => {
  await loadContractsForTests();
  initIntentRules((await import('../contracts')).getIntentRules());
  resetEntityCache();
  cache = await loadEntityCache(nodeDb.exec);
});

afterAll(() => {
  nodeDb.close();
});

describe('router.unifiedSearch 与 Python eval.py 0-diff（检索 30/30）', () => {
  it('回归集数量为 30', () => {
    expect(cases).toHaveLength(30);
  });

  it.each(cases)('$id $query', async (c) => {
    // 浏览器默认 fetch 不参与测试；显式注入 node 执行器与同步口语画像。
    const hits = await unifiedSearch(c.query, 10, cache, { exec: nodeDb.exec, hints });
    const types = new Set(hits.map((hit) => hit.type));
    expect(types.has(c.expected_type as SearchHit['type'])).toBe(true);

    const text = hits.map((hit) => `${hit.heading} ${hit.text}`).join(' ');
    for (const entity of c.expected_entities) {
      expect(text.includes(entity)).toBe(true);
    }
  });

  it('生产 loadOralHints 仍保留浏览器 fetch 入口（仅冒口，不触发网络）', async () => {
    // loadOralHints 在无网络环境会拒绝；这里只验证函数存在且公开。
    expect(typeof loadOralHints).toBe('function');
  });
});

describe('scoreRow：汗出方向互斥加权（无汗 vs 自汗）', () => {
  // 两条都含「恶寒」可命中，区别在汗出方向：无汗条文（麻黄汤证）vs 自汗条文（桂枝汤证）。
  const noSweatClause = { source: '伤寒论', heading: '无汗而喘', text: '太阳病，恶寒发热，无汗而喘者，「麻黄汤」主之。' };
  const sweatClause = { source: '伤寒论', heading: '汗出恶风', text: '太阳病，恶寒发热汗出恶风，自汗出者，「桂枝汤」主之。' };
  const weighted = (extra: string[]): Array<[string, number]> => [['恶寒', 1], ...extra.map((term) => [term, 1] as [string, number])];

  it('输入无汗：含无汗条文 +1.5，主打自汗条文 -1.5，麻黄汤稳居其上', () => {
    const noSweat = scoreRow(noSweatClause, weighted(['无汗']));
    const sweat = scoreRow(sweatClause, weighted(['无汗']));
    expect(noSweat).not.toBeNull();
    expect(sweat).not.toBeNull();
    expect(noSweat!.score - sweat!.score).toBeGreaterThanOrEqual(2.9);
    expect(noSweat!.score).toBeGreaterThan(sweat!.score);
  });

  it('输入自汗：反之亦然，自汗条文优先于无汗条文', () => {
    const noSweat = scoreRow(noSweatClause, weighted(['自汗']));
    const sweat = scoreRow(sweatClause, weighted(['自汗']));
    expect(sweat!.score).toBeGreaterThan(noSweat!.score);
  });

  it('含无汗检索词时触发互斥加权（+1.5 叠加基础命中分）', () => {
    const plain = scoreRow(noSweatClause, weighted([]));
    const withNoSweat = scoreRow(noSweatClause, weighted(['无汗']));
    expect(withNoSweat!.score - plain!.score).toBeGreaterThan(2.4);
  });
});
