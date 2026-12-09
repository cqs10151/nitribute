// 检索回归：用 node:sqlite 打开与浏览器同一份 public/assets/kb.sqlite3，
// 对 data/eval/retrieval_cases.json 逐条运行 Web 版 router，保持与 tools/eval.py 同一断言口径。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initIntentRules, loadEntityCache, resetEntityCache, unifiedSearch } from '../router';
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
