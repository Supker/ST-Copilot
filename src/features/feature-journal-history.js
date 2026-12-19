import {
    getChatBucket,
    getCurrentSession,
    getChangeJournal,
    getAcknowledgedChangeJournal,
    getChatStorageIdentity,
    getSessionActivationToken,
    persistLocalJournalNow,
    pruneOrphanedJournalEntries,
} from '../session.js';
import {
    createLocalJournalStore,
    getCachedIdbJournalEntries,
    idbWriteJournal,
    JOURNAL_KEY_PREFIX,
    journalText,
    journalObjectId,
} from './feature-local-journal.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { showCustomDialog } from '../utils/util-dom.js';
import { el, action, input, select, modal, clone, canonical } from '../ui/ui-expansion.js';
import { createJournalSettingsPanel, journalSettings } from '../ui/ui-journal-settings.js';

export function historicalSnapshots(entry) {
    if (entry.historical && Object.hasOwn(entry.historical, 'before') && Object.hasOwn(entry.historical, 'after'))
        return clone(entry.historical);
    if (!['applied', 'undone'].includes(entry.status)) return null;
    const data = entry.undoData || entry.diffData;
    if (data) {
        const before = entry.source === 'lorebook' ? data.beforeEntry : (data.beforeSettings ?? data.before),
            after = entry.source === 'lorebook' ? data.afterEntry : (data.afterSettings ?? data.after);
        if (before !== undefined && after !== undefined) return { before: clone(before), after: clone(after) };
    }
    return null;
}
export { journalObjectId } from './feature-local-journal.js';

export async function undoCopilotMessageEdit(data, isCurrent = () => true) {
    if (
        !data ||
        !['sessionId', 'messageId', 'swipeId', 'before', 'after'].every((key) => typeof data[key] === 'string') ||
        !Number.isInteger(data.swipeIndex) ||
        data.swipeIndex < 0
    ) {
        return { status: 'non-revertible', reason: 'This message edit has incomplete or unsupported snapshots.' };
    }
    const storage = await import('../session.js');
    if (!isCurrent()) return { status: 'conflict', reason: 'The active chat or session changed.' };
    const session = getChatBucket().sessions.find((item) => item.id === data.sessionId);
    const message = session?.messages.find((item) => item.id === data.messageId);
    const swipe = message?.swipes?.[data.swipeIndex];
    if (
        !message ||
        message._streamPending ||
        (message.swipeIndex || 0) !== data.swipeIndex ||
        (swipe?.journalId || 'original') !== data.swipeId ||
        message.content !== data.after ||
        (swipe && swipe.content !== data.after)
    ) {
        return {
            status: 'conflict',
            reason: 'The message or its active swipe changed, or its source session was deleted. Later edits were preserved.',
        };
    }
    message.content = data.before;
    if (swipe) swipe.content = data.before;
    storage.saveSessionsToMetadata();
    if (session === getCurrentSession()) {
        const chatUI = await import('../ui/ui-chat.js');
        if (isCurrent() && session === getCurrentSession()) chatUI.renderSession(session);
    }
    return { status: 'undone' };
}

