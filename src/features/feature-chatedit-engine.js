import { EXT_DISPLAY, CHAT_EDIT_FORMAT_BLOCK, DEFAULT_CHAT_EDIT_DIRECTIVE } from '../constants.js';
import { getSettings, getCurrentSession, addMessage, captureChangeTargetGuard, getChatStorageIdentity, prepareChangeProposalEvent, expandReadOnlyPromptMacros } from '../session.js';
import { applySearchReplaceToField, applyBulkReplacement, _repairJSON } from '../utils/util-text.js';
import { escHtml } from '../utils/util-dom.js';
import { ST_Host } from '../index.js';

function assertChatReady() {
    if (ST_Host?.chatLoadFailed || ST_Host?.isChatLoading) {
        throw new Error('Wait for the chat to finish loading before editing it.');
    }
}

/** Absolute indices of the last `depth` messages (never negative, never past the start). */
export function _lastIndices(total, depth) {
    if (!(depth > 0)) return [];
    const out = [];
    for (let i = Math.max(0, total - depth); i < total; i++) out.push(i);
    return out;
}

export function buildChatEditAIInstructions(settings, { previewState = null } = {}) {
    if (!settings.chatEditAIEnabled) return '';
    const ctx = SillyTavern.getContext();
    const stMsgs = ctx.chat || [];
    const chatDisplayName = ctx.chatMetadata?.name || (typeof window.chat_file_name === 'string' ? window.chat_file_name : '') || 'unknown';
    const depth = Math.max(0, parseInt(settings.contextDepth) || 0);
    let slice;
    try {
        const sess = getCurrentSession();
        const picked = sess.pickedChatIndices;
        if (picked && picked.length > 0) {
            slice = picked.filter(i => i >= 0 && i < stMsgs.length);
        } else {
            slice = _lastIndices(stMsgs.length, depth);
        }
    } catch(_) {
        slice = _lastIndices(stMsgs.length, depth);
    }
    const activeChatIds = slice.map(i => `#${i}`).join(', ') || 'none';
    const rawChatEditPrompt = settings.chatEditPrompt
        ? expandReadOnlyPromptMacros(settings.chatEditPrompt, { settings, previewState })
        : DEFAULT_CHAT_EDIT_DIRECTIVE.trim();
    const base = rawChatEditPrompt
        .replace('{{chat_edit_format}}', CHAT_EDIT_FORMAT_BLOCK)
        .replace('{{active_chat_ids}}', activeChatIds);
    const chatNameNote = `\nCurrent chat name: "${chatDisplayName}"`;
    return `<chat_messages_editing>\n${base}${chatNameNote}\n</chat_messages_editing>`;
}

export function parseChatChangesFromText(text) {
    const source = String(text || '');
    const raws = [];
    const blockRe = /```chat-changes(?![\w-])[ \t]*\r?\n?([\s\S]*?)```/g;
    let match, lastEnd = 0;
    while ((match = blockRe.exec(source)) !== null) { raws.push({ raw: match[1].trim(), blockIndex: raws.length }); lastEnd = blockRe.lastIndex; }
    const trailingOpen = source.slice(lastEnd).match(/(?:^|\r?\n)[ \t]*```chat-changes(?![\w-])[ \t]*\r?\n?([\s\S]*)$/);
    if (trailingOpen) raws.push({ raw: trailingOpen[1].trim(), blockIndex: raws.length });
    const changes = [];
    for (const { raw, blockIndex } of raws) {
        if (!raw) continue;
        try {
            const data = JSON.parse(raw);
            if (Array.isArray(data.changes)) {
                data.changes.forEach((change, sourceItemIndex) => { if (change && typeof change === 'object') { change.sourceOriginalProposalId = typeof change.proposalId === 'string' ? change.proposalId : null; change.sourceBlockIndex = blockIndex; change.sourceItemIndex = sourceItemIndex; } });
                changes.push(...data.changes);
                continue;
            }
        } catch (_) {}
        try {
            const data = JSON.parse(_repairJSON(raw));
            if (Array.isArray(data.changes)) {
                data.changes.forEach((change, sourceItemIndex) => { if (change && typeof change === 'object') { change.sourceOriginalProposalId = typeof change.proposalId === 'string' ? change.proposalId : null; change.sourceBlockIndex = blockIndex; change.sourceItemIndex = sourceItemIndex; } });
                changes.push(...data.changes);
            }
        } catch (_) {}
    }
    return changes.length ? _sanitizeChatChanges(changes) : null;
}

const _CHAT_CHANGE_ACTIONS = new Set(['replace', 'overwrite', 'prepend', 'append', 'bulk_replace', 'regex', 'delete', 'add', 'hide', 'unhide', 'rename_chat']);
const _CHAT_SUBMITTED_FIELDS = new Set([
    'proposalId', 'sourceItemVersion', 'sourceItemSlot', 'action', 'msg_index', 'msg_id', 'msg_indices', 'msg_range',
    'role', 'name', 'content', 'search', 'replace', 'patches', 'replacements', 'regex',
]);

/** Persist only the proposal and stable target identity, never derived live target objects/text. */
export function createSubmittedChatChange(change) {
    const snapshot = {};
    for (const [key, value] of Object.entries(change || {})) {
        if (_CHAT_SUBMITTED_FIELDS.has(key)) snapshot[key] = structuredClone(value);
    }
    return snapshot;
}

function _stableChatProposalId(change, position, seen) {
    const fields = Object.fromEntries(Object.entries(change).filter(([key]) => !['proposalId', 'previewTargets', 'previewSnapshot', 'previewInvalid', 'sourceItemVersion', 'sourceOriginalProposalId', 'sourceBlockIndex', 'sourceItemIndex'].includes(key)).sort(([a], [b]) => a.localeCompare(b)));
    const input = JSON.stringify(fields);
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) { hash ^= input.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    const base = `chat_${(hash >>> 0).toString(36)}`;
    let id = base, suffix = 0;
    while (seen.has(id)) id = `${base}_${++suffix || position}`;
    return id;
}

function _uniqueChatProposalId(change, position, seen, reserved = new Set()) {
    const base = _stableChatProposalId(change, position, new Set());
    let candidate = base, suffix = 0;
    while (seen.has(candidate) || reserved.has(candidate)) candidate = `${base}_${++suffix}`;
    return candidate;
}

/** Keep a mixed recognized/forward-compatible block intact during source normalization. */
export function hasUnknownChatChangeItems(text) {
    const source = String(text || '');
    const raws = [];
    const blockRe = /```chat-changes(?![\w-])[ \t]*\r?\n?([\s\S]*?)```/g;
    let match, lastEnd = 0;
    while ((match = blockRe.exec(source)) !== null) { raws.push({ raw: match[1].trim(), closed: true }); lastEnd = blockRe.lastIndex; }
    const trailingOpen = source.slice(lastEnd).match(/(?:^|\r?\n)[ \t]*```chat-changes(?![\w-])[ \t]*\r?\n?([\s\S]*)$/);
    if (trailingOpen) raws.push({ raw: trailingOpen[1].trim(), closed: false });
    return raws.some(({ raw }) => {
        if (!raw.trim()) return false;
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (_) {}
        if (!parsed) try { parsed = JSON.parse(_repairJSON(raw)); } catch (_) { return true; }
        if (!Array.isArray(parsed?.changes)) return true;
        try { return (_sanitizeChatChanges(structuredClone(parsed.changes))?.length || 0) !== parsed.changes.length; }
        catch (_) { return true; }
    });
}

