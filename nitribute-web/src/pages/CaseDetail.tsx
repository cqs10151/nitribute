// 医案详情页
import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import { queryOne } from '../services/db';
import { getDisclaimer, getContraindications } from '../engine/contracts';
import { getToxicMaterials } from '../engine/guardrails';

interface CaseRow {
  [key: string]: unknown;
}

const FIELDS = [
  { key: 'no', label: '案例编号' },
  { key: 'date', label: '日期' },
  { key: 'patient', label: '患者' },
  { key: 'tcm_diagnosis', label: '中医诊断' },
  { key: 'pathogenesis', label: '病机' },
  { key: 'western_bg', label: '西医背景' },
  { key: 'formula_text', label: '用方' },
  { key: 'acupoint_text', label: '用穴' },
  { key: 'treatment_principle', label: '治疗原则' },
  { key: 'outcome', label: '预后' },
  { key: 'life_advice', label: '生活建议' },
  { key: 'nihaixia_view', label: '倪师观点' },
  { key: 'sidecare', label: '四诊记录' },
  { key: 'source_path', label: '来源' },
];

function formatValue(key: string, value: unknown): string {
  if (key === 'sidecare') {
    try {
      const parsed = JSON.parse(String(value));
      return typeof parsed === 'object' ? JSON.stringify(parsed, null, 2) : String(parsed);
    } catch {
      return String(value);
    }
  }
  return String(value ?? '');
}

export function CaseDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { warning } = useToaster();
  const [caseDetail, setCaseDetail] = useState<CaseRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    let mounted = true;
    if (!id) {
      if (mounted) setNotFound(true);
      setLoading(false);
      return;
    }

    (async () => {
      try {
        const row = await queryOne<CaseRow>('SELECT * FROM case_ WHERE rowid = ?', [id]);
        if (!mounted) return;
        if (!row) throw new Error('未找到该医案');
        setCaseDetail(row);
      } catch (err) {
        if (!mounted) return;
        setError(err instanceof Error ? err.message : String(err));
        setNotFound(true);
        warning('加载医案失败: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [id, navigate, warning]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (notFound || !caseDetail) {
    return (
      <div className="text-center py-16 text-gray-500">
        <p>{error || '未找到该医案'}</p>
        <button onClick={() => navigate(-1)} className="btn-secondary mt-4">返回上一页</button>
      </div>
    );
  }

  // 精准触发：仅当医案的用方/用穴明确含附子/乌头等药材时才提示，避免无关字段偶然提及全屏报警。
  const usageText = `${String(caseDetail.formula_text ?? '')}\n${String(caseDetail.acupoint_text ?? '')}`;
  const showToxic = getToxicMaterials().some((material) => usageText.includes(material));

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <button onClick={() => navigate(-1)} className="btn-ghost p-2" aria-label="返回">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
        </button>
        <div>
          <span className="badge-primary text-sm mr-2">医案</span>
          <h1 className="text-2xl font-bold text-gray-900">第 {String(caseDetail.no)} 例 {String(caseDetail.patient || '')}</h1>
        </div>
      </div>

      {showToxic && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-red-800 text-sm" role="alert">
          {getContraindications().toxic_notice}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {FIELDS.map(({ key, label }) => {
          const value = caseDetail[key];
          if (value === undefined || value === null || value === '') return null;
          return (
            <div key={key} className="bg-white rounded-2xl border border-[#e6e3da] p-4">
              <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">{label}</div>
              <div className="text-gray-900 whitespace-pre-wrap">{formatValue(key, value)}</div>
            </div>
          );
        })}
      </div>

      <div className="bg-gray-50 border-t border-gray-200 rounded-b-2xl p-4 text-center text-xs text-gray-500">
        {getDisclaimer()}
      </div>
    </div>
  );
}
