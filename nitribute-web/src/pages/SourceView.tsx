// 原文直达页面：根据 loc 定位显示完整条文上下文
import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import { queryOne } from '../services/db';
import { getDisclaimer } from '../engine/contracts';

interface SourceRow {
  source?: unknown;
  heading?: unknown;
  text?: unknown;
  loc?: unknown;
}

export function SourceView() {
  const { loc } = useParams<{ loc: string }>();
  const navigate = useNavigate();
  const { warning, info } = useToaster();
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [meta, setMeta] = useState<{ source: string; heading: string; loc: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    if (!loc) {
      navigate('/');
      return;
    }

    (async () => {
      try {
        const decodedLoc = decodeURIComponent(loc);
        let row = await queryOne<SourceRow>(
          'SELECT source, heading, text, loc FROM chunk_base WHERE loc = ?',
          [decodedLoc],
        );
        if (!row) {
          row = await queryOne<SourceRow>(
            'SELECT source, heading, text, loc FROM chunk_base WHERE loc LIKE ? LIMIT 1',
            [`%${decodedLoc}%`],
          );
        }
        if (!mounted) return;
        if (!row) throw new Error('未找到对应原文位置');
        setContent(String(row.text || ''));
        setMeta({
          source: String(row.source || ''),
          heading: String(row.heading || ''),
          loc: String(row.loc || decodedLoc),
        });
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

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (!meta) return null;

  const copyContent = async () => {
    try {
      await navigator.clipboard.writeText(content);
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
          <span className="badge-primary text-sm mr-2">{meta.source}</span>
          <h1 className="text-2xl font-bold text-gray-900">{meta.heading}</h1>
        </div>
      </div>

      <div className="bg-gray-50 rounded-xl p-3 text-sm text-gray-600">
        <span className="font-medium">定位：</span>{meta.loc}
      </div>

      <article className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm font-serif leading-relaxed whitespace-pre-wrap max-h-[70vh] overflow-y-auto">
        {content}
      </article>

      <div className="flex justify-between">
        <button onClick={() => navigate(-1)} className="btn-secondary">返回搜索</button>
        <button onClick={copyContent} className="btn-primary">复制全文</button>
      </div>

      <div className="bg-gray-50 border-t border-gray-200 rounded-b-2xl p-4 text-center text-xs text-gray-500">
        {getDisclaimer()}
      </div>
    </div>
  );
}