export function isValidChatPreviewSnapshot(value) {
    return Array.isArray(value) && value.every(target => target && typeof target === 'object' && !Array.isArray(target) && Number.isInteger(target.index) && target.index >= 0 && typeof target.identity === 'string' && /^fp1:[0-9a-f]{16}$/.test(target.identity)) && new Set(value.map(target => target.index)).size === value.length;
}

export function _sanitizeChatChanges(changes) {
    if (!Array.isArray(changes)) return null;
    const valid = [];
    const ids = new Set();
    const reservedIds = new Set(changes.filter(c => c && typeof c === 'object' && typeof c.proposalId === 'string' && c.proposalId.trim()).map(c => c.proposalId));
    for (const c of changes) {
        if (!c || typeof c !== 'object') continue;
        if (Object.hasOwn(c, 'previewSnapshot') && !isValidChatPreviewSnapshot(c.previewSnapshot)) { delete c.previewSnapshot; c.previewInvalid = true; }
        if (!['replace', 'overwrite', 'prepend', 'append', 'bulk_replace', 'regex', 'delete', 'add', 'hide', 'unhide', 'rename_chat'].includes(c.action)) continue;

        if (c.action === 'rename_chat') {
            if (typeof c.name !== 'string' || !c.name.trim()) continue;
            if (typeof c.proposalId !== 'string' || !c.proposalId.trim()) c.proposalId = _uniqueChatProposalId(c, valid.length, ids, reservedIds);
            else if (ids.has(c.proposalId)) c.proposalId = _uniqueChatProposalId(c, valid.length, ids, reservedIds);
        ids.add(c.proposalId);
        valid.push(c);
            continue;
        }

        if (c.msg_indices !== undefined) {
            if (typeof c.msg_indices === 'string') {
                c.msg_indices = c.msg_indices.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
            }
            if (!Array.isArray(c.msg_indices) || !c.msg_indices.length) delete c.msg_indices;
            else c.msg_indices = [...new Set(c.msg_indices)].sort((a, b) => a - b);
        }

        if (c.action === 'add') {
            if (!c.role) c.role = 'assistant';
            if (c.msg_index !== undefined && c.msg_index !== null && !Number.isInteger(c.msg_index)) delete c.msg_index;
        } else if (c.action === 'bulk_replace' || c.action === 'hide' || c.action === 'unhide') {
            if (c.action === 'bulk_replace' && (!Array.isArray(c.replacements) || (!Array.isArray(c.msg_range) && !Array.isArray(c.msg_indices)))) continue;
            if (c.action === 'bulk_replace') {
                if (c.replacements.some(replacement => !replacement || typeof replacement !== 'object' || Array.isArray(replacement) || typeof (replacement.search || replacement.anchor) !== 'string' || typeof replacement.replace !== 'string')) continue;
                c.replacements = c.replacements.map(r => {
                    if (r && typeof r === 'object') {
                        r.search = r.search || r.anchor;
                        if (r.search !== undefined) return r;
                    }
                    return null;
                }).filter(Boolean);
            }
        } else {
            if (c.msg_index === undefined && c.msg_id === undefined && c.msg_range === undefined && !c.msg_indices) continue;
        }
        if (c.action === 'replace' && c.patches !== undefined && !Array.isArray(c.patches)) continue;
        if (c.action === 'replace' && Array.isArray(c.patches)) {
            if (c.patches.some(p => !p || typeof p !== 'object' || Array.isArray(p) || typeof (p.search || p.anchor) !== 'string' || typeof p.replace !== 'string')) continue;
            c.patches = c.patches.map(p => {
                if (p && typeof p === 'object') {
                    p.search = p.search || p.anchor;
                    if (p.search !== undefined) return p;
                }
                return null;
            }).filter(Boolean);
        }
        if (['replace', 'overwrite', 'prepend', 'append', 'delete', 'hide', 'unhide'].includes(c.action) && c.msg_index !== undefined && !Number.isInteger(c.msg_index)) continue;
        if (c.msg_indices !== undefined && (!Array.isArray(c.msg_indices) || c.msg_indices.some(index => !Number.isInteger(index)))) continue;
        if (typeof c.proposalId !== 'string' || !c.proposalId.trim()) c.proposalId = _uniqueChatProposalId(c, valid.length, ids, reservedIds);
        else if (ids.has(c.proposalId)) c.proposalId = _uniqueChatProposalId(c, valid.length, ids, reservedIds);
        ids.add(c.proposalId);
        valid.push(c);
    }
    return valid.length ? valid : null;
}

