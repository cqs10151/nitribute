import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildUserPrompt, collectDbClauseIds, extractJsonFromText, getEvidenceWhitelist, needsMoreRounds, validateVerifyOutput } from '../verify';
import { buildVerifyProse } from '../consult';
import { formatEvidence, formatSlots } from '../verify';
import type { SearchHit, VerifyOutput } from '../types';
import { loadContractsForTests } from '../../test/contracts';
import { createNodeDb } from '../../test/nodeSqlite';

const nodeDb = createNodeDb();
const CLAUSE_ID = 'shanghan/clause_001.md#p2';

const validOutput: VerifyOutput = {
  six_jing: '太阳',
  eight_gang: { biao_li: '表', han_re: '寒', xu_shi: '实', yin_yang: '阳' },
  bingji: '风寒束表，卫阳不固',
  candidate_formulas: ['桂枝汤'],
  reasoning_chain: '发热恶风 + 汗出 -> 太阳中风',
  differential: [{ formula: '麻黄汤', diff_point: '无汗身疼 vs 有汗恶风', switch_condition: '恶寒无汗身痛者用麻黄汤' }],
  self_check: ['若见大汗淋漓则非表实', '脉微肢厥者非太阳', '服药后仍需观其反应'],
  confidence: 0.96,
  needed_slots: [],
  citations: [{ chunk_id: 'chunk:123', clause_id: CLAUSE_ID, quote: '桂枝汤主之' }],
};

const evidence: SearchHit[] = [{
  chunk_id: 'chunk:123',
  source: '伤寒论',
  heading: '桂枝汤证',
  text: '太阳病，头痛发热，汗出恶风，桂枝汤主之。',
  loc: CLAUSE_ID,
  score: 10,
  type: 'chunk',
  entity_refs: '[]',
}];

beforeAll(async () => {
  await loadContractsForTests();
});

afterAll(() => {
  nodeDb.close();
});

