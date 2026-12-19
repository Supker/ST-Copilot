import { anchorHelp, selectionFor } from '../ui/ui-proposal-review.js';
import { patchLorebookSettings, lorebookSettingsControls } from './feature-lorebook-settings.js';
import { createProposalTemplate, createProposalItemTemplate, populateProposalItemMeta } from '../ui/ui-proposal-template.js';
import { lorebookContextPin, toggleLorebookPin, syncPinButton } from './feature-context-pins.js';
import { beginManualJournalChange, finishManualJournalChange } from './feature-journal-history.js';
import { EXT_DISPLAY, I, THEME_PRESETS, EMBEDDED_BOOK_KEY } from '../constants.js';
import { state } from '../state.js';
import { getSettings, saveSettings, getCurrentSession, addMessage, deleteMsg, saveSessionsToMetadata, genId, claimChangeProposalOperations, releaseChangeProposalOperation, isChangeProposalOperationLive, getProposalSwipeIdentity, getAcknowledgedChangeJournal, getChangeJournal, recordChangeProposalEvent, prepareChangeProposalEvent, transitionChangeProposalEvent, persistChangeJournal, captureChangeTargetGuard, ensureChangeProposalId, isChangeProposalIdUnique, canRequestManualLorebookApply, LOREBOOK_JOURNAL_UNAVAILABLE_REASON } from '../session.js';
import { getCharCreationBlockRange } from './feature-character-engine.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { escHtml, showCustomDialog, copyText } from '../utils/util-dom.js';
import { fetchWorldInfoBook, saveWorldInfoBook, wiEntriesToArray, getDisplayName, getActiveLorebookNames, getEntryOverrideKey, buildLorebookContextBlock, stripLBChangesBlock, parseLBChangesFromText, hasUnknownLBChangeItems, insertLBChangesBeforeOpenTail, replaceLBChangesAtSourceSlots, resolveLBChangeTarget, resolveCanonicalLorebookName, bindNewLorebookToCharacter, newLorebookOwner, lorebookCharacters, canCreateLorebook, createSubmittedLBChange, getManualLorebookHost, wiCache, lastActiveEntries } from './feature-lorebook-engine.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import { openTextDiffModal } from '../utils/util-diff.js';

import { applyCustomTheme, bringWindowToFront } from '../ui/ui-window.js';
import { updateMsgCount, scrollToBottom, _renderMsgBodyContent, addHistoryToSwipe } from '../ui/ui-chat.js';
import { recordStat, SM } from './feature-stats.js';

export function reconstructLBChangesBlock(pendingChanges) {
    if (!pendingChanges.length) return '';
    const safe = pendingChanges.map(change => {
        const { sourceBlockIndex, sourceItemIndex, sourceAvatarId, ...proposal } = change;
        return proposal;
    });
    return '```lorebook-changes\n{"changes": ' + JSON.stringify(safe, null, 2).replace(/`/g, '\\u0060') + '}\n```';
}

export function openDiffModal(change, originalEntry) {
    const originalContent = originalEntry?.content || '';
    let newContent = change.content ?? originalContent;

    if (change.action === 'patch' && originalEntry) {
        let current = originalContent;
        for (const patch of (change.patches || [])) {
            const { result } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace || '');
            current = result;
        }
        newContent = current;
    } else if (change.action === 'prepend' && originalEntry) {
        newContent = (change.content || '') + originalContent;
    } else if (change.action === 'append' && originalEntry) {
        newContent = originalContent + (change.content || '');
    }

    const entryName = change.name || originalEntry?.comment || `Entry #${change.uid || '?'}`;
    const title = `Diff: "${entryName}" in ${change.worldName || '?'}`;
    const proposed = {...structuredClone(originalEntry||{}),content:newContent};
    if (change.name !== undefined) proposed.comment = change.name;
    patchLorebookSettings(proposed, change);
    if(change.constant!==undefined&&change.trigger===undefined)proposed.constant=change.constant;
    if(change.triggers!==null&&change.triggers!==undefined)proposed.key=change.triggers;
    applyEntryModeOverrides(proposed, change);
    openTextDiffModal(title, JSON.stringify(originalEntry||{},null,2), JSON.stringify(proposed,null,2));
}

