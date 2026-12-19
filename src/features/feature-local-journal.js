// Browser-local recovery data. Uses IndexedDB when available (hundreds of MB,
// async, never steals SillyTavern's ~5 MB localStorage quota) with transparent
// fallback to localStorage for environments without IndexedDB.
// Never evict another session to make room for a write.

const JOURNAL_DB_NAME = 'st-copilot-journal';
const JOURNAL_DB_VERSION = 1;
const JOURNAL_STORE_NAME = 'journals';
export const JOURNAL_KEY_PREFIX = 'st-copilot:journal:v1:';

const _idbMirror = new Map();
let _idbPromise = null;
let _idbMigrationPromise = null;
let _idbDisabled = false;

export function isIndexedDbJournalAvailable() {
    return !_idbDisabled && typeof globalThis.indexedDB?.open === 'function';
}

function openJournalDb() {
    if (!isIndexedDbJournalAvailable()) return Promise.reject(new Error('IndexedDB unavailable'));
    if (_idbPromise) return _idbPromise;
    _idbPromise = new Promise((resolve, reject) => {
        try {
            const req = globalThis.indexedDB.open(JOURNAL_DB_NAME, JOURNAL_DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(JOURNAL_STORE_NAME)) {
                    db.createObjectStore(JOURNAL_STORE_NAME, { keyPath: 'key' });
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => {
                    try { db.close(); } catch (_) {}
                    _idbPromise = null;
                };
                resolve(db);
            };
            req.onerror = () => {
                _idbDisabled = true;
                _idbPromise = null;
                reject(req.error || new Error('IndexedDB open failed'));
            };
            req.onblocked = () => {
                _idbPromise = null;
                reject(new Error('IndexedDB open blocked'));
            };
        } catch (err) {
            _idbDisabled = true;
            _idbPromise = null;
            reject(err);
        }
    });
    return _idbPromise;
}

export async function idbReadJournal(key) {
    const db = await openJournalDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(JOURNAL_STORE_NAME, 'readonly');
        const store = tx.objectStore(JOURNAL_STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
            const record = req.result;
            if (!record) {
                resolve(null);
                return;
            }
            if (record.version !== 1 || !Array.isArray(record.entries)) {
                reject(new Error('Unsupported local journal data.'));
                return;
            }
            _idbMirror.set(key, structuredClone(record.entries));
            resolve(record.entries);
        };
        req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
    });
}

export async function idbWriteJournal(key, entries) {
    const db = await openJournalDb();
    const cloned = structuredClone(Array.isArray(entries) ? entries : []);
    return new Promise((resolve, reject) => {
        const tx = db.transaction(JOURNAL_STORE_NAME, 'readwrite');
        const store = tx.objectStore(JOURNAL_STORE_NAME);
        store.put({ key, version: 1, entries: cloned, updatedAt: Date.now() });
        tx.oncomplete = () => {
            _idbMirror.set(key, cloned);
            resolve(true);
        };
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    });
}

export async function idbDeleteJournal(key) {
    _idbMirror.delete(key);
    if (!isIndexedDbJournalAvailable()) return false;
    try {
        const db = await openJournalDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(JOURNAL_STORE_NAME, 'readwrite');
            tx.objectStore(JOURNAL_STORE_NAME).delete(key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
        });
        return true;
    } catch (_) {
        return false;
    }
}

export async function idbListJournalKeys(prefix = JOURNAL_KEY_PREFIX) {
    const db = await openJournalDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(JOURNAL_STORE_NAME, 'readonly');
        const req = tx.objectStore(JOURNAL_STORE_NAME).getAllKeys();
        req.onsuccess = () => {
            const keys = (req.result || []).filter(k => typeof k === 'string' && (!prefix || k.startsWith(prefix)));
            resolve(keys);
        };
        req.onerror = () => reject(req.error || new Error('IndexedDB list failed'));
    });
}

export function getCachedIdbJournalEntries(prefix = JOURNAL_KEY_PREFIX) {
    const out = [];
    for (const [key, entries] of _idbMirror.entries()) {
        if (!prefix || key.startsWith(prefix)) out.push({ key, entries });
    }
    return out;
}

export function getCachedIdbJournal(key) {
    return _idbMirror.has(key) ? _idbMirror.get(key) : null;
}

