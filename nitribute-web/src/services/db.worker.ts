// sqlite-wasm Worker：只读知识库。OPFS 不可用时降级为 IndexedDB 持久化的内存 SQLite。
// 不使用旧版 createDbWorker/importDatabase API；这里直接使用 sqlite3InitModule + OO1 API。
import sqlite3InitModule, { type BindingSpec, type Database } from '@sqlite.org/sqlite-wasm';

const DB_OPFS_NAME = 'nitribute-kb-v0.4.0.sqlite3';
const IDB_NAME = 'nitribute-web';
const IDB_STORE = 'assets';
const IDB_KEY = 'kb.sqlite3-v0.4.0';

type DbRequest =
  | { id: number; type: 'init'; dbUrl: string; tables: string[] }
  | { id: number; type: 'exec'; sql: string; params: unknown[] }
  | { id: number; type: 'close' };

type DbResponse =
  | { id: number; ok: true; init?: DbInitInfo; rows?: Record<string, unknown>[] }
  | { id: number; ok: false; message: string; stack?: string };

type DbInitInfo = {
  backend: 'opfs' | 'indexeddb-memory';
  cached: boolean;
  bytes: number;
  ms: number;
};

let sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>> | null = null;
let db: Database | null = null;
let initialized = false;

function isCrossOriginIsolated(): boolean {
  const scope = self as unknown as { crossOriginIsolated?: boolean };
  return Boolean(scope.crossOriginIsolated);
}

function hasOpfsVfs(): boolean {
  // OPFS VFS 只有在 Worker + SharedArrayBuffer 可用时才会安装。
  return Boolean(
    isCrossOriginIsolated() &&
    sqlite3?.oo1?.OpfsDb &&
    sqlite3?.capi?.sqlite3_vfs_find?.('opfs'),
  );
}

function openIdb(): Promise<IDBDatabase> {
  const indexedDB = (self as unknown as { indexedDB?: IDBFactory }).indexedDB;
  if (!indexedDB) return Promise.reject(new Error('当前 Worker 不支持 IndexedDB'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const dbh = req.result;
      if (!dbh.objectStoreNames.contains(IDB_STORE)) dbh.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
}

async function getIdbBytes(): Promise<Uint8Array | null> {
  const conn = await openIdb();
  try {
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = conn.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        const value = req.result as ArrayBuffer | undefined;
        resolve(value ? new Uint8Array(value) : null);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB 读取失败'));
    });
  } finally {
    conn.close();
  }
}

async function putIdbBytes(bytes: Uint8Array): Promise<void> {
  const conn = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = conn.transaction(IDB_STORE, 'readwrite');
      // bytes.buffer.slice(0)：复制一份独立的 ArrayBuffer 再存入，避免外部视图被后续改写污染缓存。
      const req = tx.objectStore(IDB_STORE).put(bytes.buffer.slice(0), IDB_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IndexedDB 写入失败'));
    });
  } finally {
    conn.close();
  }
}

async function fetchDatabase(dbUrl: string): Promise<Uint8Array> {
  const resp = await fetch(dbUrl, { cache: 'force-cache' });
  if (!resp.ok) throw new Error(`知识库下载失败: HTTP ${resp.status}`);
  const buf = await resp.arrayBuffer();
  if (buf.byteLength < 1024 * 1024) throw new Error('知识库文件异常：小于 1MB');
  return new Uint8Array(buf);
}

async function loadBytes(dbUrl: string): Promise<{ bytes: Uint8Array; cached: boolean }> {
  const cached = await getIdbBytes().catch(() => null);
  if (cached) return { bytes: cached, cached: true };
  const bytes = await fetchDatabase(dbUrl);
  await putIdbBytes(bytes).catch((err: unknown) => {
    console.warn('[DB] IndexedDB 持久化失败，本次会话仍可使用内存库:', err);
  });
  return { bytes, cached: false };
}

async function opfsFileExists(): Promise<boolean> {
  const nav = self as unknown as { navigator?: { storage?: { getDirectory?: () => Promise<FileSystemDirectoryHandle> } } };
  if (!nav.navigator?.storage?.getDirectory) return false;
  try {
    const root = await nav.navigator.storage.getDirectory();
    await root.getFileHandle(DB_OPFS_NAME);
    return true;
  } catch {
    return false;
  }
}

async function removeOpfsFile(): Promise<void> {
  const nav = self as unknown as { navigator?: { storage?: { getDirectory?: () => Promise<FileSystemDirectoryHandle> } } };
  if (!nav.navigator?.storage?.getDirectory) return;
  try {
    const root = await nav.navigator.storage.getDirectory();
    const handle = await root.getFileHandle(DB_OPFS_NAME);
    await root.removeEntry(handle.name);
  } catch {
    // 文件不存在或已被清理，忽略。
  }
}

async function verifyTables(tables: string[]): Promise<void> {
  if (!db) throw new Error('数据库未打开');
  for (const table of tables) {
    const row = db.selectObject(
      'SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = ? AND name = ?',
      ['table', table],
    );
    if (!row || Number(row.cnt) !== 1) {
      throw new Error(`知识库缺少表 ${table}，请重新构建 data/kb.sqlite3`);
    }
  }
}

