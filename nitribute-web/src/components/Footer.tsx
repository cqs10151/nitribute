// 页脚：固定免责声明 + 数据来源授权
import { Link } from 'react-router-dom';
import { getDisclaimer } from '../engine/contracts';

const base = import.meta.env.BASE_URL || '/';

export function Footer() {
  return (
    <footer className="border-t border-gray-200 bg-gray-50 mt-auto">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <div className="grid gap-8 md:grid-cols-3">
          <div>
            <Link to="/" className="flex items-center gap-2 text-primary-700 font-serif font-bold text-xl" aria-label="倪师致敬 首页">
              <svg className="w-8 h-8 text-primary-600" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
              </svg>
              <span>倪师致敬</span>
            </Link>
            <p className="mt-3 text-sm text-gray-600 leading-relaxed">
              致敬倪海厦师承经方智慧 · 离线优先的中医经典检索与辨证学习工具
            </p>
            <div className="mt-4 text-xs text-gray-500 border-t border-gray-200 pt-4 space-y-1">
              <p><strong>【免责声明】</strong>{getDisclaimer().replace('【免责声明】', '').trim()}</p>
              <p>数据来源：倪海厦讲稿、医案、本草、针灸篇；《黄帝内经》《伤寒论》《金匮要略》《神农本草经》。</p>
              <p>授权：仅个人学习与研究，非商业分发。详见 <a href={`${base}SOURCES.yaml`} className="underline hover:text-primary-600">SOURCES.yaml</a>。</p>
            </div>
          </div>

          <div>
            <h3 className="font-semibold text-gray-900 mb-4">快速入口</h3>
            <ul className="space-y-2 text-sm text-gray-600">
              <li><Link to="/" className="hover:text-primary-600">首页·六大入口</Link></li>
              <li><Link to="/search" className="hover:text-primary-600">全局检索</Link></li>
              <li><Link to="/consult" className="hover:text-primary-600">多轮问诊</Link></li>
              <li><Link to="/search?type=formula" className="hover:text-primary-600">方剂库</Link></li>
              <li><Link to="/search?type=herb" className="hover:text-primary-600">中药库</Link></li>
              <li><Link to="/search?type=acupoint" className="hover:text-primary-600">穴位库</Link></li>
              <li><Link to="/search?type=tiaowen" className="hover:text-primary-600">条文研读</Link></li>
              <li><Link to="/search?type=case" className="hover:text-primary-600">医案库</Link></li>
            </ul>
          </div>

          <div>
            <h3 className="font-semibold text-gray-900 mb-4">安全与帮助</h3>
            <ul className="space-y-2 text-sm text-gray-600">
              <li><Link to="/search?q=%E9%99%84%E5%AD%90" className="hover:text-primary-600">毒性药材警示检索（附子/乌头）</Link></li>
              <li><Link to="/settings" className="hover:text-primary-600">API 设置与连通性测试</Link></li>
              <li><a href={`${base}worker-proxy.md`} className="hover:text-primary-600">Worker 反代/CORS 说明</a></li>
              <li><a href={`${base}SOURCES.yaml`} className="hover:text-primary-600">数据来源授权</a></li>
            </ul>
            <div className="mt-6 flex gap-4">
              <a href="https://github.com" target="_blank" rel="noopener noreferrer" aria-label="GitHub" className="text-gray-400 hover:text-primary-600">
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 0C5.374 0 0 5.373 0 12c0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.536-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.509 11.509 0 0112 5.803c1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576C20.566 21.797 24 17.3 24 12c0-6.627-5.373-12-12-12z" /></svg>
              </a>
            </div>
          </div>
        </div>

        <div className="mt-8 pt-8 border-t border-gray-200 text-center text-xs text-gray-500">
          <p>© 2024 倪师致敬项目 · 非商业学习用途 · 基于 React + Vite + TypeScript + Tailwind + sqlite-wasm 构建</p>
          <p className="mt-1">数据来源遵循 <a href={`${base}SOURCES.yaml`} className="underline hover:text-primary-600">SOURCES.yaml</a> 授权声明</p>
        </div>
      </div>
    </footer>
  );
}