export function deleteLocalJournalKey(key) {
    _idbMirror.delete(key);
    try { globalThis.localStorage?.removeItem?.(key); } catch (_) {}
    if (isIndexedDbJournalAvailable()) {
        void idbDeleteJournal(key);
    }
}

export async function hydrateIdbJournalMirror(prefix = JOURNAL_KEY_PREFIX) {
    if (!isIndexedDbJournalAvailable()) return 0;
    try {
        const keys = await idbListJournalKeys(prefix);
        let count = 0;
        for (const key of keys) {
            if (!_idbMirror.has(key)) {
                await idbReadJournal(key).catch(() => null);
                count++;
            }
        }
        return count;
    } catch (_) {
        return 0;
    }
}

export async function migrateLocalStorageJournalsToIdb() {
    if (!isIndexedDbJournalAvailable()) return 0;
    if (_idbMigrationPromise) return _idbMigrationPromise;
    _idbMigrationPromise = (async () => {
        const storage = globalThis.localStorage;
        if (!storage) return 0;
        const keys = [];
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (key?.startsWith(JOURNAL_KEY_PREFIX)) keys.push(key);
        }
        let migrated = 0;
        for (const key of keys) {
            try {
                const raw = storage.getItem(key);
                if (!raw) continue;
                const data = JSON.parse(raw);
                if (data?.version !== 1 || !Array.isArray(data.entries)) continue;
                await idbWriteJournal(key, data.entries);
                const verify = await idbReadJournal(key);
                if (Array.isArray(verify) && verify.length === data.entries.length) {
                    storage.removeItem(key);
                    migrated++;
                }
            } catch (_) {
                // Keep original localStorage entry untouched if migration fails.
            }
        }
        await hydrateIdbJournalMirror(JOURNAL_KEY_PREFIX);
        return migrated;
    })().catch(() => 0);
    return _idbMigrationPromise;
}

export function createIndexedDbJournalStore(key, fallbackStorage = null) {
    const lsStore = fallbackStorage ? createLocalJournalStore(fallbackStorage, key) : null;
    const read = () => {
        if (_idbMirror.has(key)) return structuredClone(_idbMirror.get(key));
        if (lsStore) {
            try {
                const saved = lsStore.read();
                if (saved) {
                    _idbMirror.set(key, structuredClone(saved));
                    void idbWriteJournal(key, saved)
                        .then(() => { try { fallbackStorage.removeItem?.(key); } catch (_) {} })
                        .catch(() => {});
                }
                return saved;
            } catch (_) {
                return null;
            }
        }
        return null;
    };
    const write = entries => {
        const cloned = structuredClone(Array.isArray(entries) ? entries : []);
        _idbMirror.set(key, cloned);
        return idbWriteJournal(key, cloned).then(() => {
            try { fallbackStorage?.removeItem?.(key); } catch (_) {}
            return true;
        });
    };
    const writeAsync = async entries => {
        const cloned = structuredClone(Array.isArray(entries) ? entries : []);
        await idbWriteJournal(key, cloned);
        try { fallbackStorage?.removeItem?.(key); } catch (_) {}
        return true;
    };
    return { read, write, writeAsync, isIndexedDb: true, key };
}

export function createLocalJournalStore(storage, key) {
    let revision;
    const read = () => {
        const raw = storage.getItem(key);
        revision = raw;
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('Unsupported local journal data.');
        return data.entries;
    };
    const write = entries => {
        if (revision === undefined) read();
        if (storage.getItem(key) !== revision) throw new Error('This journal changed in another tab. Reload before applying another change.');
        const raw = JSON.stringify({ version: 1, entries });
        storage.setItem(key, raw);
        if (storage.getItem(key) !== raw) throw new Error('The local journal could not be saved.');
        revision = raw;
    };
    return { read, write };
}

export const journalText = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);

export function journalObjectId(entry) {
    const data = entry.undoData || entry.diffData || {};
    if (entry.source === 'character' && data.avatar) return JSON.stringify(['character', data.avatar]);
    if (entry.source === 'lorebook' && data.bookName && data.uid != null) return JSON.stringify(['lorebook', data.bookName, data.uid]);
    if (entry.source === 'native-prompt' && data.presetName && data.id) return JSON.stringify(['native-prompt', data.presetName, data.id]);
    return (
        entry.objectId ||
        JSON.stringify([
            entry.source,
            data.bookName || data.avatar || data.presetName || '',
            data.uid ?? data.field ?? data.id ?? entry.target,
        ])
    );
}