export async function beginManualJournalChange(source, target, undoData) {
    const session = getCurrentSession(),
        identity = getChatStorageIdentity(),
        activation = getSessionActivationToken();
    const storage = await import('../session.js');
    if (
        session !== getCurrentSession() ||
        identity !== getChatStorageIdentity() ||
        activation !== getSessionActivationToken()
    )
        throw new Error('The active chat or session changed before the edit. Reopen its editor.');
    const entry = storage.recordChangeProposalEvent(session, {
        id: 'manual_' + createId(),
        source,
        target,
        preview: 'Manual edit in Copilot',
        reversible: true,
    });
    entry.actor = 'user';
    entry.sessionName = session.name;
    entry.undoData = clone(undoData);
    entry.applyPending = true;
    entry.updatedAt = Date.now();
    persistLocalJournalNow(session);
    return {
        session,
        entry,
        current: () => getChatStorageIdentity() === identity && getSessionActivationToken() === activation,
    };
}
export function finishManualJournalChange(receipt, applied, reason = '') {
    const { entry, session } = receipt;
    delete entry.applyPending;
    entry.status = applied ? 'applied' : 'failed';
    entry.reason = reason;
    entry.updatedAt = Date.now();
    if (applied && entry.source !== 'chat-edit') {
        const data = entry.undoData;
        entry.historical = {
            before: clone(entry.source === 'lorebook' ? data.beforeEntry : (data.beforeSettings ?? data.before)),
            after: clone(entry.source === 'lorebook' ? data.afterEntry : (data.afterSettings ?? data.after)),
        };
    }
    entry.history.push({ id: createId(), status: entry.status, timestamp: entry.updatedAt });
    persistLocalJournalNow(session);
}
export function allChatJournalRecords() {
    const records = [],
        seen = new Set(),
        identity = JSON.parse(getChatStorageIdentity()).slice(0, 3),
        prefix = JOURNAL_KEY_PREFIX;
    for (const session of getChatBucket().sessions) {
        for (const entry of getAcknowledgedChangeJournal(session)) {
            const id = JSON.stringify([session.id, entry.id]);
            if (seen.has(id)) continue;
            seen.add(id);
            records.push({ entry, session, sessionId: session.id, save: () => persistLocalJournalNow(session) });
        }
    }
    for (const { key, entries } of getCachedIdbJournalEntries(prefix)) {
        try {
            const owner = JSON.parse(key.slice(prefix.length));
            if (JSON.stringify(owner.slice(0, 3)) !== JSON.stringify(identity)) continue;
            for (const entry of entries) {
                const id = JSON.stringify([owner[3], entry.id]);
                if (seen.has(id)) continue;
                seen.add(id);
                records.push({ entry, sessionId: owner[3], save: () => void idbWriteJournal(key, entries) });
            }
        } catch (_) {}
    }
    const storage = globalThis.localStorage;
    if (!storage) return records.sort((a, b) => (b.entry.createdAt || 0) - (a.entry.createdAt || 0));
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
            const owner = JSON.parse(key.slice(prefix.length));
            if (JSON.stringify(owner.slice(0, 3)) !== JSON.stringify(identity)) continue;
            const store = createLocalJournalStore(storage, key),
                entries = store.read() || [];
            for (const entry of entries) {
                const id = JSON.stringify([owner[3], entry.id]);
                if (seen.has(id)) continue;
                seen.add(id);
                records.push({ entry, sessionId: owner[3], save: () => store.write(entries) });
            }
        } catch (error) {
            records.push({
                entry: {
                    id: key,
                    target: 'Unreadable local Journal',
                    source: 'unknown',
                    status: 'failed',
                    reason: error.message,
                    history: [],
                    readOnly: true,
                },
                save: () => {
                    throw error;
                },
            });
        }
    }
    return records.sort((a, b) => (b.entry.createdAt || 0) - (a.entry.createdAt || 0));
}
export async function replayJournalRecord(record, redo = false) {
    const { entry } = record;
    if (
        entry.readOnly ||
        entry.persistence ||
        entry.applyPending ||
        entry.undoPending ||
        entry.replayPending ||
        !entry.undoData
    )
        throw new Error('This change cannot be safely replayed.');
    if (redo ? entry.status !== 'undone' : entry.status !== 'applied') throw new Error('The journal state changed.');
    const identity = getChatStorageIdentity(),
        activation = getSessionActivationToken();
    const current = () => getChatStorageIdentity() === identity && getSessionActivationToken() === activation;
    const data = clone(entry.undoData);
    if (redo) {
        for (const [before, after] of [
            ['before', 'after'],
            ['beforeEntry', 'afterEntry'],
            ['beforeSettings', 'afterSettings'],
            ['beforeOrder', 'afterOrder'],
        ])
            if (Object.hasOwn(data, before) && Object.hasOwn(data, after))
                [data[before], data[after]] = [data[after], data[before]];
    }
    entry.replayPending = redo ? 'redo' : 'undo';
    entry.updatedAt = Date.now();
    record.save();
    let result;
    try {
        let adapter;
        if (entry.source === 'memory') adapter = (await import('./feature-memory.js')).undoMemoryProposal;
        else if (entry.source === 'lorebook') adapter = (await import('./feature-lorebook-ui.js')).undoLorebookProposal;
        else if (entry.source === 'character')
            adapter = (await import('./feature-character-ui.js')).undoCharacterProposal;
        else if (entry.source === 'chat-edit')
            adapter = (await import('./feature-chatedit-engine.js')).undoChatProposal;
        else if (entry.source === 'native-prompt')
            adapter = (await import('./feature-prompt-cards.js')).undoNativePrompt;
        else if (entry.source === 'copilot-message') adapter = undoCopilotMessageEdit;
        if (!current())
            throw new Error('The active chat/session changed before replay. No target write was attempted.');
        result = adapter
            ? await adapter(data, current)
            : { status: 'non-revertible', reason: 'This legacy change has no replay adapter.' };
    } catch (error) {
        result = { status: 'failed', reason: error.message };
    }
    if (!current()) throw new Error('The active chat/session changed. The recorded operation needs verification.');
    delete entry.replayPending;
    if (result.status === 'undone') {
        entry.status = redo ? 'applied' : 'undone';
        entry.reapplied = redo;
        entry.conflict = false;
        entry.reason = '';
        entry.reversible = true;
    } else {
        entry.conflict = result.status === 'conflict';
        entry.reason =
            result.reason ||
            'Conflict: the current object does not match the expected snapshot. Your later changes were preserved.';
    }
    entry.updatedAt = Date.now();
    entry.history ||= [];
    entry.history.push({
        id: createId(),
        status: result.status === 'undone' ? (redo ? 'reapplied' : 'undone') : result.status,
        timestamp: Date.now(),
    });
    record.save();
    return result;
}
export async function recoverJournalReplay(record, { confirmedNative = false } = {}) {
    const { entry } = record;
    if (!entry.replayPending || !entry.undoData || entry.readOnly)
        throw new Error('This change has no recoverable interrupted replay.');
    const identity = getChatStorageIdentity(),
        activation = getSessionActivationToken();
    const current = () => identity === getChatStorageIdentity() && activation === getSessionActivationToken();
    const data = clone(entry.undoData);
    let inspect;
    if (entry.source === 'memory') {
        const memory = await import('./feature-memory.js');
        inspect = () => {
            const value =
                data.kind === 'batch'
                    ? Object.fromEntries(data.ids.map((id) => [id, memory.getMemories()[id] || null]))
                    : memory.getMemories()[data.id] || null;
            return canonical(value) === canonical(data.after)
                ? 'after'
                : canonical(value) === canonical(data.before)
                  ? 'before'
                  : 'conflict';
        };
    } else if (entry.source === 'lorebook')
        inspect = (await import('./feature-lorebook-ui.js')).inspectLorebookProposal;
    else if (entry.source === 'character')
        inspect = (await import('./feature-character-ui.js')).inspectCharacterProposal;
    else if (entry.source === 'chat-edit') inspect = (await import('./feature-chatedit-engine.js')).inspectChatProposal;
    else if (entry.source === 'native-prompt')
        inspect = (await import('./feature-prompt-cards.js')).inspectNativePrompt;
    else if (entry.source === 'copilot-message')
        inspect = () => {
            const session = getChatBucket().sessions.find((item) => item.id === data.sessionId),
                message = session?.messages.find((item) => item.id === data.messageId),
                swipe = message?.swipes?.[data.swipeIndex];
            if (
                !message ||
                message._streamPending ||
                (message.swipeIndex || 0) !== data.swipeIndex ||
                (swipe?.journalId || 'original') !== data.swipeId
            )
                return 'conflict';
            const matches = (text) => message.content === text && (!swipe || swipe.content === text);
            return matches(data.after) ? 'after' : matches(data.before) ? 'before' : 'conflict';
        };
    if (!current()) throw new Error('The active context changed before inspection. Reopen the Journal.');
    const observed = inspect ? await inspect(data) : 'unavailable';
    if (!current()) throw new Error('The active context changed while inspecting. No target write was attempted.');
    if (observed === 'unavailable')
        return {
            status: 'unavailable',
            reason: 'The target is unavailable. Open its original character, chat or preset, then retry recovery. No target was changed.',
        };
    if (entry.source === 'native-prompt' && ['before', 'after'].includes(observed) && !confirmedNative)
        return {
            status: 'manual-verification',
            observed,
            reason:
                'SillyTavern exposes a cached preset. Reopen the saved preset in SillyTavern and verify that it matches ' +
                (observed === 'before' ? 'Before' : 'After') +
                ' in this historical Diff before confirming. Recovery changes the Journal receipt only.',
        };
    const pending = entry.replayPending;
    delete entry.replayPending;
    entry.conflict = observed === 'conflict';
    if (observed === 'before') {
        entry.status = 'undone';
        entry.reapplied = false;
        entry.reversible = true;
        entry.reason = 'Interrupted replay recovered: the target matches historical Before.';
    } else if (observed === 'after') {
        entry.status = 'applied';
        entry.reapplied = pending === 'redo' || !!entry.reapplied;
        entry.reversible = true;
        entry.reason = 'Interrupted replay recovered: the target matches historical After.';
    } else
        entry.reason =
            'Recovery found neither historical snapshot. Later edits were preserved. Review the historical Diff and current object before retrying; Undo/Redo will still require an exact match.';
    entry.updatedAt = Date.now();
    entry.history ||= [];
    entry.history.push({ id: createId(), status: 'replay-recovered-' + observed, timestamp: entry.updatedAt });
    record.save();
    return { status: observed };
}

