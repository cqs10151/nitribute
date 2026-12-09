// 展示层纯函数回归：组成可读化、Markdown 清洗、loc 去重、免责剥离、离线胶囊配置。
import { describe, expect, it } from 'vitest';
import {
  CORE_SYMPTOM_CHIPS, EXTRA_SYMPTOM_CHIPS, SYMPTOM_CHIP_GROUPS,
  cleanMarkdownText, dedupeByLoc, formatFormulaComponents, formatJsonValue, stripDisclaimer,
} from '../format';

describe('format：方剂组成可读化（禁止 [object Object]）', () => {
  it('对象元素提取药名 + 原文剂量/炮制说明', () => {
    const components = formatFormulaComponents(
      '[{"name":"桂枝","dosage":"三两","role":"壮心阳"},{"name":"芍药","dosage":"三两","clinical":"3钱"}]',
    );
    expect(components).toBe('桂枝 三两（壮心阳）、芍药 三两（3钱）');
    expect(components).not.toContain('[object Object]');
  });

  it('兼容 herb/name、dosage/amount、note/prep 别名键', () => {
    const components = formatFormulaComponents(
      '[{"herb":"麻黄","amount":"三两","prep":"去节"}]',
    );
    expect(components).toBe('麻黄 三两（去节）');
  });

  it('纯字符串数组与非法 JSON 原样兜底', () => {
    expect(formatFormulaComponents('["桂枝","芍药"]')).toBe('桂枝、芍药');
    expect(formatFormulaComponents('桂枝 三两')).toBe('桂枝 三两');
    expect(formatFormulaComponents('')).toBe('');
  });

  it('通用 JSON 数组字段 join', () => {
    expect(formatJsonValue('["恶寒","发热"]')).toBe('恶寒、发热');
    expect(formatJsonValue('42')).toBe('42');
  });
});

describe('format：Markdown 清洗（不再裸露 ** 与 >）', () => {
  it('清洗标题、引用、加粗与列表符', () => {
    const text = '##### 太阳 = 表\n> 「太阳」之为病，脉浮\n**倪海厦解读**：\n- 体表有太阳寒水';
    const cleaned = cleanMarkdownText(text, 200);
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('>');
    expect(cleaned).not.toContain('#');
    expect(cleaned).toContain('太阳 = 表');
    expect(cleaned).toContain('「太阳」之为病，脉浮');
    expect(cleaned).toContain('倪海厦解读');
  });

  it('截断不留下「比例**:」式断尾，不补孤零零的 ...', () => {
    const long = '太阳病，发热恶寒。' + '比例**：麻黄汤主之，'.repeat(20);
    const cleaned = cleanMarkdownText(long, 60);
    expect(cleaned.endsWith('...')).toBe(false);
    expect(cleaned.endsWith('…')).toBe(false);
    expect(cleaned).not.toContain('**');
    expect(cleaned.length).toBeLessThanOrEqual(60);
  });

  it('短文本原样返回', () => {
    expect(cleanMarkdownText('桂枝汤主之', 90)).toBe('桂枝汤主之');
  });
});

describe('format：loc 去重与免责剥离', () => {
  it('按 loc 去重保留首次出现', () => {
    const rows = [
      { loc: 'a', heading: '一', text: '甲' },
      { loc: 'a', heading: '一', text: '甲重复' },
      { loc: 'b', heading: '二', text: '乙' },
    ];
    expect(dedupeByLoc(rows)).toEqual([
      { loc: 'a', heading: '一', text: '甲' },
      { loc: 'b', heading: '二', text: '乙' },
    ]);
  });

  it('剥离尾部免责声明块', () => {
    expect(stripDisclaimer('结论文本\n\n【免责声明】仅供学习参考')).toBe('结论文本');
    expect(stripDisclaimer('无免责声明的文本')).toBe('无免责声明的文本');
  });
});

describe('format：离线症状胶囊配置（默认一行，不占半屏）', () => {
  it('核心胶囊一行 8 个，含高频寒热/汗出/口渴', () => {
    expect(CORE_SYMPTOM_CHIPS).toHaveLength(8);
    for (const chip of ['恶寒', '发热', '寒热往来', '无汗', '自汗', '口渴', '胸胁苦满', '手足凉']) {
      expect(CORE_SYMPTOM_CHIPS).toContain(chip);
    }
  });

  it('更多症状折叠在开关后，与核心无重叠', () => {
    const overlap = CORE_SYMPTOM_CHIPS.filter((chip) => (EXTRA_SYMPTOM_CHIPS as readonly string[]).includes(chip));
    expect(overlap).toEqual([]);
    expect(EXTRA_SYMPTOM_CHIPS).toContain('头痛');
    // 分组表覆盖全部历史胶囊（含核心与更多），保证迁移无遗漏
    const grouped = SYMPTOM_CHIP_GROUPS.flatMap((group) => group.chips);
    const all = [...CORE_SYMPTOM_CHIPS, ...EXTRA_SYMPTOM_CHIPS] as string[];
    for (const chip of all) {
      expect(grouped).toContain(chip);
    }
  });
});