export function renderLBHistoryContent(msg, contentEl) {
    contentEl.innerHTML = '';
    const lines = msg.appliedLines || [];
    const accepted = lines.filter(l => l.includes('ACCEPTED')).length;
    const rejected = lines.filter(l => l.includes('REJECTED')).length;
    const dismissed = lines.filter(l => l.includes('DISMISSED')).length;

    const summaryParts = [];
    if (accepted) summaryParts.push(`${accepted} applied`);
    if (rejected) summaryParts.push(`${rejected} rejected`);
    if (dismissed) summaryParts.push(`${dismissed} dismissed`);
    const summaryStr = summaryParts.length ? summaryParts.join(', ') : `${lines.length} change${lines.length !== 1 ? 's' : ''}`;

    const summaryRow = document.createElement('div');
    summaryRow.style.cssText = 'font-size:12px;font-weight:600;color:var(--scp-text);margin-bottom:4px';
    summaryRow.textContent = `System Notification: ${summaryStr}`;
    contentEl.appendChild(summaryRow);

    if (lines.length) {
        const details = document.createElement('details');
        details.className = 'scp-hist-details';
        const summary = document.createElement('summary');
        summary.className = 'scp-hist-summary';
        summary.textContent = 'Show details';
        details.appendChild(summary);

        const detailsBody = document.createElement('div');
        detailsBody.className = 'scp-hist-body';
        for (const line of lines) {
            const stripped = line.replace(/\*\*/g, '').replace(/`/g, '');
            const isAccepted = stripped.includes('ACCEPTED');
            const isRejected = stripped.includes('REJECTED') && !stripped.includes('DISMISSED');
            const dot = document.createElement('div');
            dot.className = 'scp-hist-item';
            dot.style.cssText = `display:flex;align-items:baseline;gap:6px;padding:2px 0;font-size:11px;color:${isAccepted ? 'var(--scp-success)' : isRejected ? 'var(--scp-danger)' : 'var(--scp-text-muted)'}`;
            const marker = document.createElement('span');
            marker.style.cssText = `width:5px;height:5px;border-radius:50%;background:currentColor;flex-shrink:0;margin-top:5px;display:inline-block`;
            const text = document.createElement('span');
            const m2 = stripped.match(/(?:ACCEPTED|REJECTED|DISMISSED[^:]*): (.+)/);
            text.textContent = m2 ? m2[1] : stripped;
            dot.appendChild(marker);
            dot.appendChild(text);
            detailsBody.appendChild(dot);
        }
        details.appendChild(detailsBody);
        contentEl.appendChild(details);
    }
}

export function appendLBHistoryEl(msg, afterMsgId = null) {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.querySelector('.scp-empty-state')?.remove();

    const wrap = document.createElement('div');
    wrap.className = 'scp-msg scp-msg-lb-history';
    wrap.dataset.id = msg.id;

    const avatar = document.createElement('div');
    avatar.className = 'scp-msg-avatar scp-msg-avatar-lb';

    if (msg.isCharEditHistory) {
        avatar.innerHTML = '<i class="fa-solid fa-user-pen" style="font-size:14px; padding-left:1px;"></i>';
    } else if (msg.isChatEditHistory) {
        avatar.innerHTML = '<i class="fa-solid fa-comments" style="font-size:14px; padding-left:1px;"></i>';
    } else {
        avatar.innerHTML = I.book;
    }

    const body = document.createElement('div');
    body.className = 'scp-msg-body';

    const contentEl = document.createElement('div');
    contentEl.className = 'scp-msg-content scp-lb-history-content';
    renderLBHistoryContent(msg, contentEl);

    const meta = document.createElement('div');
    meta.className = 'scp-msg-meta';
    meta.textContent = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'scp-msg-btn scp-lb-history-close';
    closeBtn.innerHTML = I.x;
    closeBtn.title = 'Dismiss notification';
    closeBtn.addEventListener('click', () => {
        const session = getCurrentSession();
        deleteMsg(session, msg.id);
        wrap.remove();
        updateMsgCount(session);
    });

    body.appendChild(contentEl);
    body.appendChild(closeBtn);
    body.appendChild(meta);
    wrap.appendChild(avatar); wrap.appendChild(body);

    const anchor = afterMsgId
        ? (c.querySelector(`.scp-lb-proposal-card[data-for="${afterMsgId}"]`) || c.querySelector(`.scp-msg[data-id="${afterMsgId}"]`))
        : null;
    if (anchor) anchor.after(wrap);
    else c.appendChild(wrap);
    updateMsgCount(getCurrentSession());
    if (!anchor) scrollToBottom();
}

export function logLBHistoryChanges(changes, statusStr, afterMsgId = null, originSession = getCurrentSession()) {
    if (!changes || !changes.length) return;
    try {
        const session = originSession;
        if (getCurrentSession() !== session) return;
        const icons = { add: '✚', edit: '✎', patch: '✂', delete: '✕' };
        const statusIcon = statusStr === 'Accepted' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Accepted' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');

        const newLines = changes.map(c => {
            const act = (c.action || 'edit').toUpperCase();
            return `${statusIcon} **${actionText}**: ${icons[c.action] || '·'} ${act} "${escHtml(c.name || c.originalName || `Entry #${c.uid || '?'}`)}" in \`${escHtml(c.worldName || '?')}\``;
        });

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — User interaction with proposed lorebook changes:\n${newLines.join('\n')}`;
        const histMsg = addMessage(session, 'system', histText, { isLBHistory: true, appliedLines: [...newLines] });
        appendLBHistoryEl(histMsg);
    } catch (_) {}
}

let _lorebookWrites = Promise.resolve();
function serializeLorebookWrite(work) {
    const result = _lorebookWrites.catch(() => {}).then(work);
    _lorebookWrites = result;
    return result;
}
export function applyLBChanges(...args) { const current = captureChangeTargetGuard(); return serializeLorebookWrite(() => current() ? _applyLBChanges(...args) : []); }
async function _applyLBChanges(changes, afterMsgId = null, { beforeSave, journaled = false } = {}) {
    if (journaled) { const error = new Error(LOREBOOK_JOURNAL_UNAVAILABLE_REASON); error.code = 'JOURNAL_HOST_UNAVAILABLE'; throw error; }
    console.log(`[${EXT_DISPLAY}] applyLBChanges: processing ${changes.length} change(s)`, JSON.parse(JSON.stringify(changes)));
    const current = captureChangeTargetGuard();
    const bookCache = Object.create(null);              // bookName -> working CLONE of the book (the shared cache is never mutated)
    const changeBook = new Map();      // change -> bookName it was applied to
    const undoSnapshots = new Map();
    const loadedBooks = new Set();
    const successfulChanges = [];

    for (const change of changes) {
        const candidateBooks = change.worldName ? [change.worldName] : getActiveLorebookNames();
        const fresh = candidateBooks.some(name => !loadedBooks.has(name));
        const resolved = await resolveLBChangeTarget(change, false, { fresh });
        for (const name of candidateBooks) loadedBooks.add(name);
        let { bookName, data, origEntry } = resolved;
        // Unavailable data is not confirmed absence; never invent an empty target book.
        if (bookName) loadedBooks.add(bookName);

        if (!data) {
            const msg = `Lorebook not found: "${change.worldName || '(empty)'}" — is it active in this chat?`;
            toastr.error(`[LB] ${msg}`, EXT_DISPLAY, { timeOut: 10000 });
            console.error(`[${EXT_DISPLAY}] applyLBChanges: ${msg}`, change);
            continue;
        }
        if (!bookName) {
            toastr.error(`[LB] Could not resolve book name for change: "${change.name || change.uid || '?'}"`, EXT_DISPLAY, { timeOut: 10000 });
            continue;
        }
        if (data._embedded) {
            toastr.warning('Cannot save embedded character books directly.', EXT_DISPLAY);
            continue;
        }

        // Work on a private clone so a failed save cannot leave the shared cache half-modified.
        let work = bookCache[bookName];
        if (!work) { work = structuredClone(data); bookCache[bookName] = work; }
        if (origEntry) {
            origEntry = Object.values(work.entries).find(e => String(e.uid) === String(origEntry.uid)) || null;
        }

        const snapshot = stageLorebookChange(work, change, origEntry, bookName);
        if (snapshot) {
            undoSnapshots.set(change, snapshot);
            changeBook.set(change, bookName);
            successfulChanges.push(change);
        }
    }

    if (!Object.keys(bookCache).length) {
        if (changes.length > 0) toastr.warning('[LB] No changes were applied — see browser console (F12) for details', EXT_DISPLAY, { timeOut: 10000 });
        return [];
    }

    const captured = successfulChanges.map(change => ({ change, ...undoSnapshots.get(change) }));
    if (beforeSave) {
        try {
            if (await beforeSave(captured) === false) return [];
        } catch (error) {
            console.error(`[${EXT_DISPLAY}] Could not persist lorebook undo facts before save:`, error);
            return [];
        }
    }

    const savedBooks = new Set();
    for (const [name, data] of Object.entries(bookCache)) {
        try {
            if (!current()) throw new Error('The active session changed before lorebook save.');
            const fresh = await fetchWorldInfoBook(name, { fresh: true });
            if (!current()) throw new Error('The active session changed before lorebook save.');
            if (!fresh) throw new Error('Fresh lorebook data is unavailable. No replacement was saved.');
            const merged = mergeLorebookSnapshots(fresh, captured.filter(item => item.bookName === name));
            if (!current()) throw new Error('The active session changed before lorebook save.');
            await saveWorldInfoBook(name, merged);
            savedBooks.add(name);
        } catch (e) {
            delete wiCache[name];   // never keep a stale/half-applied copy around
            toastr.error(`[LB] Save failed for "${name}": ${e.message}`, EXT_DISPLAY, { timeOut: 12000 });
        }
    }

    // Report only what actually reached disk.
    const saved = successfulChanges.filter(c => savedBooks.has(changeBook.get(c)));
    if (saved.length > 0) {
        recordStat(SM.lb, saved.length);
        logLBHistoryChanges(saved, 'Accepted', afterMsgId);
    }
    return saved;
}

function stageLorebookChange(work, change, origEntry, bookName, manual = false) {
    const anchorWhy = reason => reason === 'ambiguous' ? 'is ambiguous (matches several places)' : 'not found';
    if (change.action === 'add') {
        const entries = Object.values(work.entries);
        const matchesName = entry => entry.comment && entry.comment.toLowerCase() === (change.name || '').toLowerCase();
        const exists = entries.find(matchesName);
        if (manual && exists) return null; // A proposed addition must not overwrite an existing entry.
        if (exists) {
            _dbgAdd('LB_ADD_CONVERTED_TO_EDIT', { bookName, change, originalUid: exists.uid });
            change.action = 'edit';
            change.uid = exists.uid;
            origEntry = exists;
        }
    }

    if (change.action === 'add') {
        const uids = Object.keys(work.entries).map(Number);
        const newUid = uids.length ? Math.max(...uids) + 1 : 1;
        if (manual && (!Number.isSafeInteger(newUid) || Object.values(work.entries).some(entry => String(entry.uid) === String(newUid)))) return null;
        const isOutlet = isOutletEnabled(change);
        const outletName = isOutlet ? (change.outlet_name || '').trim() : '';
        const addTriggers = isOutlet ? [] : (Array.isArray(change.triggers) ? change.triggers : []);
        const autoConstant = !isOutlet && (addTriggers.length === 0) && change.constant !== false;
        work.entries[newUid] = {
            uid: newUid,
            key: addTriggers,
            keysecondary: [],
            content: change.content || '',
            comment: change.name || '',
            disable: false,
            selective: false,
            constant: !isOutlet && (change.constant === true || autoConstant),
            position: isOutlet ? 7 : (change.position ?? 0),
            displayIndex: newUid,
            automation_id: outletName,
            outletName: outletName,
            group: change.group || (isOutlet ? outletName : ''),
            role: null,
            extensions: {
                outlet_name: outletName
            }
        };
        patchLorebookSettings(work.entries[newUid], change);
        applyEntryModeOverrides(work.entries[newUid], change);
        return { bookName, uid: newUid, targetKey: String(newUid), beforeEntry: null, afterEntry: structuredClone(work.entries[newUid]) };
    } else if (change.action === 'edit') {
        if (!origEntry) {
            toastr.error(`[LB] Entry not found for edit: "${change.name || change.uid || '?'}" in "${bookName}"`, EXT_DISPLAY, { timeOut: 10000 });
            return null;
        }
        const beforeEntry = structuredClone(origEntry);
        const targetKey = Object.keys(work.entries).find(key => String(work.entries[key]?.uid) === String(origEntry.uid));
        if (change.name !== undefined) origEntry.comment = change.name;
        if (change.triggers !== null && change.triggers !== undefined) {
            origEntry.key = change.triggers;
            if (change.triggers.length === 0 && origEntry.key.length === 0 && change.constant !== false) origEntry.constant = true;
        }
        if (change.content !== undefined) origEntry.content = change.content;
        if (change.outlet !== undefined || change.outlet_name !== undefined) {
            const oName = (change.outlet_name || '').trim();
            if (!origEntry.extensions) origEntry.extensions = {};
            if (isOutletEnabled(change)) {
                origEntry.position = 7;
                origEntry.automation_id = oName;
                origEntry.outletName = oName;
                origEntry.group = oName;
                origEntry.constant = false;
                origEntry.extensions.outlet_name = oName;
            } else {
                origEntry.position = change.position ?? 0;
                origEntry.automation_id = '';
                origEntry.outletName = '';
                origEntry.group = '';
                origEntry.extensions.outlet_name = '';
            }
        }
        patchLorebookSettings(origEntry, change);
        applyEntryModeOverrides(origEntry, change);
        return { bookName, uid: origEntry.uid, targetKey, beforeEntry, afterEntry: structuredClone(origEntry) };
    } else if (change.action === 'patch') {
        if (!origEntry) {
            toastr.error(`[LB] Entry not found for patch: "${change.name || change.uid || '?'}" in "${bookName}"`, EXT_DISPLAY, { timeOut: 10000 });
            return null;
        }
        const beforeEntry = structuredClone(origEntry);
        const targetKey = Object.keys(work.entries).find(key => String(work.entries[key]?.uid) === String(origEntry.uid));
        let current = origEntry.content || '';
        let allMatched = true;
        for (const patch of (change.patches || [])) {
            const { result, matched, reason } = applySearchReplaceToField(current, patch.search || '', patch.replace || '');
            if (!matched) {
                toastr.warning(`[LB] SEARCH ${anchorWhy(reason)} in "${origEntry.comment}": "${(patch.search || '').slice(0, 60)}"`, EXT_DISPLAY, { timeOut: 8000 });
                allMatched = false;
                break;
            }
            current = result;
        }
        if (!allMatched) return null;
        origEntry.content = current;
        if (change.name !== undefined) origEntry.comment = change.name;
        if (change.triggers !== null && change.triggers !== undefined) {
            origEntry.key = change.triggers;
            if (change.triggers.length === 0 && change.constant !== false) origEntry.constant = true;
        }
        patchLorebookSettings(origEntry, change);
        applyEntryModeOverrides(origEntry, change);
        return { bookName, uid: origEntry.uid, targetKey, beforeEntry, afterEntry: structuredClone(origEntry) };
    } else if (change.action === 'prepend' || change.action === 'append') {
        if (!origEntry) return null;
        const beforeEntry = structuredClone(origEntry);
        const targetKey = Object.keys(work.entries).find(key => String(work.entries[key]?.uid) === String(origEntry.uid));
        let current = origEntry.content || '';
        origEntry.content = change.action === 'prepend' ? (change.content || '') + current : current + (change.content || '');
        if (change.name !== undefined) origEntry.comment = change.name;
        if (change.triggers !== null && change.triggers !== undefined) {
            origEntry.key = change.triggers;
            if (change.triggers.length === 0 && change.constant !== false) origEntry.constant = true;
        }
        patchLorebookSettings(origEntry, change);
        applyEntryModeOverrides(origEntry, change);
        return { bookName, uid: origEntry.uid, targetKey, beforeEntry, afterEntry: structuredClone(origEntry) };
    } else if (change.action === 'delete') {
        if (!origEntry) return null;
        const beforeEntry = structuredClone(origEntry);
        const targetKey = Object.keys(work.entries).find(key => String(work.entries[key]?.uid) === String(origEntry.uid));
        delete work.entries[targetKey ?? origEntry.uid];
        return { bookName, uid: origEntry.uid, targetKey: targetKey ?? String(origEntry.uid), beforeEntry, afterEntry: null };
    }
    return null;
}

function isOutletEnabled(change) {
    return Object.hasOwn(change, 'outlet') ? change.outlet === true : !!String(change.outlet_name || '').trim();
}

function applyEntryModeOverrides(entry, change) {
    const hasOutletChange = Object.hasOwn(change, 'outlet') || Object.hasOwn(change, 'outlet_name');
    const outletEnabled = isOutletEnabled(change);
    if (hasOutletChange) {
        const outletName = outletEnabled ? String(change.outlet_name || '').trim() : '';
        if (outletEnabled) {
            entry.position = 7;
            entry.automation_id = outletName;
            entry.outletName = outletName;
            entry.group = outletName;
            entry.constant = false;
            entry.vectorized = false;
            entry.extensions ||= {};
            entry.extensions.outlet_name = outletName;
        } else {
            if (entry.position === 7) entry.position = change.position === 7 ? 0 : (change.position ?? 0);
            entry.automation_id = '';
            entry.outletName = '';
            entry.group = '';
            entry.extensions ||= {};
            entry.extensions.outlet_name = '';
        }
    }
    if (outletEnabled) {
        entry.constant = false;
        return;
    }
    if (change.trigger === undefined && change.constant !== undefined) entry.constant = !!change.constant;
}

function mergeLorebookSnapshots(fresh, snapshots, manual = false) {
    const merged = structuredClone(fresh);
    for (const snapshot of snapshots) {
        const matches = Object.entries(merged.entries || {}).filter(([, entry]) => String(entry?.uid) === String(snapshot.uid));
        const live = merged.entries?.[snapshot.targetKey] ?? null;
        if ((snapshot.beforeEntry === null && matches.length) ||
            (manual && snapshot.beforeEntry !== null && matches.length !== 1) ||
            JSON.stringify(journalValue(live)) !== JSON.stringify(journalValue(snapshot.beforeEntry))) {
            throw new Error('Lorebook target changed during intent confirmation.');
        }
        if (manual && snapshot.beforeEntry === null) {
            const addedName = snapshot.afterEntry?.comment?.toLowerCase();
            if (addedName && Object.values(merged.entries).some(entry => entry.comment?.toLowerCase() === addedName)) {
                throw new Error('A matching lorebook entry appeared during intent confirmation.');
            }
        }
        if (snapshot.afterEntry === null) delete merged.entries[snapshot.targetKey];
        else merged.entries[snapshot.targetKey] = structuredClone(snapshot.afterEntry);
    }
    return merged;
}

function journalValue(value) {
    if (Array.isArray(value)) return value.map(journalValue);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, journalValue(value[key])]));
    return value;
}

export async function inspectLorebookProposal(undoData) {
    if (!undoData?.bookName || undoData.bookName === '[C Book]' || undoData.uid === undefined || !Object.hasOwn(undoData, 'afterEntry')) return 'conflict';
    const book = await getManualLorebookHost()?.load(undoData.bookName);
    if (!book || book._embedded || !book.entries) return 'unavailable';
    const matches = Object.entries(book.entries).filter(([, entry]) => String(entry?.uid) === String(undoData.uid));
    const absent = matches.length === 0 && !Object.hasOwn(book.entries, undoData.targetKey);
    const equals = expected => expected === null ? absent : matches.length === 1 && matches[0][0] === String(undoData.targetKey) && JSON.stringify(journalValue(matches[0][1])) === JSON.stringify(journalValue(expected));
    if (equals(undoData.afterEntry)) return 'after';
    if (equals(undoData.beforeEntry)) return 'before';
    return 'conflict';
}

/** Submit only the revisions explicitly selected by the owner. */
function requestManualLorebookApply(session, source, changes, previewTargets, current) {
    const owner = Symbol('manual lorebook apply');
    const operations = changes.map(change => ({ proposalId: change.proposalId, owner }));
    if (!current() || !claimChangeProposalOperations(session, operations, { manualLorebook: true })) return;
    return serializeLorebookWrite(() => dispatchManualLorebookApply(session, source, changes, previewTargets, current, owner))
        .finally(() => operations.forEach(({ proposalId }) => releaseChangeProposalOperation(session, proposalId, owner)));
}

async function dispatchManualLorebookApply(session, source, changes, previewTargets, current, owner) {
    const result = { requests: 0, consumed: 0, interrupted: false, interruptedAfterHost: false, interruptReason: '', unavailable: false, error: false };
    if (!current()) return result;
    const host = getManualLorebookHost();
    if (!host) { result.unavailable = true; return result; }

    const loaded = new Map();
    const loadOnce = name => {
        if (!loaded.has(name)) loaded.set(name, host.load(name));
        return loaded.get(name);
    };
    const books = new Map();
    for (const change of changes) {
        if (!current()) return result;
        if (['worldName', 'name', 'originalName', 'content', 'outlet_name', 'group'].some(key => change[key] !== undefined && typeof change[key] !== 'string') ||
            change.triggers?.some(key => typeof key !== 'string')) continue;
        try {
            const preview = previewTargets.get(change.proposalId);
            const creating = preview?.newBook === true && change.action === 'add';
            const { bookName, data, origEntry } = creating
                ? { bookName: preview.bookName, data: { entries: {} }, origEntry: null }
                : await resolveLBChangeTarget(change, false, { loadBook: loadOnce, requireComplete: true });
            if (!current()) return result;
            if (!bookName || !data || data._embedded || bookName === EMBEDDED_BOOK_KEY) continue;
            if (creating) {
                if (bookName !== change.worldName.trim() || !newLorebookOwner(preview.avatar)) continue;
            } else if (preview && (bookName !== preview.bookName || !origEntry || String(origEntry.uid) !== preview.uid)) continue;
            if (!books.has(bookName)) books.set(bookName, { data, work: structuredClone(data), snapshots: [], operations: [],
                newOwner: creating ? preview.avatar : null });
            const plan = books.get(bookName);
            if (plan.newOwner !== (creating ? preview.avatar : null)) {
                toastr.warning('Choose the same character for all entries in the new lorebook.', EXT_DISPLAY);
                return result;
            }
            // Clone for each proposal so malformed data cannot leave a partial edit in the book plan.
            const work = structuredClone(plan.work);
            const entry = origEntry ? Object.values(work.entries).find(item => String(item.uid) === String(origEntry.uid)) : null;
            const snapshot = stageLorebookChange(work, structuredClone(change), entry, bookName, true);
            if (!snapshot || JSON.stringify(journalValue(snapshot.beforeEntry)) === JSON.stringify(journalValue(snapshot.afterEntry))) continue;
            plan.work = work;
            plan.snapshots.push(snapshot);
            plan.operations.push({ change, snapshot, target: `${bookName} / ${snapshot.afterEntry?.comment || snapshot.beforeEntry?.comment || snapshot.uid}` });
        } catch (error) {
            console.warn(`[${EXT_DISPLAY}] Lorebook proposal preflight failed:`, error);
        }
    }

    for (const [name, plan] of books) {
        if (!current()) break;
        if (!plan.operations.length || JSON.stringify(journalValue(plan.data.entries)) === JSON.stringify(journalValue(plan.work.entries))) continue;
        const mergeLatest = async () => {
            const fresh = plan.newOwner
                ? (newLorebookOwner(plan.newOwner) && await canCreateLorebook(name) ? { entries: {} } : null)
                : await host.load(name);
            if (!current() || !fresh || fresh._embedded) return null;
            try { return mergeLorebookSnapshots(fresh, plan.snapshots, true); }
            catch (_) { return null; }
        };
        const quiet = await host.waitForNativeSaves(name);
        if (!quiet() || !current()) {
            result.interrupted = true;
            result.interruptReason = !current() ? 'The active chat or proposal changed while waiting for SillyTavern.' : 'The target lorebook was edited in SillyTavern during the save wait.';
            break;
        }
        if (!await mergeLatest() || !current() || !quiet()) continue;
        const prepared = [];
        for (const { change, target, snapshot } of plan.operations) {
            const entry = getChangeJournal(session).find(row => row.id === change.proposalId);
            if (entry?.status === 'failed' && entry.reason === LOREBOOK_JOURNAL_UNAVAILABLE_REASON) entry.status = 'pending';
            if (!current() || !await prepareChangeProposalEvent(session, change.proposalId, {
                target, undoData: snapshot, reversible: true, reason: '', applyPending: true, operationOwner: owner,
                submittedChange: structuredClone(change),
            })) break;
            prepared.push(change);
        }
        if (prepared.length !== plan.operations.length || !current()) {
            for (const change of prepared) await prepareChangeProposalEvent(session, change.proposalId, { applyPending: undefined, operationOwner: owner });
            result.interrupted = true;
            result.interruptReason = !current() ? 'The active chat or proposal changed before saving.' : 'Could not record the Undo snapshot in the journal (check browser storage / reload if another tab is open).';
            break;
        }
        const merged = await mergeLatest();
        if (!merged || !current() || !quiet()) {
            for (const change of prepared) await transitionChangeProposalEvent(session, change.proposalId, 'failed', { operationOwner: owner, reason: 'The target changed before Apply. Request a fresh proposal.' });
            result.interrupted = true;
            result.interruptReason = 'The target lorebook or proposal changed before sending to SillyTavern.';
            continue;
        }
        result.consumed += prepared.length;
        result.requests++;
        try {
            await host.requestSave(name, merged);
            if (plan.newOwner) {
                if (!current()) { result.interruptedAfterHost = true; break; }
                await SillyTavern.getContext().updateWorldInfoList();
                if (!current()) { result.interruptedAfterHost = true; break; }
                const saved = await host.load(name);
                if (!current() || !saved || !plan.snapshots.every(s =>
                    JSON.stringify(journalValue(saved.entries?.[s.targetKey])) === JSON.stringify(journalValue(s.afterEntry)))) {
                    throw new Error('New lorebook could not be verified.');
                }
                try {
                    if (!await bindNewLorebookToCharacter(name, plan.newOwner)) throw new Error('Additional lorebook binding unavailable.');
                } catch (error) {
                    toastr.warning('Book saved. Could not attach it to the character. Check Additional Lorebooks.', EXT_DISPLAY);
                    console.warn('[ST-Copilot] Lorebook binding failed', error);
                }
            }
            if (!current()) { result.interruptedAfterHost = true; break; }
            for (const { change, snapshot } of plan.operations) {
                const observed = await inspectLorebookProposal(snapshot);
                if (!current()) { result.interruptedAfterHost = true; break; }
                const applied = observed === 'after';
                if (!await transitionChangeProposalEvent(session, change.proposalId, applied ? 'applied' : 'failed', {
                    operationOwner: owner, reason: applied ? '' : 'The lorebook no longer matches the saved snapshot. Review the target.',
                })) result.error = true;
                if (!applied) result.error = true;
            }
        } catch (error) {
            result.error = true;
            // Keep intent + snapshots for recovery; a thrown save may still have reached the host.
            console.error(`[${EXT_DISPLAY}] Lorebook apply failed for "${name}":`, error);
        }
    }
    return result;
}

export async function readLorebookJournalValue(data) {
    const book = await getManualLorebookHost()?.load(data?.bookName);
    if (!book?.entries) throw new Error('The lorebook is unavailable.');
    const entries = Object.values(book.entries).filter(entry => String(entry.uid) === String(data.uid));
    if (entries.length > 1) throw new Error('The lorebook target is ambiguous.');
    return entries[0] || null;
}

export function undoLorebookProposal(undoData) { const current = captureChangeTargetGuard(); return serializeLorebookWrite(() => current() ? _undoLorebookProposal(undoData) : { status: 'conflict' }); }
async function _undoLorebookProposal(undoData) {
    const current = captureChangeTargetGuard();
    if (!undoData?.bookName || undoData.bookName === '[C Book]' || undoData.uid === undefined || !Object.hasOwn(undoData, 'afterEntry')) return { status: 'non-revertible' };
    const { bookName, uid, targetKey, beforeEntry, afterEntry } = undoData;
    const currentBook = await getManualLorebookHost()?.load(bookName);
    if (!currentBook || currentBook._embedded || !currentBook.entries) return { status: 'failed', reason: 'The lorebook could not be re-read.' };
    if (!current()) return { status: 'conflict', reason: 'The active session changed.' };
    const matches = Object.entries(currentBook.entries).filter(([, entry]) => String(entry?.uid) === String(uid));
    if (afterEntry === null) {
        if (matches.length || Object.hasOwn(currentBook.entries, targetKey)) return { status: 'conflict' };
    } else if (matches.length !== 1 || matches[0][0] !== String(targetKey) || JSON.stringify(journalValue(matches[0][1])) !== JSON.stringify(journalValue(afterEntry))) {
        return { status: 'conflict' };
    }

    const restored = structuredClone(currentBook);
    delete restored._ts;
    if (beforeEntry === null) {
        if (!matches.length) return { status: 'conflict' };
        delete restored.entries[matches[0][0]];
    } else {
        if (!beforeEntry || !targetKey) return { status: 'non-revertible' };
        if (afterEntry === null && Object.hasOwn(restored.entries, targetKey)) return { status: 'conflict' };
        if (afterEntry !== null && (matches.length !== 1 || matches[0][0] !== String(targetKey))) return { status: 'conflict' };
        restored.entries[targetKey] = structuredClone(beforeEntry);
    }
    const host = getManualLorebookHost();
    if (!host) return { status: 'failed', reason: 'The lorebook save API is unavailable.' };
    const quiet = await host.waitForNativeSaves(bookName);
    if (!quiet() || !current() || await inspectLorebookProposal(undoData) !== 'after' || !quiet() || !current()) return { status: 'conflict' };
    const latest = await host.load(bookName);
    if (!latest || !current()) return { status: 'conflict' };
    // Merge only this entry; keep newer edits to every sibling entry.
    const latestRestored = mergeLorebookSnapshots(latest, [{ ...undoData, beforeEntry: afterEntry, afterEntry: beforeEntry }], true);
    try { await host.requestSave(bookName, latestRestored); }
    catch (error) { return { status: 'unconfirmed', reason: `Outcome uncertain: ${error?.message || 'Lorebook save failed.'}` }; }

    const verified = await getManualLorebookHost()?.load(bookName);
    if (!verified || verified._embedded) return { status: 'unconfirmed', reason: 'The undo save completed but could not be verified.' };
    const afterUndo = Object.entries(verified.entries || {}).filter(([, entry]) => String(entry?.uid) === String(uid));
    const restoredExactly = beforeEntry === null
        ? afterUndo.length === 0
        : afterUndo.length === 1 && afterUndo[0][0] === String(targetKey) && JSON.stringify(journalValue(afterUndo[0][1])) === JSON.stringify(journalValue(beforeEntry));
    return restoredExactly ? { status: 'undone' } : { status: 'unconfirmed', reason: 'The saved undo value did not match the captured prior entry.' };
}

export function acceptSiblingProposalSourceVersions(messageId, currentCard, messageContainer) {
    const cards = messageContainer?.querySelectorAll?.(`[data-for="${messageId}"]`) || document.querySelectorAll(`[data-for="${messageId}"]`);
    cards.forEach(sibling => sibling !== currentCard && sibling._acceptSourceVersion?.());
}

export function getProposalBlockVersion(message, fence) {
    if (!message || !['lorebook-changes', 'character-changes', 'character-creation', 'character-create', 'chat-changes'].includes(fence)) return null;
    if (fence === 'character-create' || fence === 'character-creation') return getCharCreationBlockRange(message.content)?.raw ?? null;
    const blocks = String(message.content || '').match(new RegExp('```' + fence + '(?![\\w-])[ \\t]*\\r?\\n?[\\s\\S]*?```', 'g')) || [];
    return blocks.join('\n\n');
}

export function getProposalItemVersion(change) {
    const ignored = new Set(['proposalId', 'sourceItemVersion', 'previewSnapshot', 'previewTargets', 'previewInvalid',
        'sourceIdentityAmbiguous', 'sourceIdentityAmbiguousVersion', 'sourceIdentityBusy', 'sourceIdentityBusyVersion',
        'sourceAvatarId', 'characterDisplayName', 'sourceOriginalProposalId', 'sourceBlockIndex', 'sourceItemIndex', 'sourceSlotIndex', 'sourceTagIndex', 'sourceTagName',
        'sourceTagStart', 'sourceTagEnd', 'sourceContentStart', 'sourceContentEnd', 'sourceRanges']);
    const value = Object.fromEntries(Object.entries(change).filter(([key]) => !ignored.has(key)).sort(([a], [b]) => a.localeCompare(b)));
    if (change.sourceAvatarId) value.char = change.sourceAvatarId;
    let first = 2166136261, second = 5381;
    const serialized = JSON.stringify(value);
    for (let i = 0; i < serialized.length; i++) {
        const code = serialized.charCodeAt(i);
        first = Math.imul(first ^ code, 16777619);
        second = Math.imul(second, 33) ^ code;
    }
    return `${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
}

export function isProposalSourceIdentityBlocked(session, change) {
    if (change?.sourceIdentityAmbiguous) return true;
    const matches = getChangeJournal(session).filter(item => item.id === change?.proposalId);
    if (matches.length > 1) return true;
    return matches.length === 1 && (!!matches[0].readOnly || (matches[0].status === 'pending' &&
        (!!matches[0].applyPending || !!matches[0].persistence || isChangeProposalOperationLive(matches[0]))));
}

export function proposalItemsRemainUnchanged(originalChanges, itemStates, currentChanges) {
    const current = new Map((currentChanges || []).map(change => [change.proposalId, getProposalItemVersion(change)]));
    return originalChanges.every((change, index) => itemStates[index] !== 'pending' || current.get(change.proposalId) === change.sourceItemVersion);
}

export function bindProposalItemVersion(session, change, source, sourceMessageId, sourceSwipeIndex, sourceSwipeId, reservedIds = null) {
    const version = getProposalItemVersion(change);
    ensureChangeProposalId(session, change, source, sourceMessageId, sourceSwipeIndex, sourceSwipeId, reservedIds, version);
    delete change.sourceIdentityBusy;
    delete change.sourceIdentityBusyVersion;
    const baseId = change.proposalId;
    if (change.sourceIdentityAmbiguous === true && change.sourceIdentityAmbiguousVersion === version) {
        return { id: baseId, status: 'pending', readOnly: true, reason: 'The edited proposal identity conflicts with imported history. Source retained; no action is safe.' };
    }
    delete change.sourceIdentityAmbiguous;
    delete change.sourceIdentityAmbiguousVersion;
    const journal = getChangeJournal(session);
    const sameOrigin = item => item.source === source && item.sourceMessageId === sourceMessageId &&
        (item.sourceSwipeId ? item.sourceSwipeId === sourceSwipeId : Number(item.sourceSwipeIndex || 0) === Number(sourceSwipeIndex || 0));
    const baseMatches = journal.filter(item => item.id === baseId);
    let entry = baseMatches[0];
    const readOnlyOwner = baseMatches.some(item => item.readOnly && sameOrigin(item) &&
        (!item.sourceItemVersion || item.sourceItemVersion === version));
    if (readOnlyOwner || (baseMatches.length > 1 && baseMatches.some(item => sameOrigin(item) &&
        (!item.sourceItemVersion || item.sourceItemVersion === version)))) {
        change.sourceIdentityAmbiguous = true;
        change.sourceIdentityAmbiguousVersion = version;
        return { id: baseId, status: 'pending', readOnly: true, reason: 'This source is owned by read-only or ambiguous imported history. Source retained; no action is safe.' };
    }
    if (baseMatches.length === 1 && entry?.status === 'pending' && sameOrigin(entry) && (entry.applyPending || entry.persistence || isChangeProposalOperationLive(entry))) {
        return { ...entry, readOnly: true, reason: 'This exact source is part of an Apply already being saved. Wait for that attempt to finish.' };
    }
    if (source === 'lorebook') {
        // An edited proposal may carry a derived ID. Returning it to the consumed
        // revision in the same slot must resolve to the receipt again.
        const receipt = journal.find(item => (item.manualApplyRequested || item.applyPending || ['applied','undone','failed'].includes(item.status)) && sameOrigin(item) &&
            item.sourceItemVersion === version && baseId.startsWith(item.id + '_') &&
            item.submittedChange?.sourceBlockIndex === change.sourceBlockIndex &&
            item.submittedChange?.sourceItemIndex === change.sourceItemIndex);
        if (receipt) {
            change.proposalId = receipt.id;
            change.sourceItemVersion = version;
            return receipt;
        }
    }
    const terminalLegacy = entry && !entry.sourceItemVersion && ['applied', 'rejected', 'failed', 'undone'].includes(entry.status);
    if (baseMatches.length > 1 || (entry && (!sameOrigin(entry) || (entry.sourceItemVersion && entry.sourceItemVersion !== version) || terminalLegacy))) {
        const stem = `${baseId}_${version}`;
        let resolved = false;
        for (let suffix = 0; suffix < 1000; suffix++) {
            const candidate = suffix ? `${stem}_${suffix}` : stem;
            if (reservedIds?.has(candidate) && candidate !== baseId) continue;
            const matches = journal.filter(item => item.id === candidate);
            if (!matches.length) { change.proposalId = candidate; entry = null; resolved = true; break; }
            const candidateEntry = matches.length === 1 ? matches[0] : null;
            if (candidateEntry?.readOnly || matches.length > 1) {
                change.sourceIdentityAmbiguous = true;
                change.sourceIdentityAmbiguousVersion = version;
                return { id: baseId, status: 'pending', readOnly: true, reason: 'A derived proposal identity belongs to read-only or ambiguous imported history. Source retained; no action is safe.' };
            }
            const sameVersionOrigin = candidateEntry && sameOrigin(candidateEntry) && candidateEntry.sourceItemVersion === version;
            const legacyPending = candidateEntry && sameOrigin(candidateEntry) && candidateEntry.status === 'pending' && !candidateEntry.sourceItemVersion;
            if (sameVersionOrigin || legacyPending) { change.proposalId = candidate; entry = candidateEntry; resolved = true; break; }
        }
        if (!resolved) {
            change.sourceIdentityAmbiguous = true;
            change.sourceIdentityAmbiguousVersion = version;
            return { id: baseId, status: 'pending', readOnly: true, reason: 'The edited proposal identity conflicts with 1,000 imported journal IDs. Source retained; no action is safe.' };
        }
    }
    if (reservedIds && change.proposalId !== baseId) reservedIds.add(change.proposalId);
    change.sourceItemVersion = version;
    if (entry?.status === 'pending' && !entry.sourceItemVersion && sameOrigin(entry)) entry.sourceItemVersion = version;
    return entry;
}

export function renderProposalCard(changes, msgEl) {
    if (!changes?.length) return;
    _dbgAdd('LB_PROPOSAL_CARD_RENDER', { msgId: msgEl.dataset.id, changesCount: changes.length });

    msgEl.querySelectorAll(`.scp-lb-proposal-card[data-for="${msgEl.dataset.id}"]`).forEach(card => {
        if (!card.classList.contains('scp-native-prompt-card') && !card.classList.contains('scp-chat-proposal-card') && !card.classList.contains('scp-char-proposal-card') && !card.classList.contains('scp-char-creation-card')) card.remove();
    });

    const editableChanges = changes.map(c => ({ ...c }));
    const journalSession = getCurrentSession();
    const sourceMessage = journalSession.messages.find(message => message.id === msgEl.dataset.id);
    const sourceSwipeIndex = sourceMessage?.swipeIndex || 0;
    const sourceSwipeIdentity = getProposalSwipeIdentity(journalSession, msgEl.dataset.id);
    let sourceVersion = JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]);
    let proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'lorebook-changes');
    const activeTarget = captureChangeTargetGuard();
    const currentCard = () => JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]) === sourceVersion && activeTarget() && !!sourceMessage && journalSession.messages.includes(sourceMessage) && (sourceMessage.swipeIndex || 0) === sourceSwipeIndex && (sourceMessage.swipes?.[sourceSwipeIndex]?.journalId || 'original') === sourceSwipeIdentity;
    const reservedProposalIds = new Set(editableChanges.map(change => change.proposalId).filter(Boolean));
    const findJournalEntry = change => getChangeJournal(journalSession).find(entry => entry.id === change.proposalId);
    const manualEligible = change => {
        const entry = findJournalEntry(change);
        return canRequestManualLorebookApply(entry) && !isChangeProposalOperationLive(entry) && !isProposalSourceIdentityBlocked(journalSession, change);
    };
    let manualBusy = false;
    const previewTargets = new Map();
    const itemStates = editableChanges.map(change => {
        let entry = bindProposalItemVersion(journalSession, change, 'lorebook', msgEl.dataset.id, sourceSwipeIndex, sourceSwipeIdentity, reservedProposalIds);
        if (!entry) {
            const action = change.action || 'edit';
            const target = `${change.worldName || '(active lorebook)'} / ${change.name || change.uid || 'new entry'}`;
            const detail = change.content || change.patches?.map(p => `${p.search || p.anchor || ''} -> ${p.replace || ''}`).join('\n') || change.action;
            entry = recordChangeProposalEvent(journalSession, {
                id: change.proposalId, source: 'lorebook', sourceMessageId: msgEl.dataset.id, sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity, sourceItemVersion: change.sourceItemVersion,
                target, preview: `${action}: ${String(detail || '').slice(0, 1000)}`, reversible: false,
                reason: 'Undo facts will be captured from the exact book entry before save.',
            });
        }
        return isProposalSourceIdentityBlocked(journalSession, change) ? 'pending' : entry.status;
    });
    const changedOwnerIds = editableChanges.filter(change => change.sourceOriginalProposalId && change.sourceOriginalProposalId !== change.proposalId &&
        getChangeJournal(journalSession).some(entry => entry.id === change.sourceOriginalProposalId && entry.source === 'lorebook' && entry.sourceMessageId === msgEl.dataset.id &&
            (entry.sourceSwipeId ? entry.sourceSwipeId === sourceSwipeIdentity : (entry.sourceSwipeIndex || 0) === sourceSwipeIndex) && entry.sourceItemVersion && entry.sourceItemVersion !== change.sourceItemVersion && ['applied', 'rejected', 'failed'].includes(entry.status)));
    if (changedOwnerIds.length) {
        const patched = replaceLBChangesAtSourceSlots(sourceMessage.content, changedOwnerIds);
        if (patched !== null && patched !== sourceMessage.content) {
            sourceMessage.content = patched;
            if (sourceMessage.swipes) sourceMessage.swipes[sourceSwipeIndex].content = patched;
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
            proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'lorebook-changes');
            acceptSiblingProposalSourceVersions(msgEl.dataset.id, null, msgEl);
            saveSessionsToMetadata();
        }
    }
    const initialItemVersions = editableChanges.map(change => getProposalItemVersion(change));
    const initialItemStates = itemStates.slice();
    const actionLabels = {
        add: { label: 'Add', icon: 'plus' },
        edit: { label: 'Edit', icon: 'edit' },
        patch: { label: 'Patch', icon: 'edit' },
        prepend: { label: 'Prepend', icon: 'arrowUp' },
        append: { label: 'Append', icon: 'arrowDown' },
        delete: { label: 'Remove', icon: 'trash' },
    };

    const { card, header, countBadge, dismissButton: dismissBtn, list, footer } = createProposalTemplate({
        title: 'Proposed Lorebook Changes', count: `${editableChanges.length} pending`, iconHtml: I.book,
    });
    card.dataset.for = msgEl.dataset.id;
    card._currentCard = currentCard;
    card._acceptSourceVersion = () => {
        const currentChanges = parseLBChangesFromText(sourceMessage.content) || [];
        if (proposalItemsRemainUnchanged(editableChanges, itemStates, currentChanges)) {
            proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'lorebook-changes');
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        }
    };
    card._acceptOwnRenderedSourceVersion = () => { proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'lorebook-changes'); sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]); };
    card.style.margin = '8px 0 0 0';

    const syncBlockToMessage = ({ preserveSource = false, manualItems = [] } = {}) => {
        if (!currentCard()) return;
        const session = journalSession;
        const msg = session.messages.find(m => m.id === card.dataset.for);
        if (!msg) return false;
        const changedItems = editableChanges.filter((change, index) => {
            if (manualItems.length && !manualItems.includes(change)) return false;
            return getProposalItemVersion(change) !== initialItemVersions[index] ||
                (manualItems.includes(change) && change.proposalId !== change.sourceOriginalProposalId);
        });
        const stateChanged = itemStates.some((status, index) => status !== initialItemStates[index]);
        if (!changedItems.length && !stateChanged) return true;
        const bindEditedItems = () => {
            if (!changedItems.length) return;
            const currentItems = parseLBChangesFromText(msg.content) || [];
            const reserved = new Set(currentItems.map(change => change.proposalId).filter(Boolean));
            for (const change of changedItems) {
                const index = editableChanges.indexOf(change);
                let entry = bindProposalItemVersion(journalSession, change, 'lorebook', card.dataset.for, sourceSwipeIndex, sourceSwipeIdentity, reserved);
                if (!entry && !isProposalSourceIdentityBlocked(journalSession, change)) entry = recordChangeProposalEvent(journalSession, {
                    id: change.proposalId, source: 'lorebook', sourceMessageId: card.dataset.for, sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity,
                    sourceItemVersion: change.sourceItemVersion, target: `${change.worldName || '(active lorebook)'} / ${change.name || change.uid || 'new entry'}`,
                    preview: `${change.action}: ${String(change.content || '').slice(0, 1200)}`, reversible: false,
                    reason: 'Edited source is persisted before any Apply attempt.',
                });
                itemStates[index] = entry?.status || 'pending';
                initialItemVersions[index] = getProposalItemVersion(change);
                initialItemStates[index] = itemStates[index];
                itemEls[index].dataset.journalId = change.proposalId;
            }
            return true;
        };
        const hasManualReceipt = getChangeJournal(journalSession).some(entry =>
            entry.source === 'lorebook' && entry.manualApplyRequested && entry.sourceMessageId === msg.id &&
            (entry.sourceSwipeId ? entry.sourceSwipeId === sourceSwipeIdentity : (entry.sourceSwipeIndex || 0) === sourceSwipeIndex));
        const getPending = () => editableChanges.filter(change => isProposalSourceIdentityBlocked(journalSession, change) || getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.readOnly || !['applied', 'rejected', 'undone'].includes(getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.status));
        const updatesAlreadyPersisted = (updates, content) => {
            const current = parseLBChangesFromText(content) || [];
            return updates.every(update => {
                const item = current.find(candidate => candidate.sourceBlockIndex === update.sourceBlockIndex && candidate.sourceItemIndex === update.sourceItemIndex);
                return item?.proposalId === update.proposalId && item.sourceItemVersion === update.sourceItemVersion && getProposalItemVersion(item) === getProposalItemVersion(update);
            });
        };
        let pending = getPending();
        if (changedItems.length) {
            const sourceUpdates = changedItems.map(change => ({ ...change, sourceItemVersion: getProposalItemVersion(change) }));
            const previewSession = { ...journalSession, changeJournal: structuredClone(getChangeJournal(journalSession)) };
            const plannedUpdates = sourceUpdates.map(update => structuredClone(update));
            const plannedReserved = new Set((parseLBChangesFromText(msg.content) || []).map(change => change.proposalId).filter(Boolean));
            for (const update of plannedUpdates) {
                bindProposalItemVersion(previewSession, update, 'lorebook', card.dataset.for, sourceSwipeIndex, sourceSwipeIdentity, plannedReserved);
                if (update.sourceIdentityAmbiguous) return false;
            }
            const patched = replaceLBChangesAtSourceSlots(msg.content, plannedUpdates);
            if (patched === null || !updatesAlreadyPersisted(plannedUpdates, patched)) return false;
            plannedUpdates.forEach((planned, index) => {
                changedItems[index].proposalId = planned.proposalId;
                changedItems[index].sourceItemVersion = planned.sourceItemVersion;
                changedItems[index].sourceOriginalProposalId = planned.proposalId;
            });
            msg.content = patched;
            if (!bindEditedItems()) return false;
            pending = getPending();
        }
        const sourceBlockCount = new Set((parseLBChangesFromText(msg.content) || []).map(change => change.sourceBlockIndex)).size;
        if (preserveSource || hasManualReceipt || sourceBlockCount > 1) {
            if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
            acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
            saveSessionsToMetadata();
            return true;
        }
        if (hasUnknownLBChangeItems(msg.content)) {
            // Surgical item edits above leave opaque siblings and source formatting intact.
        } else {
            if (changedItems.length && !stateChanged) {
                if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
                sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
                acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
                saveSessionsToMetadata();
                return true;
            }
            const stripped = stripLBChangesBlock(msg.content);
            if (pending.length === 0) {
                msg.content = stripped;
            } else {
                msg.content = insertLBChangesBeforeOpenTail(stripped, reconstructLBChangesBlock(pending));
            }
        }
        if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
        sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
        saveSessionsToMetadata();
        return true;
    };

    async function applyItemsWithoutJournal(changes) {
        if (manualBusy || !currentCard()) return;
        const candidates = changes.filter(manualEligible);
        if (!candidates.length) return;
        if (!getManualLorebookHost()) {
            toastr.warning('SillyTavern public lorebook load and save functions are unavailable.', EXT_DISPLAY);
            return;
        }
        if (!syncBlockToMessage({ preserveSource: true, manualItems: candidates })) {
            toastr.warning('The selected lorebook source could not be preserved. No save was requested.', EXT_DISPLAY);
            return;
        }
        const selected = candidates.filter(manualEligible);
        if (!selected.length) return;
        if (selected.some(change => previewTargets.get(change)?.newBook && !previewTargets.get(change).avatar)) {
            toastr.warning('Choose the character for the new lorebook first.', EXT_DISPLAY);
            return;
        }
        const submitted = selected.map(createSubmittedLBChange);
        const submittedTargets = new Map(selected.filter(change => previewTargets.has(change))
            .map(change => [change.proposalId, structuredClone(previewTargets.get(change))]));
        const source = { messageId: sourceMessage.id, swipeIndex: sourceSwipeIndex, swipeId: sourceSwipeIdentity };
        const submittedContent = sourceMessage.content;
        const submittedSwipe = sourceMessage.swipes?.[sourceSwipeIndex]?.content;
        const currentRequest = () => currentCard() && sourceMessage.content === submittedContent &&
            sourceMessage.swipes?.[sourceSwipeIndex]?.content === submittedSwipe;
        manualBusy = true;
        try {
            const pending = requestManualLorebookApply(journalSession, source, submitted, submittedTargets, currentRequest);
            refreshJournalItems();
            const result = await pending;
            if (!currentCard() || !result) return;
            if (result.requests && !result.error) toastr.success('Lorebook updated. Undo is available in Change Journal.', EXT_DISPLAY);
            if (result.error) toastr.warning('A SillyTavern save request reported an error. Check the lorebook before making another change.', EXT_DISPLAY);
            if (result.interrupted) {
                const detail = result.interruptReason ? ` ${result.interruptReason}` : '';
                toastr.warning(`A manual lorebook request stopped before contacting the host.${detail} Verify the journal and the lorebook.`, EXT_DISPLAY);
            }
            if (result.interruptedAfterHost) {
                toastr.warning('The lorebook save was sent to SillyTavern, but the active chat or proposal changed before confirmation completed. Verify the lorebook and Change Journal.', EXT_DISPLAY);
            }
            if (result.unavailable) toastr.warning('SillyTavern public lorebook load and save functions are unavailable.', EXT_DISPLAY);
            else if (result.consumed < submitted.length && !result.interrupted && !result.interruptedAfterHost) {
                toastr.warning(result.requests ? 'Some proposals had no safe change to send.' : 'No lorebook save was requested. Check the target and the proposed changes.', EXT_DISPLAY);
            }
        } catch (error) {
            console.error('[' + EXT_DISPLAY + '] Manual lorebook request interrupted:', error);
            if (currentCard()) toastr.warning('The manual apply could not finish. Check the session journal and verify the lorebook.', EXT_DISPLAY);
        } finally {
            manualBusy = false;
            if (currentCard()) {
                // Keep any newer editor draft separate from the submitted snapshot.
                syncBlockToMessage({ preserveSource: true });
                refreshJournalItems();
            }
        }
    }

    const getPendingCount = () => itemStates.filter(s => s === 'pending').length;
    const getAppliedCount = () => itemStates.filter(s => s === 'applied').length;
    const checkAllResolved = () => {
        if (!currentCard()) return; if (getPendingCount() === 0 && !itemStates.includes('failed')) { syncBlockToMessage(); card.remove(); } };

    dismissBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (editableChanges.some((change, index) => getProposalItemVersion(change) !== initialItemVersions[index]) && !syncBlockToMessage()) {
            toastr.warning('[LB] Edited source could not be preserved, so Dismiss was not recorded.', EXT_DISPLAY); return;
        }
        const dismissed = [];
        for (let i = 0; i < editableChanges.length; i++) {
            if (!currentCard()) return;
            const change = editableChanges[i];
            if (!isProposalSourceIdentityBlocked(journalSession, change) && itemStates[i] === 'pending' && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)) && await transitionChangeProposalEvent(journalSession, change.proposalId, 'rejected', { reason: 'Dismissed by owner.' })) {
                if (!currentCard()) return;
                itemStates[i] = 'rejected'; dismissed.push(change);
            }
        }
        if (dismissed.length) logLBHistoryChanges(dismissed, 'Dismissed', card.dataset.for);
        syncBlockToMessage(); refreshJournalItems(); checkAllResolved();
    });

    const itemEls = [];

    editableChanges.forEach((c, ci) => {
        const { item, header: itemHeader, meta: itemMeta, actions: itemBtns } = createProposalItemTemplate(`scp-lb-proposal-${c.action || 'edit'}`);
        item.dataset.journalId = c.proposalId;

        const actionMeta = actionLabels[c.action] || { label: c.action || 'Edit', icon: 'edit' };
        const constBadge = c.constant ? Object.assign(document.createElement('span'), {
            className: 'scp-lb-src-badge scp-lb-src-global',
            textContent: '★',
            title: 'Constant entry',
        }) : null;
        if (constBadge) constBadge.style.cssText = 'font-size:9px;padding:1px 5px';
        populateProposalItemMeta(itemMeta, {
            title: c.name || c.originalName || `Entry #${c.uid || '?'}`,
            action: actionMeta.label,
            actionIcon: actionMeta.icon,
            titleExtra: constBadge ? [constBadge] : [],
        });

        const warnEl = document.createElement('div');
        warnEl.style.cssText = 'font-size:10px;color:var(--scp-danger);margin-top:4px;width:100%;display:none;cursor:pointer;';
        warnEl.title = 'Click to open the edit panel and fix manually';
        itemMeta.appendChild(warnEl);

        const _activeBooks = getActiveLorebookNames();
        const knownBooks = SillyTavern.getContext().getWorldInfoNames?.() || [];
        const _rawBook = editableChanges[ci].worldName || '';
        const _canonicalBook = _rawBook ? resolveCanonicalLorebookName(_rawBook, { activeBooks: _activeBooks, knownBooks }) : '';
        const _currentBook = (_canonicalBook && knownBooks.includes(_canonicalBook)) ? _canonicalBook : _rawBook;

        const worldDd = document.createElement('div');
        worldDd.className = 'scp-lb-proposal-world-dd';

        const worldTrigger = document.createElement('button');
        worldTrigger.className = 'scp-lb-proposal-world-trigger';
        worldTrigger.type = 'button';

        const worldTriggerText = document.createElement('span');
        worldTriggerText.className = 'scp-lb-proposal-world-trigger-text';
        const _bookUnavailable = Boolean(_currentBook && knownBooks.length && !knownBooks.includes(_currentBook));
        worldTriggerText.textContent = _bookUnavailable
            ? `in ${getDisplayName(_currentBook)} (unavailable)`
            : `in ${getDisplayName(_currentBook) || '?'}`;
        if (_bookUnavailable) worldTrigger.classList.add('warn');

        const worldChevronEl = document.createElement('span');
        worldChevronEl.className = 'scp-lb-proposal-world-chevron';
        worldChevronEl.innerHTML = I.chevron;

        worldTrigger.appendChild(worldTriggerText);
        worldTrigger.appendChild(worldChevronEl);

        const worldPanel = document.createElement('div');
        worldPanel.className = 'scp-lb-proposal-world-panel';

        let originalText = c.action === "add" ? "" : null;
        let _selectedBook = _currentBook;
        let ownerPicker;
        if (c.action === 'add' && typeof SillyTavern.getContext().updateWorldInfoList === 'function' && _canonicalBook && _canonicalBook !== EMBEDDED_BOOK_KEY &&
            !knownBooks.includes(_canonicalBook) && !_activeBooks.includes(_canonicalBook)) {
            const members = lorebookCharacters();
            const owner = newLorebookOwner(c.character, members);
            const target = { newBook: true, bookName: _canonicalBook, avatar: owner?.avatar || '' };
            previewTargets.set(editableChanges[ci], target);
            worldTriggerText.textContent = 'Create ' + _canonicalBook;
            worldTrigger.classList.remove('warn');
            ownerPicker = document.createElement('select');
            ownerPicker.className = 'scp-lb-pe-input';
            ownerPicker.style.minWidth = '0';
            ownerPicker.style.flex = '1';
            worldDd.style.gap = '6px';
            ownerPicker.setAttribute('aria-label', 'Attach new lorebook to character');
            for (const member of [null, ...members]) {
                const option = document.createElement('option');
                option.value = member?.avatar || '';
                option.textContent = member ? 'Attach to ' + member.name + ' (' + member.avatar + ')' : 'Choose character…';
                ownerPicker.appendChild(option);
            }
            ownerPicker.value = target.avatar;
            ownerPicker.addEventListener('change', () => { target.avatar = ownerPicker.value; });
            worldDd.appendChild(ownerPicker);
        }

        const buildWorldPanelItems = (items) => {
            worldPanel.innerHTML = '';
            if (!items.length) {
                const empty = document.createElement('div');
                empty.className = 'scp-lb-proposal-world-empty';
                empty.textContent = 'No editable lorebooks available';
                worldPanel.appendChild(empty);
            }
            items.forEach(name => {
                const item2 = document.createElement('div');
                item2.className = `scp-lb-proposal-world-item${name === _selectedBook ? ' active' : ''}`;
                item2.dataset.value = name;
                const dot = document.createElement('span'); dot.className = 'scp-lb-proposal-world-item-dot';
                const label = document.createElement('span'); label.textContent = getDisplayName(name);
                item2.append(dot, label);
                item2.addEventListener('click', () => selectBook(name));
                worldPanel.appendChild(item2);
            });
        };

        let _validationVersion = 0;
        const _validateBookEntry = async (bookName, pinTarget = false) => {
            const myVersion = ++_validationVersion;
            worldTrigger.classList.add('loading');
            const checkChange = { ...editableChanges[ci], worldName: bookName };
            if (bookName !== editableChanges[ci].worldName) delete checkChange.uid;

            const host = getManualLorebookHost();
            const resolved = host ? await resolveLBChangeTarget(checkChange, !!bookName, { loadBook: host.load, requireComplete: true }) : { origEntry: null };
            // A newer validation (another book was picked meanwhile) owns the UI now: drop this stale result.
            if (myVersion !== _validationVersion || bookName !== _selectedBook || !currentCard()) return;
            if (manualBusy || !manualEligible(editableChanges[ci])) { worldTrigger.classList.remove('loading'); return; }
            worldTrigger.classList.remove('loading');

            const found = !!resolved.origEntry;
            originalText = resolved.origEntry?.content ?? null;
            if (found) {
                const orig = resolved.origEntry;
                previewTargets.set(editableChanges[ci], { bookName: resolved.bookName, uid: String(orig.uid) });
                const n = orig.comment || orig.key?.filter(Boolean).join(', ') || `Entry #${orig.uid}`;
                const journalEntry = getChangeJournal(journalSession).find(entry => entry.id === editableChanges[ci].proposalId);
                if (journalEntry?.status === 'pending' && !journalEntry.applyPending) {
                    journalEntry.target = `${resolved.bookName} / ${n}`;
                    const work = structuredClone(resolved.data);
                    const target = Object.values(work.entries || {}).find(entry => String(entry.uid) === String(orig.uid));
                    journalEntry.diffData = stageLorebookChange(work, structuredClone(editableChanges[ci]), target, resolved.bookName, true);
                    void persistChangeJournal(journalSession);
                }
                if (pinTarget) {
                    editableChanges[ci].originalName = n;
                    editableChanges[ci].uid = orig.uid;
                    if (!editableChanges[ci].name) editableChanges[ci].name = n;
                }

                const nameEl = item.querySelector('.scp-lb-pn-target');
                if (nameEl) nameEl.textContent = n;

                const nameInput = item.querySelector('.scp-lb-name-input');
                if (nameInput && !nameInput.value) nameInput.value = n;

                if (editableChanges[ci].triggers === null) {
                    const origKeys = orig.key || [];
                    const tEl = item.querySelector('.scp-lb-proposal-triggers');
                    if (tEl) tEl.textContent = origKeys.length ? `Keys: ${origKeys.join(', ')}` : 'Keys: none';
                    const tInput = item.querySelector('.scp-lb-trig-input');
                    if (tInput && !tInput.value) { tInput.value = origKeys.join(', '); tInput.placeholder = ''; }
                }
            }

            if (found && resolved.bookName && resolved.bookName !== bookName) {
                if (pinTarget) editableChanges[ci].worldName = resolved.bookName;
                _selectedBook = resolved.bookName;
                worldPanel.querySelectorAll('.scp-lb-proposal-world-item').forEach(el => el.classList.toggle('active', el.dataset.value === resolved.bookName));
                worldTriggerText.textContent = `in ${getDisplayName(resolved.bookName)}`;
                toastr.info(`Entry found in "<b>${escHtml(getDisplayName(resolved.bookName))}</b>" instead — lorebook switched automatically.`, EXT_DISPLAY, { escapeHtml: false });
            } else {
                worldTriggerText.textContent = found ? `in ${getDisplayName(bookName)}` : `in ${getDisplayName(bookName)} (unavailable)`;
            }

            let isValid = found;
            let reason = found ? '' : 'Entry not found in selected lorebook';
            if (found && editableChanges[ci].action === 'patch') {
                const orig = resolved.origEntry;
                let current = orig?.content || '';
                for (const patch of (editableChanges[ci].patches || [])) {
                    const { result, matched, reason: why } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace || '');
                    if (!matched) { isValid = false; reason = `ANCHOR ${why === 'ambiguous' ? 'ambiguous (matches several places)' : 'not found'}: "${(patch.search || patch.anchor || '').slice(0, 40)}..."`; break; }
                    current = result;
                }
            }

            if (!isValid) {
                item.style.borderLeftColor = 'var(--scp-danger)';
                warnEl.textContent = `Warning: ${reason}`; warnEl.style.display = 'block';
            } else {
                item.style.borderLeftColor = ''; warnEl.style.display = 'none';
            }
            worldTrigger.classList.toggle('warn', !found);
        };

        const selectBook = async (name) => {
            if (!currentCard() || manualBusy || !manualEligible(editableChanges[ci])) return;
            _selectedBook = name;
            ownerPicker?.remove();
            previewTargets.delete(editableChanges[ci]);
            editableChanges[ci].worldName = name;
            delete editableChanges[ci].uid;   // a uid only means something inside the book it came from
            worldTriggerText.textContent = `in ${getDisplayName(name)}`;
            worldTrigger.classList.remove('warn');
            worldPanel.querySelectorAll('.scp-lb-proposal-world-item').forEach(el => el.classList.toggle('active', el.dataset.value === name));
            worldPanel.classList.remove('open'); worldTrigger.classList.remove('open');
            if (c.action !== 'add') await _validateBookEntry(name, true);
        };

        worldTrigger.addEventListener('click', e => {
            e.stopPropagation();
            const isOpen = worldPanel.classList.contains('open');
            document.querySelectorAll('.scp-lb-proposal-world-panel.open').forEach(p => { p.classList.remove('open'); p.previousElementSibling?.classList.remove('open'); });
            if (!isOpen) {
                const rect = worldTrigger.getBoundingClientRect();
                worldPanel.style.top = `${rect.bottom + 4}px`; worldPanel.style.left = `${rect.left}px`;
                worldPanel.classList.add('open'); worldTrigger.classList.add('open');
            }
        });

        const _allBooks = [...new Set([..._activeBooks, ...knownBooks])].filter(name => knownBooks.includes(name));
        buildWorldPanelItems(_allBooks);
        worldDd.appendChild(worldTrigger); worldDd.appendChild(worldPanel);


        let editToggleBtn = null;
        if (c.action !== 'delete') {
            editToggleBtn = document.createElement('button');
            editToggleBtn.className = 'scp-lb-proposal-edit-toggle';
            editToggleBtn.title = 'Edit before applying'; editToggleBtn.textContent = '✎';
            itemBtns.appendChild(editToggleBtn);
        }

        if (['edit', 'patch', 'prepend', 'append'].includes(c.action)) {
            const diffBtn = document.createElement('button');
            diffBtn.className = 'scp-lb-proposal-diff-btn';
            diffBtn.title = 'View diff'; diffBtn.innerHTML = I.diff;
            diffBtn.addEventListener('click', async e => {
                e.stopPropagation();
                const change = editableChanges[ci];
                const host = getManualLorebookHost();
                const { origEntry } = host ? await resolveLBChangeTarget(change, false, { loadBook: host.load }) : {};
                if (!origEntry) { toastr.warning('Could not find original entry to compare against.', EXT_DISPLAY); return; }
                openDiffModal(change, origEntry);
            });
            itemBtns.appendChild(diffBtn);
        }

        const closeEditPanel = () => {
            const editPanel = item.querySelector('.scp-lb-proposal-edit-panel');
            if (editPanel && editPanel.style.display !== 'none') {
                editPanel.style.display = 'none';
                if (previewEl) previewEl.style.display = '';
                if (triggersEl) triggersEl.style.display = '';
                if (editToggleBtn) editToggleBtn.classList.remove('active');
            }
        };

        const rejectItemBtn = document.createElement('button');
        rejectItemBtn.className = 'scp-lb-proposal-item-reject';
        rejectItemBtn.title = 'Reject this change'; rejectItemBtn.textContent = '✕';
        rejectItemBtn.addEventListener('click', async e => {
            e.stopPropagation();
            if (!currentCard() || isProposalSourceIdentityBlocked(journalSession, editableChanges[ci])) return;
            if (itemStates[ci] !== 'pending' || isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === editableChanges[ci].proposalId))) return;
            if (getProposalItemVersion(editableChanges[ci]) !== initialItemVersions[ci] && !syncBlockToMessage()) { toastr.warning('[LB] Edited source could not be preserved, so Reject was not recorded.', EXT_DISPLAY); return; }
            if (isProposalSourceIdentityBlocked(journalSession, editableChanges[ci]) || itemStates[ci] !== 'pending') return;
            closeEditPanel();
            if (!await transitionChangeProposalEvent(journalSession, editableChanges[ci].proposalId, 'rejected')) {
                toastr.warning('[LB] Rejection was not confirmed in the session journal.', EXT_DISPLAY);
                return;
            }
            if (!currentCard()) return;
            itemStates[ci] = 'rejected';
            item.classList.add('scp-lb-item-rejected');
            itemBtns.querySelectorAll('button').forEach(b => { b.disabled = true; });
            logLBHistoryChanges([editableChanges[ci]], 'Rejected', card.dataset.for, journalSession);
            updateCountBadge(); updateFooterBtns(); syncBlockToMessage(); checkAllResolved();
        });

        const manualItemBtn = document.createElement('button');
        manualItemBtn.type = 'button';
        manualItemBtn.className = 'menu_button scp-lb-proposal-item-manual scp-lb-proposal-item-apply';
        manualItemBtn.textContent = 'Apply';
        manualItemBtn.title = 'Apply and keep a local snapshot for Undo.';
        manualItemBtn.addEventListener('click', e => {
            e.stopPropagation();
            return applyItemsWithoutJournal([editableChanges[ci]]);
        });

        itemBtns.appendChild(manualItemBtn); itemBtns.appendChild(rejectItemBtn);
        itemHeader.appendChild(itemMeta); itemHeader.appendChild(itemBtns);
        item.appendChild(itemHeader); item.appendChild(worldDd);

        let previewEl = null, triggersEl = null;
        if (c.content) {
            previewEl = document.createElement('div');
            previewEl.className = 'scp-lb-proposal-preview';
            const isLong = c.content.length > 120;
            previewEl.textContent = isLong ? c.content.slice(0, 120) + '…' : c.content;
            if (isLong) {
                let _expanded = false;
                previewEl.title = 'Click to expand'; previewEl.style.cursor = 'pointer';
                previewEl.addEventListener('click', e => {
                    e.stopPropagation();
                    if (window.getSelection()?.toString()) return;
                    _expanded = !_expanded;
                    previewEl.textContent = _expanded ? c.content : c.content.slice(0, 120) + '…';
                    previewEl.style.whiteSpace = _expanded ? 'pre-wrap' : '';
                });
            }
            item.appendChild(previewEl);
        }
        if (c.triggers !== null && c.triggers?.length) {
            triggersEl = document.createElement('div'); triggersEl.className = 'scp-lb-proposal-triggers';
            triggersEl.textContent = 'Keys: ' + c.triggers.join(', '); item.appendChild(triggersEl);
        } else if (c.triggers === null) {
            triggersEl = document.createElement('div'); triggersEl.className = 'scp-lb-proposal-triggers';
            triggersEl.style.opacity = '0.5'; triggersEl.textContent = 'Keys: keep original'; item.appendChild(triggersEl);
        }

        if (c.action !== 'delete') {
            const editPanel = document.createElement('div');
            editPanel.className = 'scp-lb-proposal-edit-panel';
            editPanel.style.display = 'none';

            const mkRow = (labelHtml, el) => {
                const row = document.createElement('div'); row.className = 'scp-lb-pe-row';
                const lbl = document.createElement('label'); lbl.className = 'scp-lb-pe-label'; lbl.innerHTML = labelHtml;
                row.appendChild(lbl); row.appendChild(el); return row;
            };

            const nameInput = document.createElement('input');
            nameInput.type = 'text'; nameInput.className = 'scp-lb-pe-input scp-lb-name-input';
            nameInput.value = c.name || '';
            nameInput.addEventListener('input', () => { editableChanges[ci].name = nameInput.value; });
            editPanel.appendChild(mkRow('Name', nameInput));

            const trigInput = document.createElement('input');
            trigInput.type = 'text'; trigInput.className = 'scp-lb-pe-input scp-lb-trig-input';
            trigInput.value = Array.isArray(c.triggers) ? c.triggers.join(', ') : '';
            trigInput.addEventListener('input', () => {
                const val = trigInput.value.trim();
                editableChanges[ci].triggers = val === '' ? [] : val.split(',').map(t => t.trim()).filter(Boolean);
            });
            editPanel.appendChild(mkRow('Keys', trigInput));

            if (c.action === 'patch') {
                const rebuildPatches = () => {
                    const existing = editPanel.querySelector('.scp-lb-patches-wrap');
                    if (existing) existing.remove();
                    const patchWrap = document.createElement('div');
                    patchWrap.className = 'scp-lb-patches-wrap';
                    patchWrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:4px';
                    (editableChanges[ci].patches || []).forEach((patch, pi) => {
                        const searchTa = document.createElement('textarea');
                        searchTa.className = 'scp-lb-pe-textarea'; searchTa.rows = 2; searchTa.value = patch.search || '';
                        searchTa.addEventListener('input', () => { editableChanges[ci].patches[pi].search = searchTa.value; });
                        const replaceTa = document.createElement('textarea');
                        replaceTa.className = 'scp-lb-pe-textarea'; replaceTa.rows = 3; replaceTa.value = patch.replace || '';
                        replaceTa.addEventListener('input', () => { editableChanges[ci].patches[pi].replace = replaceTa.value; });
                        patchWrap.appendChild(mkRow('Anchor (range)', searchTa));
                        anchorHelp(patchWrap, searchTa, () => originalText);
                        patchWrap.appendChild(mkRow('Replace', replaceTa));
                    });
                    editPanel.appendChild(patchWrap);
                };
                rebuildPatches();
            } else {
                const contentTa = document.createElement('textarea');
                contentTa.className = 'scp-lb-pe-textarea'; contentTa.value = c.content || '';
                contentTa.addEventListener('input', () => { editableChanges[ci].content = contentTa.value; });
                editPanel.appendChild(mkRow('Content', contentTa));
            }

            const settingsControls = lorebookSettingsControls({}, editableChanges[ci], { proposal: true });
            editPanel.appendChild(settingsControls);
            item.appendChild(editPanel);

            if (editToggleBtn) {
                const toggleEditPanel = (e) => {
                    e.stopPropagation();
                    const isOpen = editPanel.style.display !== 'none';
                    editPanel.style.display = isOpen ? 'none' : 'flex';
                    if (previewEl) previewEl.style.display = isOpen ? '' : 'none';
                    if (triggersEl) triggersEl.style.display = isOpen ? '' : 'none';
                    editToggleBtn.classList.toggle('active', !isOpen);
                };
                editToggleBtn.addEventListener('click', toggleEditPanel);
                warnEl.addEventListener('click', (e) => { if (editPanel.style.display === 'none') toggleEditPanel(e); });
            }
        }

        list.appendChild(item);
        itemEls.push(item);
        if (c.action !== 'add' && itemStates[ci] === 'pending') _validateBookEntry(_selectedBook).catch(() => {});
    });

    footer.style.flexWrap = 'wrap';
    const manualAllBtn = document.createElement('button');
    manualAllBtn.type = 'button';
    manualAllBtn.className = 'menu_button scp-lb-proposal-manual-all scp-lb-proposal-apply';
    manualAllBtn.textContent = 'Apply all';
    manualAllBtn.title = 'Apply and keep local snapshots for Undo.';
    const selection = selectionFor(itemEls, i => manualEligible(editableChanges[i]), manualAllBtn, () => updateFooterBtns());
    manualAllBtn.addEventListener('click', () => applyItemsWithoutJournal(editableChanges.filter((_, i) => selection.includes(i))));
    const rejectAllBtn = document.createElement('button');
    rejectAllBtn.className = 'scp-lb-proposal-reject'; rejectAllBtn.textContent = 'Reject All';

    const updateCountBadge = () => {
        const pending = getPendingCount(), applied = getAppliedCount();
        const requested = editableChanges.filter(change => findJournalEntry(change)?.manualApplyRequested).length;
        const counts = [];
        if (pending) counts.push(pending + ' pending');
        if (requested) counts.push(requested + ' requested');
        if (applied) counts.push(applied + ' applied');
        countBadge.textContent = counts.join(' · ');
    };
    const updateFooterBtns = () => {
        selection.sync();
        const hasCandidates = editableChanges.some((c,i) => selection.includes(i) && manualEligible(c));
        manualAllBtn.style.display = hasCandidates || manualBusy ? '' : 'none';
        manualAllBtn.disabled = manualBusy || !hasCandidates || !getManualLorebookHost();
        rejectAllBtn.style.display = getPendingCount() > 0 ? '' : 'none';
        const pending = editableChanges.filter((_, i) => itemStates[i] === 'pending');
        const actionable = pending.length > 0 && pending.every(change => !isProposalSourceIdentityBlocked(journalSession, change) && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)) && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.applyPending && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.persistence);
        rejectAllBtn.disabled = !actionable;
    };

    rejectAllBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (editableChanges.some((change, index) => getProposalItemVersion(change) !== initialItemVersions[index]) && !syncBlockToMessage()) {
            toastr.warning('[LB] Edited source could not be preserved, so Reject All was not recorded.', EXT_DISPLAY); return;
        }
        const rejectedChanges = [];
        for (let i = 0; i < itemStates.length; i++) {
            if (!currentCard()) return;
            const s = itemStates[i];
            if (s === 'pending' && !isProposalSourceIdentityBlocked(journalSession, editableChanges[i]) && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === editableChanges[i].proposalId))) {
                if (!await transitionChangeProposalEvent(journalSession, editableChanges[i].proposalId, 'rejected')) {
                    toastr.warning('[LB] Rejection was not confirmed in the session journal.', EXT_DISPLAY);
                    continue;
                }
                if (!currentCard()) return;
                itemStates[i] = 'rejected'; itemEls[i].classList.add('scp-lb-item-rejected');
                itemEls[i].querySelectorAll('button').forEach(b => { b.disabled = true; });
                rejectedChanges.push(editableChanges[i]);
            }
        }
        if (!currentCard()) return;
        if (rejectedChanges.length > 0) logLBHistoryChanges(rejectedChanges, 'Rejected', card.dataset.for, journalSession);
        updateCountBadge(); updateFooterBtns(); checkAllResolved();
    });

    function refreshJournalItems() {
        if (!currentCard()) return;
        const acknowledged = getAcknowledgedChangeJournal(journalSession);
        editableChanges.forEach((change, i) => {
            const entry = acknowledged.find(entry => entry.id === change.proposalId);
            const live = getChangeJournal(journalSession).find(entry => entry.id === change.proposalId);
            itemStates[i] = isProposalSourceIdentityBlocked(journalSession, change) ? 'pending' : (entry?.status || 'pending');
            const item = itemEls[i];
            if (!item) return;
            item.classList.toggle('scp-lb-item-applied', itemStates[i] === 'applied');
            const manualRequested = entry?.manualApplyRequested === true;
            item.classList.toggle('scp-lb-item-rejected', !manualRequested && ['failed', 'rejected'].includes(itemStates[i]));
            const locked = isProposalSourceIdentityBlocked(journalSession, change) || !!entry?.readOnly || itemStates[i] !== 'pending' || !!live?.applyPending || !!live?.persistence || isChangeProposalOperationLive(live);
            item.querySelectorAll('button').forEach(button => { button.disabled = locked; });
            const manualItemBtn = item.querySelector('.scp-lb-proposal-item-manual');
            const available = manualEligible(change);
            manualItemBtn.disabled = manualBusy || !available || !getManualLorebookHost();
            manualItemBtn.style.display = available || manualBusy ? '' : 'none';
            if (manualRequested) {
                item.style.borderLeftColor = '';
                item.querySelectorAll('input, textarea').forEach(input => { input.disabled = true; });
            }
            let reasonEl = item.querySelector('.scp-journal-action-reason');
            const reason = manualRequested ? '' : change.sourceIdentityAmbiguous ? 'The edited proposal ID conflicts with imported history. The source is retained and actions are disabled.' : change.sourceIdentityBusy ? 'This exact source is part of an Apply already being saved. Wait for that attempt to finish.' : itemStates[i] === 'failed' ? entry?.reason : live?.persistence ? (live.reason || 'The outcome save is unconfirmed. Check the session journal.') : '';
            if (reason && !reasonEl) { reasonEl = document.createElement('div'); reasonEl.className = 'scp-journal-action-reason'; item.appendChild(reasonEl); }
            if (reasonEl) reasonEl.textContent = reason || '';
        });
        updateCountBadge();
        updateFooterBtns();
    }

    footer.appendChild(manualAllBtn); footer.appendChild(rejectAllBtn);
    card.appendChild(header); card.appendChild(list); card.appendChild(footer);
    const body = msgEl.querySelector('.scp-msg-body');
    if (body) body.insertBefore(card, body.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    refreshJournalItems();
    syncBlockToMessage();
    bringWindowToFront();
}

