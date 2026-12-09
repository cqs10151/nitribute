// 顶部导航栏：三段式居中布局（左：品牌 / 中：胶囊 Tab / 右：状态徽章）
// 复刻《循环单词记忆阁》草本米白卡片风；右侧不再重复放置「设置」按钮。
import { Link, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { getDatabaseInfo } from '../services/db';
import { hasLLMCredentials, getLLMConfig } from '../services/llm';

const navItems = [
  { path: '/', label: '首页' },
  { path: '/search', label: '检索' },
  { path: '/consult', label: '问诊' },
  { path: '/settings', label: '设置' },
] as const;

function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
    </svg>
  );
}

export function Header() {
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dbReady, setDbReady] = useState< boolean | null>(null);

  // 紧凑状态徽章：离线库就绪 + AI 配置状态（只读探测，失败不打扰）。
  useEffect(() => {
    let mounted = true;
    getDatabaseInfo()
      .then((info) => {
        if (mounted) setDbReady(info.backend === 'opfs' || info.backend === 'indexeddb-memory');
      })
      .catch(() => {
        if (mounted) setDbReady(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const llmConfig = getLLMConfig();
  const aiReady = hasLLMCredentials(llmConfig);

  return (
    <header className="no-print sticky top-0 z-40 w-full border-b border-[#e6e3da] bg-white/95 backdrop-blur-sm">
      <nav className="mx-auto max-w-5xl px-4" aria-label="主导航">
        {/* 桌面端：三段式居中（h-14 压缩辅助栏占比，让业务内容占视觉重心） */}
        <div className="hidden md:flex h-14 items-center justify-between">
          {/* 左：圆角绿底图标 + 品牌 + 副标题 */}
          <Link to="/" className="flex items-center gap-2.5" aria-label="致敬倪师 首页">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-600 text-white shadow-sm">
              <BrandMark className="h-5 w-5" />
            </span>
            <span className="flex flex-col leading-tight">
              <span className="font-serif font-bold text-gray-900">致敬倪师</span>
              <span className="text-[11px] text-gray-500">经典中医检索与辨证学习</span>
            </span>
          </Link>

          {/* 中：浅暖灰底槽包住 4 个胶囊 Tab，选中态纯白浮起 */}
          <div className="flex items-center rounded-full border border-[#e5e3da] bg-[#f0efe9] p-1">
            {navItems.map(({ path, label }) => (
              <Link
                key={path}
                to={path}
                className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
                  location.pathname === path
                    ? 'bg-white text-primary-700 shadow-sm'
                    : 'text-gray-600 hover:text-primary-700'
                }`}
              >
                {label}
              </Link>
            ))}
          </div>

          {/* 右：紧凑状态徽章 */}
          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
              dbReady ? 'bg-[#ecfdf5] text-[#16a34a]' : 'bg-gray-100 text-gray-500'
            }`}>
              <span className={`h-1.5 w-1.5 rounded-full ${dbReady ? 'bg-[#16a34a]' : 'bg-gray-400'}`} />
              {dbReady ? '离线库就绪' : '库加载中'}
            </span>
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
              aiReady ? 'bg-[#ecfdf5] text-[#16a34a]' : 'bg-gray-100 text-gray-500'
            }`}>
              <span className={`h-1.5 w-1.5 rounded-full ${aiReady ? 'bg-[#16a34a]' : 'bg-gray-400'}`} />
              {aiReady ? 'AI 已配置' : 'AI 未配置'}
            </span>
          </div>
        </div>

        {/* 移动端：品牌行 + 胶囊 Tab 行 + 折叠状态 */}
        <div className="md:hidden">
          <div className="flex h-14 items-center justify-between">
            <Link to="/" className="flex items-center gap-2" aria-label="致敬倪师 首页">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary-600 text-white">
                <BrandMark className="h-4 w-4" />
              </span>
              <span className="font-serif font-bold text-gray-900">致敬倪师</span>
            </Link>
            <button
              className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={mobileMenuOpen ? '关闭菜单' : '打开菜单'}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? (
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              ) : (
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
              )}
            </button>
          </div>
          <div className="flex items-center gap-1 rounded-full border border-[#e5e3da] bg-[#f0efe9] p-1 pb-2">
            {navItems.map(({ path, label }) => (
              <Link
                key={path}
                to={path}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex-1 rounded-full px-3 py-1.5 text-center text-sm font-medium transition-colors ${
                  location.pathname === path
                    ? 'bg-white text-primary-700 shadow-sm'
                    : 'text-gray-600'
                }`}
              >
                {label}
              </Link>
            ))}
          </div>
          <div className="flex items-center gap-2 pb-2">
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
              dbReady ? 'bg-[#ecfdf5] text-[#16a34a]' : 'bg-gray-100 text-gray-500'
            }`}>
              <span className={`h-1.5 w-1.5 rounded-full ${dbReady ? 'bg-[#16a34a]' : 'bg-gray-400'}`} />
              {dbReady ? '离线库就绪' : '库加载中'}
            </span>
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
              aiReady ? 'bg-[#ecfdf5] text-[#16a34a]' : 'bg-gray-100 text-gray-500'
            }`}>
              <span className={`h-1.5 w-1.5 rounded-full ${aiReady ? 'bg-[#16a34a]' : 'bg-gray-400'}`} />
              {aiReady ? 'AI 已配置' : 'AI 未配置'}
            </span>
          </div>
        </div>
      </nav>
    </header>
  );
}