export function openJournalHistory({ objectId, query = '', pendingOnly = false } = {}) {
    const identity = getChatStorageIdentity(),
        activation = getSessionActivationToken();
    const view = modal('scp-journal-history', 'Change Journal', {
            wide: true,
            isCurrent: () => identity === getChatStorageIdentity() && activation === getSessionActivationToken(),
        }),
        search = input(query, 'search'),
        source = select(
            [['all','All sources'],['lorebook','Lorebooks'],['character','Characters'],['native-prompt','Native prompts'],['chat-edit','Roleplay edits'],['memory','Memory'],['copilot-message','Copilot messages']],
            'all',
        ),
        status = select(
            [
                ['all', 'All states'],
                ['pending', 'Pending'],
                ['applied', 'Applied'],
                ['undone', 'Undone'],
                ['reapplied', 'Reapplied'],
                ['conflict', 'Conflict'],
                ['rejected', 'Rejected'],
            ],
            pendingOnly ? 'pending' : 'all',
        );
    const controls = el('div', null, 'scp-x-toolbar'),
        list = el('div', null, 'scp-x-body');
    const prefsPanel = createJournalSettingsPanel();
    const settingsToggle = document.createElement('button');
    settingsToggle.type = 'button';
    settingsToggle.className = 'scp-action-btn scp-journal-settings-toggle';
    settingsToggle.setAttribute('aria-expanded', 'false');
    settingsToggle.innerHTML = '<i class="fa-solid fa-gear" aria-hidden="true"></i><span>Settings</span>';
    const syncSettingsToggle = () => settingsToggle.setAttribute('aria-expanded', String(Boolean(prefsPanel.open)));
    settingsToggle.addEventListener('click', () => {
        prefsPanel.open = !prefsPanel.open;
        syncSettingsToggle();
    });
    prefsPanel.addEventListener('toggle', syncSettingsToggle);
    const closeBtn = view.header.querySelector?.('.scp-hbtn-close');
    if (closeBtn) view.header.insertBefore(settingsToggle, closeBtn);
    else view.header.append(settingsToggle);
    view.header.classList.add('scp-journal-history-header');
    let objectModeLabel = objectId || '', allObjectsScrollTop = 0;
    search.placeholder = 'Search changes, properties, objects…';
    controls.append(
        search,
        source,
        status,
        action('Refresh', render),
    );
    view.body.append(prefsPanel, controls, list);
    const isCurrentView = () => identity === getChatStorageIdentity() && activation === getSessionActivationToken();
    const syncSettingsPanel = () => {
        const currentSession = getCurrentSession();
        if (currentSession) journalSettings(currentSession, isCurrentView, render, view.dialog);
    };
    const objectMode = el('div', null, 'scp-journal-object-mode');
    const backToJournal = action('Back to Journal', () => {
        objectId = null;
        objectModeLabel = '';
        render();
        list.scrollTop = allObjectsScrollTop;
    });
    const objectModeTitle = el('strong', 'Object History');
    objectMode.append(backToJournal, objectModeTitle);
    if (objectId) view.body.prepend(objectMode);
    function render() {
        syncSettingsPanel();
        list.replaceChildren();
        if (objectId) {
            if (!objectMode.isConnected) view.body.insertBefore(objectMode, controls);
            objectModeTitle.textContent = `Object History · ${objectModeLabel || objectId}`;
        } else objectMode.remove();
        const currentSession = getCurrentSession();
        if (currentSession) pruneOrphanedJournalEntries(currentSession);
        const currentSessionId = currentSession?.id;
        const rows = allChatJournalRecords().filter(
            (record) => {
                const { entry } = record;
                if (currentSessionId && record.sessionId && record.sessionId !== currentSessionId) return false;
                return (
                    (!objectId || journalObjectId(entry) === objectId) &&
                    (source.value === 'all' || entry.source === source.value) &&
                    (status.value === 'all' ||
                        (status.value === 'conflict'
                            ? entry.conflict
                            : status.value === 'reapplied'
                              ? entry.reapplied && entry.status === 'applied'
                              : entry.status === status.value)) &&
                    JSON.stringify(entry).toLocaleLowerCase().includes(search.value.toLocaleLowerCase())
                );
            },
        );
        const groups = new Map();
        for (const record of rows) {
            const key = journalObjectId(record.entry);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(record);
        }
        for (const records of groups.values()) {
            const group = el('details', null, 'scp-journal-group');
            group.open = true;
            group.append(
                el(
                    'summary',
                    records[0].entry.target +
                        ' — ' +
                        records.length +
                        ' change' +
                        (records.length === 1 ? '' : 's'),
                ),
            );
            for (const record of records) {
                const { entry } = record,
                    snapshots = historicalSnapshots(entry),
                    card = el('article', null, 'scp-x-card scp-journal-entry');
                card.dataset.status = entry.conflict ? 'conflict' : entry.status;
                const statusText = entry.conflict
                    ? 'Conflict'
                    : entry.replayPending
                      ? 'Interrupted · verify'
                      : entry.reapplied && entry.status === 'applied'
                        ? 'Reapplied'
                        : entry.status;
                const row = el('div', null, 'scp-journal-row'),
                    main = el('div', null, 'scp-journal-main'),
                    head = el('div', null, 'scp-journal-head');
                head.append(
                    el('strong', entry.target, 'scp-journal-title'),
                    el('span', statusText, 'scp-journal-badge'),
                );
                if (entry.sourceMessageId && Array.isArray(record.session?.messages)) {
                    const msgIdx = record.session.messages.findIndex(m => m?.id === entry.sourceMessageId);
                    if (msgIdx !== -1) {
                        const msg = record.session.messages[msgIdx];
                        const swipes = Array.isArray(msg.swipes) ? msg.swipes : [];
                        const activeSwipeIdx = msg.swipeIndex || 0;
                        let swipeLabel = '';
                        let swipeClass = 'scp-journal-swipe-badge';
                        let swipeTitle = '';
                        if (entry.sourceSwipeId || swipes.length > 1) {
                            const matchedIdx = entry.sourceSwipeId
                                ? swipes.findIndex((sw, i) => (sw?.journalId || (i === 0 ? 'original' : null)) === entry.sourceSwipeId)
                                : (Number.isInteger(entry.sourceSwipeIndex) && entry.sourceSwipeIndex < swipes.length ? entry.sourceSwipeIndex : -1);
                            if (matchedIdx === -1 && entry.sourceSwipeId) {
                                swipeLabel = `Msg #${msgIdx + 1} · Deleted swipe`;
                                swipeClass += ' is-deleted-swipe';
                                swipeTitle = `From a removed swipe of message #${msgIdx + 1}`;
                            } else if (matchedIdx !== -1 && swipes.length > 1) {
                                const isOther = matchedIdx !== activeSwipeIdx;
                                swipeLabel = `Msg #${msgIdx + 1} · Swipe ${matchedIdx + 1}/${swipes.length}`;
                                if (isOther) {
                                    swipeClass += ' is-other-swipe';
                                    swipeTitle = `From swipe ${matchedIdx + 1} of ${swipes.length} (currently viewing swipe ${activeSwipeIdx + 1})`;
                                } else {
                                    swipeTitle = `From current swipe ${matchedIdx + 1} of ${swipes.length} of message #${msgIdx + 1}`;
                                }
                            }
                        }
                        if (swipeLabel) {
                            const swipeBadge = el('span', swipeLabel, swipeClass);
                            swipeBadge.title = swipeTitle;
                            head.append(swipeBadge);
                        }
                    }
                }
                head.append(
                    el(
                        'small',
                        entry.source +
                            ' · ' +
                            (entry.updatedAt ? new Date(entry.updatedAt).toLocaleString() : 'Unknown date'),
                        'scp-journal-meta',
                    ),
                );
                main.append(head);
                if (entry.reason) main.append(el('p', entry.reason, 'scp-journal-reason'));
                const actions = el('div', null, 'scp-journal-actions');
                const diff = action('Diff', () =>
                    openTextDiffModal(
                        'Historical change: ' + entry.target,
                        journalText(snapshots.before),
                        journalText(snapshots.after),
                    ),
                );
                diff.disabled = !snapshots;
                diff.title = snapshots
                    ? 'Immutable historical Before → After'
                    : 'Historical snapshots were not captured for this legacy change.';
                actions.append(
                    diff,
                    action('Object history', () => {
                        if (!objectId) allObjectsScrollTop = list.scrollTop;
                        objectId = journalObjectId(entry);
                        objectModeLabel = entry.target || entry.source;
                        render();
                    }),
                );
                if (entry.replayPending && !entry.readOnly)
                    actions.append(
                        action('Recover interrupted replay', async () => {
                            let outcome = await recoverJournalReplay(record);
                            if (outcome.status === 'manual-verification') {
                                if (
                                    !(await showCustomDialog({
                                        type: 'confirm',
                                        title: 'Verify the saved native preset',
                                        message: outcome.reason,
                                    }))
                                )
                                    return;
                                if (identity !== getChatStorageIdentity() || activation !== getSessionActivationToken())
                                    return;
                                outcome = await recoverJournalReplay(record, { confirmedNative: true });
                            }
                            if (outcome.status === 'unavailable') globalThis.toastr?.info(outcome.reason);
                            render();
                        }),
                    );
                if (
                    snapshots &&
                    entry.undoData &&
                    (entry.reversible || entry.status === 'undone') &&
                    !entry.readOnly &&
                    !entry.persistence &&
                    !entry.replayPending &&
                    ['applied', 'undone'].includes(entry.status)
                )
                    actions.append(
                        action(entry.status === 'undone' ? 'Redo' : 'Undo', async () => {
                            const redo = entry.status === 'undone';
                            if (
                                !(await showCustomDialog({
                                    type: 'confirm',
                                    title: redo ? 'Reapply this change?' : 'Undo this change?',
                                    message:
                                        'The current object will be checked against the saved snapshot. Conflicting later edits will be preserved.',
                                }))
                            )
                                return;
                            await replayJournalRecord(record, redo);
                            render();
                        }),
                    );
                if (entry.source === 'memory' && entry.status === 'pending')
                    actions.append(
                        action('Review proposal', async () => {
                            view.close();
                            (await import('./feature-memory.js')).openMemoryManager({ pendingOnly: true });
                        }),
                    );
                if (entry.sourceMessageId && record.session)
                    actions.append(
                        action('Source message', async () => {
                            const organizer = await import('./feature-session-organizer.js');
                            if (!record.session.messages.some(message => message.id === entry.sourceMessageId)) throw new Error('The source message is no longer available. Historical snapshots are retained.');
                            view.close();
                            await organizer.showSession(record.session, entry.sourceMessageId);
                        }),
                    );
                const eventsLog = el(
                    'pre',
                    entry.history
                        ?.map((event) => new Date(event.timestamp || 0).toLocaleString() + ' · ' + event.status)
                        .join('\n') || 'No event details',
                    'scp-journal-events-log',
                );
                eventsLog.hidden = true;
                const historyBtn = action('History', () => {
                    eventsLog.hidden = !eventsLog.hidden;
                    historyBtn.setAttribute('aria-expanded', String(!eventsLog.hidden));
                });
                historyBtn.setAttribute('aria-expanded', 'false');
                actions.append(historyBtn);
                row.append(main, actions);
                card.append(row, eventsLog);
                group.append(card);
            }
            list.append(group);
        }
        if (!rows.length) list.append(el('p', 'No recorded changes match these filters.', 'scp-x-empty'));
        view.status.textContent =
            rows.length + ' changes · Historical snapshots stay available after messages or sessions are deleted.';
    }
    search.addEventListener('input', render);
    source.addEventListener('change', render);
    status.addEventListener('change', render);
    render();
    return view;
}
import { createId } from '../utils/util-id.js';