export function stripChatChangesBlock(text) {
    let source = String(text || ''), preservedUnknown = false;
    source = source.replace(/```chat-changes(?![\w-])[ \t]*\r?\n?[\s\S]*?```/g, block => {
        if (parseChatChangesFromText(block)?.length) return '';
        preservedUnknown = true;
        return block;
    });
    const openMarker = [...source.matchAll(/```chat-changes(?![\w-])/g)].at(-1)?.index;
    if (openMarker !== undefined && source.indexOf('```', openMarker + 3) === -1) {
        const openBlock = source.slice(openMarker);
        if (parseChatChangesFromText(openBlock)?.length) source = source.slice(0, openMarker);
        else preservedUnknown = true;
    }
    return preservedUnknown ? source : source.trim();
}

export function reconstructChatChangesBlock(pendingChanges) {
    if (!pendingChanges.length) return '';
    // Preview references are UI-only. Persist bounded fingerprints, never live chat text.
    const safe = pendingChanges.map(change => {
        const { previewTargets, previewSnapshot, sourceBlockIndex, sourceItemIndex, sourceAvatarId, ...proposal } = change;
        if (previewSnapshot !== undefined && !isValidChatPreviewSnapshot(previewSnapshot)) proposal.previewInvalid = true;
        else if (previewSnapshot) proposal.previewSnapshot = previewSnapshot.map(target => ({ index: target.index, identity: fingerprintChatPreviewIdentity(target.identity) }));
        return proposal;
    });
    return '```chat-changes\n{"changes": ' + JSON.stringify(safe, null, 2).replace(/`/g, '\\u0060') + '}\n```';
}

function _skipJsonWhitespace(source, index) { while (/\s/.test(source[index] || '') && index < source.length) index++; return index; }

function _skipJsonValue(source, index) {
    const first = source[index];
    if (first === '"') {
        let escaped = false;
        for (let i = index + 1; i < source.length; i++) {
            if (escaped) escaped = false;
            else if (source[i] === '\\') escaped = true;
            else if (source[i] === '"') return i + 1;
        }
        return -1;
    }
    if (first === '{' || first === '[') {
        const stack = [first === '{' ? '}' : ']'];
        let inString = false, escaped = false;
        for (let i = index + 1; i < source.length; i++) {
            const ch = source[i];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') { inString = true; continue; }
            if (ch === '{') stack.push('}');
            else if (ch === '[') stack.push(']');
            else if (ch === '}' || ch === ']') {
                if (stack.pop() !== ch) return -1;
                if (!stack.length) return i + 1;
            }
        }
        return -1;
    }
    let i = index;
    while (i < source.length && !/[\s,}\]]/.test(source[i])) i++;
    return i > index ? i : -1;
}

function _jsonArrayRanges(source, property) {
    // JSON.parse uses the root object's last duplicate key. Mirror that lookup lexically so
    // a nested metadata.changes array cannot steal source slots from the parsed root array.
    let i = _skipJsonWhitespace(source, 0);
    if (source[i++] !== '{') return null;
    let selected = null;
    while (i < source.length) {
        i = _skipJsonWhitespace(source, i);
        while (source[i] === ',') i = _skipJsonWhitespace(source, i + 1);
        if (source[i] === '}') break;
        const keyStart = i;
        const keyEnd = _skipJsonValue(source, keyStart);
        if (keyEnd < 0) return null;
        let key;
        try { key = JSON.parse(source.slice(keyStart, keyEnd)); } catch (_) { return null; }
        i = _skipJsonWhitespace(source, keyEnd);
        if (source[i++] !== ':') return null;
        i = _skipJsonWhitespace(source, i);
        const valueStart = i;
        const valueEnd = _skipJsonValue(source, valueStart);
        if (valueEnd < 0) return null;
        if (key === property && source[valueStart] === '[') {
            const ranges = [];
            let cursor = valueStart + 1;
            let valid = false;
            while (cursor < valueEnd - 1) {
                cursor = _skipJsonWhitespace(source, cursor);
                if (source[cursor] === ',') { cursor++; continue; }
                if (source[cursor] === ']') { valid = true; break; }
                const start = cursor;
                cursor = _skipJsonValue(source, cursor);
                if (cursor < 0 || cursor > valueEnd - 1) return null;
                ranges.push({ start, end: cursor });
            }
            if (source[_skipJsonWhitespace(source, valueEnd - 1)] === ']') valid = true;
            selected = valid ? ranges : null;
        } else if (key === property) selected = null;
        i = valueEnd;
    }
    return selected;
}

function _canonicalJson(value) {
    if (Array.isArray(value)) return value.map(_canonicalJson);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, _canonicalJson(value[key])]));
    return value;
}

export function replaceChatChangesAtSourceSlots(text, updates) {
    const source = String(text || '');
    if (!Array.isArray(updates) || !updates.length) return source;
    const blocks = [];
    const closedRe = /```chat-changes(?![\w-])[ \t]*\r?\n?([\s\S]*?)```/g;
    let match, lastEnd = 0;
    while ((match = closedRe.exec(source)) !== null) {
        const contentStart = match.index + match[0].indexOf(match[1]);
        blocks.push({ content: match[1], contentStart, contentEnd: contentStart + match[1].length, blockIndex: blocks.length });
        lastEnd = closedRe.lastIndex;
    }
    const tail = source.slice(lastEnd).match(/(?:^|\r?\n)[ \t]*```chat-changes(?![\w-])[ \t]*\r?\n?([\s\S]*)$/);
    if (tail) {
        const contentStart = lastEnd + tail.index + tail[0].indexOf(tail[1]);
        blocks.push({ content: tail[1], contentStart, contentEnd: source.length, blockIndex: blocks.length });
    }
    const replacements = [];
    for (const block of blocks) {
        const { content, blockIndex } = block;
        let data;
        try { data = JSON.parse(content); } catch (_) { try { data = JSON.parse(_repairJSON(content)); } catch (_) { continue; } }
        if (!Array.isArray(data?.changes)) continue;
        const ranges = _jsonArrayRanges(content, 'changes');
        if (!ranges || ranges.length !== data.changes.length) continue;
        const blockUpdates = updates.filter(change => change.sourceBlockIndex === blockIndex && Number.isInteger(change.sourceItemIndex));
        for (const change of blockUpdates) {
            const range = ranges[change.sourceItemIndex];
            const original = data.changes[change.sourceItemIndex];
            if (!range || !original || typeof original !== 'object' || Array.isArray(original)) return null;
            const originalId = typeof original.proposalId === 'string' && original.proposalId ? original.proposalId : null;
            if (change.sourceOriginalProposalId !== undefined && change.sourceOriginalProposalId !== originalId) return null;
            const { previewTargets, sourceBlockIndex: ignoredBlock, sourceItemIndex: ignoredIndex, sourceOriginalProposalId, sourceAvatarId, ...item } = change;
            const serialized = JSON.stringify(item).replace(/`/g, '\\u0060');
            if (JSON.stringify(_canonicalJson(original)) !== JSON.stringify(_canonicalJson(item))) {
                replacements.push({ start: block.contentStart + range.start, end: block.contentStart + range.end, content: serialized });
            }
        }
    }
    if (!updates.every(update => blocks.some(block => block.blockIndex === update.sourceBlockIndex))) return null;
    let result = source;
    replacements.sort((a, b) => b.start - a.start);
    for (const replacement of replacements) result = result.slice(0, replacement.start) + replacement.content + result.slice(replacement.end);
    return result;
}