let _lbOpenSeq = 0;
let _lbRefreshSeq = 0;

export async function openLorebookManager() {
    const overlay = document.getElementById('scp-lb-overlay');
    if (!overlay) return;
    _dbgAdd('LB_UI_OPEN');
    const openSeq = ++_lbOpenSeq;
    applyCustomTheme(getSettings().customTheme || THEME_PRESETS.default);
    overlay.style.display = 'flex';
    bringWindowToFront(overlay);
    const s = getSettings();
    if (document.getElementById('scp-lb-search')) document.getElementById('scp-lb-search').value = state.lbSearchQuery;

    // wiCache clear logic
    Object.keys(wiCache).forEach(k => delete wiCache[k]);

    // Render the book list immediately so slow/hanging activation analysis never freezes the modal on "Loading…".
    await refreshLorebookList().catch(e => console.error(`[${EXT_DISPLAY}] LB list:`, e));
    if (openSeq !== _lbOpenSeq || overlay.style.display === 'none') return;
    if (state.lbActiveBook) await renderEntryList(state.lbActiveBook, state.lbSearchQuery).catch(() => {});

    // Compute active-context indicators in the background with a safety timeout.
    Promise.race([
        buildLorebookContextBlock(s),
        new Promise(resolve => setTimeout(resolve, 8000)),
    ]).catch(() => {}).then(() => {
        if (openSeq !== _lbOpenSeq || overlay.style.display === 'none') return;
        updateLBFooterInfo();
        if (state.lbActiveBook && document.getElementById('scp-lb-entries')?.style.display !== 'none') {
            renderEntryList(state.lbActiveBook, state.lbSearchQuery).catch(() => {});
        }
    });
}

