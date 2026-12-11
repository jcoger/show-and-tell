// IndexedDB store, shared by the service worker, the offscreen document and the pages.
// Everything a review needs lives here until it is exported: session metadata, marks,
// hovers, screenshots (blobs), one-second audio chunks (deleted after transcription)
// and the result.

const NAME = 'dyno-review';
const VERSION = 1;
const BY_SESSION = { sessions: null, marks: ['sessionId', 'n'], hovers: ['sessionId', 'h'],
  shots: ['sessionId', 'name'], chunks: ['sessionId', 'i'], results: null };

let dbPromise = null;
export function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('sessions', { keyPath: 'id' });
      db.createObjectStore('results', { keyPath: 'sessionId' });
      for (const [name, key] of Object.entries(BY_SESSION)) {
        if (!key) continue;
        const store = db.createObjectStore(name, { keyPath: key });
        store.createIndex('session', 'sessionId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function run(storeName, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const out = fn(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export const put = (store, value) => run(store, 'readwrite', (s) => s.put(value));
export const get = (store, key) => run(store, 'readonly', (s) => s.get(key));
export const forSession = (store, sessionId) =>
  run(store, 'readonly', (s) => s.index('session').getAll(IDBKeyRange.only(sessionId)));
export const dropSession = (store, sessionId) => run(store, 'readwrite', (s) => {
  const req = s.index('session').openKeyCursor(IDBKeyRange.only(sessionId));
  req.onsuccess = () => { const c = req.result; if (c) { s.delete(c.primaryKey); c.continue(); } };
});
export const allSessions = () => run('sessions', 'readonly', (s) => s.getAll());

const ACTIVE = new Set(['recording', 'transcribing', 'exporting']);

/** Keep the newest `keep` reviews in the browser and delete everything stored for the rest.
 *  A review still recording, transcribing or exporting is never deleted. The folders in
 *  Downloads are not touched. Returns the ids it deleted. */
export async function pruneSessions(keep) {
  const all = (await allSessions()).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const old = all.slice(keep).filter((s) => !ACTIVE.has(s.status)).map((s) => s.id);
  for (const id of old) {
    for (const [store, key] of Object.entries(BY_SESSION)) {
      if (key) await dropSession(store, id);
    }
    await run('results', 'readwrite', (s) => s.delete(id));
    await run('sessions', 'readwrite', (s) => s.delete(id));
  }
  return old;
}

/** Read-modify-write one session record. */
export async function updateSession(id, patch) {
  const cur = (await get('sessions', id)) || { id };
  const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) };
  await put('sessions', next);
  return next;
}
