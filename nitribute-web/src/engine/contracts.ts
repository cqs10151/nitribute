// 契约加载器：启动时加载并逐字节校验 spec/*.json（单一事实源）
import type {
  SlotDef, NegationRules, SynonymsMap, Contraindications,
  PromptConfig, IntentRules, UnitsConfig, Manifest,
} from './types';

const CONTRACT_FILES = [
  'slots.json',
  'synonyms.json',
  'negation.json',
  'contraindications.json',
  'prompts.json',
  'intent.json',
  'units.json',
  'manifest.json',
] as const;

type ContractKey = typeof CONTRACT_FILES[number];

interface LoadedContract {
  json: unknown;
  bytes: ArrayBuffer;
}

let contractsCache: Partial<Record<ContractKey, unknown>> = {};
let manifest: Manifest = { version: '1.0.0', files: {} };
let loadPromise: Promise<void> | null = null;

function contractBase(): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.replace(/\/?$/, '/')}spec/`;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前环境不支持 WebCrypto SubtleDigest，无法校验契约 sha256');
  }
  const digest = await subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function loadContracts(): Promise<void> {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const base = contractBase();
    const loaded = new Map<ContractKey, LoadedContract>();

    for (const file of CONTRACT_FILES) {
      const res = await fetch(`${base}${file}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`契约加载失败: ${file} (HTTP ${res.status})`);
      const bytes = await res.arrayBuffer();
      const text = new TextDecoder().decode(bytes);
      loaded.set(file, { json: JSON.parse(text), bytes });
    }

    const manifestEntry = loaded.get('manifest.json');
    if (!manifestEntry) throw new Error('manifest.json 缺失');
    const nextManifest = manifestEntry.json as Manifest;
    if (!nextManifest.files) throw new Error('manifest.json 缺少 files 字段');

    // 严格校验：manifest 必须覆盖全部 7 份业务契约，且 sha256/字节数必须与原始文件一致。
    for (const file of CONTRACT_FILES) {
      if (file === 'manifest.json') continue;
      const expected = nextManifest.files[file];
      const actual = loaded.get(file);
      if (!expected || !actual) throw new Error(`manifest 未覆盖契约 ${file}`);
      if (actual.bytes.byteLength !== expected.bytes) {
        throw new Error(`${file} 字节数不匹配: manifest=${expected.bytes}, 实际=${actual.bytes.byteLength}`);
      }
      const actualSha = await sha256Hex(actual.bytes);
      if (actualSha !== expected.sha256) {
        throw new Error(`${file} sha256 不匹配: manifest=${expected.sha256}, 实际=${actualSha}`);
      }
    }

    manifest = nextManifest;
    contractsCache = Object.fromEntries(loaded) as Partial<Record<ContractKey, unknown>>;
    console.info('[Contracts] 7 份契约 sha256/字节数校验通过:', Object.keys(contractsCache).join(', '));
  })();

  return loadPromise.catch((err: unknown) => {
    loadPromise = null; // 失败后允许修复并重试，而不是永久缓存失败状态。
    throw err;
  });
}

function getContract(key: ContractKey): unknown {
  const data = contractsCache[key];
  if (!data) throw new Error(`契约未加载: ${key}，请先调用 loadContracts()`);
  return (data as LoadedContract).json;
}

export function getSlots(): SlotDef[] {
  return (getContract('slots.json') as { slots: SlotDef[] }).slots;
}

export function getSlotQueries(): Record<string, { pos: string[]; neg: string[]; oral: string[] }> {
  return (getContract('slots.json') as { queries: Record<string, { pos: string[]; neg: string[]; oral: string[] }> }).queries;
}

export function getNegationRules(): NegationRules {
  return getContract('negation.json') as NegationRules;
}

export function getSynonyms(): SynonymsMap {
  return (getContract('synonyms.json') as { synonyms: SynonymsMap }).synonyms;
}

export function getContraindications(): Contraindications {
  return getContract('contraindications.json') as Contraindications;
}

export function getPrompts(): PromptConfig {
  return getContract('prompts.json') as PromptConfig;
}

export function getIntentRules(): IntentRules {
  return getContract('intent.json') as IntentRules;
}

export function getUnits(): UnitsConfig {
  return getContract('units.json') as UnitsConfig;
}

export function getManifest(): Manifest {
  return manifest;
}

export function getDisclaimer(): string {
  return getContraindications().disclaimer;
}

export function getToxicNotice(): string {
  return getContraindications().toxic_notice;
}

export type { SlotDef, SlotValue, SlotEnumValue } from './types';
