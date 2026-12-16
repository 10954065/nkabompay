import type { BindParams, Database, SqlValue } from 'sql.js';
import schemaSql from './schema.sql?raw';

/**
 * Bump this whenever schema.sql or the seed changes shape. A browser holding an
 * older copy of the database is reseeded on its next visit instead of breaking.
 */
export const SCHEMA_VERSION = '2026-12-15.13';

/**
 * A stored database older than this is replaced with a fresh one so the demo always looks current.
 * Anything younger is brought up to date by the traffic simulator, so it backfills the same span.
 */
export const DATABASE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export type Param = string | number | null | undefined;
export type Params = readonly Param[] | Record<string, Param>;

type Listener = () => void;

let current: Database | null = null;
let version = 0;
let txDepth = 0;
let dirtyInTx = false;
let notifyQueued = false;
const listeners = new Set<Listener>();
const changeHooks = new Set<Listener>();

export function setDatabase(db: Database): void {
  current = db;
  current.exec('PRAGMA foreign_keys = ON');
  markChanged();
}

export function getDatabase(): Database {
  if (!current) throw new Error('The database is not open yet.');
  return current;
}

export function hasDatabase(): boolean {
  return current !== null;
}

/** Creates every table on an empty database and records the schema version. */
export function applySchema(): void {
  const db = getDatabase();
  db.exec(schemaSql);
  db.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['schema_version', SCHEMA_VERSION]);
}

function toBind(params: Params): BindParams {
  if (Array.isArray(params)) {
    return params.map((p) => (p === undefined ? null : p)) as SqlValue[];
  }
  const out: Record<string, SqlValue> = {};
  for (const [key, val] of Object.entries(params as Record<string, Param>)) {
    out[key.startsWith('$') || key.startsWith(':') ? key : `$${key}`] = val === undefined ? null : val;
  }
  return out;
}

/** Runs a read query and returns every row as a plain object. */
export function all<T>(sql: string, params: Params = []): T[] {
  const stmt = getDatabase().prepare(sql);
  try {
    stmt.bind(toBind(params));
    const rows: T[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as T);
    return rows;
  } finally {
    stmt.free();
  }
}

/** Runs a read query and returns the first row, if any. */
export function get<T>(sql: string, params: Params = []): T | undefined {
  return all<T>(sql, params)[0];
}

/** Returns the first column of the first row, or the fallback when there is no row or it is NULL. */
export function scalar<T extends string | number>(sql: string, params: Params, fallback: T): T {
  const stmt = getDatabase().prepare(sql);
  try {
    stmt.bind(toBind(params));
    if (!stmt.step()) return fallback;
    const value = stmt.get()[0];
    return value === null || value === undefined ? fallback : (value as T);
  } finally {
    stmt.free();
  }
}

export interface RunResult {
  changes: number;
  lastId: number;
}

/** Runs a write statement. Outside a transaction the change is published at once. */
export function run(sql: string, params: Params = []): RunResult {
  const db = getDatabase();
  db.run(sql, toBind(params));
  const changes = db.getRowsModified();
  const lastId = scalarRaw(db, 'SELECT last_insert_rowid()');
  if (txDepth > 0) dirtyInTx = true;
  else markChanged();
  return { changes, lastId };
}

function scalarRaw(db: Database, sql: string): number {
  const result = db.exec(sql);
  return Number(result[0]?.values[0]?.[0] ?? 0);
}

/**
 * Runs fn inside one database transaction. Nested calls use savepoints, so a
 * service can call another service safely. Any thrown error rolls back.
 */
export function transaction<T>(fn: () => T): T {
  const db = getDatabase();
  const savepoint = `sp_${txDepth}`;
  db.exec(txDepth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
  txDepth += 1;
  try {
    const result = fn();
    txDepth -= 1;
    db.exec(txDepth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
    if (txDepth === 0 && dirtyInTx) {
      dirtyInTx = false;
      markChanged();
    }
    return result;
  } catch (error) {
    txDepth -= 1;
    db.exec(txDepth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    if (txDepth === 0) dirtyInTx = false;
    throw error;
  }
}

function markChanged(): void {
  version += 1;
  changeHooks.forEach((hook) => hook());
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    listeners.forEach((listener) => listener());
  });
}

/** Forces subscribers to re-read, for example after another tab saved new data. */
export function publishExternalChange(): void {
  markChanged();
}

export function getVersion(): number {
  return version;
}

/** React subscription: called (batched) after every committed change. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Persistence subscription: called synchronously after every committed change. */
export function onCommit(hook: Listener): () => void {
  changeHooks.add(hook);
  return () => changeHooks.delete(hook);
}

export function getMeta(key: string): string | undefined {
  return get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key])?.value;
}

export function setMeta(key: string, value: string): void {
  run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}
