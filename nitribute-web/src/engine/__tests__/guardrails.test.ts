import { beforeAll, describe, expect, it } from 'vitest';
import { detectDosageOutput, findToxicMaterials, getToxicMaterials, runGuardrails } from '../guardrails';
import { getDisclaimer, getToxicNotice } from '../contracts';
import { loadContractsForTests } from '../../test/contracts';

beforeAll(async () => {
  await loadContractsForTests();
});

describe('guardrails：rule ID 与合规硬约束', () => {
  it('spec 硬规则 ID 必须与代码一致', () => {
    expect(getToxicMaterials()).toEqual(['附子', '乌头', '草乌', '天雄']);
    expect(getToxicNotice()).toContain('毒性药材提示');
    expect(getDisclaimer()).toContain('免责声明');
  });

  it('剂量正则命中新生成剂量，但 allowQuotes 可豁免原文摘录', () => {
    expect(detectDosageOutput('建议使用 9g')).toBe(true);
    const quote = '原文摘录：3g（仅作原文单位说明）';
    expect(detectDosageOutput(`证据：${quote}`)).toBe(true);
    expect(detectDosageOutput(`证据：${quote}`, [quote])).toBe(false);
  });

  it('合法引用 + 免责声明 + 原文剂量豁免时通过', () => {
    const quote = '原文摘录：3g（仅作原文单位说明）';
    const result = runGuardrails(
      [{ chunk_id: 'chunk:1', clause_id: 'clause:1', quote }],
      new Set(['chunk:1']),
      new Set(['clause:1']),
      `【六经】太阳\n${quote}\n${getDisclaimer()}`,
      { allowQuotes: [quote] },
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('编造 clause_id / 剂量数字 / 缺失免责声明分别报错或警告', () => {
    const fabricated = runGuardrails(
      [{ chunk_id: 'chunk:1', clause_id: 'made-up-123', quote: '伪造条文' }],
      new Set(['chunk:1']),
      new Set(['clause:1']),
      '病机：服用附子 9g',
    );
    expect(fabricated.ok).toBe(false);
    expect(fabricated.errors.join('\n')).toContain('clause_id "made-up-123"');
    expect(fabricated.errors.join('\n')).toContain('剂量数字');
    expect(fabricated.warnings.join('\n')).toContain('免责声明');
    expect(fabricated.toxic_materials).toEqual(['附子']);
  });

  it('findToxicMaterials 覆盖四种毒性药材', () => {
    expect(findToxicMaterials('麻黄、桂枝、附子、甘草')).toEqual(['附子']);
    expect(findToxicMaterials('生乌头与草乌')).toEqual(['乌头', '草乌']);
    expect(findToxicMaterials('天雄')).toEqual(['天雄']);
    expect(findToxicMaterials('桂枝汤')).toEqual([]);
  });
});
