// 问诊回归：只比对 data/eval/consult_cases.json 的逐轮槽位与离线回复硬约束。
// Python eval.py 将 intent=direct_lookup 的用例排除在咨询分母外，这里同样排除。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyUserTurn, buildRetrieveQuery, buildAiGuideUserPrompt, createConsultState, formatAskReply, formatOfflineReply, requiredSlots } from '../consult';
import { initIntentRules, loadEntityCache, resetEntityCache, unifiedSearch } from '../router';
import type { EntityCache } from '../types';
import { getToxicNotice } from '../guardrails';
import { loadContractsForTests } from '../../test/contracts';
import { createNodeDb, loadOralHintsSync } from '../../test/nodeSqlite';
import consultCases from '../../../../data/eval/consult_cases.json';

interface ConsultTurn { user: string; expected_slots: Record<string, string> }
interface ConsultCase {
  id: string;
  name: string;
  turns: ConsultTurn[];
  expected?: { intent?: string; expect_toxic_warning?: boolean; six_jing?: string; candidate_formulas?: string[] };
}

const cases = consultCases as ConsultCase[];
const applicable = cases.filter((c) => c.expected?.intent !== 'direct_lookup');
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

describe('consult 状态机与 Python eval.py 0-diff（咨询 16/16）', () => {
  it('direct_lookup 用例排除后分母为 16', () => {
    expect(applicable).toHaveLength(16);
  });

  it('AI 引导 prompt 使用 spec guide_template 注入症状与槽位', () => {
    const prompt = buildAiGuideUserPrompt('怕冷无汗', { cold_heat: { value_id: 'aishan_wure', label: '恶寒无热', hit_terms: ['怕冷'] } });
    expect(prompt).toContain('怕冷无汗');
    expect(prompt).toContain('cold_heat=恶寒无热（aishan_wure）');
    expect(prompt).toContain('"action":"ask"');
  });

  it('空状态必填槽为 chief/cold_heat/sweat，追问带免责声明', () => {
    const state = createConsultState('off');
    expect(requiredSlots(state).map((slot) => slot.key)).toEqual(['chief', 'cold_heat', 'sweat']);
    expect(formatAskReply('请补充主诉')).toContain('免责声明');
  });

  it.each(applicable)('$id $name', async (c) => {
    let state = createConsultState('off');
    for (const turn of c.turns) {
      state = applyUserTurn(state, turn.user || '');
      for (const [key, expectedValue] of Object.entries(turn.expected_slots)) {
        const actual = state.slots[key];
        expect(actual).toBeDefined();
        expect(actual.value_id).toBe(expectedValue);
      }
    }

    if (c.expected?.expect_toxic_warning) {
      // 与 tools/consult.py 一致：毒性提示由检索到的候选条文/方证触发，离线回复必须带横幅。
      const query = buildRetrieveQuery(state);
      const hits = await unifiedSearch(query, 5, cache, { exec: nodeDb.exec, hints });
      const reply = formatOfflineReply(state, hits, query);
      expect(reply).toContain(getToxicNotice());
      expect(reply).toContain('免责声明');
    }
  });
});
