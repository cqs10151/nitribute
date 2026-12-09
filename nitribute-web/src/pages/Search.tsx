import { useState, useEffect, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useToaster } from '../components/Toaster';
import { unifiedSearch, getEntityCache } from '../engine/router';
import { getSynonyms } from '../engine/contracts';
import { buildCitationUrl } from '../engine/citation';
import { execQuery } from '../services/db';
import { Markdown } from '../components/Markdown';
import type { EntityCache, SearchHit } from '../engine/types';

const TYPE_LABELS: Record<string, string> = {
  herb: '中药', formula: '方剂', acupoint: '穴位',
  prescription: '处方', tiaowen: '条文', case: '医案', chunk: '语义',
};
const TYPE_COLORS: Record<string, string> = {
  herb: 'bg-green-100 text-green-800', formula: 'bg-red-100 text-red-800',
  acupoint: 'bg-amber-100 text-amber-800', prescription: 'bg-purple-100 text-purple-800',
  tiaowen: 'bg-sky-100 text-sky-800', case: 'bg-gray-100 text-gray-800',
  chunk: 'bg-gray-100 text-gray-800',
};

interface BrowseItem {
  id: string;
  name: string;
  meta: string;
  url: string;
}
interface BrowseCategory {
  key: string;
  label: string;
  count: number;
}

const SIX_JING = ['太阳', '阳明', '少阳', '太阴', '少阴', '厥阴'];
const ZHIFA_CATEGORIES = [
  '解表剂', '温里剂', '清热剂', '清热化痰剂', '泻下剂', '和解剂', '化痰剂',
  '理气剂', '祛湿剂', '祛风剂', '补益剂', '安神剂', '止血剂', '活血化瘀剂',
  '消食剂', '驱虫剂', '寒热并用剂', '温通开膈剂', '外用剂',
];
const TWELVE_JING = ['肺经', '大肠经', '胃经', '脾经', '心经', '小肠经', '膀胱经', '肾经', '心包经', '三焦经', '胆经', '肝经'];
const BOOK_LABELS: Record<string, string> = { '人纪针灸': '针灸' };

/** 穴位全称规范聚合：手太阴肺经→肺经、足太阳膀胱经→膀胱经、任脉/督脉/经外奇穴保留。 */
function canonicalMeridian(full: string): string {
  if (full.includes('任脉')) return '任脉';
  if (full.includes('督脉')) return '督脉';
  if (full.includes('经外奇穴') || full.includes('奇穴')) return '经外奇穴';
  const m = full.match(/(肺|大肠|胃|脾|心|小肠|膀胱|肾|心包|三焦|胆|肝)经/);
  return m ? m[1] + '经' : full;
}

/** 中药归经规范聚合：数据库存 ["肺"] 形态，补「经」后缀。 */
function canonicalHerbMeridian(raw: string): string {
  const term = raw.endsWith('经') ? raw : raw + '经';
  return TWELVE_JING.includes(term) ? term : raw;
}

