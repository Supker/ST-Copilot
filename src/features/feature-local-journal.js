// Browser-local recovery data. Never evict another session to make room for a write.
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
