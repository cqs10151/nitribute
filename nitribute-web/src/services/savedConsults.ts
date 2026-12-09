// 已保存问诊本地持久化：localStorage 独立键名 + 序列化容错 + Markdown 导出。
// 存储层对 localStorage 缺失/容量异常做兜底，vitest（node 环境）可直接单测。
import type { VerifyOutput } from '../engine/types';

export const SAVED_CONSULTS_KEY = 'nitribute_saved_consults';
export const MAX_SAVED_CONSULTS = 50;

export interface ReportEvidence {
  chunk_id: string;
  source: string;
  heading: string;
  text: string;
  loc: string;
}

export interface QaTurn {
  role: 'question' | 'answer';
  text: string;
}

export interface SavedConsult {
  id: string;
  /** ISO 时间串（保存时间）。 */
  savedAt: string;
  chief: string;
  /** 已识别症状标签。 */
  symptoms: string[];
  /** 追问与用户回答记录。 */
  qaHistory: QaTurn[];
  /** 结构化辨证结论（JSON 解析降级时为 null）。 */
  verifyOutput: VerifyOutput | null;
  /** 降级时的 Markdown 原文分析。 */
  rawMarkdown: string | null;
  /** 原文证据快照（精简字段）。 */
  hits: ReportEvidence[];
}

