// LLM 服务：OpenAI 兼容流式调用 + Worker 反向代理 + 超时重试 + 连通性测试 + CORS 诊断
import type { LLMConfig, VerifyOutput } from '../engine/types';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamCallbacks {
  onChunk?: (text: string) => void;
  onDone?: (fullText: string) => void;
  onError?: (err: Error) => void;
}

export interface StreamOptions {
  temperature?: number;
  max_tokens?: number;
  timeoutMs?: number;
  retries?: number;
}

export class LLMError extends Error {
  status?: number;
  type: 'network' | 'cors' | 'timeout' | 'auth' | 'notfound' | 'http' | 'parse' | 'unknown';

  constructor(message: string, type: LLMError['type'], status?: number) {
    super(message);
    this.name = 'LLMError';
    this.type = type;
    this.status = status;
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RETRIES = 2;

export function getLLMConfig(): LLMConfig {
  let saved: Partial<LLMConfig> = {};
  try {
    const raw = globalThis.localStorage?.getItem('llmConfig');
    if (raw) saved = JSON.parse(raw) as Partial<LLMConfig>;
  } catch {
    saved = {};
  }
  const legacyWorker = globalThis.localStorage?.getItem('workerEnabled') === 'true';
  const legacyProxy = globalThis.localStorage?.getItem('workerProxyUrl') || '';
  return {
    base_url: saved.base_url || 'https://api.openai.com/v1',
    api_key: saved.api_key || '',
    model: saved.model || 'gpt-4o-mini',
    proxy_url: saved.proxy_url || legacyProxy,
    worker_proxy_enabled: Boolean(saved.worker_proxy_enabled ?? legacyWorker),
  };
}

export function saveLLMConfig(config: LLMConfig): void {
  globalThis.localStorage?.setItem('llmConfig', JSON.stringify(config));
  // 兼容旧版独立开关；新版本以 config.worker_proxy_enabled/proxy_url 为准。
  globalThis.localStorage?.setItem('workerEnabled', String(Boolean(config.worker_proxy_enabled)));
  if (config.proxy_url) globalThis.localStorage?.setItem('workerProxyUrl', config.proxy_url);
}

export function hasLLMCredentials(config: LLMConfig): boolean {
  const hasBase = Boolean(config.base_url?.trim());
  const hasModel = Boolean(config.model?.trim());
  const noKeyNeeded =
    Boolean(config.worker_proxy_enabled) ||
    /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]):/.test(config.base_url.trim());
  const hasKey = Boolean(config.api_key?.trim());
  return hasBase && hasModel && (hasKey || noKeyNeeded);
}

function stripTrailingSlash(url: string): string {
  return (url || '').replace(/\/+$/, '');
}

/** 优先使用已部署 Worker 反代；否则直连 OpenAI 兼容 base_url。 */
export function buildChatUrl(config: LLMConfig): string {
  if (config.worker_proxy_enabled && config.proxy_url?.trim()) {
    return `${stripTrailingSlash(config.proxy_url.trim())}/chat/completions`;
  }
  return `${stripTrailingSlash(config.base_url || '')}/chat/completions`;
}

export function buildModelsUrl(config: LLMConfig): string {
  if (config.worker_proxy_enabled && config.proxy_url?.trim()) {
    return `${stripTrailingSlash(config.proxy_url.trim())}/models`;
  }
  return `${stripTrailingSlash(config.base_url || '')}/models`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryable(err: unknown, status?: number): boolean {
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TypeError')) return true;
  return false;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; retries?: number } = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? DEFAULT_RETRIES;
  let lastError: unknown = null;
  let lastStatus = 0;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { ...init, signal: controller.signal });
      if (resp.ok) return resp;
      lastStatus = resp.status;
      if (!isRetryable(null, resp.status) || attempt === retries) {
        const errText = await resp.text().catch(() => '');
        throw new LLMError(`HTTP ${resp.status}: ${errText || resp.statusText}`, 'http', resp.status);
      }
    } catch (err) {
      lastError = err;
      if (!isRetryable(err) || attempt === retries) throw err;
    } finally {
      clearTimeout(timeoutId);
    }
    await sleep(300 * 2 ** attempt);
  }
  throw lastError instanceof Error ? lastError : new LLMError('LLM 请求失败', 'unknown', lastStatus);
}

