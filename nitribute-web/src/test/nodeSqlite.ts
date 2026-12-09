// vitest 与 Python eval.py 0-diff 回归的 Node 侧适配器。
// 浏览器生产代码不 import 本文件；这里直接用 node:sqlite 打开同一份 public/assets/kb.sqlite3。
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { DbExecutor, OralHints } from '../engine/types';

export function dbPath(): string {
  return fileURLToPath(new URL('../../public/assets/kb.sqlite3', import.meta.url));
}

export function oralHintsPath(): string {
  return fileURLToPath(new URL('../../public/assets/formula_oral_hints.json', import.meta.url));
}

export function specPath(name: string): string {
  // 根 spec/ 是单一事实源；public/spec/ 必须与其逐字节一致。
  return fileURLToPath(new URL(`../../../spec/${name}`, import.meta.url));
}

export function createNodeDb(): { db: DatabaseSync; exec: DbExecutor; close: () => void } {
  const db = new DatabaseSync(dbPath(), { readOnly: true });
  const exec: DbExecutor = async (sql, params) => {
    const stmt = db.prepare(sql);
    const bind = Array.isArray(params) ? [...params] : Object.values(params ?? {});
    return stmt.all(...bind) as Record<string, unknown>[];
  };
  return {
    db,
    exec,
    close: () => db.close(),
  };
}

export function loadOralHintsSync(): OralHints {
  const raw = JSON.parse(readFileSync(oralHintsPath(), 'utf8')) as { hints?: OralHints };
  if (!raw.hints) throw new Error('formula_oral_hints.json 缺少 hints 字段');
  return raw.hints;
}

export function readSpec<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(specPath(name), 'utf8')) as T;
}
