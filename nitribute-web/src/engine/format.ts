// 展示层纯函数：JSON 字段可读化、Markdown 清洗、条文去重、免责剥离、离线症状胶囊配置。
// 无 React/DB 依赖，可被页面与 vitest 直接单测。

/** JSON 数组字段通用可读化：元素直接 join；解析失败原样返回。 */
export function formatJsonValue(value: unknown): string {
  if (typeof value !== 'string') return String(value ?? '');
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map((item) => formatJsonValue(item)).join('、');
    return String(parsed);
  } catch {
    return value;
  }
}

/** 组成药味字段：元素可能是纯字符串或 {name/herb, dosage/amount, note/prep, role, clinical} 对象。 */
export function formatFormulaComponents(value: unknown): string {
  if (typeof value !== 'string') return formatJsonValue(value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  if (!Array.isArray(parsed)) return formatJsonValue(parsed);
  return parsed
    .map((item) => {
      if (typeof item === 'string') return item;
      if (!item || typeof item !== 'object') return String(item ?? '');
      const obj = item as Record<string, unknown>;
      const name = String(obj.name ?? obj.herb ?? obj.id ?? '').trim();
      const dosage = String(obj.dosage ?? obj.amount ?? '').trim();
      const note = String(obj.note ?? obj.prep ?? obj.clinical ?? obj.role ?? '').trim();
      if (!name) return note || dosage;
      let text = dosage ? `${name} ${dosage}` : name;
      if (note) text += `（${note}）`;
      return text;
    })
    .filter(Boolean)
    .join('、');
}

/** 清洗 Markdown 展示符号（**、>、#、- 列表符）并压缩空白，供纯文本摘要卡片使用。 */
export function cleanMarkdownText(text: string, maxLen = 90): string {
  const lines = String(text || '')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s*/, '') // 标题井号
        .replace(/^\s*>\s?/, '') // 引用块
        .replace(/^\s*[-•]\s+/, '') // 列表符
        .replace(/\*\*/g, '') // 加粗
        .replace(/\*/g, '')
        .replace(/`/g, '')
        .trim(),
    )
    .filter(Boolean);
  const joined = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (joined.length <= maxLen) return joined;
  // 优先在句读边界截断，避免留下「比例**:」式断尾；无标点则硬切且不补省略号。
  const window = joined.slice(0, maxLen + 20);
  const boundary = Math.max(
    window.lastIndexOf('。'),
    window.lastIndexOf('；'),
    window.lastIndexOf('！'),
    window.lastIndexOf('？'),
  );
  return (boundary > maxLen * 0.6 ? window.slice(0, boundary + 1) : joined.slice(0, maxLen)).trim();
}

/** 按 loc 去重（chunk_base 存在同 loc 多行），保留首次出现。 */
export function dedupeByLoc<T extends { loc: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    if (seen.has(row.loc)) continue;
    seen.add(row.loc);
    out.push(row);
  }
  return out;
}

/** 剥离文本尾部追加的免责声明块（全页免责只在页脚保留一处）。 */
export function stripDisclaimer(text: string): string {
  return String(text || '').replace(/【免责声明】[\s\S]*$/, '').replace(/\s+$/, '');
}

/** 离线检索核心高频症状胶囊：默认仅一行，不占半屏。 */
export const CORE_SYMPTOM_CHIPS = [
  '恶寒', '发热', '寒热往来', '无汗', '自汗', '口渴', '胸胁苦满', '手足凉',
] as const;

/** 更多症状：折叠在「更多症状 ▾」开关后的补充胶囊。 */
export const EXTRA_SYMPTOM_CHIPS = [
  '头痛', '身痛', '大便异常', '手脚冰凉',
] as const;

export const SYMPTOM_CHIP_GROUPS: Array<{ label: string; chips: string[] }> = [
  { label: '寒热', chips: ['恶寒', '发热', '寒热往来'] },
  { label: '汗出', chips: ['无汗', '自汗'] },
  { label: '口渴', chips: ['口渴'] },
  { label: '枢机', chips: ['胸胁苦满'] },
  { label: '疼痛', chips: ['头痛', '身痛'] },
  { label: '二便精神', chips: ['大便异常', '手脚冰凉', '手足凉'] },
];