/** 发起流式聊天完成请求。成功返回完整文本；失败回调 onError 后仍会 throw，便于页面降级。 */
export async function streamChatCompletion(
  config: LLMConfig,
  messages: LLMMessage[],
  callbacks: StreamCallbacks = {},
  options: StreamOptions = {},
): Promise<string> {
  const url = buildChatUrl(config);
  const payload = {
    model: config.model,
    messages,
    temperature: options.temperature ?? 0.3,
    max_tokens: options.max_tokens ?? 1500,
    stream: true,
  };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  try {
    const resp = await fetchWithRetry(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.api_key || ''}`,
      },
      body: JSON.stringify(payload),
    }, { timeoutMs, retries: options.retries ?? DEFAULT_RETRIES });
    if (!resp.body) throw new LLMError('响应体为空，无法流式读取', 'parse');

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let fullText = '';
    let buffer = '';
    let finishReason = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'data: [DONE]') continue;
        if (!trimmed.startsWith('data:')) continue;
        const dataText = trimmed.slice(5).trim();
        if (!dataText) continue;
        try {
          const data = JSON.parse(dataText);
          if (data.error) {
            throw new LLMError(
              String(data.error?.message || 'LLM 返回 error 对象'),
              'http',
              typeof data.error?.code === 'number' ? data.error.code : undefined,
            );
          }
          const delta = data.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            fullText += delta;
            callbacks.onChunk?.(delta);
          }
          if (data.choices?.[0]?.finish_reason) {
            finishReason = String(data.choices[0].finish_reason);
          }
          // finish_reason=length 说明 max_tokens 截断，JSON 很可能残缺——记录便于诊断。
          if (finishReason === 'length') {
            console.warn('[LLM] finish_reason=length：输出可能被 max_tokens 截断');
          }
        } catch (err) {
          if (err instanceof LLMError) throw err;
          // 单行 SSE 解析失败不阻断整个流。
        }
      }
    }
    callbacks.onDone?.(fullText);
    if (finishReason) console.info('[LLM] finish_reason=' + finishReason);
    return fullText;
  } catch (err) {
    const error = normalizeLLMError(err);
    callbacks.onError?.(error);
    throw error;
  }
}

/** 非流式连通性测试：先 GET /models；404/405 等不支持 /models 的服务自动降级为
 *  POST /chat/completions（max_tokens: 1）最小对话验证。保留 CORS/Auth/URL 分类诊断。 */
export async function testConnection(
  config: LLMConfig,
): Promise<{ ok: boolean; error?: string; models?: string[] }> {
  if (!config.base_url?.trim()) return { ok: false, error: '请填写 Base URL' };
  if (!config.model?.trim()) return { ok: false, error: '请填写 Model' };
  if (!config.worker_proxy_enabled && !/^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]):/.test(config.base_url.trim()) && !config.api_key?.trim()) {
    return { ok: false, error: '请填写 API Key（本地 localhost 模型可留空）' };
  }

  // 探针 1：GET /models（能列出模型是最理想的连通证明）。
  try {
    const resp = await fetchWithRetry(buildModelsUrl(config), {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.api_key || ''}` },
    }, { timeoutMs: 10_000, retries: 1 });
    if (resp.ok) {
      const data = await resp.json() as { data?: Array<{ id?: unknown }> };
      const models = (data.data ?? []).map((m) => String(m.id)).filter(Boolean);
      return { ok: true, models };
    }
    const status = resp.status;
    // 404/405：该服务不支持 /models（如部分网关仅暴露 chat），降级做最小对话验证。
    if (status !== 404 && status !== 405) {
      const errText = await resp.text().catch(() => '');
      const normalized = normalizeLLMError(new LLMError(`HTTP ${status}: ${errText || resp.statusText}`, 'http', status));
      return { ok: false, error: normalized.message };
    }
  } catch (err) {
    const normalized = normalizeLLMError(err);
    // 网络/CORS 类错误直接返回（降级聊天请求同样会失败）。
    if (normalized.type === 'cors' || normalized.type === 'timeout' || normalized.type === 'auth') {
      return { ok: false, error: normalized.message };
    }
  }

  // 探针 2：POST /chat/completions，max_tokens: 1 最小对话验证。
  try {
    const resp = await fetchWithRetry(buildChatUrl(config), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.api_key || ''}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
      }),
    }, { timeoutMs: 15_000, retries: 1 });
    if (resp.ok) return { ok: true };
    const errText = await resp.text().catch(() => '');
    const normalized = normalizeLLMError(new LLMError(`HTTP ${resp.status}: ${errText || resp.statusText}`, 'http', resp.status));
    return { ok: false, error: normalized.message };
  } catch (err) {
    const normalized = normalizeLLMError(err);
    return { ok: false, error: normalized.message };
  }
}

