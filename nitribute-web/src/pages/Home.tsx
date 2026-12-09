// 首页：六大入口 + 全局搜索 + 近期历史
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

const entryCards = [
  { path: '/search?type=formula', label: '方剂库', desc: '313 首经方·主治·组成·倪师讲解', icon: FormulaIcon, color: 'bg-red-500' },
  { path: '/search?type=herb', label: '中药库', desc: '466 味药材·性味·归经·炮制·毒性', icon: HerbIcon, color: 'bg-green-500' },
  { path: '/search?type=acupoint', label: '穴位库', desc: '401 经穴·定位·针灸·倪师奇穴', icon: AcupointIcon, color: 'bg-yellow-500' },
  { path: '/search?type=tiaowen', label: '条文研读', desc: '1314 条经典原文·伤寒/金匮/内经/本草/针灸', icon: BookIcon, color: 'bg-blue-500' },
  { path: '/search?type=case', label: '医案库', desc: '1447 例倪师临床医案·四诊·用方·用穴', icon: CaseIcon, color: 'bg-purple-500' },
  { path: '/consult', label: '多轮问诊', desc: '症状追问·六经定位·病机·候选方证·可核验引用', icon: ConsultIcon, color: 'bg-orange-500' },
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
      <section className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
        <div className="max-w-3xl mx-auto">
          <h1 className="text-2xl font-bold text-gray-900 mb-4 text-center">倪师致敬 · 经典中医学习</h1>
          <p className="text-gray-600 text-center mb-6">离线优先 · 六经/方剂/中药/穴位/条文/医案全库检索 · AI 辨证辅助</p>

          <div className="relative">
            <input
              id="home-search-input"
              type="text"
              placeholder="输入症状、方名、药名、穴位、条文关键词... (支持：问药 黄芩 / 问穴 三毛 / 原文 恶寒)"
              className="w-full px-5 py-4 pr-12 text-base border-2 border-gray-200 rounded-xl focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-200 bg-gray-50"
              onKeyDown={e => {
                if (e.key === 'Enter') handleSearch((e.target as HTMLInputElement).value);
              }}
              autoFocus
            />
            <button
              className="absolute right-3 top-1/2 -translate-y-1/2 btn-primary px-4 py-2"
              onClick={() => handleSearch((document.getElementById('home-search-input') as HTMLInputElement | null)?.value || '')}
            >
              搜索
            </button>
          </div>
        </div>
      </section>

      <section>
        <h2 className="text-xl font-semibold text-gray-900 mb-4">六大核心入口</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {entryCards.map(({ path, label, desc, icon: Icon, color }) => (
            <Link
              key={path}
              to={path}
              className={`group relative overflow-hidden rounded-2xl border border-gray-200 bg-white p-6 shadow-sm hover:shadow-lg transition-all duration-300 flex flex-col h-full ${color}/10`}
            >
              <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${color} text-white mb-4 group-hover:scale-110 transition-transform`}>
                <Icon className="w-6 h-6" aria-hidden="true" />
              </div>
              <h3 className="font-semibold text-gray-900 mb-1">{label}</h3>
              <p className="text-sm text-gray-600 flex-1">{desc}</p>
              <span className="mt-4 inline-block text-sm font-medium text-primary-700 group-hover:underline">进入 →</span>
            </Link>
          ))}
        </div>
      </section>

      {recentSearches.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3">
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
              <Link key={i} to={`/search?q=${encodeURIComponent(q)}`} className="px-3 py-1.5 bg-gray-100 rounded-full text-sm text-gray-700 hover:bg-primary-100 hover:text-primary-700 transition">
                {q}
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="bg-primary-50 rounded-2xl p-6 text-center">
        <p className="text-gray-700 mb-2">数据来源：倪海厦讲稿/医案/本草/针灸、《黄帝内经》《伤寒论》《金匮要略》《神农本草经》</p>
        <p className="text-sm text-gray-500">仅供学习研究参考，不构成医疗建议 · <Link to="/settings" className="underline hover:text-primary-700">API 设置</Link> · <a href="/SOURCES.yaml" className="underline hover:text-primary-700">授权声明</a></p>
      </section>
    </div>
  );
}