export function insertChatChangesBeforeOpenTail(text, block) {
    const source = String(text || '');
    if (!block) return source;
    const markers = [...source.matchAll(/```chat-changes(?![\w-])/g)];
    const marker = markers.at(-1);
    if (marker && source.indexOf('```', marker.index + 3) === -1) {
        const before = source.slice(0, marker.index).trimEnd();
        const tail = source.slice(marker.index);
        return `${before}${before ? '\n\n' : ''}${block}\n\n${tail}`;
    }
    return `${source}${source ? '\n\n' : ''}${block}`;
}

export function _resolveStMsgByIndexOrId(change) {
    const ctx = SillyTavern.getContext();
    const msgs = ctx.chat || [];
    if (typeof change.msg_index === 'number' && Number.isInteger(change.msg_index)) {
        if (change.msg_index >= 0 && change.msg_index < msgs.length) {
            return { idx: change.msg_index, msg: msgs[change.msg_index] };
        }
    }
    if (change.msg_id !== undefined && change.msg_id !== null && change.msg_id !== '') {
        const raw = String(change.msg_id).trim();
        const numMatch = raw.match(/^#?(\d+)$/);
        if (numMatch) {
            const idx = Number(numMatch[1]);
            if (idx >= 0 && idx < msgs.length) return { idx, msg: msgs[idx] };
        }
        const byDate = msgs.findIndex(m => m && m.send_date !== undefined && String(m.send_date) === raw);
        if (byDate >= 0) return { idx: byDate, msg: msgs[byDate] };
    }
    return null;
}

async function saveEditedMessage(ctx, index, message, content) {
    const previous = message.mes;
    const swipe = message.swipe_id;
    const alternatives = message.swipes;
    const syncSwipe = Array.isArray(alternatives) && Number.isInteger(swipe) && swipe >= 0 && swipe < alternatives.length;
    const previousSwipe = syncSwipe ? alternatives[swipe] : undefined;
    message.mes = content;
    if (syncSwipe) alternatives[swipe] = content;
    try {
        await _saveChatMessage(ctx, index, message);
    } catch (error) {
        if (message.mes === content) message.mes = previous;
        if (syncSwipe && alternatives[swipe] === content) alternatives[swipe] = previousSwipe;
        throw error;
    }
}

export async function _saveChatMessage(ctx, idx, msg) {
    try {
        assertChatReady();
        if (typeof ctx.saveChat === 'function') await ctx.saveChat();
        else if (typeof window.saveChat === 'function') await window.saveChat();
        else throw new Error('Chat save API is unavailable.');
        const es = ctx.eventSource || window.eventSource;
        const et = ctx.event_types || window.event_types;
        if (es && et?.MESSAGE_UPDATED) {
            es.emit(et.MESSAGE_UPDATED, idx);
        }
        return true;
    } catch(e) { console.warn('[ChatEdit] Save error:', e); throw e; }
}

export async function _saveChatAfterDelete(ctx) {
    assertChatReady();
    if (typeof ctx.saveChat === 'function') await ctx.saveChat();
    else if (typeof window.saveChat === 'function') await window.saveChat();
    else throw new Error('Chat save API is unavailable.');
}

function fingerprintChatPreviewIdentity(identity) {
    if (/^fp1:[0-9a-f]{16}$/.test(identity)) return identity;
    let a = 2166136261, b = 2246822507;
    for (const char of String(identity)) { const code = char.codePointAt(0); a = Math.imul(a ^ code, 16777619); b = Math.imul(b ^ code, 3266489909); }
    return `fp1:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}
const chatPreviewIdentity = message => fingerprintChatPreviewIdentity(JSON.stringify([message?.mes, message?.send_date, message?.name, message?.is_user, message?.is_system, message?.extra?.id]));

export function captureChatChangePreview(change, msgs) {
    if (!['bulk_replace', 'regex'].includes(change.action) || change.previewInvalid) return;
    if (Object.hasOwn(change, 'previewSnapshot') && !isValidChatPreviewSnapshot(change.previewSnapshot)) { delete change.previewSnapshot; change.previewInvalid = true; return; }
    const selected = msgs.map((message, index) => ({ message, index, content: message.mes })).filter(({index}) => change.msg_indices ? change.msg_indices.includes(index) : change.msg_range ? index >= change.msg_range[0] && index <= change.msg_range[1] : change.msg_index === undefined || index === change.msg_index);
    change.previewSnapshot ||= selected.map(({message, index}) => ({ index, identity: chatPreviewIdentity(message) }));
    change.previewSnapshot = change.previewSnapshot.map(target => ({ index: target.index, identity: fingerprintChatPreviewIdentity(target.identity) }));
    Object.defineProperty(change, 'previewTargets', { configurable: true, writable: true, value: selected });
}

/** Re-evaluate bulk/regex targets against the live chat immediately before applying. */
export function validateLiveBulkChatChange(change, msgs = SillyTavern.getContext().chat || [], matches = []) {
    if (change?.previewInvalid || (change?.previewSnapshot !== undefined && !isValidChatPreviewSnapshot(change.previewSnapshot))) return { valid: false, affected: 0, reason: 'The saved preview is invalid. This proposal is read-only; request a new proposal.' };
    if (!['bulk_replace', 'regex'].includes(change?.action)) return { valid: true, affected: null };
    if (change.previewTargets && change.previewTargets.some(target => msgs[target.index] !== target.message || msgs[target.index]?.mes !== target.content)) return { valid: false, affected: 0, reason: 'The previewed message identity or content changed.' };
    let indices = [];
    if (Array.isArray(change.msg_indices) && change.msg_indices.length) indices = change.msg_indices.filter(i => Number.isInteger(i) && i >= 0 && i < msgs.length);
    else {
        let start = 0, end = msgs.length - 1;
        if (Array.isArray(change.msg_range)) [start, end] = change.msg_range;
        else if (change.msg_index !== undefined) start = end = change.msg_index;
        for (let i = Math.max(0, start); i <= Math.min(msgs.length - 1, end); i++) indices.push(i);
    }
    if (change.previewSnapshot && (change.previewSnapshot.length !== indices.length || change.previewSnapshot.some(target => !indices.includes(target.index) || chatPreviewIdentity(msgs[target.index]) !== target.identity))) return { valid: false, affected: 0, reason: 'The persisted preview target changed. Review a new proposal.' };
    for (const i of indices) {
        const content = msgs[i]?.mes || '';
        if (change.action === 'bulk_replace') {
            if ((change.replacements || []).some(r => {
                const needle = r.search || r.anchor;
                const outcome = needle && applyBulkReplacement(content, needle, r.replace || '');
                return outcome?.matched && outcome.result !== content;
            })) matches.push(i);
        } else {
            try {
                const m = (change.regex || '').match(/^\/([\s\S]+)\/([a-z]*)$/i);
                const re = m ? new RegExp(m[1], m[2]) : new RegExp(change.regex, 'g');
                re.lastIndex = 0;
                if (content.replace(re, change.replace || '') !== content) matches.push(i);
            } catch (_) { return { valid: false, affected: 0, reason: 'The regex is invalid.' }; }
        }
    }
    const affected = matches.length;
    return { valid: affected > 0, affected, reason: affected ? '' : 'No live messages match this proposal.' };
}

export function _refreshSTChatDOM(ctx) {
    try {
        if (typeof window.printMessages === 'function') window.printMessages();
        else if (typeof ctx.printMessages === 'function') ctx.printMessages();
        else {
            const es = ctx.eventSource || window.eventSource;
            const et = ctx.event_types || window.event_types;
            if (es && et?.CHAT_CHANGED) es.emit(et.CHAT_CHANGED);
        }
    } catch(_) {}
}

export async function logChatEditHistory(changes, statusStr, afterMsgId = null) {
    if (!changes?.length) return;
    try {
        const session = getCurrentSession();
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED');

        const newLines = changes.map(c => {
            let target = `\`#${escHtml(c.msg_index ?? c.msg_id ?? '?')}\``;
            if (c.msg_range && Array.isArray(c.msg_range)) target = `[${c.msg_range[0]}–${c.msg_range[1]}]`;
            if (Array.isArray(c.msg_indices) && c.msg_indices.length) target = `[${c.msg_indices.join(', ')}]`;
            let extras = c.affectedCount !== undefined ? ` (${c.affectedCount} affected)` : '';
            return `${icon} **${actionText}**: \`${escHtml(c.action)}\` on message ${target}${extras}`;
        });

        const uiChatMod = await import('../ui/ui-chat.js');
        if (afterMsgId && uiChatMod.addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — Chat message edits:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isChatEditHistory: true, isLBHistory: true, appliedLines: [...newLines] });

        const lbUiMod = await import('./feature-lorebook-ui.js');
        if (lbUiMod.appendLBHistoryEl) {
            lbUiMod.appendLBHistoryEl(msg);
        }
    } catch(_) {}
}