export function closeLorebookManager() {
    document.getElementById('scp-lb-overlay').style.display = 'none';
    _dbgAdd('LB_UI_CLOSE');
}

export function _applyLBBookCheckState(item, name, s) {
    const isSelected = s.lorebookSelectedBooks.includes(name);
    const isExcluded = (s.lorebookExcludedBooks || []).includes(name);
    const check = item.querySelector('.scp-lb-book-check');
    if (!check) return;
    check.classList.remove('checked', 'excluded');
    if (isSelected) check.classList.add('checked');
    else if (isExcluded) check.classList.add('excluded');
    check.title = isSelected ? 'Selected: all entries included — click to exclude' : isExcluded ? 'Excluded: all entries blocked — click to reset' : 'Default — click to include all';
    item.classList.toggle('selected', isSelected);
    item.classList.toggle('lb-excluded', isExcluded);
    const isForced = isSelected || isExcluded;
    if (item.classList.contains('lb-book-open')) {
        const entriesEl = document.getElementById('scp-lb-entries');
        if (entriesEl) entriesEl.classList.toggle('lb-entries-dimmed', isForced);
    }
}

export async function refreshLorebookList() {
    const listEl = document.getElementById('scp-lb-book-list');
    if (!listEl) return;
    const seq = ++_lbRefreshSeq;
    const ctx = SillyTavern.getContext();
    if (typeof ctx.updateWorldInfoList === 'function') ctx.updateWorldInfoList().catch(() => {});
    const activeNamesArray = getActiveLorebookNames();
    const s = getSettings();

    if (!activeNamesArray.length) {
        if (seq !== _lbRefreshSeq) return;
        listEl.innerHTML = '<div class="scp-lb-loading">No active lorebooks found.<br><small style="opacity:.5">Link one to the character or select globally.</small></div>';
        return;
    }

    if (!listEl.children.length) {
        listEl.innerHTML = '<div class="scp-lb-loading">Loading…</div>';
    }

    await Promise.all(activeNamesArray.map(name => fetchWorldInfoBook(name).catch(() => null)));
    if (seq !== _lbRefreshSeq) return;

    listEl.innerHTML = '';

    const { ST_WorldInfo, ST_Utils } = await import('../index.js');

    // (G)
    const globalBooks = ST_WorldInfo?.selected_world_info || (ctx.worldInfoSettings?.globalSelect || []);

    // (Ch)
    const chatMetadata = window.chat_metadata || ctx.chatMetadata || {};
    const chatBook = chatMetadata.world_info || null;

    // (P)
    const pu = window.power_user || ctx.powerUserSettings || {};
    let personaBook = pu.persona_description_lorebook || null;
    if (!personaBook) {
        let personaId = window.user_avatar || ctx.user_avatar || ctx.userAvatar || ctx.personaId || ctx.activePersonaId || ctx.active_persona_id;
        if (typeof personaId === 'object' && personaId !== null) personaId = personaId.avatarId || personaId.id;
        if (personaId && pu.persona_descriptions?.[personaId]?.lorebook) {
            personaBook = pu.persona_descriptions[personaId].lorebook;
        }
    }

    //(C) - Primary + Additional
    const charBooks = new Set();
    const chars = window.characters || ctx.characters || [];

    chars.forEach((char, idx) => {
        if (!char) return;

        if (char.data?.extensions?.world) {
            charBooks.add(char.data.extensions.world);
        }

        if (ST_WorldInfo?.world_info?.charLore && Array.isArray(ST_WorldInfo.world_info.charLore)) {
            let fileName = char.avatar ? char.avatar.replace(/\.[^/.]+$/, '') : null;
            if (ST_Utils && typeof ST_Utils.getCharaFilename === 'function') {
                fileName = ST_Utils.getCharaFilename(idx);
            }

            const charLore = ST_WorldInfo.world_info.charLore.find(e => e.name === fileName);
            if (charLore && Array.isArray(charLore.extraBooks)) {
                charLore.extraBooks.forEach(b => charBooks.add(b));
            }
        }
    });

    const getSourceInfo = (name) => {
        if (name === EMBEDDED_BOOK_KEY) return { cls: 'scp-lb-src-character', label: 'C', title: 'Embedded Character Lorebook' };

        if (name === chatBook) return { cls: 'scp-lb-src-chat', label: 'Ch', title: 'Chat Lorebook' };
        if (name === personaBook) return { cls: 'scp-lb-src-persona', label: 'P', title: 'Persona Lorebook' };
        if (charBooks.has(name)) return { cls: 'scp-lb-src-character', label: 'C', title: 'Character Lorebook (Primary or Additional)' };
        if (globalBooks.includes(name)) return { cls: 'scp-lb-src-global', label: 'G', title: 'Global Lorebook' };

        return { cls: 'scp-lb-src-global', label: 'G', title: 'Global Lorebook' };
    };

    const frag = document.createDocumentFragment();
    for (const name of activeNamesArray) {
        const displayName = getDisplayName(name);
        const isSelected = s.lorebookSelectedBooks.includes(name);
        const isExcluded = (s.lorebookExcludedBooks || []).includes(name);
        const item = document.createElement('div');
        item.className = `scp-lb-book-item${isSelected ? ' selected' : ''}${isExcluded ? ' lb-excluded' : ''}${state.lbActiveBook === name ? ' lb-book-open' : ''}`;
        item.dataset.name = name;

        const cached = wiCache[name];
        const entryCount = cached ? Object.keys(cached.entries || {}).length : '…';

        const srcInfo = getSourceInfo(name);
        const checkState = isSelected ? 'checked' : isExcluded ? 'excluded' : '';

        item.innerHTML = `
            <div class="scp-lb-book-check${checkState ? ' ' + checkState : ''}" data-book="${escHtml(name)}"></div>
            <div class="scp-lb-book-info">
                <span class="scp-lb-book-name">${escHtml(displayName)}</span>
                <span class="scp-lb-book-meta">${entryCount} entries</span>
            </div>
            <span class="scp-lb-src-badge ${srcInfo.cls}" title="${srcInfo.title}" style="margin-left: auto;">${srcInfo.label}</span>`;

        item.querySelector('.scp-lb-book-check').addEventListener('click', e => { e.stopPropagation(); toggleLorebookSelection(name); });
        item.addEventListener('click', () => viewLorebookEntries(name));
        frag.appendChild(item);
    }

    listEl.appendChild(frag);
    updateLBFooterInfo();
}

