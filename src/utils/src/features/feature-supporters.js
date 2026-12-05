import { el, action } from '../ui/ui-expansion.js';

export const SUPPORTERS_ENDPOINT = 'https://copilot-supporters.copilot-supporters.workers.dev/leaderboard.json';
const CACHE_KEY = 'st-copilot:supporters:v1';
const MAX_BYTES = 1000000;
let cached = null, fetchedAt = 0, pending = null;

export function validateSupporters(value, now = Date.now()) {
    if (!value || value.schemaVersion !== 1 || value.currency !== 'USD' || !/^\d{4}-\d{2}$/.test(value.month || '') || !Number.isFinite(Date.parse(value.updatedAt)) || Date.parse(value.updatedAt) > now + 60000 || !['gross', 'net', 'unverified'].includes(value.amountBasis)) throw new Error('Ranking format is unavailable.');
    if (value.amountBasis === 'unverified' && (value.allTime?.length !== 0 || value.thisMonth?.length !== 0)) throw new Error('Unverified payment amounts cannot be published.');
    const parseRows = rows => {
        if (!Array.isArray(rows) || rows.length > 5000) throw new Error('Ranking size is invalid.');
        const keys = new Set(); let previous = Infinity;
        return rows.map((row, i) => {
            if (!row || !/^[a-f0-9]{32}$/.test(row.key || '') || keys.has(row.key) || !Number.isSafeInteger(row.usdCents) || row.usdCents < 0 || row.usdCents > 1000000000000 || row.usdCents > previous) throw new Error('Ranking entries are invalid.');
            keys.add(row.key); previous = row.usdCents;
            if (row.anonymous === true) return { key: row.key, anonymous: true, usdCents: row.usdCents };
            if (typeof row.name !== 'string' || row.name.length > 100 || typeof row.tier !== 'string' || row.tier.length > 60) throw new Error('Ranking entries are invalid.');
            return { key: row.key, name: row.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, ''), usdCents: row.usdCents, tier: row.tier, rank: i + 1 };
        });
    };
    return { schemaVersion: 1, currency: 'USD', updatedAt: value.updatedAt, month: value.month, amountBasis: value.amountBasis, listingMode: 'automatic', converted: value.converted === true, setupRequired: Array.isArray(value.setupRequired) ? value.setupRequired.filter(item => ['amount_mapping', 'consent_post'].includes(item)) : [], allTime: parseRows(value.allTime), thisMonth: parseRows(value.thisMonth) };
}

export function formatSupporterAmount(cents) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