// Keep only the selected messages. Structural edits also need the original
// order to match, but never need a second stored copy of the entire chat.
function chatSelection(change, messages) {
    if (change.action === 'add') return [];
    if (['bulk_replace', 'regex'].includes(change.action)) {
        const indices = [];
        validateLiveBulkChatChange(change, messages, indices);
        return indices;
    }
    if (change.msg_indices?.length) return change.msg_indices.filter(i => messages[i]);
    if (!change.msg_range && Number.isInteger(change.msg_index)) return messages[change.msg_index] ? [change.msg_index] : [];
    if (!['hide', 'unhide'].includes(change.action)) return [];
    const [start, end] = change.msg_range || [0, messages.length - 1];
    return messages.flatMap((_, i) => i >= start && i <= end ? [i] : []);
}

const chatFingerprint = messages => fingerprintChatPreviewIdentity(JSON.stringify(messages));

function selectedSnapshot(ctx, indices, structural) {
    return {
        indices, messages: structuredClone(indices.map(i => ctx.chat[i])),
        name: ctx.chatMetadata?.name ?? null,
        ...(structural ? { fingerprint: chatFingerprint(ctx.chat) } : {}),
    };
}

export async function applyChatChanges(changes, afterMsgId = null, { deferReport = false, journaled = false, onHostWriteStart = null } = {}) {
    if (journaled && changes.some(change => change.action === 'rename_chat')) {
        const error = new Error('Chat rename proposals cannot preserve the session binding. Rename the chat in SillyTavern. No chat write was attempted.');
        error.code = 'JOURNAL_HOST_UNAVAILABLE'; throw error;
    }
    const ctx = SillyTavern.getContext();
    const msgs = ctx.chat;
    if (!msgs) { toastr.error('[ChatEdit] No active chat.', EXT_DISPLAY); return []; }
    const successLog = [];
    const current = captureChangeTargetGuard();
    const assertCurrent = () => { assertChatReady(); if (!current()) throw new Error('The active chat changed. Remaining targets were left untouched.'); };
    let hostWriteNotified = false;
    const markHostWrite = (wp) => {
        if (!hostWriteNotified) {
            hostWriteNotified = true;
            onHostWriteStart?.();
        }
        wp.attempted = true;
    };

    for (const change of changes) {
        let writeProgress = { attempted: false, persisted: 0 };
        let undoData, targets;
        const structural = ['delete', 'add'].includes(change.action);
        if (journaled) {
            const indices = chatSelection(change, msgs);
            targets = indices.map(i => msgs[i]);
            undoData = { identity: JSON.parse(getChatStorageIdentity()).slice(0, 3),
                before: selectedSnapshot(ctx, indices, structural), after: null };
            if (!await prepareChangeProposalEvent(getCurrentSession(), change.proposalId, {
                undoData, reversible: true, reason: '', applyPending: true, operationOwner: change,
            })) throw new Error('The local chat snapshot could not be saved.');
        }
        try {
            assertCurrent();
            if (undoData && !chatJournalMatches(undoData, undoData.before)) throw new Error('The chat changed during preparation.');
            const validation = validateLiveBulkChatChange(change, msgs);
            if (!validation.valid) throw new Error(validation.reason);
            if (change.action === 'rename_chat') {
                const newName = change.name.trim();
                const ctx2 = SillyTavern.getContext();
                const oldFileName = window.chat_file_name;

                try {
                    if (typeof ctx2.executeSlashCommandsWithOptions !== 'function') throw new Error('Chat rename API is unavailable.');
                    assertCurrent();
                    writeProgress.attempted = true;
                    await ctx2.executeSlashCommandsWithOptions(`/renamechat ${newName}`);
                    writeProgress.persisted++;
                    assertCurrent();

                    if (window.chat_file_name && window.chat_file_name !== oldFileName) {
                        const sess = getCurrentSession();
                        if (sess && sess.stChatId === oldFileName) {
                            sess.stChatId = window.chat_file_name;
                        }
                    }

                    if (ctx2.chatMetadata) {
                        ctx2.chatMetadata.name = newName;
                    }
                    successLog.push(change);
                } catch(e) {
                    console.error('[ChatEdit] Error renaming chat', e);
                    if (writeProgress.attempted) {
                        successLog.push({ ...change, outcome: 'uncertain', knownAffected: writeProgress.persisted, error: e.message });
                        toastr.warning('[ChatEdit] Chat rename outcome is uncertain; verify the chat name before retrying.', EXT_DISPLAY, { timeOut: 10000 });
                    }
                }
                continue;
            }
            if (change.action === 'hide' || change.action === 'unhide') {
                if (typeof ctx.executeSlashCommandsWithOptions !== 'function') throw new Error('Chat visibility command API is unavailable.');
                const cmd = change.action === 'hide' ? '/hide' : '/unhide';
                if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                    const valid = change.msg_indices.filter(i => i >= 0 && i < msgs.length);
                    const expected = new Map(valid.map(idx => [idx, msgs[idx]]));
                    for (const idx of valid) {
                        assertCurrent();
                        if (msgs[idx] !== expected.get(idx)) throw new Error('A visibility target moved. Remaining messages were left untouched.');
                        writeProgress.attempted = true;
                        await ctx.executeSlashCommandsWithOptions(`${cmd} ${idx}-${idx}`);
                        writeProgress.persisted++;
                        assertCurrent();
                    }
                    successLog.push({ ...change, affectedCount: valid.length });
                } else {
                    let startIdx = 0, endIdx = msgs.length - 1;
                    if (Array.isArray(change.msg_range)) {
                        startIdx = change.msg_range[0]; endIdx = change.msg_range[1];
                    } else if (change.msg_index !== undefined) {
                        startIdx = change.msg_index; endIdx = change.msg_index;
                    }
                    assertCurrent();
                    markHostWrite(writeProgress);
                    await ctx.executeSlashCommandsWithOptions(`${cmd} ${startIdx}-${endIdx}`);
                    writeProgress.persisted++;
                    assertCurrent();
                    successLog.push({ ...change, affectedCount: endIdx - startIdx + 1 });
                }
                continue;
            }

            if (change.action === 'add') {
                const isSys = change.role === 'system';
                const isUser = change.role === 'user';
                let assistantName = ctx.name2 || 'Character';
                let forceAvatar;
                if (!isSys && !isUser) {
                    if (ctx.groupId && Array.isArray(ctx.groups)) {
                        const group = ctx.groups.find(g => String(g.id) === String(ctx.groupId));
                        const members = (group?.members || []).map(av => (ctx.characters || []).find(c => c?.avatar === av)).filter(Boolean);
                        const named = change.name ? members.find(c => c.name === change.name) : null;
                        const picked = named || members[0];
                        if (picked) { assistantName = picked.name || assistantName; forceAvatar = picked.avatar; }
                        else if (change.name) assistantName = change.name;
                    } else if (change.name && !ctx.name2) {
                        assistantName = change.name;
                    }
                }
                const text = change.content || '';
                const newMsg = {
                    name: isSys ? 'System' : (isUser ? (ctx.name1 || 'User') : assistantName),
                    is_user: isUser,
                    is_system: isSys,
                    send_date: Date.now(),
                    mes: text,
                    swipes: [text],
                    swipe_id: 0,
                    swipe_info: [{}],
                    ...(forceAvatar ? { force_avatar: forceAvatar } : {}),
                    extra: {}
                };
                let insertIdx = msgs.length;
                if (typeof change.msg_index === 'number' && change.msg_index >= 0) {
                    insertIdx = Math.min(change.msg_index, msgs.length);
                }
                assertCurrent();
                msgs.splice(insertIdx, 0, newMsg);
                assertCurrent();
                markHostWrite(writeProgress);
                try { await _saveChatAfterDelete(ctx); }
                catch (error) { const ownIndex = msgs.indexOf(newMsg); if (ownIndex >= 0) msgs.splice(ownIndex, 1); throw error; }
                writeProgress.persisted++;
                assertCurrent();
                successLog.push(change);
                continue;
            }

            if (change.action === 'bulk_replace' || change.action === 'regex') {
                let targetIndices = [];
                if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                    targetIndices = change.msg_indices.filter(i => i >= 0 && i < msgs.length);
                } else {
                    let startIdx = 0, endIdx = msgs.length - 1;
                    if (Array.isArray(change.msg_range)) {
                        startIdx = change.msg_range[0]; endIdx = change.msg_range[1];
                    } else if (change.msg_index !== undefined) {
                        startIdx = change.msg_index; endIdx = change.msg_index;
                    }
                    for (let i = Math.max(0, startIdx); i <= Math.min(msgs.length - 1, endIdx); i++) targetIndices.push(i);
                }

                const targets = targetIndices.map(i => ({ i, msg: msgs[i], content: msgs[i]?.mes }));
                let affected = 0;
                for (const target of targets) {
                    const { i, msg } = target;
                    assertCurrent();
                    if (!msg || msgs[i] !== msg || msg.mes !== target.content) throw new Error('A bulk target moved or changed. Remaining messages were left untouched.');
                    let content = msg.mes || '';
                    let changed = false;

                    if (change.action === 'bulk_replace') {
                        for (const rp of (change.replacements || [])) {
                            if (!rp.search && !rp.anchor) continue;
                            const { result, matched } = applyBulkReplacement(content, rp.search || rp.anchor, rp.replace || '');
                            if (matched && result !== content) { content = result; changed = true; }
                        }
                    } else if (change.action === 'regex') {
                        try {
                            const m = (change.regex || '').match(/^\/([\s\S]+)\/([a-z]*)$/i);
                            const re = m ? new RegExp(m[1], m[2]) : new RegExp(change.regex, 'g');
                            re.lastIndex = 0;
                            if (re.test(content)) {
                                re.lastIndex = 0;
                                content = content.replace(re, change.replace || '');
                                changed = true;
                            }
                        } catch(e) { toastr.error(`[ChatEdit] Invalid regex: ${change.regex}`, EXT_DISPLAY); }
                    }

                    if (changed) {
                        const previousContent = msg.mes;
                        if (content === previousContent) continue;
                        assertCurrent();
                        markHostWrite(writeProgress);
                        await saveEditedMessage(ctx, i, msg, content);
                        assertCurrent();
                        affected++;
                        writeProgress.persisted++;
                        assertCurrent();
                    }
                }
                if (affected > 0) successLog.push({ ...change, affectedCount: affected });
                continue;
            }

            if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                let allSuccess = true;
                const sortedIndices = [...change.msg_indices].sort((a, b) =>
                    change.action === 'delete' ? b - a : a - b
                );
                const targets = new Map(sortedIndices.map(idx => [idx, { msg: msgs[idx], content: msgs[idx]?.mes }]));
                for (const idx of sortedIndices) {
                    assertCurrent();
                    const expected = targets.get(idx);
                    if (msgs[idx] !== expected.msg || msgs[idx]?.mes !== expected.content) throw new Error('A message target moved or changed. Remaining messages were left untouched.');
                    if (idx < 0 || idx >= msgs.length) {
                        toastr.warning(`[ChatEdit] Message #${idx} not found`, EXT_DISPLAY, { timeOut: 6000 });
                        allSuccess = false; continue;
                    }
                    const msg = msgs[idx];
                    if (change.action === 'delete') {
                        assertCurrent();
                        msgs.splice(idx, 1);
                        const afterDelete = [...msgs];
                        markHostWrite(writeProgress);
                        try { await _saveChatAfterDelete(ctx); }
                        catch (error) { if (msgs.length === afterDelete.length && msgs.every((item, i) => item === afterDelete[i])) msgs.splice(idx, 0, msg); throw error; }
                        writeProgress.persisted++;
                        assertCurrent();
                        continue;
                    }
                    let content = msg.mes || '';
                    if (change.action === 'overwrite') {
                        content = change.content || '';
                    } else if (change.action === 'prepend') {
                        content = (change.content || '') + content;
                    } else if (change.action === 'append') {
                        content = content + (change.content || '');
                    } else if (change.action === 'replace') {
                        let matched = true;
                        for (const patch of (change.patches || [])) {
                            const { result, matched: m, reason } = applySearchReplaceToField(content, patch.search || patch.anchor || '', patch.replace || '');
                            if (!m) { toastr.warning(`[ChatEdit] ANCHOR ${reason === 'ambiguous' ? 'is ambiguous (matches several places)' : 'not found'} in #${idx}: "${(patch.search || patch.anchor || '').slice(0, 60)}"`, EXT_DISPLAY, { timeOut: 8000 }); matched = false; break; }
                            content = result;
                        }
                        if (!matched) { allSuccess = false; continue; }
                    }
                    const previousContent = msg.mes;
                    if (content === previousContent) continue;
                    assertCurrent();
                    markHostWrite(writeProgress);
                    await saveEditedMessage(ctx, idx, msg, content);
                    writeProgress.persisted++;
                    assertCurrent();
                }
                if (allSuccess && writeProgress.persisted > 0) successLog.push(change);
                else if (writeProgress.persisted) successLog.push({ ...change, outcome: 'partial', affectedCount: writeProgress.persisted, knownAffected: writeProgress.persisted, error: 'Later targets no longer matched.' });
                continue;
            }

            const resolved = _resolveStMsgByIndexOrId(change);
            if (!resolved) {
                toastr.warning(`[ChatEdit] Message not found: Index ${change.msg_index ?? change.msg_id}`, EXT_DISPLAY, { timeOut: 6000 });
                continue;
            }
            const { idx, msg } = resolved;

            if (change.action === 'delete') {
                const original = msgs[idx];
                assertCurrent();
                msgs.splice(idx, 1);
                const afterDelete = [...msgs];
                assertCurrent();
                markHostWrite(writeProgress);
                try { await _saveChatAfterDelete(ctx); }
                catch (error) { if (msgs.length === afterDelete.length && msgs.every((item, i) => item === afterDelete[i])) msgs.splice(idx, 0, original); throw error; }
                writeProgress.persisted++;
                assertCurrent();
                successLog.push(change);
                continue;
            }

            let content = msg.mes || '';
            if (change.action === 'overwrite') {
                content = change.content || '';
            } else if (change.action === 'prepend') {
                content = (change.content || '') + content;
            } else if (change.action === 'append') {
                content = content + (change.content || '');
            } else if (change.action === 'replace') {
                let allMatched = true;
                for (const patch of (change.patches || [])) {
                    const { result, matched, reason } = applySearchReplaceToField(content, patch.search || patch.anchor || '', patch.replace || '');
                    if (!matched) {
                        toastr.warning(`[ChatEdit] ANCHOR ${reason === 'ambiguous' ? 'is ambiguous (matches several places)' : 'not found'} in message ${change.msg_index ?? change.msg_id}: "${(patch.search || patch.anchor || '').slice(0, 60)}"`, EXT_DISPLAY, { timeOut: 8000 });
                        allMatched = false; break;
                    }
                    content = result;
                }
                if (!allMatched) continue;
            }
            const previousContent = msg.mes;
            if (content === previousContent) continue;
            assertCurrent();
            markHostWrite(writeProgress);
            await saveEditedMessage(ctx, idx, msg, content);
            writeProgress.persisted++;
            assertCurrent();
            successLog.push(change);
        } catch (e) {
            console.error(`[ST-Copilot-Debug] ChatEdit Failed:`, e);
            if (writeProgress.attempted) {
                successLog.push({ ...change, outcome: 'uncertain', knownAffected: writeProgress.persisted, error: e.message });
                toastr.warning(`[ChatEdit] Outcome uncertain: ${writeProgress.persisted} earlier message(s) saved; the last save may also have reached storage.`, EXT_DISPLAY, { timeOut: 10000 });
            } else toastr.error(`[ChatEdit] Failed on change: ${e.message}`, EXT_DISPLAY, { timeOut: 10000 });
        } finally {
            if (undoData && current()) {
                const before = undoData.before;
                if (structural) {
                    const adding = change.action === 'add';
                    const removed = before.indices.flatMap((i, n) => msgs.includes(targets[n]) ? [] : [n]);
                    const index = Number.isInteger(change.msg_index) && change.msg_index >= 0 ? Math.min(change.msg_index, msgs.length - 1) : msgs.length - 1;
                    undoData = { ...undoData,
                        before: { ...before, indices: removed.map(n => before.indices[n]), messages: removed.map(n => before.messages[n]) },
                        after: selectedSnapshot(ctx, adding && writeProgress.persisted ? [index] : [], true) };
                } else {
                    // An uncertain request may have reached SillyTavern even if
                    // its in-memory mutation was rolled back. Keep the evidence.
                    const uncertain = writeProgress.attempted && !writeProgress.persisted;
                    const changed = before.indices.flatMap((i, n) => {
                        if (msgs[i] !== targets[n]) return [];
                        return uncertain || JSON.stringify(msgs[i]) !== JSON.stringify(before.messages[n]) ? [n] : [];
                    });
                    const indices = changed.map(n => before.indices[n]);
                    undoData = { ...undoData, before: { ...before, indices, messages: changed.map(n => before.messages[n]) },
                        after: selectedSnapshot(ctx, indices, false) };
                }
                if (!await prepareChangeProposalEvent(getCurrentSession(), change.proposalId, { undoData, reversible: JSON.stringify(undoData.before) !== JSON.stringify(undoData.after), reason: '', operationOwner: change })) {
                    throw new Error('The local chat outcome could not be saved. Open Change Journal before retrying.');
                }
            }
        }
    }

    const confirmedSuccesses = successLog.filter(entry => !entry.outcome && (entry.affectedCount === undefined || entry.affectedCount > 0));
    if (successLog.length && current()) _refreshSTChatDOM(ctx);
    if (confirmedSuccesses.length > 0 && !deferReport && current()) {
        await logChatEditHistory(confirmedSuccesses, 'Applied', afterMsgId);
        toastr.success(`[ChatEdit] ${confirmedSuccesses.length} change(s) applied.`, EXT_DISPLAY);
    }
    return successLog;
}