export async function toggleLorebookSelection(name) {
    const s = getSettings();
    const isSelected = s.lorebookSelectedBooks.includes(name);
    const isExcluded = (s.lorebookExcludedBooks || []).includes(name);

    if (!isSelected && !isExcluded) {
        s.lorebookSelectedBooks.push(name);
        s.lorebookExcludedBooks = (s.lorebookExcludedBooks || []).filter(b => b !== name);
    } else if (isSelected) {
        s.lorebookSelectedBooks = s.lorebookSelectedBooks.filter(b => b !== name);
        if (!s.lorebookExcludedBooks) s.lorebookExcludedBooks = [];
        s.lorebookExcludedBooks.push(name);
    } else {
        s.lorebookExcludedBooks = s.lorebookExcludedBooks.filter(b => b !== name);
    }
    saveSettings();
    await buildLorebookContextBlock(s);
    const item = document.querySelector(`.scp-lb-book-item[data-name="${CSS.escape(name)}"]`);
    if (item) _applyLBBookCheckState(item, name, s);
    updateLBFooterInfo();
    updateMsgCount(getCurrentSession());
    if (state.lbActiveBook) renderEntryList(state.lbActiveBook, state.lbSearchQuery);
}

export async function viewLorebookEntries(name) {
    state.lbActiveBook = name;
    document.querySelectorAll('.scp-lb-book-item').forEach(el => el.classList.toggle('lb-book-open', el.dataset.name === name));
    document.getElementById('scp-lb-main-actions').style.display = '';
    document.getElementById('scp-lb-ctx-legend').style.display = '';
    document.getElementById('scp-lb-entry-detail').style.display = 'none';
    document.getElementById('scp-lb-entries').style.display = '';
    const s = getSettings();
    const isForced = s.lorebookSelectedBooks.includes(name) || (s.lorebookExcludedBooks || []).includes(name);
    const entriesEl = document.getElementById('scp-lb-entries');
    if (entriesEl) entriesEl.classList.toggle('lb-entries-dimmed', isForced);
    await renderEntryList(name, state.lbSearchQuery);
}

