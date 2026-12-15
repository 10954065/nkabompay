import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { downloadBlob } from '../lib/files';
import { DATABASE_MAX_AGE_MS, SCHEMA_VERSION, getDatabase, getMeta, hasDatabase, onCommit, publishExternalChange, setDatabase } from './core';
import type { Mode } from './types';
import { restoreSession } from '../services/auth';

/**
 * Keeps the demo database in the visitor's browser: it lives in memory (sql.js),
 * is saved to IndexedDB after every change, and stays in step across open tabs.
 */

const IDB_NAME = 'nkabompay';
const IDB_STORE = 'files';
const IDB_KEY = 'database';
const CHANNEL_NAME = 'nkabompay-db';
const SAVE_DELAY_MS = 350;

interface StoredDatabase {
  bytes: Uint8Array;
  schema: string;
  revision: number;
  savedAt: string;
}

type SyncMessage = { kind: 'saved'; revision: number; from: string } | { kind: 'reset'; from: string };

const tabId = Math.random().toString(36).slice(2);
let SQL: SqlJsStatic | null = null;
let channel: BroadcastChannel | null = null;
let revision = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let applyingExternal = false;
let started = false;

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB could not be opened.'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const idb = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, mode);
      const request = action(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB request failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB request was aborted.'));
    });
  } finally {
    idb.close();
  }
}

async function readStored(): Promise<StoredDatabase | undefined> {
  try {
    return (await withStore<StoredDatabase | undefined>('readonly', (s) => s.get(IDB_KEY))) ?? undefined;
  } catch {
    return undefined;
  }
}

async function writeStored(record: StoredDatabase): Promise<void> {
  await withStore('readwrite', (s) => s.put(record, IDB_KEY));
}

async function loadEngine(): Promise<SqlJsStatic> {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => wasmUrl });
  return SQL;
}

function exportBytes(): Uint8Array {
  const db = getDatabase();
  const bytes = db.export();
  // export() closes and reopens the database, which resets pragmas.
  db.exec('PRAGMA foreign_keys = ON');
  return bytes;
}

/** Saves now (used before the tab is hidden or closed, and by the debounce). */
export async function saveNow(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!hasDatabase()) return;
  revision = Math.max(revision + 1, Date.now());
  const record: StoredDatabase = { bytes: exportBytes(), schema: SCHEMA_VERSION, revision, savedAt: new Date().toISOString() };
  await writeStored(record);
  channel?.postMessage({ kind: 'saved', revision, from: tabId } satisfies SyncMessage);
}

function scheduleSave(): void {
  if (applyingExternal) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveNow().catch(() => undefined);
  }, SAVE_DELAY_MS);
}

function swapIn(engine: SqlJsStatic, bytes: Uint8Array | null): Database {
  const db = bytes ? new engine.Database(bytes) : new engine.Database();
  const previous = hasDatabase() ? getDatabase() : null;
  applyingExternal = true;
  try {
    setDatabase(db);
  } finally {
    applyingExternal = false;
  }
  previous?.close();
  return db;
}

async function reloadFromStore(): Promise<void> {
  const stored = await readStored();
  if (!stored || stored.revision <= revision || stored.schema !== SCHEMA_VERSION) return;
  if (saveTimer) return; // This tab has unsaved changes; its save will win and the other tab will follow.
  revision = stored.revision;
  swapIn(await loadEngine(), stored.bytes);
  publishExternalChange();
}

function isUsable(stored: StoredDatabase | undefined): stored is StoredDatabase {
  if (!stored || stored.schema !== SCHEMA_VERSION) return false;
  return Date.now() - new Date(stored.savedAt).getTime() < DATABASE_MAX_AGE_MS;
}

async function freshDatabase(engine: SqlJsStatic, onProgress?: (message: string) => void): Promise<void> {
  onProgress?.('Preparing your demo business');
  swapIn(engine, null);
  const { createDemoDatabase } = await import('./seed');
  await createDemoDatabase(new Date());
  await saveNow();
}

const SESSION_TOKEN_KEY = 'nkabompay.session';

interface SignedIn {
  token: string;
  email: string;
  mode: Mode;
  merchantId: number | null;
}

/** Who this browser is signed in as, read from a database copy (including one from an older version). */
function signedInPerson(db: Database): SignedIn | null {
  const token = sessionStorage.getItem(SESSION_TOKEN_KEY) ?? localStorage.getItem(SESSION_TOKEN_KEY);
  if (!token) return null;
  try {
    const stmt = db.prepare(
      'SELECT u.email AS email, s.mode AS mode, s.merchant_id AS merchant FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?',
    );
    stmt.bind([token, new Date().toISOString()]);
    const row = stmt.step() ? stmt.getAsObject() : null;
    stmt.free();
    return row ? { token, email: String(row.email), mode: row.mode === 'test' ? 'test' : 'live', merchantId: typeof row.merchant === 'number' ? row.merchant : null } : null;
  } catch {
    return null;
  }
}

function peekSignedIn(engine: SqlJsStatic, bytes: Uint8Array): SignedIn | null {
  try {
    const old = new engine.Database(bytes);
    try {
      return signedInPerson(old);
    } finally {
      old.close();
    }
  } catch {
    return null;
  }
}

/** Builds a fresh demo, keeping whoever was signed in signed in. */
async function rebuild(engine: SqlJsStatic, person: SignedIn | null, onProgress?: (message: string) => void): Promise<void> {
  await freshDatabase(engine, onProgress);
  if (person && restoreSession(person.token, person.email, person.mode, person.merchantId)) await saveNow();
}

/**
 * Opens the database for this tab: loads the saved copy, or builds a fresh demo
 * when there is none, it is from an older version, or it is more than 3 days old.
 */
export async function startDatabase(onProgress?: (message: string) => void): Promise<void> {
  if (started) return;
  started = true;
  const engine = await loadEngine();
  const stored = await readStored();
  // Kept apart from `stored`, which the check below narrows: an older copy still says who was signed in.
  const previous: StoredDatabase | undefined = stored;
  if (isUsable(stored)) {
    revision = stored.revision;
    swapIn(engine, stored.bytes);
    if (getMeta('schema_version') !== SCHEMA_VERSION) await rebuild(engine, signedInPerson(getDatabase()), onProgress);
  } else {
    await rebuild(engine, previous ? peekSignedIn(engine, previous.bytes) : null, onProgress);
  }

  onCommit(scheduleSave);
  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<SyncMessage>) => {
      if (event.data.from === tabId) return;
      if (event.data.kind === 'reset') {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        window.location.reload();
      }
      else reloadFromStore().catch(() => undefined);
    };
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && saveTimer) saveNow().catch(() => undefined);
    if (document.visibilityState === 'visible') reloadFromStore().catch(() => undefined);
  });
  window.addEventListener('pagehide', () => {
    if (saveTimer) saveNow().catch(() => undefined);
  });
}

/** Throws away every change and starts again with a fresh demo, in every open tab. */
export async function resetDemoData(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  await withStore('readwrite', (s) => s.delete(IDB_KEY));
  channel?.postMessage({ kind: 'reset', from: tabId } satisfies SyncMessage);
  window.location.reload();
}

/** Downloads the current database file, for inspection in any SQLite tool. */
export function downloadDatabase(): void {
  const blob = new Blob([exportBytes() as BlobPart], { type: 'application/vnd.sqlite3' });
  downloadBlob(`nkabompay-demo-${new Date().toISOString().slice(0, 10)}.sqlite`, blob);
}