/** 分类浏览：按现有 kb.sqlite3 表字段动态查询收敛的分类导航与实体列表。 */
async function loadBrowse(type: string): Promise<{ categories: BrowseCategory[]; items: BrowseItem[] }> {
  if (type === 'formula') {
    const rows = await execQuery<{ id: string; name: string; meridian: string; category: string }>(
      'SELECT id, name, meridian, category FROM formula ORDER BY name',
    );
    const items = rows.map((r) => ({
      id: r.id, name: r.name, meta: [r.meridian, r.category].filter(Boolean).join(' · '),
      url: `/entity/formula/${encodeURIComponent(r.id)}`,
    }));
    const cats: Record<string, number> = {};
    // 六经胶囊：meridian 首段合并计数（消除“太阳/膀胱”碎片与两个“太阳”）
    for (const r of rows) {
      const first = (r.meridian || '').split('/')[0];
      if (SIX_JING.includes(first)) cats[first] = (cats[first] ?? 0) + 1;
    }
    for (const r of rows) {
      if ((r.category || '').startsWith('金匮')) cats['金匮杂病'] = (cats['金匮杂病'] ?? 0) + 1;
      if (ZHIFA_CATEGORIES.includes(r.category || '')) cats['治法分类'] = (cats['治法分类'] ?? 0) + 1;
      if (r.category === '倪海厦经验方') cats['倪海厦经验方'] = (cats['倪海厦经验方'] ?? 0) + 1;
    }
    const order = ['全部', ...SIX_JING, '金匮杂病', '治法分类', '倪海厦经验方'];
    const categories = order.filter((key) => key === '全部' || cats[key]).map((key) => ({
      key, label: key, count: key === '全部' ? items.length : (cats[key] ?? 0),
    }));
    return { categories, items };
  }
  if (type === 'herb') {
    const rows = await execQuery<{ rowid: number; name: string; meridians: string; category: string }>(
      'SELECT rowid, name, meridians, category FROM herb ORDER BY name',
    );
    const parsed = rows.map((r) => {
      let meridians: string[] = [];
      try { meridians = (JSON.parse(r.meridians ?? '[]') as string[]).map(canonicalHerbMeridian); } catch { /* ignore */ }
      return { rowid: r.rowid, name: r.name, meridians, category: r.category };
    });
    const items = parsed.map((r) => ({
      id: String(r.rowid), name: r.name,
      meta: [...r.meridians, r.category].filter(Boolean).join(' · '),
      url: `/entity/herb/${encodeURIComponent(r.rowid)}`,
    }));
    const cats: Record<string, number> = {};
    for (const r of parsed) {
      for (const m of r.meridians) if (TWELVE_JING.includes(m)) cats[m] = (cats[m] ?? 0) + 1;
      if (r.category) cats[`分类:${r.category}`] = (cats[`分类:${r.category}`] ?? 0) + 1;
    }
    const categories = [
      { key: '全部', label: '全部', count: items.length },
      ...TWELVE_JING.map((key) => ({ key, label: key, count: cats[key] ?? 0 })).filter((c) => c.count > 0),
      ...Object.entries(cats).filter(([key]) => key.startsWith('分类:')).map(([key, count]) => ({
        key, label: key.slice(3), count,
      })),
    ];
    return { categories, items };
  }
  if (type === 'acupoint') {
    const rows = await execQuery<{ rowid: number; name: string; meridian: string }>(
      'SELECT rowid, name, meridian FROM acupoint ORDER BY name',
    );
    const items = rows.map((r) => ({
      id: String(r.rowid), name: r.name,
      meta: canonicalMeridian(r.meridian || ''),
      url: `/entity/acupoint/${encodeURIComponent(r.rowid)}`,
    }));
    const cats: Record<string, number> = {};
    for (const r of rows) {
      const canonical = canonicalMeridian(r.meridian || '');
      if (canonical) cats[canonical] = (cats[canonical] ?? 0) + 1;
    }
    const categories = [
      { key: '全部', label: '全部', count: items.length },
      ...['任脉', '督脉', ...TWELVE_JING, '经外奇穴']
        .map((key) => ({ key, label: key, count: cats[key] ?? 0 }))
        .filter((c) => c.count > 0),
    ];
    return { categories, items };
  }
  if (type === 'tiaowen') {
    const rows = await execQuery<{ rowid: number; no: number; book: string; heading: string; source_path: string }>(
      'SELECT rowid, no, book, heading, source_path FROM tiaowen ORDER BY book, no',
    );
    const items = rows.map((r) => ({
      id: String(r.rowid), name: r.heading || `第${r.no}条`,
      meta: BOOK_LABELS[r.book] || r.book,
      // 原文跳转统一查询参数形式（loc 含 / 与 #，路径参数会失配回首页）
      url: `/source?loc=${encodeURIComponent(r.source_path)}`,
    }));
    const cats: Record<string, number> = {};
    for (const r of rows) {
      const label = BOOK_LABELS[r.book] || r.book;
      cats[label] = (cats[label] ?? 0) + 1;
    }
    const categories = [
      { key: '全部', label: '全部', count: items.length },
      ...Object.entries(cats).map(([key, count]) => ({ key, label: key, count })),
    ];
    return { categories, items };
  }
  if (type === 'case') {
    const rows = await execQuery<{ rowid: number; no: number; patient: string; tcm_diagnosis: string; formula_text: string }>(
      'SELECT rowid, no, patient, tcm_diagnosis, formula_text FROM case_ ORDER BY no',
    );
    const items = rows.map((r) => ({
      id: String(r.rowid),
      name: `第${r.no}例 ${r.patient || ''}`,
      meta: [r.tcm_diagnosis, r.formula_text].filter(Boolean).join(' · ').slice(0, 80),
      url: `/case/${encodeURIComponent(r.rowid)}`,
    }));
    return { categories: [], items };
  }
  return { categories: [], items: [] };
}