export async function renderEntryList(bookName, search = '') {
    const container = document.getElementById('scp-lb-entries');
    if (!container) return;
    const data = await fetchWorldInfoBook(bookName);
    if (!data) { container.innerHTML = '<div class="scp-lb-empty-state">Failed to load lorebook</div>'; return; }

    const entries = wiEntriesToArray(data);
    const s = getSettings();
    const overrides = s.lorebookEntryOverrides || {};
    const isBookSelected = (s.lorebookSelectedBooks || []).includes(bookName);
    const activeEntryUids = new Set(
        lastActiveEntries.filter(e => e.bookName === bookName).map(e => e.uid)
    );
    const lowerSearch = search.toLowerCase();
    const filtered = search ? entries.filter(e => {
        return (e.comment || '').toLowerCase().includes(lowerSearch)
            || (e.content || '').toLowerCase().includes(lowerSearch)
            || (e.key || []).join(' ').toLowerCase().includes(lowerSearch);
    }) : entries;

    const label = document.getElementById('scp-lb-entries-label');
    if (label) label.textContent = `${getDisplayName(bookName)} — ${filtered.length}${filtered.length !== entries.length ? ` of ${entries.length}` : ''} entr${filtered.length !== 1 ? 'ies' : 'y'}`;

    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
        const overKey = getEntryOverrideKey(bookName, entry);
        const override = overrides[overKey];
        const isDisabled = !!entry.disable;
        const isInCtx = activeEntryUids.has(entry.uid);
        const row = document.createElement('div');
        row.className = `scp-lb-entry-row${isDisabled ? ' lb-disabled' : ''}${isInCtx ? ' lb-in-ctx' : ''}`;
        row.dataset.uid = entry.uid;

        let indClass = '', btnText = '~';
        if (override === true) { indClass = 'forced-on'; btnText = '✓'; }
        else if (override === false) { indClass = 'forced-off'; btnText = '✕'; }
        else if (entry.constant && !entry.disable) { indClass = 'forced-on'; btnText = '✓'; }
        else if (isInCtx) { indClass = 'scp-lb-ind-in-ctx'; }

        row.innerHTML = `
            <div class="scp-lb-entry-indicator ${indClass}"></div>
            <div class="scp-lb-entry-info">
                <span class="scp-lb-entry-name">${escHtml(entry.comment || `#${entry.uid}`)}${isInCtx ? ' <span class="scp-lb-in-ctx-badge">in context</span>' : ''}</span>
                <span class="scp-lb-entry-keys">${entry.key?.slice(0, 5).map(k => escHtml(k)).join(' · ') || '—'}</span>
            </div>
            <div class="scp-lb-entry-actions">
                <button class="scp-lb-entry-toggle-btn ${indClass}">${btnText}</button>
                <button class="scp-lb-entry-view-btn">${I.edit}</button>
            </div>`;
        row.querySelector('.scp-lb-entry-toggle-btn').addEventListener('click', e => { e.stopPropagation(); cycleEntryOverride(bookName, entry, row); });
        row.querySelector('.scp-lb-entry-view-btn').addEventListener('click', e => { e.stopPropagation(); showEntryDetail(entry, bookName); });
        row.addEventListener('click', () => showEntryDetail(entry, bookName));
        frag.appendChild(row);
    }
    container.innerHTML = '';
    container.appendChild(frag);
}

export function cycleEntryOverride(bookName, entry, rowEl) {
    const s = getSettings();
    if (!s.lorebookEntryOverrides) s.lorebookEntryOverrides = {};
    const key = getEntryOverrideKey(bookName, entry);
    const current = s.lorebookEntryOverrides[key];
    const isConstantEntry = !!entry.constant && !entry.disable;
    let next;
    if (current === undefined) next = isConstantEntry ? false : true;
    else if (current === true) next = false;
    else { delete s.lorebookEntryOverrides[key]; next = undefined; }
    if (next !== undefined) s.lorebookEntryOverrides[key] = next;

    saveSettings();

    const ind = rowEl.querySelector('.scp-lb-entry-indicator');
    const btn = rowEl.querySelector('.scp-lb-entry-toggle-btn');
    if (next === true) {
        ind.className = 'scp-lb-entry-indicator forced-on';
        btn.textContent = '✓'; btn.className = 'scp-lb-entry-toggle-btn forced-on';
        rowEl.classList.remove('lb-in-ctx');
    } else if (next === false) {
        ind.className = 'scp-lb-entry-indicator forced-off';
        btn.textContent = '✕'; btn.className = 'scp-lb-entry-toggle-btn forced-off';
        rowEl.classList.remove('lb-in-ctx');
    } else {
        const isInCtx = lastActiveEntries.some(e => e.bookName === bookName && e.uid === entry.uid);
        ind.className = `scp-lb-entry-indicator${isConstantEntry ? ' forced-on' : (isInCtx ? ' scp-lb-ind-in-ctx' : '')}`;
        btn.textContent = isConstantEntry ? '✓' : '~';
        btn.className = `scp-lb-entry-toggle-btn${isConstantEntry ? ' forced-on' : ''}`;
        rowEl.classList.toggle('lb-in-ctx', isInCtx);
    }
    updateMsgCount(getCurrentSession());
}

export function showEntryDetail(entry, bookName) {
    state.lbEntryDetailEntry = entry;
    state.lbOpenedEntrySnapshot = structuredClone(entry);
    state.lbEntrySettingsPatch = {};
    document.getElementById('scp-lb-settings-controls')?.remove();
    const settingsControls=lorebookSettingsControls(entry,state.lbEntrySettingsPatch);settingsControls.id='scp-lb-settings-controls';
    document.getElementById('scp-lb-detail-content')?.parentElement.append(settingsControls);
    state.lbEntryDetailBook = bookName;
    const pinBtn = document.getElementById('scp-lb-detail-pin');
    if (pinBtn) syncPinButton(pinBtn, !!lorebookContextPin(bookName, entry.uid));
    document.getElementById('scp-lb-entry-detail').style.display = 'flex';
    document.getElementById('scp-lb-entries').style.display = 'none';

    document.getElementById('scp-lb-detail-title').textContent = entry.comment || `Entry #${entry.uid}`;
    document.getElementById('scp-lb-detail-name').value = entry.comment || '';
    document.getElementById('scp-lb-detail-triggers').value = (entry.key || []).join(', ');
    document.getElementById('scp-lb-detail-content').value = entry.content || '';

    const lbStatus = document.getElementById('scp-lb-detail-lb-status');
    if (lbStatus) {
        const updateStatus = () => {
            lbStatus.textContent = entry.disable ? 'Disabled' : 'Enabled';
            lbStatus.className = `scp-lb-detail-status ${entry.disable ? 'status-disabled' : 'status-enabled'}`;
        };
        updateStatus();
        lbStatus.onclick = async () => {
            try{const next=await saveManualLorebookEntry(bookName,entry.uid,{disable:!entry.disable},state.lbOpenedEntrySnapshot);Object.assign(entry,next);state.lbOpenedEntrySnapshot=structuredClone(next);updateStatus();toastr.success('Status updated',EXT_DISPLAY);renderEntryList(bookName,state.lbSearchQuery);}catch(error){toastr.warning(error.message,EXT_DISPLAY);}
        };
    }

    const s = getSettings();
    const override = (s.lorebookEntryOverrides || {})[getEntryOverrideKey(bookName, entry)];
    ['scp-lb-inj-default', 'scp-lb-inj-force-on', 'scp-lb-inj-force-off'].forEach(id => document.getElementById(id)?.classList.remove('active'));
    if (override === true) document.getElementById('scp-lb-inj-force-on')?.classList.add('active');
    else if (override === false) document.getElementById('scp-lb-inj-force-off')?.classList.add('active');
    else document.getElementById('scp-lb-inj-default')?.classList.add('active');
}

