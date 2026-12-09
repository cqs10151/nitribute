import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

// Vite 8 不再在 ESM 配置里注入 __dirname；统一用 import.meta.url 解析路径。
const src = fileURLToPath(new URL('./src', import.meta.url));
// GitHub Pages 项目页可通过 VITE_BASE_PATH=/nitribute/ 覆盖；默认根路径。
const base = process.env.VITE_BASE_PATH || '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.ico',
        'apple-touch-icon.png',
        'assets/formula_oral_hints.json',
        'SOURCES.yaml',
      ],
      manifest: {
        id: base,
        name: '倪师致敬 · 经典中医学习',
        short_name: '倪师致敬',
        description: '离线优先的中医经典检索与辨证学习工具，致敬倪海厦师承经方智慧',
        theme_color: '#ee851a',
        background_color: '#fdfbf7',
        display: 'standalone',
        orientation: 'portrait-primary',
        scope: base,
        start_url: base,
        icons: [
          {
            src: `${base}pwa-192.png`,
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: `${base}pwa-512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // 不要把 31MB SQLite 原始库预缓存；首启按需从 OPFS/IndexedDB/网络加载。
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,json,yaml}'],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        navigateFallback: `${base}index.html`,
        navigateFallbackAllowlist: [/^(?!.*\/assets\/).*/],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.endsWith('/assets/kb.sqlite3'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'nitribute-sqlite',
              expiration: { maxEntries: 1, purgeOnQuotaError: true },
              networkTimeoutSeconds: 20,
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': src,
    },
  },
  optimizeDeps: {
    // sqlite-wasm 需要 Worker/WASM 运行时解析，避免 dev 预打包破坏 worker URL。
    exclude: ['@sqlite.org/sqlite-wasm'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    minify: 'esbuild',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@sqlite.org/sqlite-wasm')) {
            return 'sqlite-wasm';
          }
        },
      },
    },
  },
  server: {
    port: 3000,
    host: true,
    // OPFS/SharedArrayBuffer 需要跨源隔离；本地开发可启用 OPFS 主路径。
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    port: 3000,
    host: true,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});
