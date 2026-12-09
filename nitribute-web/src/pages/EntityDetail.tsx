// 实体详情页：方剂/中药/穴位/处方/条文/医案统一详情展示
import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import { queryOne, execQuery } from '../services/db';
import { getUnits, getContraindications, getDisclaimer } from '../engine/contracts';
import { getToxicMaterials } from '../engine/guardrails';
import { buildCitationUrl } from '../engine/citation';
import type { UnitSystem } from '../engine/types';

const TYPE_ICONS: Record<string, React.FC<{ className?: string }>> = {
  formula: () => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 00.293.707V19a2 2 0 002 2h4a2 2 0 002-2v-5.586a1 1 0 00-.293-.707l-5.414-5.414a1 1 0 00-.707-.293H7a2 2 0 01-2-2V5a2 2 0 012-2z" /></svg>,
  herb: () => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>,
  acupoint: () => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 2-5 2-5s2 3 2 5c0 2-2 5-2 5" /></svg>,
  prescription: () => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>,
  tiaowen: () => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" /></svg>,
  case: () => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>,
};

const TYPE_LABELS: Record<string, string> = {
  formula: '方剂', herb: '中药', acupoint: '穴位',
  prescription: '处方', tiaowen: '条文', case: '医案',
};

const TABLE_MAP: Record<string, string> = {
  formula: 'formula', herb: 'herb', acupoint: 'acupoint',
  prescription: 'prescription', tiaowen: 'tiaowen', case: 'case_',
};

// 类型级单位适用面：source_path 只有 data/*.json 时，仍按业务类型精确提示台制/古制。
const TYPE_UNIT_LABELS: Record<string, string[]> = {
  formula: ['方剂讲解', '方剂', '临床医案'],
  herb: ['本草', '药材', '神农本草经'],
  acupoint: ['针灸讲义', '针灸'],
  case: ['临床医案'],
  tiaowen: ['伤寒论', '金匮要略', '黄帝内经', '神农本草经'],
  prescription: ['针灸讲义', '针灸'],
};

function formatJsonValue(value: unknown): string {
  if (typeof value !== 'string') return String(value ?? '');
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.join('、');
    return String(parsed);
  } catch {
    return value;
  }
}

function entityRawText(detail: Record<string, unknown>): string {
  return JSON.stringify(detail ?? {});
}

function applicableUnitSystems(type: string, detail: Record<string, unknown>): UnitSystem[] {
  const raw = entityRawText(detail);
  const typeLabels = TYPE_UNIT_LABELS[type] ?? [];
  return getUnits().systems.filter((system) => {
    if (system.id === 'processing') return false;
    if (system.id === 'non_weight') {
      return ['formula', 'herb', 'tiaowen', 'case'].includes(type);
    }
    return Boolean(system.applies_to?.some((label) => raw.includes(label) || typeLabels.includes(label)));
  });
}

function processingWarnings(detail: Record<string, unknown>): string[] {
  const raw = entityRawText(detail);
  const toxicHit = getToxicMaterials().some((material) => raw.includes(material));
  const processingHit = ['生附子', '炮附子', '生乌头', '制川乌', '附子', '乌头', '草乌', '天雄'].some((term) => raw.includes(term));
  if (!toxicHit && !processingHit) return [];
  const processing = getUnits().systems.find((system) => system.id === 'processing');
  return (processing?.items ?? []).map((item) => item.warning);
}