async function saveManualLorebookEntry(bookName,uid,patch,expected,settingsPatch={}) {
    const host=getManualLorebookHost();if(!host)throw new Error('The native lorebook API is unavailable.');
    const current=captureChangeTargetGuard(),quiet=await host.waitForNativeSaves(bookName);
    if(!quiet()||!current())throw new Error('The native editor or active chat changed. Reopen this entry.');
    const book=await host.load(bookName);if(!book?.entries)throw new Error('The lorebook is unavailable.');
    const matches=Object.entries(book.entries).filter(([,entry])=>String(entry.uid)===String(uid));
    if(expected===null?matches.length!==0||Object.hasOwn(book.entries,String(uid)):matches.length!==1||JSON.stringify(journalValue(matches[0][1]))!==JSON.stringify(journalValue(expected)))throw new Error('This entry changed outside Copilot. Reopen it before saving.');
    const [targetKey,before]=expected===null?[String(uid),null]:matches[0],after=patch===null?null:patchLorebookSettings({...structuredClone(before),...patch},settingsPatch);
    const receipt=await beginManualJournalChange('lorebook',bookName+' / '+(before?.comment||after?.comment||uid),{bookName,uid,targetKey,beforeEntry:before,afterEntry:after});
    try{
        const fresh=await host.load(bookName);if(!fresh?.entries||!current()||!quiet()||!receipt.current()||JSON.stringify(journalValue(fresh.entries[targetKey]??null))!==JSON.stringify(journalValue(before)))throw new Error('The entry changed before save. No replacement was sent.');
        const next=structuredClone(fresh);if(after)next.entries[targetKey]=after;else delete next.entries[targetKey];await host.requestSave(bookName,next);
        const observed=await host.load(bookName);if(JSON.stringify(journalValue(observed?.entries?.[targetKey]??null))!==JSON.stringify(journalValue(after)))throw new Error('The saved entry could not be verified. Check the native editor.');
        finishManualJournalChange(receipt,true);return after;
    }catch(error){finishManualJournalChange(receipt,false,error.message);throw error;}
}