async function openOpfs(dbUrl: string, tables: string[], started: number): Promise<DbInitInfo> {
  const OpfsDb = sqlite3!.oo1.OpfsDb;
  if (await opfsFileExists()) {
    try {
      db = new OpfsDb(DB_OPFS_NAME, 'r');
      await verifyTables(tables);
      db.exec('PRAGMA query_only = ON');
      return { backend: 'opfs', cached: true, bytes: 0, ms: performance.now() - started };
    } catch (err) {
      console.warn('[DB] OPFS 现有库校验失败，清理后重新导入:', err);
      db?.close();
      db = null;
      await removeOpfsFile().catch(() => undefined);
    }
  }
  const { bytes, cached } = await loadBytes(dbUrl);
  await OpfsDb.importDb(DB_OPFS_NAME, bytes);
  db = new OpfsDb(DB_OPFS_NAME, 'r');
  await verifyTables(tables);
  db.exec('PRAGMA query_only = ON');
  return { backend: 'opfs', cached, bytes: bytes.byteLength, ms: performance.now() - started };
}

async function openDeserialize(dbUrl: string, tables: string[], started: number): Promise<DbInitInfo> {
  // 非跨源隔离环境（GitHub Pages 默认无 COOP/COEP）：IndexedDB 持久化 + 只读内存 SQLite。
  // 注意：知识库必须为 DELETE journal（非 WAL），否则 deserialize 后首次查询会
  // 因尝试打开配套 WAL 文件而报 SQLITE_CANTOPEN。
  const { bytes, cached } = await loadBytes(dbUrl);
  // 兜底：文件头 bytes[18..19] 是 journal 模式版本号（1=DELETE, 2=WAL）。
  // WAL 库反序列化后首次查询会尝试打开配套 WAL 文件，静态托管下不存在
  // → SQLITE_CANTOPEN(14)。构建侧已强制 DELETE，这里再强制改写一次，
 // 覆盖 IndexedDB 旧缓存等任何来源的字节。
  if (bytes.length > 20) {
    bytes[18] = 1;
    bytes[19] = 1;
  }
  db = new sqlite3!.oo1.DB(':memory:');
  const ptr = sqlite3!.wasm.allocFromTypedArray(bytes);
  const flags =
    (sqlite3!.capi.SQLITE_DESERIALIZE_READONLY as number) |
    (sqlite3!.capi.SQLITE_DESERIALIZE_FREEONCLOSE as number);
  const rc = sqlite3!.capi.sqlite3_deserialize(db.pointer!, 'main', ptr, bytes.byteLength, bytes.byteLength, flags);
  if (rc !== sqlite3!.capi.SQLITE_OK) {
    throw new Error(`SQLite 反序列化失败: rc=${rc}`);
  }
  await verifyTables(tables);
  db.exec('PRAGMA query_only = ON');
  return { backend: 'indexeddb-memory', cached, bytes: bytes.byteLength, ms: performance.now() - started };
}

async function openDatabase(dbUrl: string, tables: string[]): Promise<DbInitInfo> {
  const started = performance.now();
  if (hasOpfsVfs()) {
    // OPFS 任意环节失败（含 CANTOPEN）都整体降级到反序列化路径，不阻断启动。
    try {
      return await openOpfs(dbUrl, tables, started);
    } catch (err) {
      console.warn('[DB] OPFS 路径失败，降级为 IndexedDB+内存反序列化:', err);
      db?.close();
      db = null;
      await removeOpfsFile().catch(() => undefined);
    }
  }
  return openDeserialize(dbUrl, tables, started);
}

function reply(res: DbResponse): void {
  self.postMessage(res);
}

async function handleMessage(event: MessageEvent<DbRequest>): Promise<void> {
  const req = event.data;
  const requestId = req.id;
  if (!req || typeof req.id !== 'number') return;
  try {
    if (req.type === 'init') {
      if (!sqlite3) {
        sqlite3 = await sqlite3InitModule();
        // 注意：不调用 initWorker1API()——它会把 self.onmessage 替换成 sqlite3
        // 自带的 worker1 协议分发器，接管我们自定义的 init/exec 消息协议。
      }
      if (!initialized || !db) {
        const info = await openDatabase(req.dbUrl, req.tables);
        initialized = true;
        reply({ id: req.id, ok: true, init: info });
        return;
      }
      reply({ id: req.id, ok: true, init: { backend: 'opfs', cached: true, bytes: 0, ms: 0 } });
      return;
    }

    if (req.type === 'exec') {
      if (!initialized || !db) throw new Error('请先发送 init 消息');
      const rows = db.exec(req.sql, {
        returnValue: 'resultRows',
        rowMode: 'object',
        bind: (req.params ?? []) as BindingSpec,
      });
      reply({ id: req.id, ok: true, rows });
      return;
    }

    if (req.type === 'close') {
      db?.close();
      db = null;
      initialized = false;
      reply({ id: req.id, ok: true });
      self.close?.();
      return;
    }

    reply({ id: requestId, ok: false, message: `未知请求: ${(req as { type?: string }).type}` });
  } catch (err) {
    console.error('[DB] Worker 请求失败:', requestId, err);
    reply({
      id: requestId,
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
}

self.onmessage = (event: MessageEvent<DbRequest>) => {
  void handleMessage(event);
};
