// 设置页面：LLM 配置 + Worker 反代 + 连通性测试 + CORS 诊断 + 数据管理
import { useEffect, useState } from 'react';
import { useToaster } from '../components/Toaster';
import { getDatabaseInfo, queryOne } from '../services/db';
import { testConnection, diagnoseCORSError, getLLMConfig, saveLLMConfig, hasLLMCredentials } from '../services/llm';
import type { LLMConfig } from '../engine/types';

export function Settings() {
  const { success, error, warning, info } = useToaster();
  const [config, setConfig] = useState<LLMConfig>(getLLMConfig());
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string; models?: string[] } | null>(null);
  const [dbInfo, setDbInfo] = useState<string>('检测中...');

  useEffect(() => {
    (async () => {
      try {
        const info = await getDatabaseInfo();
        const pageCount = await queryOne<{ page_count?: number }>('PRAGMA page_count');
        const pageSize = await queryOne<{ page_size?: number }>('PRAGMA page_size');
        const bytes = Number(pageCount?.page_count ?? 0) * Number(pageSize?.page_size ?? 0);
        setDbInfo(`${(bytes / 1024 / 1024).toFixed(1)} MB · backend=${info.backend} · cached=${info.cached}`);
      } catch {
        setDbInfo('未知');
      }
    })();
  }, []);

  const updateConfig = (patch: Partial<LLMConfig>) => {
    setConfig((previous) => ({ ...previous, ...patch }));
  };

  const handleSave = () => {
    saveLLMConfig(config);
    success('配置已保存');
  };

  const handleTest = async () => {
    if (!config.base_url.trim() || !config.model.trim()) {
      error('请填写完整的 base_url 和 model');
      return;
    }
    if (config.worker_proxy_enabled && !config.proxy_url?.trim()) {
      error('启用 Worker 反向代理时，必须填写 Worker URL');
      return;
    }
    if (!hasLLMCredentials(config)) {
      error('请填写 API Key（localhost 本地模型可留空）');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testConnection(config);
      setTestResult(result);
      if (result.ok) {
        success(`连通性测试通过！可用模型: ${result.models?.join(', ') || '未知'}`);
      } else {
        const diag = diagnoseCORSError(new Error(result.error || '未知错误'));
        error(`${diag.message}: ${diag.suggestion}`);
      }
    } catch (err) {
      const diag = diagnoseCORSError(err instanceof Error ? err : new Error(String(err)));
      error(`${diag.message}: ${diag.suggestion}`);
      setTestResult({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  const toggleWorkerProxy = (enabled: boolean) => {
    const next = { ...config, worker_proxy_enabled: enabled };
    setConfig(next);
    saveLLMConfig(next);
    info(enabled ? '已启用 Worker 反向代理（需填写已部署的 Worker URL）' : '已禁用 Worker 反向代理');
  };

  const clearCache = () => {
    if (window.confirm('确定清除所有本地缓存（历史记录、LLM 配置、Worker 配置）？此操作不可恢复。')) {
      localStorage.clear();
      setConfig(getLLMConfig());
      success('已清除所有本地数据，刷新页面生效');
    }
  };

  return (
    <div className="space-y-8 max-w-3xl mx-auto">
      <h1 className="text-2xl font-bold text-gray-900">设置</h1>

      <section className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
        <h2 className="text-xl font-semibold text-gray-900 mb-4 flex items-center gap-2">
          <svg className="w-5 h-5 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c-.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
          LLM 配置（OpenAI 兼容协议）
        </h2>
        <p className="text-sm text-gray-500 mb-4">支持任何 OpenAI 兼容接口（如 OpenAI、Azure、本地 vLLM/Ollama、OneAPI 等）。配置后可在问诊页启用「在线自证模式」。</p>

        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Base URL</label>
            <input
              type="url"
              value={config.base_url}
              onChange={e => updateConfig({ base_url: e.target.value })}
              placeholder="https://api.openai.com/v1"
              className="input"
            />
            <p className="mt-1 text-xs text-gray-500">必须以 /v1 结尾，例如：https://api.openai.com/v1 或 http://localhost:11434/v1</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">API Key</label>
            <input
              type="password"
              value={config.api_key}
              onChange={e => updateConfig({ api_key: e.target.value })}
              placeholder="sk-... 或留空（本地模型可无需 Key）"
              className="input"
            />
            <p className="mt-1 text-xs text-red-600">当前 API Key 仅加密浏览器同源存储（localStorage）；生产环境建议只填 Worker 反代地址，把 Key 放在 Worker 环境变量。</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Model</label>
            <input
              type="text"
              value={config.model}
              onChange={e => updateConfig({ model: e.target.value })}
              placeholder="gpt-4o-mini / gpt-4 / qwen2.5:7b 等"
              className="input"
            />
            <p className="mt-1 text-xs text-gray-500">需与 Base URL 对应的模型名称一致</p>
          </div>
          <div className="flex gap-3">
            <button onClick={handleSave} className="btn-primary" disabled={testing}>保存配置</button>
            <button onClick={handleTest} className="btn-secondary" disabled={testing}>
              {testing ? '测试中...' : '连通性测试'}
            </button>
          </div>
        </div>

        {testResult && (
          <div className={`mt-4 p-4 rounded-lg ${testResult.ok ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'} border`}>
            <div className="flex items-center gap-2">
              {testResult.ok ? (
                <svg className="w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
              ) : (
                <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              )}
              <span className="font-medium">{testResult.ok ? '连通性测试通过' : '连通性测试失败'}</span>
            </div>
            {testResult.error && <p className="mt-2 text-sm text-red-700">{testResult.error}</p>}
            {testResult.models?.length ? (
              <p className="mt-2 text-sm text-gray-600">可用模型: {testResult.models.join(', ')}</p>
            ) : null}
          </div>
        )}

        <div className="mt-6 pt-6 border-t border-gray-200">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(config.worker_proxy_enabled)}
              onChange={e => toggleWorkerProxy(e.target.checked)}
              className="w-4 h-4 text-primary-600 border-gray-300 rounded focus:ring-primary-500"
            />
            <div>
              <span className="font-medium text-gray-900">启用 Cloudflare Worker 反向代理（解决 CORS）</span>
              <p className="text-xs text-gray-500 mt-1">需自行部署 Worker（见 <a href="/worker-proxy.md" className="underline hover:text-primary-600">说明文档</a>），开启后请求将经由 Worker 转发，绕过浏览器 CORS 限制。iOS 原生端无此问题。</p>
            </div>
          </label>
          {config.worker_proxy_enabled && (
            <div className="mt-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">Worker URL</label>
              <input
                type="url"
                value={config.proxy_url || ''}
                onChange={e => updateConfig({ proxy_url: e.target.value })}
                placeholder="https://your-worker.your-subdomain.workers.dev"
                className="input"
              />
              <p className="mt-1 text-xs text-gray-500">反代应把 API Key 放在 Worker 环境变量；前端可不保存明文 Key。</p>
            </div>
          )}
        </div>
      </section>

      <section className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
        <h2 className="text-xl font-semibold text-gray-900 mb-4 flex items-center gap-2">
          <svg className="w-5 h-5 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4" /></svg>
          数据管理
        </h2>
        <p className="text-sm text-gray-500 mb-4">知识库文件：{dbInfo}（只读，不写入用户数据）</p>
        <div className="flex gap-3">
          <button onClick={clearCache} className="btn-danger">清除所有本地数据</button>
        </div>
        <p className="mt-2 text-xs text-gray-500">包括：历史记录、收藏夹、LLM 配置、Worker 设置。OPFS/IndexedDB 中的 SQLite 知识库不会被删除。</p>
      </section>

      <section className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
        <h2 className="text-xl font-semibold text-gray-900 mb-2">关于</h2>
        <div className="prose prose-sm max-w-none text-gray-600">
          <p><strong>倪师致敬 · 经典中医学习工具</strong></p>
          <p>版本：v2.2 (M0/M1 完成，M2 收口中) · 技术栈：React 19 + Vite 8 + TypeScript + Tailwind v4 + sqlite-wasm</p>
          <p>数据来源：倪海厦讲稿/医案/本草/针灸、《黄帝内经》《伤寒论》《金匮要略》《神农本草经》</p>
          <p>授权：仅个人学习与研究，非商业分发。详见 <a href="/SOURCES.yaml" className="underline hover:text-primary-600">SOURCES.yaml</a>。</p>
          <p className="mt-4"><strong>免责声明：</strong>本工具仅供学习研究参考，不构成诊断、处方或治疗建议，不可替代执业医师面诊。身体不适请及时线下就医。</p>
        </div>
      </section>
    </div>
  );
}