export function Search() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { warning } = useToaster();

  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [typeFilter, setTypeFilter] = useState(searchParams.get('type') || 'all');
  const [sourceFilter, setSourceFilter] = useState(searchParams.get('source') || 'all');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const [entityCache, setEntityCache] = useState<EntityCache | null>(null);

  // 分类浏览状态（无关键词 + 选定类型时展示分类导航与实体列表）
  const [browse, setBrowse] = useState<{ categories: BrowseCategory[]; items: BrowseItem[] } | null>(null);
  const [activeCategory, setActiveCategory] = useState('全部');
  const [browseLoading, setBrowseLoading] = useState(false);

  useEffect(() => {
    getEntityCache().then(setEntityCache).catch(() => setEntityCache(null));
  }, []);

  const doSearch = useCallback(async (q: string, type: string) => {
    if (!q.trim()) {
      setHits([]);
      return;
    }
    setLoading(true);
    try {
      const cache = entityCache ?? undefined;
      const results = await unifiedSearch(q, 20, cache, { typeFilter: type });
      setHits(results);
      setSources([...new Set(results.map((h) => h.source))].sort());
    } catch (err) {
      warning('检索失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setLoading(false);
    }
  }, [entityCache, warning]);

  useEffect(() => {
    const q = searchParams.get('q') || '';
    const type = searchParams.get('type') || 'all';
    const src = searchParams.get('source') || 'all';
    setQuery(q);
    setTypeFilter(type);
    setSourceFilter(src);
    setActiveCategory('全部');
    if (q) {
      setBrowse(null);
      void doSearch(q, type);
    } else if (type !== 'all') {
      // 六大入口：分类浏览 + 检索一体，直接展示分类导航与实体列表
      setHits([]);
      setBrowseLoading(true);
      loadBrowse(type)
        .then((data) => {
          setBrowse(data);
          setSources([...new Set(data.items.map((i) => i.meta.split(' · ')[0]).filter(Boolean))].sort());
        })
        .catch((err) => warning('分类浏览加载失败: ' + (err instanceof Error ? err.message : String(err))))
        .finally(() => setBrowseLoading(false));
    } else {
      setBrowse(null);
      setHits([]);
    }
  }, [searchParams, doSearch, warning]);

  const updateParams = (q: string, type: string, source: string) => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (type && type !== 'all') params.set('type', type);
    if (source && source !== 'all') params.set('source', source);
    setSearchParams(params, { replace: false });
  };

  const handleSearch = (rawQuery: string) => {
    updateParams(rawQuery, typeFilter, sourceFilter);
  };

  const clearFilters = () => {
    setTypeFilter('all');
    setSourceFilter('all');
    updateParams(query, 'all', 'all');
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        (document.getElementById('search-input') as HTMLInputElement)?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const filteredHits = hits.filter((h) => {
    if (typeFilter !== 'all' && h.type !== typeFilter) return false;
    if (sourceFilter !== 'all' && h.source !== sourceFilter) return false;
    return true;
  });

  const matchedSynonym = query.trim()
    ? Object.entries(getSynonyms()).find(([key, values]) => query.includes(key) && values.length > 0)
    : undefined;

  const browseItems = browse
    ? browse.items.filter((item) => {
        if (activeCategory === '全部') return true;
        // 六经/归经等胶囊按 meta 首段匹配；“全部”不过滤
        return item.meta.includes(activeCategory) || item.name.includes(activeCategory);
      })
    : [];

  return (
    <div className="space-y-6">
      {/* 第一行：完整搜索框 + 内嵌搜索按钮（修复文字竖排换行与按钮偏移） */}
      <section className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm">
        <div className="flex gap-3">
          <div className="relative flex-1 min-w-0">
            <input
              id="search-input"
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && e.currentTarget.value.trim()) handleSearch(e.currentTarget.value);
              }}
              placeholder="输入症状、方名、药名、穴位、条文... (Ctrl+K 聚焦)"
              className="w-full rounded-xl border-2 border-[#e6e3da] bg-[#f8f7f2] px-5 py-3 pr-12 text-base placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-100"
            />
            <button
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-xl bg-primary-600 px-4 py-2 font-medium text-white shadow-sm transition-colors hover:bg-primary-700"
              onClick={() => handleSearch(query)}
              disabled={loading}
            >
              {loading ? '搜索中...' : '搜索'}
            </button>
          </div>
        </div>
        {/* 第二行：类型/来源下拉 + 清除按钮（whitespace-nowrap shrink-0，不再挤压搜索框） */}
        <div className="mt-3 flex items-center gap-2 whitespace-nowrap shrink-0">
          <select
            value={typeFilter}
            onChange={e => {
              const next = e.target.value;
              setTypeFilter(next);
              updateParams(query, next, sourceFilter);
            }}
            className="input px-3 py-2 text-sm min-w-[140px]"
          >
            <option value="all">全部类型</option>
            <option value="formula">方剂</option>
            <option value="herb">中药</option>
            <option value="acupoint">穴位</option>
            <option value="prescription">处方</option>
            <option value="tiaowen">条文</option>
            <option value="case">医案</option>
            <option value="chunk">语义检索</option>
          </select>
          <select
            value={sourceFilter}
            onChange={e => {
              const next = e.target.value;
              setSourceFilter(next);
              updateParams(query, typeFilter, next);
            }}
            className="input px-3 py-2 text-sm min-w-[140px]"
          >
            <option value="all">全部来源</option>
            {sources.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          {(typeFilter !== 'all' || sourceFilter !== 'all') && (
            <button onClick={clearFilters} className="btn-ghost px-3 py-2 text-sm">清除筛选</button>
          )}
        </div>

        {matchedSynonym && (
          <p className="mt-2 text-sm text-primary-700 bg-primary-50 rounded-lg p-2">
            💡 检测到口语「{matchedSynonym[0]}」，已自动扩展同义词：{matchedSynonym[1].slice(0, 3).join('、')}{matchedSynonym[1].length > 3 ? '...' : ''}
          </p>
        )}
      </section>

      {/* 分类浏览模式：六大入口直接展示分类导航 + 实体列表 + 关键词二次过滤 */}
      {browse && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setActiveCategory('全部')}
              className={`rounded-full px-3 py-1 text-sm transition-colors ${activeCategory === '全部' ? 'bg-primary-600 text-white' : 'bg-[#f0efe9] text-gray-700 hover:bg-primary-100'}`}
            >
              全部 {browse.items.length}
            </button>
            {browse.categories.map((cat) => (
              <button
                key={cat.key}
                onClick={() => setActiveCategory(cat.label)}
                className={`rounded-full px-3 py-1 text-sm transition-colors ${activeCategory === cat.label ? 'bg-primary-600 text-white' : 'bg-[#f0efe9] text-gray-700 hover:bg-primary-100'}`}
              >
                {cat.label} {cat.count}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {browseItems.map((item) => (
              <Link
                key={item.id}
                to={item.url}
                className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm transition-all hover:shadow-md"
              >
                <h3 className="font-semibold text-gray-900">{item.name}</h3>
                <p className="mt-1 text-xs text-gray-500">{item.meta || '—'}</p>
              </Link>
            ))}
            {browseItems.length === 0 && (
              <div className="col-span-full rounded-2xl border border-[#e6e3da] bg-white p-6 text-center">
                <p className="text-gray-600">当前分类下无此独立条目（可能散见于经典条文与讲稿中）。</p>
                {activeCategory !== '全部' && (
                  <button
                    onClick={() => updateParams(activeCategory, 'all', 'all')}
                    className="btn-primary mt-3"
                  >
                    在全库经典条文与讲稿中搜「{activeCategory}」
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {browseLoading && (
        <div className="py-12 text-center text-gray-500">正在加载分类浏览...</div>
      )}

      {/* 检索结果模式 */}
      {!browse && !browseLoading && (
        <>
          <div className="flex items-center justify-between text-sm text-gray-600">
            <span>{hits.length > 0 ? `共 ${hits.length} 条结果，显示 ${filteredHits.length} 条` : '暂无结果'}</span>
            {filteredHits.length > 0 && hits.length !== filteredHits.length && (
              <button onClick={clearFilters} className="text-primary-600 hover:underline">清除筛选显示全部</button>
            )}
          </div>

          <section className="space-y-3">
            {filteredHits.length === 0 && query ? (
              <div className="py-12 text-center text-gray-500">
                <p className="text-gray-600">未找到匹配「{query}」的内容</p>
                <p className="mt-1 text-sm">尝试缩短关键词、使用同义词、或切换为「语义检索」模式</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredHits.map((hit, i) => (
                  <SearchResultCard key={hit.chunk_id || i} hit={hit} index={i + 1} />
                ))}
              </div>
            )}

            {!query && (
              <div className="py-16 text-center text-gray-500">
                <p className="text-lg">开始您的检索之旅</p>
                <p className="mt-1">输入症状描述、方剂名称、药材名、穴位、或经典条文关键词</p>
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {['麻黄汤', '黄芩', '隐白', '恶寒 无汗', '寒热往来', '桂枝汤'].map((q) => (
                    <button key={q} onClick={() => handleSearch(q)} className="rounded-full bg-primary-100 px-4 py-2 text-sm text-primary-700 hover:bg-primary-200 transition">
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function SearchResultCard({ hit, index }: { hit: SearchHit; index: number }) {
  const typeLabel = TYPE_LABELS[hit.type] || hit.type;
  const typeColor = TYPE_COLORS[hit.type] || 'bg-gray-100 text-gray-800';
  const displayScore = Number(hit.final_score ?? hit.score ?? 0);

  return (
    <article className="rounded-2xl border border-[#e6e3da] bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
      <div className="flex flex-col sm:flex-row sm:items-start gap-4">
        <div className="flex flex-col items-center sm:flex-none w-12 shrink-0">
          <span className="text-2xl font-bold text-gray-300 group-hover:text-primary-500 transition">{index}</span>
          <span className={`mt-1 inline-block px-2 py-0.5 text-xs font-medium rounded-full ${typeColor}`}>
            {typeLabel}
          </span>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-3 mb-2">
            <h3 className="font-semibold text-gray-900 text-lg line-clamp-1">{hit.heading}</h3>
            <span className="text-xs text-gray-500 whitespace-nowrap">{hit.source}</span>
          </div>

          <p className="text-gray-600 text-sm line-clamp-3 mb-3">
            <Markdown text={hit.text} />
          </p>

          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
            <span className="px-2 py-0.5 bg-gray-100 rounded">溯源: {hit.loc}</span>
            {hit.chunk_id && (
              <Link to={buildCitationUrl(hit)} className="text-primary-600 hover:underline">
                原文直达 →
              </Link>
            )}
            {hit.is_oral_hit && hit.treatment && (
              <span className="px-2 py-0.5 bg-primary-50 text-primary-700 rounded">治法参考：{hit.treatment}</span>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end sm:flex-none w-16 shrink-0">
          <div className="text-right">
            <span className="text-lg font-bold text-primary-600">{displayScore.toFixed(1)}</span>
            <span className="block text-xs text-gray-400">相关度</span>
          </div>
        </div>
      </div>
    </article>
  );
}
