const keys = ['undoData', 'diffData', 'historical', 'submittedChange'];
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

export function snapshotPlan(entries, policy = {}, now = Date.now(), busy = () => false) {
    const limit = Number(policy.mb) > 0 ? policy.mb * 1024 * 1024 : Infinity;
    const cutoff = Number(policy.days) > 0 ? now - policy.days * 86400000 : 0;
    let used = 0, total = 0;
    const expired = [];
    const sorted = entries.filter(row => row && ['applied', 'undone', 'rejected'].includes(row.status)
        && !row.readOnly && !row.persistence && !row.applyPending && !row.undoPending && !row.replayPending
        && keys.some(key => row[key] != null)).sort((a,b) => b.updatedAt - a.updatedAt);
    for (const row of sorted) {
        const size = bytes(keys.map(key => row[key]));
        total += size;
        if (!busy(row) && (row.updatedAt < cutoff || used + size > limit)) expired.push(row);
        else used += size;
    }
    return { total, expired };
}

export function compactSnapshots(rows, reason = 'Snapshot expired under your Undo settings.') {
    const backup = rows.map(row => ({ ...row }));
    for (const row of rows) {
        for (const key of keys) delete row[key];
        row.reversible = false;
        row.reason = reason;
        row.snapshotExpired = true;
    }
    return () => rows.forEach((row, i) => {
        for (const key of ['snapshotExpired','reason','reversible']) if (!Object.hasOwn(backup[i], key)) delete row[key];
        Object.assign(row, backup[i]);
    });
}
