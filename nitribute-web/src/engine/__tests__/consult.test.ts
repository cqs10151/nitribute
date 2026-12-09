// 问诊回归：只比对 data/eval/consult_cases.json 的逐轮槽位与离线回复硬约束。
// Python eval.py 将 intent=direct_lookup 的用例排除在咨询分母外，这里同样排除。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyUserTurn, buildRetrieveQuery, buildAiGuideUserPrompt, createConsultState, formatAskReply, formatOfflineReply, formatVerifiedReply, requiredSlots } from '../consult';
import { initIntentRules, loadEntityCache, resetEntityCache, unifiedSearch } from '../router';
import type { EntityCache, VerifyOutput } from '../types';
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

  it('formatVerifiedReply 渲染结构化鉴别条目与自查要点，免责仅末尾一处', () => {
    const data: VerifyOutput = {
      six_jing: '太阳',
      eight_gang: { biao_li: '表', han_re: '寒', xu_shi: '实', yin_yang: '阳' },
      bingji: '风寒束表，卫阳不固',
      candidate_formulas: ['桂枝汤'],
      reasoning_chain: '发热恶风 + 汗出 -> 太阳中风',
      differential: [{ formula: '麻黄汤', diff_point: '无汗身疼', switch_condition: '恶寒无汗者转用' }],
      self_check: ['若大汗则非表实', '脉微肢厥者非太阳', '服药后观其反应'],
      confidence: 0.9,
      needed_slots: [],
      citations: [{ chunk_id: 'chunk:123', quote: '桂枝汤主之' }],
    };
    const reply = formatVerifiedReply(data, data.citations);
    expect(reply).toContain('麻黄汤：无汗身疼｜转方条件：恶寒无汗者转用');
    expect(reply).toContain('【自我审视与禁忌边界】');
    expect(reply).toContain('1. 若大汗则非表实');
    expect(reply.split('免责声明').length - 1).toBe(1);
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
