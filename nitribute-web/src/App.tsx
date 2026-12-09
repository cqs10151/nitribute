import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Suspense, lazy, useEffect, useState } from 'react';
import { loadContracts, getIntentRules } from './engine/contracts';
import { getDatabase } from './services/db';
import { getEntityCache, initIntentRules } from './engine/router';
import { ToasterProvider } from './components/Toaster';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import './App.css';

const Home = lazy(() => import('./pages/Home').then(m => ({ default: m.Home })));
const Search = lazy(() => import('./pages/Search').then(m => ({ default: m.Search })));
const EntityDetail = lazy(() => import('./pages/EntityDetail').then(m => ({ default: m.EntityDetail })));
const Consult = lazy(() => import('./pages/Consult').then(m => ({ default: m.Consult })));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const SourceView = lazy(() => import('./pages/SourceView').then(m => ({ default: m.SourceView })));
const CaseDetail = lazy(() => import('./pages/CaseDetail').then(m => ({ default: m.CaseDetail })));

function LoadingFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface">
      <div className="text-center space-y-4">
        <div className="w-12 h-12 border-4 border-primary-500 border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-gray-600 text-sm">正在初始化知识库...</p>
      </div>
    </div>
  );
}

function ErrorFallback({ error }: { error: Error }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface p-8">
      <div className="text-center space-y-4 max-w-md">
        <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto">
          <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77-1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <h2 className="text-xl font-semibold text-gray-900">初始化失败</h2>
        <p className="text-gray-600">{error.message}</p>
        <button onClick={() => window.location.reload()} className="btn-primary mt-4">重新加载</button>
      </div>
    </div>
  );
}

/** GitHub Pages SPA fallback：404.html 以 ?p=/path 重定向回根，这里还原真实路径。 */
function RestorePath() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const restored = params.get('p');
    if (restored) {
      navigate(restored, { replace: true });
    }
  }, [location.search, navigate]);
  return null;
}

export default function App() {
  const [initialized, setInitialized] = useState(false);
  const [initError, setInitError] = useState<Error | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await loadContracts();
        const intentRules = getIntentRules();
        initIntentRules(intentRules);
        await getDatabase();
        // 预热 herb/formula/acupoint 实体缓存，避免首搜因 900+ 实体查询出现可感延迟。
        await getEntityCache();
        if (mounted) setInitialized(true);
      } catch (err) {
        if (mounted) setInitError(err instanceof Error ? err : new Error(String(err)));
      }
    })();
    return () => { mounted = false; };
  }, []);

  if (initError) return <ErrorFallback error={initError} />;
  if (!initialized) return <Suspense fallback={<LoadingFallback />}><LoadingFallback /></Suspense>;

  return (
    <ToasterProvider>
      {/* GitHub Pages 项目页部署在子路径（如 /nitribute/），basename 必须跟随 Vite base，
          否则路由与静态资源 404。RestorePath 负责把 404.html 传来的 ?p=/真实路径 还原。 */}
      <BrowserRouter basename={import.meta.env.BASE_URL || '/'}>
        <RestorePath />
        <div className="min-h-screen flex flex-col bg-surface">
          <Header />
          <main className="flex-1 w-full max-w-5xl mx-auto px-4 py-6">
            <Suspense fallback={<LoadingFallback />}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/search" element={<Search />} />
                <Route path="/entity/:type/:id" element={<EntityDetail />} />
                <Route path="/consult" element={<Consult />} />
                <Route path="/source" element={<SourceView />} />
                <Route path="/source/*" element={<SourceView />} />
                <Route path="/case/:id" element={<CaseDetail />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </main>
          <Footer />
        </div>
      </BrowserRouter>
    </ToasterProvider>
  );
}
