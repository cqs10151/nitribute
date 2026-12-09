// 测试侧契约加载：不从网络拉取，直接读取根 spec/ 并交给 engine/contracts.ts 做 sha256/字节数校验。
import { readFileSync } from 'node:fs';
import { afterEach, vi } from 'vitest';
import { loadContracts, getIntentRules, getManifest } from '../engine/contracts';
import { initIntentRules } from '../engine/router';
import { specPath } from './nodeSqlite';

export async function loadContractsForTests(): Promise<void> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost/');
    const name = decodeURIComponent(url.pathname.split('/').pop() || '');
    const bytes = readFileSync(specPath(name));
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  // 保持 stub 到断言阶段结束（afterEach 清理），避免后续 engine 模块再次 fetch 真实网络。
  await loadContracts();
  // 意图规则从 contracts 自动初始化，检索/问诊测试即可复用。
  initIntentRules(getIntentRules());
  vi.stubGlobal('fetch', fetchMock);
}

export function assertManifestCoversBusinessContracts(): void {
  const manifest = getManifest();
  for (const file of ['slots.json', 'synonyms.json', 'negation.json', 'contraindications.json', 'prompts.json', 'intent.json', 'units.json']) {
    const entry = manifest.files[file];
    if (!entry || !entry.sha256 || !entry.bytes) throw new Error(`manifest 未覆盖 ${file}`);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

