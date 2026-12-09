// 原文直达页面：依据 rowid/loc 展示完整条文上下文（前 2–3 段 + 当前高亮 + 后 2–3 段），
// 支持「继续加载前文/后文」连贯研读。
import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import { queryOne, execQuery } from '../services/db';
import { getDisclaimer } from '../engine/contracts';

interface ChunkRow {
  rowid?: unknown;
  source?: unknown;
  heading?: unknown;
  text?: unknown;
  loc?: unknown;
}

interface ContextWindow {
  before: ChunkRow[];
  current: ChunkRow;
  after: ChunkRow[];
}

const INITIAL_CONTEXT = 3; // 初始展示前/后各 3 段
const LOAD_STEP = 3;      // 「继续加载」每步追加 3 段

export function SourceView() {
  const { loc } = useParams<{ loc: string }>();
  const navigate = useNavigate();
  const { warning, info } = useToaster();
  const [window, setWindow] = useState<ContextWindow | null>(null);
  const [loading, setLoading] = useState(true);
  const [beforeCount, setBeforeCount] = useState(INITIAL_CONTEXT);
  const [afterCount, setAfterCount] = useState(INITIAL_CONTEXT);

  useEffect(() => {
    let mounted = true;
    if (!loc) {
      navigate('/');
      return;
    }

    (async () => {
      try {
        const decodedLoc = decodeURIComponent(loc);
        let current = await queryOne<ChunkRow>(
          'SELECT rowid, source, heading, text, loc FROM chunk_base WHERE loc = ?',
          [decodedLoc],
        );
        if (!current) {
          current = await queryOne<ChunkRow>(
            'SELECT rowid, source, heading, text, loc FROM chunk_base WHERE loc LIKE ? LIMIT 1',
            [`%${decodedLoc}%`],
          );
        }
        if (!mounted) return;
        if (!current) throw new Error('未找到对应原文位置');

        const rowid = Number(current.rowid);
        const source = String(current.source ?? '');
        const [before, after] = await Promise.all([
          execQuery<ChunkRow>(
            `SELECT rowid, source, heading, text, loc FROM chunk_base
             WHERE rowid < ? AND source = ? ORDER BY rowid DESC LIMIT ?`,
            [rowid, source, beforeCount],
          ),
          execQuery<ChunkRow>(
            `SELECT rowid, source, heading, text, loc FROM chunk_base
             WHERE rowid > ? AND source = ? ORDER BY rowid ASC LIMIT ?`,
            [rowid, source, afterCount],
          ),
        ]);
        if (!mounted) return;
        // before 查询是倒序的，翻正后展示
        setWindow({ before: before.reverse(), current, after });
      } catch (err) {
        if (!mounted) return;
        warning('加载原文失败: ' + (err instanceof Error ? err.message : String(err)));
        navigate('/');
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [loc, navigate, warning]);

  /** 继续加载前文：扩大前文窗口并向更早方向追加。 */
  const loadMoreBefore = async () => {
    if (!window) return;
    const nextCount = beforeCount + LOAD_STEP;
    const rowid = Number(window.current.rowid);
    const source = String(window.current.source ?? '');
    try {
      const before = await execQuery<ChunkRow>(
        `SELECT rowid, source, heading, text, loc FROM chunk_base
         WHERE rowid < ? AND source = ? ORDER BY rowid DESC LIMIT ?`,
        [rowid, source, nextCount],
      );
      setBeforeCount(nextCount);
      setWindow((prev) => (prev ? { ...prev, before: before.reverse() } : prev));
    } catch (err) {
      warning('加载前文失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  /** 继续加载后文：扩大后文窗口并向更晚方向追加。 */
  const loadMoreAfter = async () => {
    if (!window) return;
    const nextCount = afterCount + LOAD_STEP;
    const rowid = Number(window.current.rowid);
    const source = String(window.current.source ?? '');
    try {
      const after = await execQuery<ChunkRow>(
        `SELECT rowid, source, heading, text, loc FROM chunk_base
         WHERE rowid > ? AND source = ? ORDER BY rowid ASC LIMIT ?`,
        [rowid, source, nextCount],
      );
      setAfterCount(nextCount);
      setWindow((prev) => (prev ? { ...prev, after } : prev));
    } catch (err) {
      warning('加载后文失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (!window) return null;

  const { before, current, after } = window;
  const copyContent = async () => {
    try {
      await navigator.clipboard.writeText(String(current.text || ''));
      info('已复制');
    } catch {
      warning('复制失败，请手动选择文本复制');
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <button onClick={() => navigate(-1)} className="btn-ghost p-2" aria-label="返回">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
        </button>
        <div>
          <span className="badge-primary text-sm mr-2">{String(current.source || '')}</span>
          <h1 className="text-2xl font-bold text-gray-900">{String(current.heading || '')}</h1>
        </div>
      </div>

      <div className="rounded-xl border border-[#e6e3da] bg-white p-3 text-sm text-gray-600">
        <span className="font-medium">定位：</span>{String(current.loc || loc)}
        <span className="ml-3 text-gray-400">前后文阅读：前 {before.length} 段 · 后 {after.length} 段</span>
      </div>

      {/* 前文（上 2–3 段） */}
      {before.length > 0 && (
        <article className="rounded-2xl border border-[#e6e3da] bg-white p-6 shadow-sm font-serif leading-relaxed whitespace-pre-wrap">
          {before.map((row) => (
            <div key={String(row.rowid)} className="text-gray-500 text-sm">
              <div className="mb-1 text-xs font-medium text-gray-400">【前】{String(row.heading || '')}</div>
              {String(row.text || '')}
            </div>
          ))}
        </article>
      )}

      {/* 当前高亮定位段落 */}
      <article className="rounded-2xl border-2 border-primary-300 bg-primary-50 p-6 shadow-sm font-serif leading-relaxed whitespace-pre-wrap max-h-[70vh] overflow-y-auto">
        <div className="mb-2 text-xs font-medium text-primary-700">【当前定位】{String(current.heading || '')}</div>
        {String(current.text || '')}
      </article>

      {/* 后文（下 2–3 段） */}
      {after.length > 0 && (
        <article className="rounded-2xl border border-[#e6e3da] bg-white p-6 shadow-sm font-serif leading-relaxed whitespace-pre-wrap">
          {after.map((row) => (
            <div key={String(row.rowid)} className="text-gray-500 text-sm">
              <div className="mb-1 text-xs font-medium text-gray-400">【后】{String(row.heading || '')}</div>
              {String(row.text || '')}
            </div>
          ))}
        </article>
      )}

      <div className="flex flex-wrap justify-between gap-3">
        <button onClick={() => void loadMoreBefore()} className="btn-secondary" disabled={before.length < beforeCount}>
          继续加载前文
        </button>
        <button onClick={copyContent} className="btn-primary">复制当前段</button>
        <button onClick={() => void loadMoreAfter()} className="btn-secondary" disabled={after.length < afterCount}>
          继续加载后文
        </button>
      </div>

      <div className="rounded-b-2xl border-t border-[#e6e3da] bg-gray-50 p-4 text-center text-xs text-gray-500">
        {getDisclaimer()}
      </div>
    </div>
  );
}
