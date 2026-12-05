export const activationId = (row) => JSON.stringify([row.world, row.uid]);
export function activationKind(row) {
    if (!row.activated)
        return /excluded|suppressed|prevent|delay|budget|probability|group|trigger|filter|disabled|not admitted/i.test(
            row.reason,
        )
            ? 'restricted'
            : 'inactive';
    if (row.nativeActivated === false) return 'manual';
    if (row.constant) return 'constant';
    if (row.scanState === 2) return 'recursive';
    if (/sticky|external/i.test(row.reason)) return 'special';
    return 'direct';
}
export const ACTIVATION_TYPES = Object.freeze({
    direct: { label: 'Direct', icon: 'check' },
    recursive: { label: 'Recursive', icon: 'graph' },
    constant: { label: 'Constant', icon: 'pin' },
    manual: { label: 'Copilot override', icon: 'user' },
    special: { label: 'Timed / external', icon: 'activity' },
    restricted: { label: 'Restricted', icon: 'lock' },
    inactive: { label: 'Inactive', icon: 'file' },
});
export function activationAncestors(model, selectedId) {
    const found = new Set(selectedId ? [selectedId] : []);
    if (!model.byId.get(selectedId)?.activated) return found;
    const incomingByTo = model.incomingByTo;
    const queue = [...found];
    if (incomingByTo) {
        while (queue.length) {
            const cur = queue.pop();
            for (const link of incomingByTo.get(cur) || []) {
                if (link.from && !link.candidate && !found.has(link.from)) {
                    found.add(link.from);
                    queue.push(link.from);
                }
            }
        }
        return found;
    }
    const parents = new Map();
    for (const link of model.links) if (link.from && !link.candidate) {
        if (!parents.has(link.to)) parents.set(link.to, []);
        parents.get(link.to).push(link.from);
    }
    while (queue.length) for (const id of parents.get(queue.pop()) || []) if (!found.has(id)) { found.add(id); queue.push(id); }
    return found;
}
export function activationViewModel(result) {
    const rows = (result?.trace || []).map((row) => {
            const id = activationId(row);
            const kind = activationKind(row);
            const keywords = (row.matches || []).map((m) => m.keyword).join(' ');
            return {
                ...row,
                id,
                kind,
                _searchText: `${row.name || ''} ${row.world || ''} ${row.reason || ''} ${keywords} ${kind}`.toLocaleLowerCase(),
            };
        }),
        byId = new Map(rows.map((row) => [row.id, row])),
        counts = Object.fromEntries(Object.keys(ACTIVATION_TYPES).map((key) => [key, 0]));
    const links = [];
    const incomingByTo = new Map();
    const outgoingByFrom = new Map();
    const linksBySource = new Map();

    const pushLink = (link) => {
        links.push(link);
        let inc = incomingByTo.get(link.to);
        if (!inc) { inc = []; incomingByTo.set(link.to, inc); }
        inc.push(link);
        if (link.from) {
            let out = outgoingByFrom.get(link.from);
            if (!out) { out = []; outgoingByFrom.set(link.from, out); }
            out.push(link);
        }
        if (link.source) {
            let src = linksBySource.get(link.source);
            if (!src) { src = []; linksBySource.set(link.source, src); }
            src.push(link);
        }
    };

    let active = 0;
    let tokens = 0;
    for (const row of rows) {
        counts[row.kind]++;
        if (row.activated) {
            active++;
            tokens += Number(row.tokens) || 0;
        }
        const admitted = row.events?.find((event) => event.activated);
        const matches = admitted
            ? row.matches.filter((match) => match.loop === admitted.loop)
            : row.matches || [];
        if (row.nativeActivated === false && row.activated) continue;
        for (const match of matches) {
            for (const parent of match.parents || [])
                if (byId.has(parent))
                    pushLink({
                        from: parent,
                        to: row.id,
                        keyword: match.keyword,
                        loop: match.loop,
                        candidate: !row.activated,
                    });
            for (const source of match.sources || [])
                pushLink({
                    source,
                    to: row.id,
                    keyword: match.keyword,
                    loop: match.loop,
                    candidate: !row.activated,
                });
        }
    }
    return {
        rows,
        byId,
        links,
        incomingByTo,
        outgoingByFrom,
        linksBySource,
        counts,
        total: rows.length,
        active,
        tokens,
    };
}