async function fetchRanking(endpoint, fetcher) {
    const response = await fetcher(endpoint, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
    if (!response.ok || Number(response.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('Ranking could not be refreshed.');
    const reader = response.body.getReader(), chunks = []; let size = 0;
    try { while (true) { const result = await reader.read(); if (result.done) break; size += result.value.byteLength; if (size > MAX_BYTES) throw new Error('Ranking is too large.'); chunks.push(result.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return validateSupporters(JSON.parse(new TextDecoder().decode(bytes)));
}

export async function loadSupporters({ endpoint = SUPPORTERS_ENDPOINT, fetcher = globalThis.fetch, force = false } = {}) {
    if (!endpoint) return { data: null, error: 'The supporter leaderboard is being connected.', configured: false };
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Ranking source is invalid.');
    if (cached?.endpoint !== endpoint) {
        cached = null; fetchedAt = 0;
        try { const saved = JSON.parse(localStorage.getItem(CACHE_KEY)); if (saved?.endpoint === endpoint) cached = { endpoint, data: validateSupporters(saved.data) }; } catch (_) {}
    }
    if (cached && !force && Date.now() - fetchedAt < 15 * 60000) return { data: cached.data, configured: true };
    if (pending?.endpoint === endpoint) return pending.promise;
    const promise = (async () => {
        try {
            const data = await fetchRanking(endpoint, fetcher);
            if (cached?.endpoint === endpoint && Date.parse(data.updatedAt) < Date.parse(cached.data.updatedAt)) throw new Error('Ranking source is older than the saved update.');
            cached = { endpoint, data }; fetchedAt = Date.now();
            try { localStorage.setItem(CACHE_KEY, JSON.stringify(cached)); } catch (_) {}
            return { data, configured: true };
        } catch { return { data: cached?.endpoint === endpoint ? cached.data : null, error: 'Could not refresh the ranking.', configured: true }; }
    })();
    pending = { endpoint, promise };
    try { return await promise; } finally { if (pending?.promise === promise) pending = null; }
}

export function mountSupporters(container) {
    if (!container) return;
    if (container._scpSupporters) { container._scpSupporters.refresh(false); return; }
    const header = el('div', null, 'scp-supporters-header');
    header.append(el('h3', 'Supporter Leaderboard'), el('span', 'USD', 'scp-supporters-currency'));
    const intro = el('p', 'Thank you to everyone who supports the development of Copilot!', 'scp-supporters-intro');
    const tabs = el('div', null, 'scp-supporters-tabs');
    const status = el('p', 'Loading supporters…', 'scp-supporters-status'); status.setAttribute('role', 'status');
    const list = el('ol', null, 'scp-supporters-list');
    let mode = 'allTime', data = null, limit = 20, refreshing = false, lastRefresh = 0;
    const allTime = action('All Time', () => { mode = 'allTime'; limit = 20; render(); });
    const month = action('This Month', () => { mode = 'thisMonth'; limit = 20; render(); });
    tabs.append(allTime, month);
    const more = action('Show more', () => { limit += 20; render(); });
    const refresh = action('Refresh', () => update(true));
    const footer = el('div', null, 'scp-supporters-footer');
    const updated = el('small');
    const policy = el('a', 'Privacy & display name');
    policy.href = 'https://boosty.to/quren/posts/be9c4e03-c4fb-4f3d-9f43-b212c115a4e0';
    policy.target = '_blank'; policy.rel = 'noopener noreferrer';
    footer.append(updated, policy, refresh);
    const render = () => {
        allTime.setAttribute('aria-pressed', String(mode === 'allTime')); month.setAttribute('aria-pressed', String(mode === 'thisMonth'));
        const rows = data && (mode !== 'thisMonth' || data.month === new Date().toISOString().slice(0, 7)) ? data[mode] : [];
        list.replaceChildren();
        for (const row of rows.slice(0, limit)) {
            const item = el('li', null, 'scp-supporter-row' + (row.anonymous ? ' scp-supporter-anonymous' : row.rank <= 3 ? ' scp-supporter-top-' + row.rank : ''));
            if (row.anonymous) {
                item.append(el('span', 'Anonymous', 'scp-supporter-anonymous-label'), el('strong', formatSupporterAmount(row.usdCents), 'scp-supporter-amount'));
                list.append(item);
                continue;
            }
            const rank = el('span', String(row.rank), 'scp-supporter-rank');
            const name = el('span', row.name, 'scp-supporter-name'); name.title = row.name;
            const details = el('div', null, 'scp-supporter-details'); details.append(name, el('small', row.tier));
            item.append(rank, details, el('strong', formatSupporterAmount(row.usdCents), 'scp-supporter-amount')); list.append(item);
        }
        more.hidden = limit >= rows.length;
        if (data) {
            status.textContent = rows.length ? 'Supporters are listed by default. Private listings show amounts only.' : data.setupRequired.length ? 'The leaderboard is connected. Public listings are being set up.' : 'No public supporters in this period yet.';
            const stale = Date.now() - Date.parse(data.updatedAt) > 3600000;
            updated.textContent = `${stale ? 'Last saved update: ' : 'Updated: '}${new Date(data.updatedAt).toLocaleString()}. ${data.amountBasis === 'net' ? 'After platform fees. ' : ''}${data.converted ? 'Converted USD equivalents.' : ''}`;
        }
    };
    async function update(force) {
        if (refreshing || force && Date.now() - lastRefresh < 30000) return;
        refreshing = true; refresh.disabled = true; lastRefresh = Date.now();
        const result = await loadSupporters({ force });
        refreshing = false; refresh.disabled = !result.configured;
        if (!container.isConnected) return;
        data = result.data; render();
        if (result.error) status.textContent = data ? 'Showing the last saved ranking. Could not refresh it.' : result.error;
    }
    container.append(header, intro, tabs, status, list, more, footer);
    container._scpSupporters = { refresh: update };
    update(false);
}