export interface MarkdownExportInput {
  chief: string;
  symptoms: string[];
  qaHistory: QaTurn[];
  data: VerifyOutput | null;
  rawMarkdown: string | null;
  hits: ReportEvidence[];
  generatedAt: string;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isSavedConsult(value: unknown): value is SavedConsult {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.id === 'string'
    && typeof obj.savedAt === 'string'
    && typeof obj.chief === 'string'
    && Array.isArray(obj.symptoms)
    && Array.isArray(obj.qaHistory)
    && (obj.verifyOutput === null || typeof obj.verifyOutput === 'object')
    && (obj.rawMarkdown === null || typeof obj.rawMarkdown === 'string')
    && Array.isArray(obj.hits);
}

/** 读取已保存问诊（损坏 JSON / 异常条目自动剔除，按保存时间倒序）。 */
export function loadSavedConsults(): SavedConsult[] {
  if (typeof localStorage === 'undefined') return [];
  let raw: unknown;
  try {
    raw = safeParse(localStorage.getItem(SAVED_CONSULTS_KEY) || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isSavedConsult)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** 持久化（容量异常返回 false，不抛错打断 UI）。 */
export function persistSavedConsults(records: SavedConsult[]): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(SAVED_CONSULTS_KEY, JSON.stringify(records.slice(0, MAX_SAVED_CONSULTS)));
    return true;
  } catch {
    return false;
  }
}

function newId(): string {
  return `consult_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 保存一条问诊记录；返回带 id/时间戳的记录，失败返回 null。 */
export function saveConsult(record: Omit<SavedConsult, 'id' | 'savedAt'>): SavedConsult | null {
  const existing = loadSavedConsults();
  const next: SavedConsult = {
    ...record,
    id: newId(),
    savedAt: new Date().toISOString(),
  };
  if (!persistSavedConsults([next, ...existing.filter((item) => item.id !== next.id)])) return null;
  return next;
}

/** 删除一条记录，返回删除后的最新列表。 */
export function deleteSavedConsult(id: string): SavedConsult[] {
  const remaining = loadSavedConsults().filter((record) => record.id !== id);
  persistSavedConsults(remaining);
  return remaining;
}

/** 清空全部已保存记录。 */
export function clearSavedConsults(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(SAVED_CONSULTS_KEY);
  } catch {
    // 忽略：清空失败不影响其它本地数据。
  }
}

export function formatSavedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/** 检索命中 → 精简证据快照（截断长文、剔除空行）。 */
export function snapshotHits(hits: Array<Pick<ReportEvidence, 'chunk_id' | 'source' | 'heading' | 'text' | 'loc'> | { chunk_id?: unknown; source?: unknown; heading?: unknown; text?: unknown; loc?: unknown }>): ReportEvidence[] {
  return hits
    .map((hit) => ({
      chunk_id: String(hit.chunk_id ?? ''),
      source: String(hit.source ?? ''),
      heading: String(hit.heading ?? ''),
      text: String(hit.text ?? '').slice(0, 400),
      loc: String(hit.loc ?? ''),
    }))
    .filter((hit) => hit.chunk_id || hit.loc)
    .slice(0, 12);
}

function evidenceLines(hits: ReportEvidence[]): string {
  if (hits.length === 0) return '（无原文证据快照）';
  return hits
    .map((hit, index) => `${index + 1}. [${hit.source}] ${hit.heading}（${hit.loc}）\n   ${hit.text.replace(/\s+/g, ' ').slice(0, 160)}`)
    .join('\n');
}

function citationLines(data: VerifyOutput | null): string {
  if (!data || data.citations.length === 0) return '';
  return data.citations
    .slice(0, 5)
    .map((citation, index) => `${index + 1}. chunk_id=${citation.chunk_id}${citation.clause_id ? ` clause_id=${citation.clause_id}` : ''}${citation.quote ? ` 原文：“${citation.quote}”` : ''}`)
    .join('\n');
}

/** 生成结构清晰的 Markdown 报告（AI 实时结论与已保存明细共用同一模板）。 */
export function buildConsultMarkdown(input: MarkdownExportInput): string {
  const { chief, symptoms, qaHistory, data, rawMarkdown, hits, generatedAt } = input;
  const lines: string[] = [];
  lines.push('# 致敬倪师 · AI 辨证学习报告');
  lines.push('');
  lines.push(`生成日期：${generatedAt}`);
  lines.push(`主诉：${chief || '—'}`);
  lines.push(`四诊摘要：${symptoms.join('、') || '—'}`);
  lines.push('');
  lines.push('## 主诉与四诊问答摘要');
  lines.push(`- 主诉：${chief || '—'}`);
  lines.push(`- 已识别症状：${symptoms.join('、') || '—'}`);
  if (qaHistory.length > 0) {
    lines.push('- 追问与回答：');
    qaHistory.forEach((turn, index) => {
      lines.push(`  ${index + 1}. ${turn.role === 'question' ? '问' : '答'}：${turn.text}`);
    });
  }
  lines.push('');
  if (data) {
    lines.push('## 核心定位');
    lines.push(`- 六经：${data.six_jing}`);
    lines.push(`- 八纲：表里=${data.eight_gang.biao_li} 寒热=${data.eight_gang.han_re} 虚实=${data.eight_gang.xu_shi} 阴阳=${data.eight_gang.yin_yang}`);
    lines.push(`- 病机：${data.bingji || '未定'}`);
    lines.push(`- 候选方证：${data.candidate_formulas.join('、') || '—'}`);
    if (data.reasoning_chain) lines.push(`- 辨证思路：${data.reasoning_chain}`);
    lines.push('');
    if ((data.differential ?? []).length > 0) {
      lines.push('## 同症异方对比鉴别');
      (data.differential ?? []).forEach((entry, index) => {
        lines.push(`${index + 1}. ${entry.formula || '对比方'}：${entry.diff_point}${entry.switch_condition ? `｜转方条件：${entry.switch_condition}` : ''}`);
      });
      lines.push('');
    }
    if ((data.self_check ?? []).length > 0) {
      lines.push('## 自我审视与禁忌边界');
      (data.self_check ?? []).forEach((item, index) => lines.push(`${index + 1}. ${item}`));
      lines.push('');
    }
    const citations = citationLines(data);
    if (citations) {
      lines.push('## 可核验引用');
      lines.push(citations);
      lines.push('');
    }
  } else if (rawMarkdown) {
    lines.push('## AI 辨证分析（降级原文）');
    lines.push(rawMarkdown);
    lines.push('');
  }
  lines.push('## 原文证据');
  lines.push(evidenceLines(hits));
  lines.push('');
  lines.push('内容仅供学习研究参考，不构成诊断、处方或治疗建议，不可替代执业医师面诊；身体不适请及时线下就医。');
  return lines.join('\n');
}

/** 已保存记录 → Markdown 导出输入（复用同一模板）。 */
export function savedToMarkdownInput(record: SavedConsult): MarkdownExportInput {
  return {
    chief: record.chief,
    symptoms: record.symptoms,
    qaHistory: record.qaHistory,
    data: record.verifyOutput,
    rawMarkdown: record.rawMarkdown,
    hits: record.hits,
    generatedAt: formatSavedAt(record.savedAt),
  };
}

/** 触发浏览器下载 .md 文件。 */
export function exportMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 生成导出文件名：辨证报告_YYYYMMDD_HHMM.md。 */
export function markdownExportName(timestamp: string | Date): string {
  const date = typeof timestamp === 'string' ? new Date(timestamp) : timestamp;
  const pad = (value: number) => String(value).padStart(2, '0');
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return `辨证报告_${safe.getFullYear()}${pad(safe.getMonth() + 1)}${pad(safe.getDate())}_${pad(safe.getHours())}${pad(safe.getMinutes())}.md`;
}

/** 复制文本到剪贴板（不支持时静默失败，由调用方提示）。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 回退到 execCommand。
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}
