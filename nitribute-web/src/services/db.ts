// 数据库服务：sqlite-wasm Worker + OPFS/IndexedDB 持久化。
// 页面层只暴露 execQuery/queryOne；Worker 内使用 sqlite3InitModule + OO1 API。
import type { BindingSpec } from '@sqlite.org/sqlite-wasm';

const DB_URL = `${import.meta.env.BASE_URL}assets/kb.sqlite3`;
const DB_TABLES = [
  'formula',
  'herb',
  'acupoint',
  'prescription',
  'case_',
  'tiaowen',
  'chunk_base',
  'chunk_fts',
  'formula_fts',
  'herb_fts',
  'acupoint_fts',
];

export type DbBackend = 'opfs' | 'indexeddb-memory';

export interface DatabaseInfo {
  backend: DbBackend;
  cached: boolean;
  bytes: number;
  ms: number;
}

interface WorkerRequest {
  id: number;
  type: 'init' | 'exec' | 'close';
  dbUrl?: string;
  tables?: string[];
  sql?: string;
  params?: BindingSpec;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  init?: DatabaseInfo;
  rows?: Record<string, unknown>[];
  message?: string;
  stack?: string;
}

class DatabaseClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: WorkerResponse) => void; reject: (error: unknown) => void }>();
  private info: DatabaseInfo | null = null;
  private initPromise: Promise<DatabaseInfo> | null = null;
  private closed = false;

  constructor() {
    this.worker = new Worker(new URL('./db.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const res = event.data;
      const entry = this.pending.get(res.id);
      if (!entry) return;
      this.pending.delete(res.id);
      if (res.ok) entry.resolve(res);
      else entry.reject(new Error(res.message ?? 'SQLite Worker 请求失败'));
    };
    this.worker.onerror = (event: ErrorEvent) => {
      const error = new Error(event.message || 'SQLite Worker 崩溃');
      for (const [, entry] of this.pending) entry.reject(error);
      this.pending.clear();
      this.initPromise = null;
      this.info = null;
    };
  }

  private request(type: WorkerRequest['type'], payload: Omit<WorkerRequest, 'id' | 'type'> = {}): Promise<WorkerResponse> {
    if (this.closed) return Promise.reject(new Error('数据库已关闭'));
    const id = this.nextId++;
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload } satisfies WorkerRequest);
    });
  }

  ready(): Promise<DatabaseInfo> {
    if (this.info) return Promise.resolve(this.info);
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.request('init', { dbUrl: DB_URL, tables: DB_TABLES })
      .then((res) => {
        if (!res.init) throw new Error('SQLite Worker 未返回初始化信息');
        this.info = res.init;
        console.info(
          `[DB] 就绪 backend=${res.init.backend} cached=${res.init.cached} ` +
            `${(res.init.bytes / 1024 / 1024).toFixed(1)}MB ${res.init.ms.toFixed(0)}ms`,
        );
        return res.init;
      })
      .catch((err: unknown) => {
        this.initPromise = null;
        throw err;
      });
    return this.initPromise;
  }

  async exec(sql: string, params: BindingSpec = []): Promise<Record<string, unknown>[]> {
    await this.ready();
    const res = await this.request('exec', { sql, params });
    return res.rows ?? [];
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.request('close');
    } catch {
      // Worker 可能已崩溃；terminate 仍然幂等。
    } finally {
      const pending = [...this.pending.values()];
      this.pending.clear();
      this.initPromise = null;
      this.info = null;
      for (const entry of pending) entry.reject(new Error('数据库已关闭'));
      this.worker.terminate();
    }
  }
}

let client: DatabaseClient | null = null;

export function getDatabase(): Promise<DatabaseClient> {
  if (!client) client = new DatabaseClient();
  return client.ready().then(
    () => client!,
    (err: unknown) => {
      const failed = client;
      client = null;
      void failed?.close().catch(() => undefined);
      throw err;
    },
  );
}

export async function execQuery<T = Record<string, unknown>>(sql: string, params: BindingSpec = []): Promise<T[]> {
  const db = await getDatabase();
  return (await db.exec(sql, params)) as T[];
}

export async function queryOne<T = Record<string, unknown>>(sql: string, params: BindingSpec = []): Promise<T | null> {
  const rows = await execQuery<T>(sql, params);
  return rows[0] ?? null;
}

export async function getDatabaseInfo(): Promise<DatabaseInfo> {
  const db = await getDatabase();
  return db.ready();
}

export async function closeDatabase(): Promise<void> {
  const current = client;
  client = null;
  await current?.close();
}

export async function verifySchema(): Promise<void> {
  const tables = DB_TABLES;
  for (const table of tables) {
    const row = await queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = ? AND name = ?',
      ['table', table],
    );
    if (!row || row.cnt !== 1) {
      throw new Error(`知识库缺少表 ${table}，请重新构建 data/kb.sqlite3`);
    }
  }
}

export type { DatabaseClient as SQLiteDatabase };