export async function saveEntryDetail() {
    if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
    if (state.lbEntryDetailBook === EMBEDDED_BOOK_KEY) { toastr.warning('Cannot save embedded character book entries.', EXT_DISPLAY); return; }
    const target=state.lbEntryDetailEntry,bookName=state.lbEntryDetailBook,current=captureChangeTargetGuard();
    const patch={comment:document.getElementById('scp-lb-detail-name')?.value||'',key:(document.getElementById('scp-lb-detail-triggers')?.value||'').split(',').map(t=>t.trim()).filter(Boolean),content:document.getElementById('scp-lb-detail-content')?.value||''};
    const settingsPatch=structuredClone(state.lbEntrySettingsPatch||{});
    const entry=await saveManualLorebookEntry(bookName,target.uid,patch,state.lbOpenedEntrySnapshot,settingsPatch);
    if(!current()||state.lbEntryDetailEntry!==target||state.lbEntryDetailBook!==bookName)return;
    Object.assign(target, entry);
    state.lbOpenedEntrySnapshot=structuredClone(entry);

    toastr.success('Entry saved', EXT_DISPLAY);
    document.getElementById('scp-lb-detail-title').textContent = entry.comment || `Entry #${entry.uid}`;
    renderEntryList(state.lbEntryDetailBook, state.lbSearchQuery);
    updateMsgCount(getCurrentSession());
}

export async function deleteEntryDetail() {
    if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
    const target=state.lbEntryDetailEntry,bookName=state.lbEntryDetailBook,before=structuredClone(state.lbOpenedEntrySnapshot),current=captureChangeTargetGuard();
    const ok = await showCustomDialog({ type: 'confirm', title: 'Delete Entry', message: `Delete "${target.comment || 'this entry'}"?` });
    if (!ok) return;
    if(!current()||state.lbEntryDetailEntry!==target||state.lbEntryDetailBook!==bookName)return;
    await saveManualLorebookEntry(bookName,target.uid,null,before);
    if(!current()||state.lbEntryDetailEntry!==target||state.lbEntryDetailBook!==bookName)return;

    toastr.success('Entry deleted', EXT_DISPLAY);
    document.getElementById('scp-lb-entry-detail').style.display = 'none';
    document.getElementById('scp-lb-entries').style.display = '';
    renderEntryList(state.lbEntryDetailBook, state.lbSearchQuery);
    updateMsgCount(getCurrentSession());
}

export async function addNewEntry() {
    if (!state.lbActiveBook) { toastr.warning('Select a lorebook first', EXT_DISPLAY); return; }
    if (state.lbActiveBook === EMBEDDED_BOOK_KEY) { toastr.warning('Cannot add entries to embedded character books.', EXT_DISPLAY); return; }
    const bookName=state.lbActiveBook,current=captureChangeTargetGuard();
    const name = await showCustomDialog({ type: 'prompt', title: 'New Entry', message: 'Entry name:', placeholder: 'New Entry' });
    if (name === null) return;
    if(!current()||state.lbActiveBook!==bookName)return;
    const data = await fetchWorldInfoBook(bookName,{fresh:true});
    if (!data||!current()||state.lbActiveBook!==bookName) return;
    const uids = Object.keys(data.entries).map(Number);
    const newUid = uids.length ? Math.max(...uids) + 1 : 1;
    const newEntry = {
        uid: newUid, key: [], keysecondary: [], content: '',
        comment: name.trim() || 'New Entry', disable: false, group: '',
        selective: false, constant: false, position: 0, depth: 4, displayIndex: newUid
    };

    await saveManualLorebookEntry(bookName,newUid,newEntry,null);
    if(!current()||state.lbActiveBook!==bookName)return;
    toastr.success('Entry created', EXT_DISPLAY);
    await renderEntryList(state.lbActiveBook, state.lbSearchQuery);
    showEntryDetail(newEntry, state.lbActiveBook);
    updateMsgCount(getCurrentSession());
}

export function updateLBFooterInfo() {
    const el = document.getElementById('scp-lb-footer-info');
    if (!el) return;

    const activeNames = getActiveLorebookNames() || [];
    const s = getSettings();

    const count = (s.lorebookSelectedBooks || []).filter(b => activeNames.includes(b)).length;
    const excCount = (s.lorebookExcludedBooks || []).filter(b => activeNames.includes(b)).length;

    const kwOn = s.lorebookAutoKeyword;
    const parts = [];
    if (count) parts.push(`${count} book${count !== 1 ? 's' : ''} selected`);
    if (excCount) parts.push(`${excCount} excluded`);
    if (kwOn) parts.push('Auto-keywords ON');
    el.textContent = parts.join(' · ');
}

export function setupLorebookManagerListeners() {
    document.getElementById('scp-lb-close')?.addEventListener('click', closeLorebookManager);

    document.getElementById('scp-lb-refresh')?.addEventListener('click', async () => {
        Object.keys(wiCache).forEach(k => delete wiCache[k]);
        await refreshLorebookList();
        if (state.lbActiveBook) await renderEntryList(state.lbActiveBook, state.lbSearchQuery);
    });

    let _lbSearchTid = null;
    document.getElementById('scp-lb-search')?.addEventListener('input', e => {
        state.lbSearchQuery = e.target.value;
        clearTimeout(_lbSearchTid);
        _lbSearchTid = setTimeout(() => { if (state.lbActiveBook) renderEntryList(state.lbActiveBook, state.lbSearchQuery); }, 200);
    });

    document.getElementById('scp-lb-enable-all')?.addEventListener('click', () => {
        if (!state.lbActiveBook || !wiCache[state.lbActiveBook]) return;
        const s = getSettings();
        Object.values(wiCache[state.lbActiveBook].entries).forEach(e => { s.lorebookEntryOverrides[getEntryOverrideKey(state.lbActiveBook, e)] = true; });
        saveSettings(); renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
    });

    document.getElementById('scp-lb-disable-all')?.addEventListener('click', () => {
        if (!state.lbActiveBook || !wiCache[state.lbActiveBook]) return;
        const s = getSettings();
        Object.values(wiCache[state.lbActiveBook].entries).forEach(e => { s.lorebookEntryOverrides[getEntryOverrideKey(state.lbActiveBook, e)] = false; });
        saveSettings(); renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
    });

    document.getElementById('scp-lb-reset-overrides')?.addEventListener('click', async () => {
        if (!state.lbActiveBook) return;
        const ok = await showCustomDialog({ type: 'confirm', title: 'Reset Overrides', message: `Reset all copilot injection overrides for "${state.lbActiveBook}"?` });
        if (!ok) return;
        const s = getSettings();
        if (wiCache[state.lbActiveBook]) Object.values(wiCache[state.lbActiveBook].entries).forEach(e => { delete s.lorebookEntryOverrides[getEntryOverrideKey(state.lbActiveBook, e)]; });
        saveSettings(); renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
    });

    document.getElementById('scp-lb-add-entry')?.addEventListener('click', addNewEntry);

    document.getElementById('scp-lb-back')?.addEventListener('click', async () => {
        document.getElementById('scp-lb-entry-detail').style.display = 'none';
        document.getElementById('scp-lb-entries').style.display = '';
        await buildLorebookContextBlock(getSettings());
        if (state.lbActiveBook) await renderEntryList(state.lbActiveBook, state.lbSearchQuery);
    });

    document.getElementById('scp-lb-detail-save')?.addEventListener('click', saveEntryDetail);
    document.getElementById('scp-lb-detail-delete')?.addEventListener('click', deleteEntryDetail);

    document.getElementById('scp-lb-detail-copy')?.addEventListener('click', () => {
        const c = document.getElementById('scp-lb-detail-content')?.value; if (c) copyText(c);
    });

    const pinBtn = document.getElementById('scp-lb-detail-pin');
    pinBtn?.addEventListener('click', () => {
        if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
        const liveContent = document.getElementById('scp-lb-detail-content')?.value ?? state.lbEntryDetailEntry.content;
        const liveName = document.getElementById('scp-lb-detail-name')?.value ?? state.lbEntryDetailEntry.comment;
        try {
            const pinned = toggleLorebookPin(state.lbEntryDetailBook, {
                ...state.lbEntryDetailEntry,
                content: liveContent,
                comment: liveName,
            });
            syncPinButton(pinBtn, !!pinned);
            toastr.success(pinned ? 'Entry pinned to Copilot context.' : 'Entry unpinned from Copilot context.', EXT_DISPLAY);
        } catch (err) {
            toastr.warning(err?.message || 'Could not toggle pin.', EXT_DISPLAY);
        }
    });
    document.addEventListener('scp-context-pins-updated', () => {
        const btn = document.getElementById('scp-lb-detail-pin');
        if (!btn || !state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
        syncPinButton(btn, !!lorebookContextPin(state.lbEntryDetailBook, state.lbEntryDetailEntry.uid));
    });

    ['scp-lb-inj-default', 'scp-lb-inj-force-on', 'scp-lb-inj-force-off'].forEach(id => {
        document.getElementById(id)?.addEventListener('click', () => {
            if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
            const val = document.getElementById(id)?.dataset.val;
            const s = getSettings();
            if (!s.lorebookEntryOverrides) s.lorebookEntryOverrides = {};
            const key = getEntryOverrideKey(state.lbEntryDetailBook, state.lbEntryDetailEntry);
            if (val === 'default') delete s.lorebookEntryOverrides[key];
            else s.lorebookEntryOverrides[key] = val === 'true';

            saveSettings();
            ['scp-lb-inj-default', 'scp-lb-inj-force-on', 'scp-lb-inj-force-off'].forEach(bid => document.getElementById(bid)?.classList.remove('active'));
            document.getElementById(id)?.classList.add('active');
            showEntryDetail(state.lbEntryDetailEntry, state.lbEntryDetailBook);
            import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
        });
    });

    const ctx = SillyTavern.getContext();
    const es = ctx.eventSource || window.eventSource;
    const et = ctx.event_types || window.event_types || {};
    es?.on?.(et.WORLDINFO_UPDATED || 'worldinfo_updated', (name) => {
        const overlay = document.getElementById('scp-lb-overlay');
        if (!overlay || overlay.style.display === 'none') return;
        refreshLorebookList();
        if (state.lbActiveBook && name === state.lbActiveBook) {
            renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        }
    });
}
