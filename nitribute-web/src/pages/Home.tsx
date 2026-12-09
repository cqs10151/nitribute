// 首页：六大入口 + 全局搜索 + 近期历史
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

const entryCards = [
  { path: '/search?type=formula', label: '方剂库', desc: '313 首经方·主治·组成·倪师讲解', icon: FormulaIcon, tint: 'bg-red-50', iconBg: 'bg-red-500' },
  { path: '/search?type=herb', label: '中药库', desc: '466 味药材·性味·归经·炮制·毒性', icon: HerbIcon, tint: 'bg-green-50', iconBg: 'bg-green-600' },
  { path: '/search?type=acupoint', label: '穴位库', desc: '401 经穴·定位·针灸·倪师奇穴', icon: AcupointIcon, tint: 'bg-amber-50', iconBg: 'bg-amber-500' },
  { path: '/search?type=tiaowen', label: '条文研读', desc: '1314 条经典原文·伤寒/金匮/内经/本草/针灸', icon: BookIcon, tint: 'bg-sky-50', iconBg: 'bg-sky-500' },
  { path: '/search?type=case', label: '医案库', desc: '1447 例倪师临床医案·四诊·用方·用穴', icon: CaseIcon, tint: 'bg-violet-50', iconBg: 'bg-violet-500' },
  { path: '/consult', label: '多轮问诊', desc: '症状追问·六经定位·病机·候选方证·可核验引用', icon: ConsultIcon, tint: 'bg-orange-50', iconBg: 'bg-orange-500' },
] as const;

function FormulaIcon({ className }: { className?: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 00.293.707V19a2 2 0 002 2h4a2 2 0 002-2v-5.586a1 1 0 00-.293-.707l-5.414-5.414a1 1 0 00-.707-.293H7a2 2 0 01-2-2V5a2 2 0 012-2z" /></svg>;
}
function HerbIcon({ className }: { className?: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>;
}
function AcupointIcon({ className }: { className?: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 2-5 2-5s2 3 2 5c0 2-2 5-2 5" /></svg>;
}
function BookIcon({ className }: { className?: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" /></svg>;
}
function CaseIcon({ className }: { className?: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>;
}
function ConsultIcon({ className }: { className?: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>;
}

export function Home() {
  const navigate = useNavigate();
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('recentSearches') || '[]'); } catch { return []; }
  });

  const handleSearch = (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query) return;
    const next = [query, ...recentSearches.filter((item) => item !== query)].slice(0, 10);
    setRecentSearches(next);
    localStorage.setItem('recentSearches', JSON.stringify(next));
    navigate(`/search?q=${encodeURIComponent(query)}`);
  };

  return (
    <div className="space-y-8">
      {/* 顶部简洁标题卡：暖米白底上的纯白大卡片 + 居中搜索 */}
      <section className="rounded-2xl border border-[#e6e3da] bg-white p-6 shadow-sm">
        <div className="mx-auto max-w-3xl">
          <h1 className="mb-2 text-center text-2xl font-bold text-gray-900">致敬倪师 · 经典中医学习</h1>
          <p className="mb-6 text-center text-gray-600">离线优先 · 六经/方剂/中药/穴位/条文/医案全库检索 · AI 辨证辅助</p>

          <div className="relative">
            <input
              id="home-search-input"
              type="text"
              placeholder="输入症状、方名、药名、穴位、条文关键词... (支持：问药 黄芩 / 问穴 三毛 / 原文 恶寒)"
              className="w-full rounded-xl border-2 border-[#e6e3da] bg-[#f8f7f2] px-5 py-4 pr-12 text-base placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-100"
              onKeyDown={e => {
                if (e.key === 'Enter') handleSearch((e.target as HTMLInputElement).value);
              }}
              autoFocus
            />
            <button
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-xl bg-primary-600 px-4 py-2 font-medium text-white shadow-sm transition-colors hover:bg-primary-700"
              onClick={() => handleSearch((document.getElementById('home-search-input') as HTMLInputElement | null)?.value || '')}
            >
              搜索
            </button>
          </div>
        </div>
      </section>

      <section>
        <h2 className="mb-4 text-xl font-semibold text-gray-900">六大核心入口</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {entryCards.map(({ path, label, desc, icon: Icon, tint, iconBg }) => (
            <Link
              key={path}
              to={path}
              className="group relative flex flex-col rounded-2xl border border-[#e6e3da] bg-white p-6 shadow-sm transition-all duration-300 hover:shadow-lg"
            >
              <div className={`mb-4 flex h-12 w-12 items-center justify-center rounded-2xl ${tint}`}>
                <Icon className={`h-6 w-6 ${iconBg} text-white`} aria-hidden="true" />
              </div>
              <h3 className="mb-1 font-semibold text-gray-900">{label}</h3>
              <p className="flex-1 text-sm text-gray-600">{desc}</p>
              <span className="mt-4 inline-block text-sm font-medium text-primary-700 group-hover:underline">进入 →</span>
            </Link>
          ))}
        </div>
      </section>

      {recentSearches.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xl font-semibold text-gray-900">近期搜索</h2>
            <button
              className="text-sm text-gray-500 hover:text-primary-600"
              onClick={() => {
                localStorage.removeItem('recentSearches');
                setRecentSearches([]);
              }}
            >
              清空
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {recentSearches.map((q, i) => (
              <Link key={i} to={`/search?q=${encodeURIComponent(q)}`} className="rounded-full bg-[#f0efe9] px-3 py-1.5 text-sm text-gray-700 transition-colors hover:bg-primary-100 hover:text-primary-700">
                {q}
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="rounded-2xl bg-primary-50 p-6 text-center">
        <p className="text-gray-700">数据来源：倪海厦讲稿/医案/本草/针灸、《黄帝内经》《伤寒论》《金匮要略》《神农本草经》</p>
        <p className="text-sm text-gray-500">仅供学习研究参考，不构成医疗建议 · <Link to="/settings" className="underline hover:text-primary-700">API 设置</Link> · <a href={`${import.meta.env.BASE_URL || '/'}SOURCES.yaml`} className="underline hover:text-primary-700">授权声明</a></p>
      </section>
    </div>
  );
}