export function readChatJournalValue() {
    const ctx = SillyTavern.getContext();
    if (!Array.isArray(ctx.chat)) throw new Error('The current chat is unavailable.');
    return { messages: structuredClone(ctx.chat), name: ctx.chatMetadata?.name ?? null };
}

function chatJournalDelta(data) {
    if (!Array.isArray(data?.before?.messages) || !Array.isArray(data?.after?.messages) || data.before.messages.length !== data.after.messages.length) return null;
    return data.before.messages.flatMap((before, index) => {
        const after = data.after.messages[index];
        return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ before, after, index: data.before.indices?.[index] }];
    });
}

function chatJournalMatches(data, value) {
    if (!data || JSON.stringify(data.identity) !== JSON.stringify(JSON.parse(getChatStorageIdentity()).slice(0, 3))) return false;
    if (!value) return false;
    if (Array.isArray(value.indices)) {
        const ctx = SillyTavern.getContext();
        if ((ctx.chatMetadata?.name ?? null) !== value.name || value.indices.length !== value.messages.length) return false;
        if (value.fingerprint && chatFingerprint(ctx.chat) !== value.fingerprint) return false;
        return value.indices.every((i, n) => Number.isInteger(i) && i >= 0 && i < ctx.chat.length &&
            JSON.stringify(ctx.chat[i]) === JSON.stringify(value.messages[n]));
    }
    const current = readChatJournalValue(), delta = chatJournalDelta(data);
    if (!delta) return JSON.stringify(current) === JSON.stringify(value);
    if (current.name !== value.name) return false;
    const used = new Set(), side = value === data.before ? 'before' : 'after';
    return delta.every(change => {
        const matches = current.messages.map((message, index) => ({ message, index })).filter(({ message }) => JSON.stringify(message) === JSON.stringify(change[side]));
        if (matches.length !== 1 || used.has(matches[0].index)) return false;
        used.add(matches[0].index); return true;
    });
}

