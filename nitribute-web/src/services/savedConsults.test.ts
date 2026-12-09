// savedConsults 本地持久化层回归：序列化容错、CRUD、证据快照、Markdown 导出。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SAVED_CONSULTS_KEY, buildConsultMarkdown, clearSavedConsults, deleteSavedConsult,
  exportMarkdownFile, loadSavedConsults, markdownExportName, persistSavedConsults,
  saveConsult, savedToMarkdownInput, snapshotHits, formatSavedAt,
  type SavedConsult,
} from './savedConsults';
import type { VerifyOutput } from '../engine/types';

const validOutput: VerifyOutput = {
  six_jing: '太阳',
  eight_gang: { biao_li: '表', han_re: '寒', xu_shi: '实', yin_yang: '阳' },
  bingji: '风寒束表，卫阳不固',
  candidate_formulas: ['桂枝汤'],
  reasoning_chain: '发热恶风 + 汗出 -> 太阳中风',
  differential: [{ formula: '麻黄汤', diff_point: '无汗身疼', switch_condition: '恶寒无汗者转用' }],
  self_check: ['若大汗则非表实', '脉微肢厥者非太阳', '服药后观其反应'],
  confidence: 0.92,
  needed_slots: [],
  citations: [{ chunk_id: 'chunk:123', quote: '桂枝汤主之' }],
};

function makeRecord(overrides: Partial<SavedConsult> = {}): Omit<SavedConsult, 'id' | 'savedAt'> {
  return {
    chief: '感冒怕冷无汗',
    symptoms: ['恶寒', '无汗'],
    qaHistory: [
      { role: 'question', text: '感冒怕冷无汗' },
      { role: 'answer', text: '出汗情况：无汗' },
    ],
    verifyOutput: validOutput,
    rawMarkdown: null,
    hits: [
      { chunk_id: 'chunk:123', source: '伤寒论', heading: '桂枝汤证', text: '太阳病，头痛发热，汗出恶风，桂枝汤主之。', loc: 'shanghan/clause_002.md#p2' },
    ],
    ...overrides,
  };
}

interface LocalStorageStub {
  store: Map<string, string>;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function stubLocalStorage(): LocalStorageStub {
  const store = new Map<string, string>();
  const stub: LocalStorageStub = {
    store,
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    setItem: (key, value) => { store.set(key, value); },
    removeItem: (key) => { store.delete(key); },
  };
  (globalThis as Record<string, unknown>).localStorage = stub;
  return stub;
}

beforeEach(() => {
  stubLocalStorage();
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).localStorage;
  vi.restoreAllMocks();
});

describe('savedConsults：序列化容错与 CRUD', () => {
  it('损坏 JSON / 异常条目自动剔除，返回空列表', () => {
    localStorage.setItem(SAVED_CONSULTS_KEY, '{不是合法 JSON');
    expect(loadSavedConsults()).toEqual([]);
    localStorage.setItem(SAVED_CONSULTS_KEY, JSON.stringify([{ id: 'x' }, '垃圾', null]));
    expect(loadSavedConsults()).toEqual([]);
  });

  it('saveConsult 持久化后可读取，按保存时间倒序', () => {
    const first = saveConsult(makeRecord());
    expect(first).not.toBeNull();
    localStorage.setItem(SAVED_CONSULTS_KEY, JSON.stringify([
      { ...makeRecord(), id: 'old', savedAt: '2020-01-01T00:00:00.000Z' },
      first!,
    ]));
    const list = loadSavedConsults();
    expect(list[0].id).toBe(first!.id);
  });

  it('容量异常时 persistSavedConsults 返回 false 不抛错', () => {
    const throwing = {
      getItem: () => { throw new Error('QuotaExceeded'); },
      setItem: () => { throw new Error('QuotaExceeded'); },
      removeItem: () => { throw new Error('QuotaExceeded'); },
    };
    (globalThis as Record<string, unknown>).localStorage = throwing;
    expect(persistSavedConsults([])).toBe(false);
    expect(loadSavedConsults()).toEqual([]);
  });

  it('deleteSavedConsult / clearSavedConsults 正确移除', () => {
    const record = saveConsult(makeRecord());
    expect(loadSavedConsults()).toHaveLength(1);
    expect(deleteSavedConsult(record!.id)).toHaveLength(0);
    saveConsult(makeRecord());
    expect(loadSavedConsults()).toHaveLength(1);
    clearSavedConsults();
    expect(loadSavedConsults()).toEqual([]);
  });
});

describe('savedConsults：证据快照与导出', () => {
  it('snapshotHits 精简字段、截断长文、剔除空行', () => {
    const hits = snapshotHits([
      { chunk_id: 'chunk:1', source: '伤寒论', heading: '桂枝汤证', text: 'x'.repeat(600), loc: 'loc1' },
      { chunk_id: '', source: '', heading: '', text: '', loc: '' },
      { chunk_id: 'chunk:2', source: '医案', heading: ' CASE', text: 'short', loc: 'loc2' },
    ]);
    expect(hits).toHaveLength(2);
    expect(hits[0].text.length).toBe(400);
    expect(hits[1].loc).toBe('loc2');
  });

  it('buildConsultMarkdown 含统一报告结构与免责声明', () => {
    const record = saveConsult(makeRecord())!;
    const md = buildConsultMarkdown(savedToMarkdownInput(record));
    expect(md).toContain('# 致敬倪师 · AI 辨证学习报告');
    expect(md).toContain('主诉：感冒怕冷无汗');
    expect(md).toContain('问：感冒怕冷无汗');
    expect(md).toContain('六经：太阳');
    expect(md).toContain('麻黄汤：无汗身疼｜转方条件：恶寒无汗者转用');
    expect(md).toContain('1. 若大汗则非表实');
    expect(md).toContain('[伤寒论] 桂枝汤证');
    expect(md).toContain('不构成诊断');
    expect(md.split('## 原文证据')).toHaveLength(2);
  });

  it('降级记录（无结构化结论）导出 Markdown 降级原文段', () => {
    const record = saveConsult(makeRecord({ verifyOutput: null, rawMarkdown: '【六经定位】太阳' }))!;
    const md = buildConsultMarkdown(savedToMarkdownInput(record));
    expect(md).toContain('## AI 辨证分析（降级原文）');
    expect(md).toContain('【六经定位】太阳');
  });

  it('markdownExportName 生成合法文件名', () => {
    const name = markdownExportName('2026-01-02T03:04:00.000Z');
    expect(name).toMatch(/^辨证报告_\d{8}_\d{4}\.md$/);
  });

  it('formatSavedAt 容错非法时间串', () => {
    expect(formatSavedAt('not-a-date')).toBe('not-a-date');
    expect(formatSavedAt('2026-01-02T03:04:00.000Z')).toContain('2026');
  });

  it('exportMarkdownFile 触发下载且不抛错', () => {
    const click = vi.fn();
    const revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:url', revokeObjectURL: revoke });
    vi.stubGlobal('document', {
      createElement: () => ({ click, remove: vi.fn(), set href(_v: string) {}, set download(_v: string) {} }),
      body: { appendChild: vi.fn() },
    });
    expect(() => exportMarkdownFile('a.md', '# hi')).not.toThrow();
    expect(click).toHaveBeenCalled();
  });
});
