import { EXT_DISPLAY } from '../constants.js';
import { getCurrentSessionFileId, SESSION_FILE_RE } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { showCustomDialog } from '../utils/util-dom.js';

const MAX_LIST_ROWS = 30;

function _collectSessionFileNames(node, out = new Set(), depth = 0) {
    if (depth > 8 || node == null) return out;
    if (typeof node === 'string') {
        const base = node.split(/[\\/]/).pop();
        if (SESSION_FILE_RE.test(base)) out.add(base);
    } else if (Array.isArray(node)) {
        for (const value of node) _collectSessionFileNames(value, out, depth + 1);
    } else if (typeof node === 'object') {
        for (const value of Object.values(node)) _collectSessionFileNames(value, out, depth + 1);
    }
    return out;
}

async function _listSessionFilesOnDisk(ctx) {
    const headers = { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' };
    const res = await fetch('/api/data-maid/report', { method: 'POST', headers, body: JSON.stringify({}) });
    if (!res.ok || res.redirected) throw new Error(`Data Maid report failed: HTTP ${res.status}`);
    const data = await res.json();
    const names = _collectSessionFileNames(data.report ?? data);
    if (data.token) { try { await fetch('/api/data-maid/finalize', { method: 'POST', headers, body: JSON.stringify({ token: data.token }) }); } catch (_) {} }
    return names;
}

export async function discoverSessionFileCandidates() {
    return [...await _listSessionFilesOnDisk(SillyTavern.getContext())].slice(0, MAX_LIST_ROWS);
}

async function _collectReferencedIds(ctx) {
    const referenced = new Set();
    const addMeta = meta => { const id = meta?.st_copilot?.file_id; if (id) referenced.add(id); };
    const res = await fetch('/api/chats/recent', {
        method: 'POST', headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ metadata: true }),
    });
    if (!res.ok) throw new Error(`Chat list failed: HTTP ${res.status}`);
    const chats = await res.json();
    if (!Array.isArray(chats)) throw new Error('Chat list was invalid');
    for (const chat of chats) {
        addMeta(chat.chat_metadata);
        const chatId = String(chat.file_name ?? chat.chat_id ?? '').replace(/\.jsonl$/i, '');
        if (chatId) referenced.add(`copilot_sess_${chatId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
    }
    addMeta(ctx.chatMetadata);
    const current = getCurrentSessionFileId();
    if (current) referenced.add(current);
    return referenced;
}

/** Report candidates only: the host chat list can omit unreadable chats. */
export async function runOrphanCleanup() {
    const ctx = SillyTavern.getContext();
    try {
        toastr.info('Scanning Copilot session files…', EXT_DISPLAY);
        const [onDisk, referenced] = await Promise.all([_listSessionFilesOnDisk(ctx), _collectReferencedIds(ctx)]);
        const candidates = [...onDisk].filter(id => !referenced.has(id));
        _dbgAdd('CLEANUP_SCAN', { onDisk: onDisk.size, referenced: referenced.size, candidates: candidates.length });
        const rows = candidates.slice(0, MAX_LIST_ROWS);
        const more = candidates.length > rows.length ? `\n…and ${candidates.length - rows.length} more` : '';
        await showCustomDialog({
            type: 'alert', title: 'Session file scan',
            message: `${candidates.length} file(s) were not referenced by scanned chats. Some chats may not have been scanned, so no files were deleted.${rows.length ? `\n\n${rows.join('\n')}${more}` : ''}`,
        });
    } catch (e) {
        _dbgAdd('CLEANUP_FAILED', { error: e?.message || String(e) });
        console.error(`[${EXT_DISPLAY}] session file scan failed:`, e);
        toastr.error(`Session file scan failed: ${e.message}. No files were deleted.`, EXT_DISPLAY, { timeOut: 10000 });
    }
}