export function inspectChatProposal(data) {
    try { return chatJournalMatches(data, data.after) ? 'after' : chatJournalMatches(data, data.before) ? 'before' : 'conflict'; }
    catch { return 'unavailable'; }
}

export function previewChatUndo(data) {
    if (inspectChatProposal(data) !== 'after') throw new Error('The chat target changed. Undo is blocked to preserve newer edits.');
    const result = readChatJournalValue(), delta = chatJournalDelta(data);
    if (data.before.fingerprint) {
        for (const i of [...data.after.indices].sort((a, b) => b - a)) result.messages.splice(i, 1);
        const restored = data.before.indices.map((i, n) => ({ i, message: data.before.messages[n] }));
        for (const { i, message } of restored.sort((a, b) => a.i - b.i)) result.messages.splice(i, 0, structuredClone(message));
        if (chatFingerprint(result.messages) !== data.before.fingerprint) throw new Error('The original message order cannot be restored.');
        return result;
    }
    if (!delta) return structuredClone(data.before);
    for (const change of delta) {
        const index = change.index ?? result.messages.findIndex(message => JSON.stringify(message) === JSON.stringify(change.after));
        result.messages[index] = structuredClone(change.before);
    }
    if (data.before.name !== data.after.name) result.name = data.before.name;
    return result;
}