export function EntityDetail() {
  const { type, id } = useParams<{ type: string; id: string }>();
  const navigate = useNavigate();
  const { warning } = useToaster();
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [related, setRelated] = useState<Array<{ loc: string; heading: string; text: string }>>([]);

  useEffect(() => {
    let mounted = true;
    if (!type || !id || !TABLE_MAP[type]) {
      if (mounted) {
        setError('未知实体类型');
        setLoading(false);
      }
      return;
    }

    (async () => {
      try {
        const table = TABLE_MAP[type];
        const idField = type === 'formula' ? 'id' : 'rowid';
        const row = await queryOne<Record<string, unknown>>(
          `SELECT * FROM ${table} WHERE ${idField} = ?`,
          [id],
        );
        if (!mounted) return;
        if (!row) throw new Error('未找到该实体');
        setDetail(row);
        // 相关经典条文与倪师讲稿：检索 chunk_base 中提及该实体的关键段落，支持一键跳入前后文阅读。
        const entityName = String(row.name ?? row.heading ?? '');
        if (entityName) {
          const like = `%${entityName}%`;
          const chunks = await execQuery<{ loc: string; heading: string; text: string }>(
            `SELECT loc, heading, text FROM chunk_base WHERE text LIKE ? OR heading LIKE ? LIMIT 8`,
            [like, like],
          );
          if (mounted) setRelated(chunks);
        }
      } catch (err) {
        if (!mounted) return;
        setError(err instanceof Error ? err.message : String(err));
        warning('加载详情失败: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [type, id, warning]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }
  if (!detail || !type) {
    return (
      <div className="text-center py-16 text-gray-500">
        <p>{error || '未找到该实体'}</p>
        <button onClick={() => navigate(-1)} className="btn-secondary mt-4">返回上一页</button>
      </div>
    );
  }

  const TypeIcon = TYPE_ICONS[type] || (() => <svg className="w-10 h-10 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" /></svg>);
  const typeLabel = TYPE_LABELS[type] || type;
  const unitSystems = applicableUnitSystems(type, detail);
  const toxicBanner = getContraindications().toxic_notice;
  const processingWarningsList = processingWarnings(detail);
  const raw = entityRawText(detail);
  const locText = String(detail.loc || '');
  const caseNo = Number(detail.no || 0);
  const showToxicBanner = getToxicMaterials().some((material) => raw.includes(material)) || processingWarningsList.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <button onClick={() => navigate(-1)} className="btn-ghost p-2" aria-label="返回">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
        </button>
        <div className="flex items-center gap-3">
          <TypeIcon className="w-10 h-10 text-primary-600" aria-hidden="true" />
          <div>
            <span className="badge-primary text-sm mr-2">{typeLabel}</span>
            <h1 className="text-2xl font-bold text-gray-900">{String(detail.name || detail.heading || '未命名')}</h1>
          </div>
        </div>
      </div>

      {showToxicBanner && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-red-800" role="alert">
          <div className="flex items-start gap-3">
            <svg className="w-6 h-6 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77-1.333.192 3 1.732 3z" /></svg>
            <div className="space-y-2 text-sm">
              <div>{toxicBanner}</div>
              {processingWarningsList.map((text, idx) => (
                <div key={idx} className="pl-2 border-l-2 border-red-300">{text}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      {unitSystems.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-amber-800">
          <div className="flex items-start gap-3">
            <svg className="w-5 h-5 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            <div className="space-y-1 text-sm">
              {unitSystems.map((system) => (
                <div key={system.id}>
                  <strong>【{system.name}】</strong> {system.desc}
                  {system.units && <span>（{system.units.join('、')} 原样展示）</span>}
                  <div className="text-amber-700">{system.note}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {renderFields(detail, type)}
        <div className="lg:col-span-2">
          <h3 className="font-semibold text-gray-900 mb-3">原文内容 / 溯源</h3>
          <div className="bg-gray-50 rounded-xl p-4 max-h-96 overflow-y-auto font-serif text-sm leading-relaxed whitespace-pre-wrap border border-gray-200">
            {String(detail.text || detail.explanation || detail.clinical_notes || detail.description || detail.treatment_principle || '暂无原文内容')}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4 text-sm text-gray-500">
            <span>来源：{String(detail.source_path || detail.book || detail.category || '未知')}</span>
            {locText ? <span>定位：{locText}</span> : null}
            {caseNo ? <span>案例编号：第{caseNo}例</span> : null}
          </div>
        </div>
      </div>

      <div className="bg-gray-50 border-t border-gray-200 rounded-b-2xl p-4 text-center text-xs text-gray-500">
        {getDisclaimer()}
      </div>

      {/* 相关经典条文与倪师讲稿：提及该实体的关键段落，一键跳入 SourceView 前后文阅读 */}
      {related.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold text-gray-900">相关经典条文与倪师讲稿</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {related.map((chunk) => (
              <Link
                key={chunk.loc}
                to={buildCitationUrl({ type: 'chunk', loc: chunk.loc, chunk_id: chunk.loc, heading: chunk.heading })}
                className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm transition-all hover:shadow-md"
              >
                <div className="text-xs text-gray-500">{chunk.loc}</div>
                <div className="mt-1 text-sm text-gray-900 line-clamp-2 whitespace-pre-wrap">{chunk.text.slice(0, 120)}</div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function renderFields(detail: Record<string, unknown>, type: string): React.ReactElement[] {
  const fieldConfigs: Record<string, Array<{ key: string; label: string; format?: (v: unknown) => string }>> = {
    formula: [
      { key: 'name', label: '方名' }, { key: 'alias', label: '别名' },
      { key: 'meridian', label: '经络归属' }, { key: 'category', label: '分类' },
      { key: 'components', label: '组成', format: formatJsonValue },
      { key: 'indication', label: '主治' }, { key: 'contraindication', label: '禁忌' },
      { key: 'dosage_raw', label: '用法用量(原文单位，不换算)' }, { key: 'explanation', label: '方解' },
      { key: 'keywords', label: '关键词', format: formatJsonValue },
    ],
    herb: [
      { key: 'name', label: '药名' }, { key: 'original', label: '原名' },
      { key: 'action', label: '功效' }, { key: 'dosage_raw', label: '用量(原文单位，不换算)' },
      { key: 'clinical_notes', label: '临床备注' }, { key: 'nature_category', label: '性味类别' },
      { key: 'flavor', label: '味' }, { key: 'meridians', label: '归经', format: formatJsonValue },
      { key: 'category', label: '分类' }, { key: 'historical_notes', label: '历史考证' },
      { key: 'herb_comparisons', label: '药物比较', format: formatJsonValue },
      { key: 'nature', label: '性' },
    ],
    acupoint: [
      { key: 'name', label: '穴名' }, { key: 'meridian', label: '所属经络' },
      { key: 'attribute', label: '属性' }, { key: 'description', label: '描述' },
      { key: 'location_raw', label: '定位(原文)' }, { key: 'needling_raw', label: '针法(原文)' },
      { key: 'moxibustion_raw', label: '灸法(原文)' }, { key: 'clinical_notes', label: '临床备注' },
      { key: 'contraindication', label: '禁忌' },
    ],
    prescription: [
      { key: 'category', label: '类别' }, { key: 'name', label: '名称' },
      { key: 'main_points', label: '主穴' }, { key: 'supplement_points', label: '配穴' },
      { key: 'notes', label: '备注' }, { key: 'explanation', label: '说明' },
    ],
    tiaowen: [
      { key: 'book', label: '书籍' }, { key: 'heading', label: '标题' },
      { key: 'formula_hint', label: '方证提示' }, { key: 'songben_no', label: '宋本条号' },
      { key: 'text', label: '条文原文' },
    ],
    case: [
      { key: 'no', label: '案例编号' }, { key: 'date', label: '日期' },
      { key: 'patient', label: '患者' }, { key: 'tcm_diagnosis', label: '中医诊断' },
      { key: 'pathogenesis', label: '病机' }, { key: 'western_bg', label: '西医背景' },
      { key: 'formula_text', label: '用方' }, { key: 'acupoint_text', label: '用穴' },
      { key: 'treatment_principle', label: '治疗原则' }, { key: 'outcome', label: '预后' },
      { key: 'life_advice', label: '生活建议' }, { key: 'nihaixia_view', label: '倪师观点' },
      { key: 'sidecare', label: '四诊记录', format: formatJsonValue },
    ],
  };

  const fields = fieldConfigs[type] || [];
  const nodes: React.ReactElement[] = [];
  for (const { key, label, format } of fields) {
    const value = detail[key];
    if (value === undefined || value === null || value === '') continue;
    const display = format ? format(value) : String(value);
    nodes.push(
      <div key={key} className="bg-white rounded-2xl border border-[#e6e3da] p-4">
        <div className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">{label}</div>
        <div className="text-gray-900 whitespace-pre-wrap">{display}</div>
      </div>,
    );
  }
  return nodes;
}
