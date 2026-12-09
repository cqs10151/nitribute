# Cloudflare Worker 反向代理配置指南

用于解决 Web 端直连 LLM API 时的 CORS 跨域问题。

## 部署步骤

1. 登录 Cloudflare Dashboard，进入 Workers & Pages
2. 创建新 Worker，命名为 `nitribute-llm-proxy`
3. 粘贴以下代码并保存部署

## Worker 代码

```javascript
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    // 仅允许特定路径
    if (!url.pathname.startsWith('/v1/')) {
      return new Response('Not Found', { status: 404 });
    }

    // 目标 LLM 服务地址（需在环境变量配置）
    const targetBase = env.LLM_BASE_URL || 'https://api.openai.com/v1';
    const targetUrl = targetBase + url.pathname + url.search;

    // 复制请求头
    const headers = new Headers(request.headers);
    // 移除可能导致问题的头
    headers.delete('host');
    headers.delete('origin');
    headers.delete('referer');

    // 添加授权（从环境变量读取 API Key）
    if (env.LLM_API_KEY) {
      headers.set('Authorization', `Bearer ${env.LLM_API_KEY}`);
    }

    // 转发请求
    const response = await fetch(targetUrl, {
      method: request.method,
      headers,
      body: request.body,
      redirect: 'follow',
    });

    // 返回响应，添加 CORS 头
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set('Access-Control-Allow-Origin', '*');
    responseHeaders.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    responseHeaders.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    responseHeaders.set('Access-Control-Max-Age', '86400');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  },
};
```

## 环境变量配置

在 Worker 设置中添加：
- `LLM_BASE_URL`：目标 LLM 服务的 base_url（如 `https://api.openai.com/v1`）
- `LLM_API_KEY`：API Key（可选，若前端已传则可不填）

## 前端配置

在设置页开启「启用 Cloudflare Worker 反向代理」后，前端会自动将请求发送到：
`https://your-worker.your-subdomain.workers.dev/v1/...`

而不是直接发送到 LLM 服务商。

## 注意事项

1. Worker 免费额度每天 100,000 次请求，足够个人学习使用
2. Worker 不存储任何数据，仅作转发
3. 如需流式响应，确保目标服务支持 SSE
3. 生产环境建议添加速率限制和鉴权