describe('verify：prompt/JSON/schema/白名单/轮次', () => {
  it('buildUserPrompt 注入症状、证据、槽位、轮次与 JSON Schema', () => {
    const prompt = buildUserPrompt('怕冷有汗', evidence, {}, 1, 3);
    expect(prompt).toContain('怕冷有汗');
    expect(prompt).toContain('chunk:123');
    expect(prompt).toContain('AI 检索词');
    expect(prompt).toContain('JSON Schema');
    expect(formatEvidence(evidence)).toContain('桂枝汤主之');
    expect(formatSlots({})).toContain('chief=未问');
  });

  it('extractJsonFromText 支持 code fence 与前后噪声', () => {
    const text = '```json\n{"six_jing":"太阳"}\n```';
    expect(extractJsonFromText(text)).toEqual({ six_jing: '太阳' });
    expect(extractJsonFromText('噪声 { "six_jing": "阳明" } 噪声')).toEqual({ six_jing: '阳明' });
  });

  it('合法输出通过校验，引用保留且 prose 可用于护栏', () => {
    const result = validateVerifyOutput(validOutput, new Set(['chunk:123']), new Set([CLAUSE_ID]), { round: 1, maxRounds: 3 });
    expect(result.ok).toBe(true);
    expect(result.data?.citations).toHaveLength(1);
    expect(buildVerifyProse(validOutput)).toContain('风寒束表，卫阳不固');
  });

  it('伪造 chunk_id/clause_id 只剔除引用，不静默渲染', () => {
    const result = validateVerifyOutput(
      { ...validOutput, citations: [{ chunk_id: 'made-up', clause_id: 'made-up', quote: '编造' }] },
      new Set(['chunk:123']),
      new Set([CLAUSE_ID]),
    );
    expect(result.ok).toBe(true);
    expect(result.data?.citations).toHaveLength(0);
    expect(result.warnings.join('\n')).toContain('不在本地证据白名单');
  });

  it('剂量数字、非法枚举、confidence 越界阻断结论', () => {
    const dosage = validateVerifyOutput({ ...validOutput, bingji: '使用附子 9g' }, new Set(['chunk:123']), new Set([CLAUSE_ID]));
    expect(dosage.ok).toBe(false);
    expect(dosage.reasons.join('\n')).toContain('no_dosage_output');

    const invalidEnum = validateVerifyOutput({ ...validOutput, six_jing: '少阴兼阳明' }, new Set(['chunk:123']), new Set([CLAUSE_ID]));
    expect(invalidEnum.ok).toBe(false);

    const badConfidence = validateVerifyOutput({ ...validOutput, confidence: 1.2 }, new Set(['chunk:123']), new Set([CLAUSE_ID]));
    expect(badConfidence.ok).toBe(false);
  });

  it('病机超 70 字按 maxLength 阻断（言简意赅约束）', () => {
    const longBingji = validateVerifyOutput(
      { ...validOutput, bingji: '风寒束表，卫阳不固'.repeat(10) },
      new Set(['chunk:123']),
      new Set([CLAUSE_ID]),
    );
    expect(longBingji.ok).toBe(false);
    expect(longBingji.reasons.join('\n')).toContain('maxLength');
  });

  it('differential 结构化数组原样保留，self_check 3 条短要点', () => {
    const result = validateVerifyOutput(validOutput, new Set(['chunk:123']), new Set([CLAUSE_ID]));
    expect(result.ok).toBe(true);
    expect(result.data?.differential).toEqual(validOutput.differential);
    expect(result.data?.self_check).toHaveLength(3);
  });

  it('differential/self_check 为字符串时宽容降级为结构化条目，不阻断结论', () => {
    const result = validateVerifyOutput(
      { ...validOutput, differential: '麻黄汤：无汗身疼\n桂枝汤：有汗恶风', self_check: '若大汗则非表实\n脉微肢厥者非太阳' },
      new Set(['chunk:123']),
      new Set([CLAUSE_ID]),
    );
    expect(result.ok).toBe(true);
    expect(result.warnings.join('\n')).toContain('differential 为字符串');
    expect(result.data?.differential?.length).toBe(2);
    expect(result.data?.self_check).toHaveLength(2);
  });

  it('citations 填证据编号时自动映射回 hits 并核验通过', () => {
    const result = validateVerifyOutput(
      { ...validOutput, citations: [{ index: 1, quote: '桂枝汤主之' }] },
      new Set(['chunk:123']),
      new Set([CLAUSE_ID]),
      { evidenceHits: evidence },
    );
    expect(result.ok).toBe(true);
    expect(result.data?.citations).toHaveLength(1);
    expect(result.data?.citations[0].chunk_id).toBe('chunk:123');
  });

  it('citations 填越界编号被剔除并告警，不渲染假引用', () => {
    const result = validateVerifyOutput(
      { ...validOutput, citations: [{ index: 9, quote: '编造' }] },
      new Set(['chunk:123']),
      new Set([CLAUSE_ID]),
      { evidenceHits: evidence },
    );
    expect(result.ok).toBe(true);
    expect(result.data?.citations).toHaveLength(0);
    expect(result.warnings.join('\n')).toContain('超出本地证据范围');
  });

  it('needsMoreRounds 遵守 confidence>=0.8 且无追问才收敛', () => {
    expect(needsMoreRounds(validOutput, 1, 3)).toBe(false);
    expect(needsMoreRounds({ ...validOutput, confidence: 0.5 }, 1, 3)).toBe(true);
    expect(needsMoreRounds({ ...validOutput, needed_slots: ['pain'] }, 1, 3)).toBe(true);
    expect(needsMoreRounds({ ...validOutput, confidence: 0.5 }, 3, 3)).toBe(false);
  });

  it('getEvidenceWhitelist 同时收集 chunk_id 与 loc', () => {
    const whitelist = getEvidenceWhitelist(evidence);
    expect(whitelist.has('chunk:123')).toBe(true);
    expect(whitelist.has(CLAUSE_ID)).toBe(true);
  });

  it('collectDbClauseIds 从真实 SQLite 收集实体名/条文定位，规模足够大', async () => {
    const ids = await collectDbClauseIds(nodeDb.exec);
    expect(ids.size).toBeGreaterThan(1000);
    expect(ids.has('guizhi_tang')).toBe(true);
    expect(ids.has('黄芩')).toBe(true);
    expect(ids.has(CLAUSE_ID)).toBe(true);
  });
});