export function normalizeLLMError(err: unknown): LLMError {
  if (err instanceof LLMError) {
    if (err.status === 401 || err.status === 403) err.type = 'auth';
    else if (err.status === 404) err.type = 'notfound';
    return err;
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new LLMError('请求超时或连接被中断', 'timeout');
  }
  if (err instanceof TypeError && /failed to fetch|network/i.test(err.message)) {
    return new LLMError('网络错误或 CORS 被拦截', 'cors');
  }
  if (err instanceof Error) {
    const type = /unauthorized|api[_ -]?key|401|403/i.test(err.message) ? 'auth' : 'unknown';
    return new LLMError(err.message, type);
  }
  return new LLMError(String(err), 'unknown');
}

/** 解析 AI 自证输出（容错 JSON 提取）：支持 ```json 代码块、首尾 {...}、
 *  以及带解释文本的混合输出；可选字段缺失时给安全默认值。 */
export function parseVerifyOutput(text: string): VerifyOutput | null {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  // 候选 1：完整文本；候选 2：```json ... ``` 代码块内容；候选 3：去代码围栏后的文本
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [
    trimmed,
    fenced ? fenced[1].trim() : '',
    trimmed.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim(),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as VerifyOutput;
    } catch {
      // 继续尝试截取 JSON 片段。
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as VerifyOutput;
    } catch {
      return null;
    }
  }
  return null;
}

/** CORS/网络错误分类提示。 */
export function diagnoseCORSError(err: Error): { type: string; message: string; suggestion: string } {
  const normalized = normalizeLLMError(err);
  if (normalized.type === 'cors') {
    return {
      type: 'cors',
      message: '浏览器拦截了跨域请求（CORS）',
      suggestion: '该 LLM 服务未配置 Access-Control-Allow-Origin。请在设置中启用「使用 Worker 反向代理」，或更换支持 CORS 的服务商。iOS 原生端不受此限制。',
    };
  }
  if (normalized.type === 'timeout') {
    return {
      type: 'timeout',
      message: '请求超时',
      suggestion: '请检查网络连接，或确认 Worker 反代/网关没有过短超时。',
    };
  }
  if (normalized.type === 'auth') {
    return {
      type: 'auth',
      message: '认证失败（API Key 无效或权限不足）',
      suggestion: '请在设置中检查 API Key 是否正确。',
    };
  }
  if (normalized.type === 'notfound') {
    return {
      type: 'notfound',
      message: '接口地址不存在',
      suggestion: '请检查 base_url 是否以 /v1 结尾，或联系服务商确认端点。',
    };
  }
  return {
    type: normalized.type,
    message: normalized.message,
    suggestion: '请检查网络连接和配置，或查看控制台详细错误。',
  };
}