export async function undoChatProposal(data) {
    if (ST_Host?.chatLoadFailed || ST_Host?.isChatLoading) return { status: 'conflict' };
    if (!data?.before || !data?.after || inspectChatProposal(data) !== 'after') return { status: 'conflict' };
    const current = captureChangeTargetGuard(), ctx = SillyTavern.getContext();
    const previous = [...ctx.chat];
    const delta = chatJournalDelta(data);
    const replacements = delta?.map(change => ({ index: change.index ?? ctx.chat.findIndex(message => JSON.stringify(message) === JSON.stringify(change.after)), before: structuredClone(change.before) }));
    let restored;
    if (replacements) for (const change of replacements) ctx.chat[change.index] = change.before;
    else {
        try { restored = previewChatUndo(data).messages; } catch { return { status: 'conflict' }; }
        ctx.chat.splice(0, ctx.chat.length, ...restored);
    }
    if (ctx.chatMetadata && data.before.name !== data.after.name) ctx.chatMetadata.name = data.before.name;
    try {
        await _saveChatAfterDelete(ctx);
        if (!current()) return { status: 'unconfirmed', reason: 'The chat changed during Undo.' };
        _refreshSTChatDOM(ctx);
        return inspectChatProposal(data) === 'before' ? { status: 'undone' } : { status: 'conflict' };
    } catch (error) {
        if (current()) {
            if (replacements) for (const change of replacements) { if (ctx.chat[change.index] === change.before) ctx.chat[change.index] = previous[change.index]; }
            else if (JSON.stringify(ctx.chat) === JSON.stringify(restored)) ctx.chat.splice(0, ctx.chat.length, ...previous);
            if (ctx.chatMetadata?.name === data.before.name && data.before.name !== data.after.name) ctx.chatMetadata.name = data.after.name;
        }
        return { status: 'unconfirmed', reason: error.message };
    }
}
