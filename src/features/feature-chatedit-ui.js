import { anchorHelp, selectionFor } from '../ui/ui-proposal-review.js';
import { populateProposalItemMeta } from '../ui/ui-proposal-template.js';
import { EXT_DISPLAY, I } from '../constants.js';
import { getSettings, saveSettings, getCurrentSession, addMessage, saveSessionsToMetadata, genId, claimChangeProposalOperations, releaseChangeProposalOperation, isChangeProposalOperationLive, getProposalSwipeIdentity, getAcknowledgedChangeJournal, getChangeJournal, recordChangeProposalEvent, prepareChangeProposalEvent, transitionChangeProposalEvent, captureChangeTargetGuard, isChangeProposalIdUnique } from '../session.js';
import { bindProposalItemVersion, isProposalSourceIdentityBlocked } from './feature-lorebook-ui.js';
import { escHtml } from '../utils/util-dom.js';
import { applySearchReplaceToField, applyBulkReplacement } from '../utils/util-text.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { stripChatChangesBlock, reconstructChatChangesBlock, parseChatChangesFromText, hasUnknownChatChangeItems, insertChatChangesBeforeOpenTail, replaceChatChangesAtSourceSlots, _resolveStMsgByIndexOrId, captureChatChangePreview } from './feature-chatedit-engine.js';
import { bringWindowToFront } from '../ui/ui-window.js';

import { addHistoryToSwipe, _renderMsgBodyContent } from '../ui/ui-chat.js';
import { appendLBHistoryEl, acceptSiblingProposalSourceVersions, getProposalBlockVersion, getProposalItemVersion, proposalItemsRemainUnchanged } from './feature-lorebook-ui.js';

// A global/sticky RegExp keeps `lastIndex` between .test() calls; always reset it first.
const _reTest = (re, s) => { re.lastIndex = 0; return re.test(s); };

export function logChatEditHistory(changes, statusStr, afterMsgId = null, originSession = getCurrentSession()) {
    if (!changes?.length) return;
    try {
        const session = originSession;
        if (getCurrentSession() !== session) return;
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED');

        const newLines = changes.map(c => {
            let target = `\`#${escHtml(c.msg_index ?? c.msg_id ?? '?')}\``;
            if (c.msg_range && Array.isArray(c.msg_range)) target = `[${c.msg_range[0]}–${c.msg_range[1]}]`;
            if (Array.isArray(c.msg_indices) && c.msg_indices.length) target = `[${c.msg_indices.join(', ')}]`;
            let extras = c.affectedCount !== undefined ? ` (${c.affectedCount} affected)` : '';
            return `${icon} **${actionText}**: \`${escHtml(c.action)}\` on message ${target}${extras}`;
        });

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — Chat message edits:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isChatEditHistory: true, isLBHistory: true, appliedLines: [...newLines] });
        appendLBHistoryEl(msg);
    } catch(_) {}
}

export function renderChatProposalCard(changes, msgEl) {
    if (!changes?.length) return;
    msgEl.querySelector(`.scp-chat-proposal-card[data-for="${msgEl.dataset.id}"]`)?.remove();

    const ctx = SillyTavern.getContext();
    const stMsgs = ctx.chat || [];
    const editableChanges = changes.map(c => JSON.parse(JSON.stringify(c)));
    const journalSession = getCurrentSession();
    const sourceMessage = journalSession.messages.find(message => message.id === msgEl.dataset.id);
    const sourceSwipeIndex = sourceMessage?.swipeIndex || 0;
    const sourceSwipeIdentity = getProposalSwipeIdentity(journalSession, msgEl.dataset.id);
    let sourceVersion = JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]);
    let proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'chat-changes');
    const activeTarget = captureChangeTargetGuard();
    const currentCard = () => JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]) === sourceVersion && activeTarget() && !!sourceMessage && journalSession.messages.includes(sourceMessage) && (sourceMessage.swipeIndex || 0) === sourceSwipeIndex && (sourceMessage.swipes?.[sourceSwipeIndex]?.journalId || 'original') === sourceSwipeIdentity;
    const sourceOwnerCurrent = () => activeTarget() && !!sourceMessage && journalSession.messages.includes(sourceMessage) && (sourceMessage.swipeIndex || 0) === sourceSwipeIndex && (sourceMessage.swipes?.[sourceSwipeIndex]?.journalId || 'original') === sourceSwipeIdentity;
    const reservedProposalIds = new Set(editableChanges.map(change => change.proposalId).filter(Boolean));
    const itemStates = editableChanges.map(change => {
        captureChatChangePreview(change, stMsgs);
        let entry = bindProposalItemVersion(journalSession, change, 'chat-edit', msgEl.dataset.id, sourceSwipeIndex, sourceSwipeIdentity, reservedProposalIds);
        if (!entry) {
            const target = change.action === 'rename_chat' ? 'Current chat name' :
                Array.isArray(change.msg_indices) ? `Messages ${change.msg_indices.join(', ')}` :
                    Array.isArray(change.msg_range) ? `Messages ${change.msg_range[0]}-${change.msg_range[1]}` : `Message ${change.msg_index ?? '?'}`;
            const preview = JSON.stringify({ action: change.action, content: change.content, replace: change.replace, patches: change.patches, replacements: change.replacements, name: change.name }).slice(0, 1200);
            entry = recordChangeProposalEvent(journalSession, {
                id: change.proposalId, source: 'chat-edit', sourceMessageId: msgEl.dataset.id, sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity, sourceItemVersion: change.sourceItemVersion,
                target, preview, reversible: false,
                reason: 'Chat edit operations have no stable target revision for conflict-checked undo.',
            });
        }
        return isProposalSourceIdentityBlocked(journalSession, change) ? 'pending' : entry.status;
    });
    const changedOwnerIds = editableChanges.filter(change => change.sourceOriginalProposalId && change.sourceOriginalProposalId !== change.proposalId &&
        getChangeJournal(journalSession).some(entry => entry.id === change.sourceOriginalProposalId && entry.source === 'chat-edit' && entry.sourceMessageId === msgEl.dataset.id &&
            (entry.sourceSwipeId ? entry.sourceSwipeId === sourceSwipeIdentity : (entry.sourceSwipeIndex || 0) === sourceSwipeIndex) && entry.sourceItemVersion && entry.sourceItemVersion !== change.sourceItemVersion && ['applied', 'rejected', 'failed'].includes(entry.status)));
    if (changedOwnerIds.length) {
        const patched = replaceChatChangesAtSourceSlots(sourceMessage.content, changedOwnerIds);
        if (patched !== null && patched !== sourceMessage.content) {
            sourceMessage.content = patched;
            if (sourceMessage.swipes) sourceMessage.swipes[sourceSwipeIndex].content = patched;
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
            proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'chat-changes');
            acceptSiblingProposalSourceVersions(msgEl.dataset.id, null, msgEl);
            saveSessionsToMetadata();
        }
    }
    const initialItemVersions = editableChanges.map(change => getProposalItemVersion(change));
    const initialItemStates = itemStates.slice();

    const ACTION_LABELS = {
        add: { label: 'Add', icon: 'plus' },
        replace: { label: 'Replace', icon: 'edit' },
        overwrite: { label: 'Overwrite', icon: 'reset' },
        prepend: { label: 'Prepend', icon: 'arrowUp' },
        append: { label: 'Append', icon: 'arrowDown' },
        bulk_replace: { label: 'Bulk Replace', icon: 'layers' },
        regex: { label: 'Regex', icon: 'code' },
        delete: { label: 'Delete', icon: 'trash' },
        hide: { label: 'Hide', icon: 'eyeOff' },
        unhide: { label: 'Unhide', icon: 'eye' },
        rename_chat: { label: 'Rename Chat', icon: 'tag' },
    };

    const card = document.createElement('div');
    card.className = 'scp-lb-proposal-card scp-chat-proposal-card';
    card.dataset.for = msgEl.dataset.id;
    card._currentCard = currentCard;
    card._acceptSourceVersion = () => {
        const currentChanges = parseChatChangesFromText(sourceMessage.content) || [];
        if (proposalItemsRemainUnchanged(editableChanges, itemStates, currentChanges)) {
            proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'chat-changes');
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        }
    };
    card._acceptOwnRenderedSourceVersion = () => { proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'chat-changes'); sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]); };
    card.style.margin = '8px 0 0 0';

    const stripAndSave = () => {
        if (!currentCard()) return;
        const session = journalSession;
        const msg = session.messages.find(m => m.id === card.dataset.for);
        if (msg) {
            if (!hasUnknownChatChangeItems(msg.content)) msg.content = stripChatChangesBlock(msg.content);
            if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
            saveSessionsToMetadata();
        }
    };

    const persistState = () => {};
    const getPending = () => itemStates.filter(s => s === 'pending').length;
    const checkAllResolved = () => {
        if (!currentCard()) return;
        if (getPending() === 0 && !itemStates.includes('failed')) {
            stripAndSave();
            card.remove();
            const msg = getCurrentSession().messages.find(m => m.id === msgEl.dataset.id);
            if (msg) _renderMsgBodyContent(msgEl, msg);
        }
    };

    const validateChatChange = (change) => {
        if (change.previewInvalid) return { valid: false, reason: 'The saved preview is invalid. This proposal is read-only; request a new proposal.' };
        const stMsgs = SillyTavern.getContext().chat || [];
        if (change.action === 'rename_chat') {
            return { valid: !!(change.name && change.name.trim()), reason: 'Chat name cannot be empty' };
        }
        if (change.action === 'add') {
            if (!['user', 'assistant', 'system'].includes(change.role)) return { valid: false, reason: 'Invalid role' };
            if (change.msg_index !== undefined && change.msg_index !== null && change.msg_index < 0) return { valid: false, reason: 'Index out of bounds' };
            return { valid: true };
        }
        let startIdx, endIdx;
        if (['bulk_replace', 'regex', 'hide', 'unhide'].includes(change.action)) {
            if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                const invalid = change.msg_indices.filter(i => i < 0 || i >= stMsgs.length);
                if (invalid.length) return { valid: false, reason: `Indices out of bounds: ${invalid.join(', ')}` };
                if (change.action === 'hide' || change.action === 'unhide') return { valid: true };
                if (change.action === 'bulk_replace') {
                    let anyMatch = false;
                    for (const i of change.msg_indices) {
                        let content = stMsgs[i].mes || '', thisMsgMatch = true;
                        for (const rp of (change.replacements || [])) {
                            if (!rp.search && !rp.anchor) continue;
                            const { matched } = applyBulkReplacement(content, rp.search || rp.anchor, rp.replace || '');
                            if (!matched) { thisMsgMatch = false; break; }
                        }
                        if (thisMsgMatch && change.replacements?.length > 0) anyMatch = true;
                    }
                    if (!anyMatch) return { valid: false, reason: 'Anchors not found in the specified messages' };
                } else if (change.action === 'regex') {
                    try {
                        const m = (change.regex || '').match(/^\/([\s\S]+)\/([a-z]*)$/i);
                        const re = m ? new RegExp(m[1], m[2]) : new RegExp(change.regex, 'g');
                        const anyMatch = change.msg_indices.some(i => _reTest(re, stMsgs[i].mes || ''));
                        if (!anyMatch) return { valid: false, reason: 'Regex matched nothing in the specified messages' };
                    } catch(e) { return { valid: false, reason: 'Invalid regex syntax' }; }
                }
                return { valid: true };
            }
            if (Array.isArray(change.msg_range)) {
                startIdx = change.msg_range[0]; endIdx = change.msg_range[1];
            } else if (change.msg_index !== undefined) {
                startIdx = change.msg_index; endIdx = change.msg_index;
            } else return { valid: false, reason: 'Target index or range not specified' };

            if (startIdx < 0 || endIdx >= stMsgs.length || startIdx > endIdx) return { valid: false, reason: `Range [${startIdx}-${endIdx}] is out of bounds` };

            if (change.action === 'hide' || change.action === 'unhide') return { valid: true };

            let anyMatch = false;
            if (change.action === 'bulk_replace') {
                for (let i = startIdx; i <= endIdx; i++) {
                    let content = stMsgs[i].mes || '';
                    let thisMsgMatch = true;
                    for (const rp of (change.replacements || [])) {
                        if (!rp.search && !rp.anchor) continue;
                        const { matched } = applyBulkReplacement(content, rp.search || rp.anchor, rp.replace || '');
                        if (!matched) { thisMsgMatch = false; break; }
                    }
                    if (thisMsgMatch && change.replacements?.length > 0) anyMatch = true;
                }
                if (!anyMatch) return { valid: false, reason: 'Anchors not found in the specified range' };
            } else if (change.action === 'regex') {
                try {
                    const m = (change.regex || '').match(/^\/([\s\S]+)\/([a-z]*)$/i);
                    const re = m ? new RegExp(m[1], m[2]) : new RegExp(change.regex, 'g');
                    for (let i = startIdx; i <= endIdx; i++) {
                        if (_reTest(re, stMsgs[i].mes || '')) { anyMatch = true; break; }
                    }
                    if (!anyMatch) return { valid: false, reason: 'Regex matched nothing in the specified range' };
                } catch(e) { return { valid: false, reason: 'Invalid regex syntax' }; }
            }
            return { valid: true };
        } else {
            if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                const invalid = change.msg_indices.filter(i => i < 0 || i >= stMsgs.length);
                if (invalid.length) return { valid: false, reason: `Indices out of bounds: ${invalid.join(', ')}` };
                if (change.action === 'replace') {
                    for (const idx of change.msg_indices) {
                        let content = stMsgs[idx].mes || '';
                        for (const patch of (change.patches || [])) {
                            const { matched, reason } = applySearchReplaceToField(content, patch.search || patch.anchor || '', patch.replace || '');
                            if (!matched) return { valid: false, reason: `ANCHOR ${reason === 'ambiguous' ? 'ambiguous (matches several places)' : 'not found'} in #${idx}: "${(patch.search || patch.anchor || '').slice(0, 40)}..."` };
                        }
                    }
                }
                return { valid: true };
            }
            const resolved = _resolveStMsgByIndexOrId(change);
            if (!resolved) return { valid: false, reason: `Message not found (Index: ${change.msg_index ?? change.msg_id})` };

            if (change.action === 'replace') {
                let content = resolved.msg.mes || '';
                for (const patch of (change.patches || [])) {
                    const { matched, reason } = applySearchReplaceToField(content, patch.search || patch.anchor || '', patch.replace || '');
                    if (!matched) return { valid: false, reason: `ANCHOR ${reason === 'ambiguous' ? 'ambiguous (matches several places)' : 'not found'}: "${(patch.search || patch.anchor || '').slice(0, 40)}..."` };
                }
            }
            return { valid: true };
        }
    };

    const getChatChangeResult = (change, content) => {
        if (change.action === 'overwrite') return change.content || '';
        if (change.action === 'prepend') return (change.content || '') + content;
        if (change.action === 'append') return content + (change.content || '');
        if (change.action === 'replace') {
            let c = content;
            for (const p of (change.patches || [])) {
                const { result } = applySearchReplaceToField(c, p.search || p.anchor || '', p.replace || '');
                c = result;
            }
            return c;
        }
        if (change.action === 'bulk_replace') {
            let c = content;
            for (const p of (change.replacements || [])) {
                const { result } = applyBulkReplacement(c, p.search || p.anchor || '', p.replace || '');
                c = result;
            }
            return c;
        }
        if (change.action === 'regex') {
            let c = content;
            try {
                const m = (change.regex || '').match(/^\/([\s\S]+)\/([a-z]*)$/i);
                const re = m ? new RegExp(m[1], m[2]) : new RegExp(change.regex, 'g');
                c = c.replace(re, change.replace || '');
            } catch(e) {}
            return c;
        }
        return content;
    };

    const header = document.createElement('div');
    header.className = 'scp-lb-proposal-header';
    const headerLeft = document.createElement('div');
    headerLeft.style.cssText = 'display:flex;align-items:center;gap:8px;flex:1;min-width:0';
    const countBadge = document.createElement('span');
    countBadge.className = 'scp-lb-proposal-count';
    countBadge.textContent = `${editableChanges.length} pending`;
    headerLeft.innerHTML = `<span class="scp-lb-proposal-icon" style="color:var(--scp-accent);display:flex">${I.chatEdit}</span><span class="scp-lb-proposal-title">Proposed Chat Edits</span>`;
    headerLeft.appendChild(countBadge);
    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'scp-lb-proposal-dismiss'; dismissBtn.innerHTML = I.x; dismissBtn.title = 'Dismiss all';
    dismissBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (editableChanges.some((change, index) => getProposalItemVersion(change) !== initialItemVersions[index]) && !syncBlockToMessage()) {
            toastr.warning('[ChatEdit] Edited source could not be preserved, so Dismiss was not recorded.', EXT_DISPLAY); return;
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
        if (dismissed.length) logChatEditHistory(dismissed, 'Dismissed', card.dataset.for, journalSession);
        syncBlockToMessage(); refreshJournalItems(); checkAllResolved();
    });
    header.appendChild(headerLeft); header.appendChild(dismissBtn);

    const list = document.createElement('div');
    list.className = 'scp-lb-proposal-list';

    const itemEls = editableChanges.map((c, ci) => {
        const item = document.createElement('div');
        const actionCls = c.action === 'delete' ? 'scp-lb-proposal-delete' : (c.action === 'overwrite' || c.action === 'bulk_replace' || c.action === 'regex' ? 'scp-lb-proposal-edit' : 'scp-lb-proposal-add');
        item.className = `scp-lb-proposal-item ${actionCls}`;
        item.dataset.journalId = c.proposalId;

        const hdr = document.createElement('div');
        hdr.className = 'scp-lb-proposal-item-header';

        const meta = document.createElement('div');
        meta.className = 'scp-lb-proposal-item-meta';

        const actionMeta = ACTION_LABELS[c.action] || { label: String(c.action || 'Edit'), icon: 'edit' };
        const { titleEl: targetDescEl } = populateProposalItemMeta(meta, {
            title: '',
            action: actionMeta.label,
            actionIcon: actionMeta.icon,
        });

        const updateTargetDesc = () => {
            const change = editableChanges[ci];
            let targetDesc = '';
            if (change.action === 'rename_chat') {
                targetDesc = `Current chat`;
            } else if (change.action === 'add') {
                targetDesc = `Insert at #${change.msg_index} (${change.role})`;
            } else if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                targetDesc = `msgs [${change.msg_indices.join(', ')}]`;
            } else if (['bulk_replace', 'regex', 'hide', 'unhide'].includes(change.action)) {
                if (change.msg_range) targetDesc = `msgs [${change.msg_range[0]}–${change.msg_range[1]}]`;
                else targetDesc = `msg #${change.msg_index}`;
            } else {
                const resolved = _resolveStMsgByIndexOrId(change);
                targetDesc = resolved ? `#${resolved.idx} ${stMsgs[resolved.idx]?.is_user ? '(user)' : '(assistant)'}` : `Index ${change.msg_index ?? change.msg_id}`;
            }
            targetDescEl.textContent = targetDesc;
        };
        updateTargetDesc();

        const warnEl = document.createElement('div');
        warnEl.style.cssText = 'font-size:10px;color:var(--scp-danger);margin-top:4px;width:100%;display:none;cursor:pointer;';
        warnEl.title = 'Click to open the edit panel and fix manually';
        meta.appendChild(warnEl);

        const btns = document.createElement('div');
        btns.className = 'scp-lb-proposal-item-btns';

        if (['replace', 'overwrite', 'bulk_replace', 'regex'].includes(c.action)) {
            const diffBtn = document.createElement('button');
            diffBtn.className = 'scp-lb-proposal-diff-btn'; diffBtn.title = 'View diff'; diffBtn.innerHTML = I.diff;
            diffBtn.addEventListener('click', e => {
                e.stopPropagation();
                const ctx = SillyTavern.getContext();
                const stMsgs = ctx.chat || [];
                const change = editableChanges[ci];
                let targetIdxList = [];
                if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                    targetIdxList = change.msg_indices.filter(i => stMsgs[i]);
                } else {
                    let startIdx = change.msg_index !== undefined ? change.msg_index : (change.msg_range ? change.msg_range[0] : null);
                    let endIdx = change.msg_index !== undefined ? change.msg_index : (change.msg_range ? change.msg_range[1] : null);
                    if (startIdx === null || endIdx === null) { toastr.warning('Message index not specified.', EXT_DISPLAY); return; }
                    for (let i = Math.max(0, startIdx); i <= Math.min(stMsgs.length - 1, endIdx); i++) { if (stMsgs[i]) targetIdxList.push(i); }
                }

                if (!targetIdxList.length) { toastr.warning(`Message(s) not found — chat may have changed since this proposal was generated.`, EXT_DISPLAY, { timeOut: 7000 }); return; }

                let origCombined = [];
                let newCombined = [];
                let changesFound = 0;

                for (const i of targetIdxList) {
                    const origText = stMsgs[i].mes || '';
                    const newText = getChatChangeResult(change, origText);

                    if (origText !== newText || targetIdxList.length === 1) {
                        const prefix = targetIdxList.length > 1 ? `[Message #${i}]\n` : '';
                        origCombined.push(prefix + origText);
                        newCombined.push(prefix + newText);
                        changesFound++;
                    }
                }

                if (changesFound === 0) {
                    toastr.info('No changes would be made to these messages.', EXT_DISPLAY);
                    return;
                }

                const finalOrig = origCombined.join('\n\n' + '—'.repeat(30) + '\n\n');
                const finalNew = newCombined.join('\n\n' + '—'.repeat(30) + '\n\n');
                const title = targetIdxList.length === 1
                    ? `Diff: ${stMsgs[targetIdxList[0]]?.is_user ? 'User' : 'Copilot/Char'} Message #${targetIdxList[0]}`
                    : `Diff: Messages [${targetIdxList.join(', ')}]`;

                openTextDiffModal(title, finalOrig, finalNew);
            });
            btns.appendChild(diffBtn);
        }

        let editToggleBtn = null;
        let editPanel = null;
        if (c.action !== 'delete') {
            editToggleBtn = document.createElement('button');
            editToggleBtn.className = 'scp-lb-proposal-edit-toggle'; editToggleBtn.title = 'Edit before applying'; editToggleBtn.textContent = '✎';
            btns.appendChild(editToggleBtn);
        }

        const applyBtn = document.createElement('button');
        applyBtn.className = 'scp-lb-proposal-item-apply'; applyBtn.title = 'Apply'; applyBtn.textContent = '✓';

        const refreshValidation = () => {
            const change = editableChanges[ci];
            const live = getChangeJournal(journalSession).find(entry => entry.id === change.proposalId);
            if (isProposalSourceIdentityBlocked(journalSession, change) || itemStates[ci] !== 'pending' || isChangeProposalOperationLive(live) || live?.applyPending || live?.persistence) {
                applyBtn.disabled = true;
                applyBtn.title = change.sourceIdentityAmbiguous ? 'The source identity is ambiguous; this item is read-only.' : change.sourceIdentityBusy || isChangeProposalOperationLive(live) ? 'This proposal is already being applied; wait for its save to finish.' : 'This proposal is not actionable.';
                return;
            }
            const { valid, reason } = validateChatChange(change);
            if (!valid) {
                applyBtn.disabled = true; applyBtn.title = reason;
                item.style.borderLeftColor = 'var(--scp-danger)';
                warnEl.textContent = `Warning: ${reason}`; warnEl.style.display = 'block';
            } else {
                applyBtn.disabled = false; applyBtn.title = 'Apply';
                item.style.borderLeftColor = '';
                warnEl.style.display = 'none';
            }
        };

        import('./feature-chatedit-engine.js').then(module => {
            applyBtn.addEventListener('click', async e => {
                e.stopPropagation();
                if (!currentCard() || isProposalSourceIdentityBlocked(journalSession, editableChanges[ci]) || isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === editableChanges[ci].proposalId))) return;
                if (itemStates[ci] !== 'pending' || applyBtn.disabled) return;
                if (getProposalItemVersion(editableChanges[ci]) !== initialItemVersions[ci] && !syncBlockToMessage()) {
                    toastr.warning('[ChatEdit] Could not save your edited draft back into the message source. No chat edit was applied.', EXT_DISPLAY);
                    return;
                }
                const change = structuredClone(editableChanges[ci]);
                if (editableChanges[ci].previewTargets) change.previewTargets = editableChanges[ci].previewTargets.slice();
                change.sourceItemVersion = getProposalItemVersion(change);
                if (!claimChangeProposalOperations(journalSession, [{ proposalId: change.proposalId, owner: change }])) return;

                applyBtn.disabled = true;
                applyBtn.textContent = '…';

                itemStates[ci] = 'pending';
                btns.querySelectorAll('button').forEach(b => { b.disabled = true; });
                persistState();
                countBadge.textContent = `${getPending()} pending`;
                updateFooterBtns();

                let hostApplyStarted = false;
                try {
                    if (!syncBlockToMessage()) throw new Error('The edited proposal source could not be durably patched. No chat edit was applied.');
                    if (!await prepareChangeProposalEvent(journalSession, change.proposalId, {
                        applyPending: true, operationOwner: change, sourceItemVersion: change.sourceItemVersion,
                        submittedChange: module.createSubmittedChatChange(change),
                        target: `Chat message ${change.msg_index ?? change.msg_id ?? (change.msg_indices || change.msg_range || 'range')}`,
                        preview: JSON.stringify({ action: change.action, content: change.content, replace: change.replace, patches: change.patches, replacements: change.replacements, name: change.name }).slice(0, 1200),
                        reversible: false, reason: 'Chat edit operations have no stable target revision for conflict-checked undo.',
                    })) throw new Error('The pending journal entry could not be confirmed. No chat edit was applied.');
                    const liveValidation = module.validateLiveBulkChatChange(change, SillyTavern.getContext().chat || []);
                    if (!liveValidation.valid) throw new Error(liveValidation.reason);
                    if (!currentCard()) return;
                    const saved = await module.applyChatChanges([change], card.dataset.for, {
                        deferReport: true,
                        journaled: true,
                        onHostWriteStart: () => { hostApplyStarted = true; },
                    });
                    if (!currentCard()) return;
                    const outcome = saved.find(entry => entry.proposalId === change.proposalId);
                    const applied = !!outcome && !outcome.outcome && (outcome.affectedCount === undefined || outcome.affectedCount > 0);
                    const uncertain = ['uncertain', 'partial'].includes(outcome?.outcome);
                    const confirmed = await transitionChangeProposalEvent(journalSession, change.proposalId, applied ? 'applied' : 'failed',
                        applied ? { operationOwner: change } : { operationOwner: change, sourceItemVersion: change.sourceItemVersion, reason: uncertain
                            ? `Outcome uncertain: ${outcome.knownAffected} earlier message(s) were saved; the last write may also have persisted. ${outcome.error || ''}`
                            : 'The live target no longer matches or the chat edit could not be saved.' });
                    if (!confirmed) {
                        itemStates[ci] = 'pending';
                        item.classList.remove('scp-lb-item-applied');
                        btns.querySelectorAll('button').forEach(b => { b.disabled = false; });
                        toastr.warning('[ChatEdit] The chat outcome could not be confirmed in the session journal.', EXT_DISPLAY);
                        return;
                    }
                    const editedWhileApplying = preserveLateEditAsNewProposal(ci, change);
                    if (!editedWhileApplying) itemStates[ci] = applied ? 'applied' : 'failed';
                    if (applied) {
                        item.classList.toggle('scp-lb-item-applied', !editedWhileApplying);
                        logChatEditHistory([change], 'Applied', card.dataset.for, journalSession);
                        toastr.success('[ChatEdit] Change applied.', EXT_DISPLAY);
                    } else {
                        item.classList.remove('scp-lb-item-applied');
                        toastr[uncertain ? 'warning' : 'error'](uncertain
                            ? `[ChatEdit] Outcome uncertain: ${outcome.knownAffected} earlier message(s) saved; the last write may have persisted. Check the chat before retrying.`
                            : `[ChatEdit] ${liveValidation.valid ? 'Change was not saved.' : liveValidation.reason}`, EXT_DISPLAY);
                    }
                    syncBlockToMessage();
                    checkAllResolved();
                } catch(err) {
                    if (!currentCard()) return;
                    const blocked = err?.code === 'JOURNAL_HOST_UNAVAILABLE';
                    if (blocked) {
                        const failedConfirmed = await transitionChangeProposalEvent(journalSession, change.proposalId, 'failed', { operationOwner: change, sourceItemVersion: change.sourceItemVersion, reason: err.message });
                        if (failedConfirmed) preserveLateEditAsNewProposal(ci, change);
                    }
                    else if (!hostApplyStarted) await prepareChangeProposalEvent(journalSession, change.proposalId, { applyPending: undefined, operationOwner: change });
                    itemStates[ci] = getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.status || 'pending';
                    item.classList.remove('scp-lb-item-applied');
                    btns.querySelectorAll('button').forEach(b => { b.disabled = blocked; });
                    persistState();
                    countBadge.textContent = `${getPending()} pending`;
                    updateFooterBtns();
                    syncBlockToMessage();

                    toastr.error(`Failed: ${err.message}`, EXT_DISPLAY);
                    applyBtn.disabled = blocked;
                    applyBtn.textContent = '✓';
                } finally {
                    releaseChangeProposalOperation(journalSession, change.proposalId, change);
                    refreshJournalItems();
                }
            });
        });
        const rejectBtn = document.createElement('button');
        rejectBtn.className = 'scp-lb-proposal-item-reject'; rejectBtn.title = 'Reject'; rejectBtn.textContent = '✕';
        rejectBtn.addEventListener('click', async e => {
            e.stopPropagation();
            if (!currentCard() || isProposalSourceIdentityBlocked(journalSession, editableChanges[ci]) || isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === editableChanges[ci].proposalId))) return;
            if (getProposalItemVersion(editableChanges[ci]) !== initialItemVersions[ci] && !syncBlockToMessage()) { toastr.warning('[ChatEdit] Edited source could not be preserved, so Reject was not recorded.', EXT_DISPLAY); return; }
            if (itemStates[ci] !== 'pending' || isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === editableChanges[ci].proposalId))) return;
            if (isProposalSourceIdentityBlocked(journalSession, editableChanges[ci])) return;
            if (!await transitionChangeProposalEvent(journalSession, editableChanges[ci].proposalId, 'rejected')) {
                toastr.warning('[ChatEdit] Rejection was not confirmed in the session journal.', EXT_DISPLAY);
                return;
            }
            if (!currentCard()) return;
            itemStates[ci] = 'rejected';
            item.classList.add('scp-lb-item-rejected');
            btns.querySelectorAll('button').forEach(b => { b.disabled = true; });
            logChatEditHistory([editableChanges[ci]], 'Rejected', card.dataset.for, journalSession);
            persistState(); countBadge.textContent = `${getPending()} pending`; updateFooterBtns(); syncBlockToMessage(); checkAllResolved();
        });
        btns.appendChild(applyBtn); btns.appendChild(rejectBtn);
        hdr.appendChild(meta); hdr.appendChild(btns);
        item.appendChild(hdr);

        const buildPreview = () => {
            const change = editableChanges[ci];
            if (change.action === 'rename_chat') return `New Name: ${change.name || ''}`;
            if (change.action === 'hide') return 'Exclude message(s) from AI prompt context.';
            if (change.action === 'unhide') return 'Include message(s) back into AI context.';
            if (change.action === 'replace' && change.patches?.length) {
                const target = Array.isArray(change.msg_indices) && change.msg_indices.length
                    ? ` (msgs ${change.msg_indices.join(', ')})` : '';
                return change.patches.map((p, pi) => `Patch ${pi+1}${target}: "${(p.search||p.anchor||'').slice(0,60)}" → "${(p.replace||'').slice(0,60)}"`).join('\n');
            }
            if (change.action === 'bulk_replace' && change.replacements?.length) {
                return change.replacements.map(r => `"${(r.search||r.anchor||'').slice(0,40)}" → "${(r.replace||'').slice(0,40)}"`).join('\n');
            }
            if (change.action === 'regex') {
                return `Regex: ${change.regex}\nReplace: ${change.replace || ''}`;
            }
            return change.content || '';
        };
        let _expanded = false;
        const previewEl = document.createElement('div');
        previewEl.className = 'scp-lb-proposal-preview';
        previewEl.style.whiteSpace = 'pre-wrap';
        const refreshPreview = () => {
            const raw = buildPreview();
            previewEl.textContent = (!_expanded && raw.length > 140) ? raw.slice(0, 140) + '…' : raw;
        };
        refreshPreview();
        previewEl.style.cursor = 'pointer';
        previewEl.addEventListener('click', e => { e.stopPropagation(); _expanded = !_expanded; refreshPreview(); });
        item.appendChild(previewEl);

        if (c.action !== 'delete') {
            editPanel = document.createElement('div');
            editPanel.className = 'scp-lb-proposal-edit-panel';
            editPanel.style.display = 'none';

            const mkRow = (labelHtml, el) => {
                const row = document.createElement('div'); row.className = 'scp-lb-pe-row';
                const lbl = document.createElement('label'); lbl.className = 'scp-lb-pe-label'; lbl.innerHTML = labelHtml;
                row.appendChild(lbl); row.appendChild(el); return row;
            };

            const sourceTexts = () => {
                const change = editableChanges[ci], messages = SillyTavern.getContext().chat || [];
                const indices = change.msg_indices || (change.msg_range ? messages.flatMap((_,i) => i >= change.msg_range[0] && i <= change.msg_range[1] ? [i] : []) : [change.msg_index]);
                return indices.map(i => messages[i]?.mes).filter(v => typeof v === 'string');
            };
            const rebuildEditPanel = () => {
                editPanel.innerHTML = '';
                const change = editableChanges[ci];

                if (change.action === 'rename_chat') {
                    const nameTa = document.createElement('input');
                    nameTa.type = 'text'; nameTa.className = 'scp-lb-pe-input';
                    nameTa.value = change.name || '';
                    nameTa.addEventListener('input', () => { change.name = nameTa.value; refreshPreview(); });
                    editPanel.appendChild(mkRow('New Name', nameTa));
                    return;
                }

                if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
                    const idxInp = document.createElement('input');
                    idxInp.type = 'text'; idxInp.className = 'scp-lb-pe-input';
                    idxInp.value = change.msg_indices.join(', ');
                    idxInp.placeholder = 'e.g. 12, 17, 19';
                    idxInp.addEventListener('input', () => {
                        change.msg_indices = idxInp.value.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
                        if (['bulk_replace', 'regex'].includes(change.action)) {
                            const updated = captureChatChangePreview(change, SillyTavern.getContext().chat || []);
                            if (updated?.previewSnapshot) change.previewSnapshot = updated.previewSnapshot;
                            if (updated?.previewTargets) change.previewTargets = updated.previewTargets;
                            delete change.previewInvalid;
                        }
                        refreshPreview(); refreshValidation(); updateTargetDesc();
                    });
                    editPanel.appendChild(mkRow('Message Indices (comma-separated)', idxInp));
                } else if (change.msg_range) {
                    const rangeRow = document.createElement('div');
                    rangeRow.style.cssText = 'display:flex;gap:8px;';
                    const sInp = document.createElement('input'); sInp.type='number'; sInp.className='scp-lb-pe-input'; sInp.value=change.msg_range[0];
                    const eInp = document.createElement('input'); eInp.type='number'; eInp.className='scp-lb-pe-input'; eInp.value=change.msg_range[1];
                    const refreshRangePreview = () => {
                        if (['bulk_replace', 'regex'].includes(change.action)) {
                            const updated = captureChatChangePreview(change, SillyTavern.getContext().chat || []);
                            if (updated?.previewSnapshot) change.previewSnapshot = updated.previewSnapshot;
                            if (updated?.previewTargets) change.previewTargets = updated.previewTargets;
                            delete change.previewInvalid;
                        }
                    };
                    sInp.addEventListener('input', () => { change.msg_range[0] = parseInt(sInp.value)||0; refreshRangePreview(); refreshPreview(); refreshValidation(); updateTargetDesc(); });
                    eInp.addEventListener('input', () => { change.msg_range[1] = parseInt(eInp.value)||0; refreshRangePreview(); refreshPreview(); refreshValidation(); updateTargetDesc(); });
                    rangeRow.append(sInp, eInp);
                    editPanel.appendChild(mkRow('Msg Range (Start - End)', rangeRow));
                } else if (change.msg_index !== undefined || change.msg_id !== undefined) {
                    const idxInp = document.createElement('input'); idxInp.type='number'; idxInp.className='scp-lb-pe-input'; idxInp.value=change.msg_index ?? change.msg_id;
                    idxInp.addEventListener('input', () => { change.msg_index = parseInt(idxInp.value)||0; refreshPreview(); refreshValidation(); updateTargetDesc(); });
                    editPanel.appendChild(mkRow('Message Index', idxInp));
                }

                if (['hide', 'unhide'].includes(change.action)) {
                    return;
                }
                if (change.action === 'add') {
                    const roleSel = document.createElement('select');
                    roleSel.className = 'scp-lb-pe-input';
                    ['user', 'assistant', 'system'].forEach(r => {
                        const opt = document.createElement('option'); opt.value = r; opt.textContent = r;
                        roleSel.appendChild(opt);
                    });
                    roleSel.value = change.role || 'assistant';
                    roleSel.addEventListener('change', () => { change.role = roleSel.value; refreshValidation(); updateTargetDesc(); });
                    editPanel.appendChild(mkRow('Role', roleSel));

                    const valueTa = document.createElement('textarea');
                    valueTa.className = 'scp-lb-pe-textarea';
                    valueTa.rows = 4;
                    valueTa.placeholder = 'Type the message content here...';
                    valueTa.value = change.content || '';
                    valueTa.addEventListener('input', () => {
                        change.content = valueTa.value;
                        refreshPreview();
                        refreshValidation();
                    });
                    editPanel.appendChild(mkRow('Content', valueTa));
                } else if (change.action === 'replace') {
                    (change.patches || []).forEach((patch, pi) => {
                        const pHdr = document.createElement('div');
                        pHdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:4px';
                        pHdr.innerHTML = `<span style="font-size:10px;font-weight:700;color:var(--scp-accent);text-transform:uppercase;letter-spacing:.04em">Patch ${pi+1}</span>`;
                        if (change.patches.length > 1) {
                            const delP = document.createElement('button');
                            delP.style.cssText = 'background:none;border:none;color:var(--scp-danger);cursor:pointer;font-size:11px;padding:0;font-family:var(--scp-font)';
                            delP.textContent = '✕ Remove';
                            delP.addEventListener('click', () => { change.patches.splice(pi, 1); rebuildEditPanel(); refreshPreview(); refreshValidation(); });
                            pHdr.appendChild(delP);
                        }
                        editPanel.appendChild(pHdr);
                        const searchTa = document.createElement('textarea');
                        searchTa.className = 'scp-lb-pe-textarea'; searchTa.rows = 2; searchTa.value = patch.search || patch.anchor || '';
                        searchTa.addEventListener('input', () => { change.patches[pi].search = searchTa.value; refreshPreview(); refreshValidation(); });
                        const replaceTa = document.createElement('textarea');
                        replaceTa.className = 'scp-lb-pe-textarea'; replaceTa.rows = 3; replaceTa.value = patch.replace || '';
                        replaceTa.addEventListener('input', () => { change.patches[pi].replace = replaceTa.value; refreshPreview(); refreshValidation(); });
                        editPanel.appendChild(mkRow('Anchor', searchTa));
                        anchorHelp(editPanel, searchTa, () => sourceTexts().join('\n'));
                        editPanel.appendChild(mkRow('Replace', replaceTa));
                    });
                    const addPatchBtn = document.createElement('button');
                    addPatchBtn.className = 'scp-action-btn'; addPatchBtn.style.marginTop = '8px';
                    addPatchBtn.innerHTML = `${I.plus}<span>Add Patch</span>`;
                    addPatchBtn.addEventListener('click', () => { change.patches.push({ search: '', replace: '' }); rebuildEditPanel(); });
                    editPanel.appendChild(addPatchBtn);
                } else if (change.action === 'bulk_replace') {
                    (change.replacements || []).forEach((rp, ri) => {
                        const searchTa = document.createElement('textarea');
                        searchTa.className = 'scp-lb-pe-textarea'; searchTa.rows = 1; searchTa.value = rp.search || rp.anchor || '';
                        searchTa.addEventListener('input', () => { change.replacements[ri].search = searchTa.value; refreshPreview(); refreshValidation(); });
                        const replaceTa = document.createElement('textarea');
                        replaceTa.className = 'scp-lb-pe-textarea'; replaceTa.rows = 1; replaceTa.value = rp.replace || '';
                        replaceTa.addEventListener('input', () => { change.replacements[ri].replace = replaceTa.value; refreshPreview(); refreshValidation(); });
                        editPanel.appendChild(mkRow(`Replace pair ${ri+1} — Anchor`, searchTa));
                        anchorHelp(editPanel, searchTa, () => sourceTexts().join('\n'));
                        editPanel.appendChild(mkRow('Replace', replaceTa));
                    });
                } else if (change.action === 'regex') {
                    const regTa = document.createElement('textarea');
                    regTa.className = 'scp-lb-pe-textarea'; regTa.rows = 1; regTa.value = change.regex || '';
                    regTa.addEventListener('input', () => { change.regex = regTa.value; refreshPreview(); refreshValidation(); });
                    editPanel.appendChild(mkRow('Regex Pattern', regTa));

                    const replTa = document.createElement('textarea');
                    replTa.className = 'scp-lb-pe-textarea'; replTa.rows = 2; replTa.value = change.replace || '';
                    replTa.addEventListener('input', () => { change.replace = replTa.value; refreshPreview(); refreshValidation(); });
                    editPanel.appendChild(mkRow('Replace', replTa));
                } else {
                    const valueTa = document.createElement('textarea');
                    valueTa.className = 'scp-lb-pe-textarea'; valueTa.rows = 5; valueTa.value = change.content || '';
                    valueTa.addEventListener('input', () => { change.content = valueTa.value; refreshPreview(); refreshValidation(); });
                    editPanel.appendChild(mkRow('Content', valueTa));
                }
            };
            rebuildEditPanel();
            item.appendChild(editPanel);

            if (editToggleBtn) {
                const toggleEditPanel = (e) => {
                    e.stopPropagation();
                    const isOpen = editPanel.style.display !== 'none';
                    editPanel.style.display = isOpen ? 'none' : 'flex';
                    previewEl.style.display = isOpen ? '' : 'none';
                    editToggleBtn.classList.toggle('active', !isOpen);
                    if (!isOpen) rebuildEditPanel();
                };
                editToggleBtn.addEventListener('click', toggleEditPanel);

                warnEl.addEventListener('click', (e) => {
                    if (editPanel.style.display === 'none') toggleEditPanel(e);
                });
            }
        }

        refreshValidation();

        list.appendChild(item);
        return item;
    });

    itemEls.forEach((el, i) => {
        if (itemStates[i] === 'applied') {
            el.classList.add('scp-lb-item-applied');
            el.querySelectorAll('button').forEach(b => { b.disabled = true; });
        } else if (itemStates[i] === 'rejected' || itemStates[i] === 'failed') {
            el.classList.add('scp-lb-item-rejected');
            el.querySelectorAll('button').forEach(b => { b.disabled = true; });
        }
    });

    const syncBlockToMessage = () => {
        if (!currentCard()) return;
        const session = journalSession;
        const msg = session.messages.find(m => m.id === card.dataset.for);
        if (!msg) return false;
        const changedItems = editableChanges.filter((change, index) => getProposalItemVersion(change) !== initialItemVersions[index]);
        const stateChanged = itemStates.some((status, index) => status !== initialItemStates[index]);
        if (!changedItems.length && !stateChanged) return true;
        const bindEditedItems = () => {
            if (!changedItems.length) return;
            const currentItems = parseChatChangesFromText(msg.content) || [];
            const reserved = new Set(currentItems.map(change => change.proposalId).filter(Boolean));
            for (const change of changedItems) {
                const index = editableChanges.indexOf(change);
                let entry = bindProposalItemVersion(journalSession, change, 'chat-edit', msgEl.dataset.id, sourceSwipeIndex, sourceSwipeIdentity, reserved);
                if (!entry && !isProposalSourceIdentityBlocked(journalSession, change)) entry = recordChangeProposalEvent(journalSession, {
                    id: change.proposalId, source: 'chat-edit', sourceMessageId: msgEl.dataset.id, sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity,
                    sourceItemVersion: change.sourceItemVersion, target: `Chat message ${change.msg_index ?? change.msg_id ?? (change.msg_indices || change.msg_range || 'range')}`,
                    preview: JSON.stringify({ action: change.action, content: change.content, replace: change.replace, patches: change.patches, replacements: change.replacements, name: change.name }).slice(0, 1200),
                    reversible: false, reason: 'Edited source is persisted before any Apply attempt.',
                });
                itemStates[index] = entry?.status || 'pending';
                initialItemVersions[index] = getProposalItemVersion(change);
                initialItemStates[index] = itemStates[index];
                itemEls[index].dataset.journalId = change.proposalId;
            }
            return true;
        };
        const acknowledged = getAcknowledgedChangeJournal(journalSession);
        const getPending = () => editableChanges.filter(change => isProposalSourceIdentityBlocked(journalSession, change) || getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.readOnly || !['applied', 'rejected', 'undone'].includes(getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.status));
        const updatesAlreadyPersisted = (updates, content) => {
            const current = parseChatChangesFromText(content) || [];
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
            const plannedReserved = new Set((parseChatChangesFromText(msg.content) || []).map(change => change.proposalId).filter(Boolean));
            for (const update of plannedUpdates) {
                bindProposalItemVersion(previewSession, update, 'chat-edit', msgEl.dataset.id, sourceSwipeIndex, sourceSwipeIdentity, plannedReserved);
                if (update.sourceIdentityAmbiguous) return false;
            }
            const patched = replaceChatChangesAtSourceSlots(msg.content, plannedUpdates);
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
        const sourceBlockCount = new Set((parseChatChangesFromText(msg.content) || []).map(change => change.sourceBlockIndex)).size;
        if (sourceBlockCount > 1) {
            if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
            acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
            saveSessionsToMetadata();
            return true;
        }
        if (hasUnknownChatChangeItems(msg.content)) {
            // Surgical item edits above leave opaque siblings and source formatting intact.
        } else {
            if (changedItems.length && !stateChanged) {
                if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
                sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
                acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
                saveSessionsToMetadata();
                return true;
            }
            const stripped = stripChatChangesBlock(msg.content);
            if (pending.length === 0) {
                msg.content = stripped;
            } else {
                msg.content = insertChatChangesBeforeOpenTail(stripped, reconstructChatChangesBlock(pending));
            }
        }
        if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
        sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
        saveSessionsToMetadata();
        return true;
    };

    const preserveLateEditAsNewProposal = (index, submittedChange) => {
        const currentChange = editableChanges[index];
        const currentChanges = parseChatChangesFromText(sourceMessage.content) || [];
        const latestSource = currentChanges.find(change => change.sourceBlockIndex === currentChange.sourceBlockIndex && change.sourceItemIndex === currentChange.sourceItemIndex);
        if (!latestSource || getProposalItemVersion(latestSource) === submittedChange.sourceItemVersion) return false;
        for (const key of Object.keys(currentChange)) delete currentChange[key];
        Object.assign(currentChange, latestSource);
        captureChatChangePreview(currentChange, SillyTavern.getContext().chat || []);
        const reservedProposalIds = new Set(currentChanges.map(change => change.proposalId).filter(Boolean));
        let currentEntry = bindProposalItemVersion(journalSession, currentChange, 'chat-edit', msgEl.dataset.id, sourceSwipeIndex, sourceSwipeIdentity, reservedProposalIds);
        if (!currentEntry && !isProposalSourceIdentityBlocked(journalSession, currentChange)) {
            const target = currentChange.action === 'rename_chat' ? 'Current chat name' :
                Array.isArray(currentChange.msg_indices) ? `Messages ${currentChange.msg_indices.join(', ')}` :
                    Array.isArray(currentChange.msg_range) ? `Messages ${currentChange.msg_range[0]}-${currentChange.msg_range[1]}` : `Message ${currentChange.msg_index ?? '?'}`;
            currentEntry = recordChangeProposalEvent(journalSession, {
                id: currentChange.proposalId, source: 'chat-edit', sourceMessageId: msgEl.dataset.id,
                sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity, sourceItemVersion: currentChange.sourceItemVersion,
                target, preview: JSON.stringify({ action: currentChange.action, content: currentChange.content, replace: currentChange.replace, patches: currentChange.patches, replacements: currentChange.replacements, name: currentChange.name }).slice(0, 1200),
                reversible: false, reason: 'Chat edit operations have no stable target revision for conflict-checked undo.',
            });
        }
        const identityPatch = replaceChatChangesAtSourceSlots(sourceMessage.content, [currentChange]);
        if (identityPatch !== null && identityPatch !== sourceMessage.content) {
            sourceMessage.content = identityPatch;
            if (sourceMessage.swipes) sourceMessage.swipes[sourceSwipeIndex].content = identityPatch;
            sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        }
        currentChange.sourceItemVersion = getProposalItemVersion(currentChange);
        itemEls[index].dataset.journalId = currentChange.proposalId;
        itemStates[index] = isProposalSourceIdentityBlocked(journalSession, currentChange) ? 'pending' : (currentEntry?.status || 'pending');
        return true;
    };

    const footer = document.createElement('div');
    footer.className = 'scp-lb-proposal-footer';
    const applyAllBtn = document.createElement('button');
    applyAllBtn.className = 'scp-lb-proposal-apply'; applyAllBtn.textContent = 'Apply All';
    const rejectAllBtn = document.createElement('button');
    rejectAllBtn.className = 'scp-lb-proposal-reject'; rejectAllBtn.textContent = 'Reject All';

    const selection = selectionFor(itemEls, i => itemStates[i] === 'pending', applyAllBtn, () => updateFooterBtns());
    const updateFooterBtns = () => {
        selection.sync();
        const p = getPending();
        applyAllBtn.style.display = p > 0 ? '' : 'none';
        rejectAllBtn.style.display = p > 0 ? '' : 'none';
        const pending = editableChanges.filter((_, i) => selection.includes(i) && itemStates[i] === 'pending');
        const actionable = pending.length > 0 && pending.every(change => !isProposalSourceIdentityBlocked(journalSession, change) && !change.previewInvalid && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)) && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.applyPending && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.persistence);
        applyAllBtn.disabled = !actionable || applyAllBtn.textContent.includes('Applying');
        rejectAllBtn.disabled = !actionable;
    };
    updateFooterBtns();

    import('./feature-chatedit-engine.js').then(module => {
        applyAllBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
            if (editableChanges.some((change, index) => getProposalItemVersion(change) !== initialItemVersions[index]) && !syncBlockToMessage()) {
                toastr.error('[ChatEdit] Edited source could not be durably preserved; Apply All is blocked.', EXT_DISPLAY);
                return;
            }
            const pendingIndices = [];
            editableChanges.forEach((change, i) => { if (selection.includes(i) && itemStates[i] === 'pending') pendingIndices.push(i); });
            const pending = pendingIndices.map(i => {
                const change = structuredClone(editableChanges[i]);
                if (editableChanges[i].previewTargets) change.previewTargets = editableChanges[i].previewTargets.slice();
                change.sourceItemVersion = getProposalItemVersion(change);
                return change;
            });
            if (!pending.length || pending.some(change => isProposalSourceIdentityBlocked(journalSession, change) || isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)) || getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.persistence) || !claimChangeProposalOperations(journalSession, pending.map(change => ({ proposalId: change.proposalId, owner: change })))) return;
            applyAllBtn.disabled = true; applyAllBtn.textContent = 'Applying…';

            pendingIndices.forEach(i => {
                itemStates[i] = 'pending';
                itemEls[i]?.querySelectorAll('button').forEach(b => { b.disabled = true; });
            });
            persistState();
            countBadge.textContent = `${getPending()} pending`;
            updateFooterBtns();
            const prepared = [];
            let hostApplyStarted = false;
            try {
                if (!syncBlockToMessage()) throw new Error('The edited proposal source could not be durably patched. No chat edits were applied.');
                for (const change of pending) {
                    if (!sourceOwnerCurrent()) return;
                    if (!currentCard()) { const error = new Error('The proposal source changed while its Apply intent was being saved.'); error.code = 'CHAT_PROPOSAL_SOURCE_CHANGED'; throw error; }
                    if (!await prepareChangeProposalEvent(journalSession, change.proposalId, {
                        applyPending: true, operationOwner: change, sourceItemVersion: change.sourceItemVersion,
                        submittedChange: module.createSubmittedChatChange(change),
                        target: `Chat message ${change.msg_index ?? change.msg_id ?? (change.msg_indices || change.msg_range || 'range')}`,
                        preview: JSON.stringify({ action: change.action, content: change.content, replace: change.replace, patches: change.patches, replacements: change.replacements, name: change.name }).slice(0, 1200),
                        reversible: false, reason: 'Chat edit operations have no stable target revision for conflict-checked undo.',
                    })) throw new Error('A pending journal entry could not be confirmed. No chat edits were applied.');
                    prepared.push(change);
                    if (!currentCard()) { const error = new Error('The proposal source changed while its Apply intent was being saved.'); error.code = 'CHAT_PROPOSAL_SOURCE_CHANGED'; throw error; }
                }
                if (!currentCard()) { const error = new Error('The proposal source changed while its Apply intent was being saved.'); error.code = 'CHAT_PROPOSAL_SOURCE_CHANGED'; throw error; }
                const saved = await module.applyChatChanges(pending, card.dataset.for, {
                    deferReport: true,
                    journaled: true,
                    onHostWriteStart: () => { hostApplyStarted = true; },
                });
                const accepted = [];
                for (let submittedIndex = 0; submittedIndex < pending.length; submittedIndex++) {
                    const i = pendingIndices[submittedIndex];
                    const change = pending[submittedIndex];
                    if (!currentCard()) return;
                    const outcome = saved.find(entry => entry.proposalId === change.proposalId);
                    const applied = !!outcome && !outcome.outcome && (outcome.affectedCount === undefined || outcome.affectedCount > 0);
                    const uncertain = ['uncertain', 'partial'].includes(outcome?.outcome);
                    const confirmed = await transitionChangeProposalEvent(journalSession, change.proposalId, applied ? 'applied' : 'failed',
                        applied ? { operationOwner: change } : { operationOwner: change, sourceItemVersion: change.sourceItemVersion, reason: uncertain
                            ? `Outcome uncertain: ${outcome.knownAffected} earlier message(s) were saved; the last write may also have persisted. ${outcome.error || ''}`
                            : 'The live target no longer matches or the chat edit could not be saved.' });
                    if (!confirmed) {
                        itemStates[i] = 'pending';
                        itemEls[i]?.classList.remove('scp-lb-item-applied');
                        itemEls[i]?.querySelectorAll('button').forEach(b => { b.disabled = false; });
                        toastr.warning('[ChatEdit] A chat outcome could not be confirmed in the session journal.', EXT_DISPLAY);
                        continue;
                    }
                    itemStates[i] = applied ? 'applied' : 'failed';
                    itemEls[i]?.classList.toggle('scp-lb-item-applied', applied);
                    if (applied) accepted.push(change);
                    else {
                        itemEls[i]?.classList.remove('scp-lb-item-applied');
                        if (uncertain) toastr.warning(`[ChatEdit] Outcome uncertain: ${outcome.knownAffected} earlier message(s) saved; the last write may have persisted. Check the chat before retrying.`, EXT_DISPLAY);
                    }
                }
                if (accepted.length) {
                    logChatEditHistory(accepted, 'Applied', card.dataset.for, journalSession);
                    toastr.success(`[ChatEdit] ${accepted.length} change(s) applied.`, EXT_DISPLAY);
                }
                for (let submittedIndex = 0; submittedIndex < pending.length; submittedIndex++) preserveLateEditAsNewProposal(pendingIndices[submittedIndex], pending[submittedIndex]);
                syncBlockToMessage();
                checkAllResolved();
            } catch(e) {
                if (!sourceOwnerCurrent()) return;
                const sourceChangedDuringIntent = e?.code === 'CHAT_PROPOSAL_SOURCE_CHANGED';
                if (e?.code === 'JOURNAL_HOST_UNAVAILABLE' || sourceChangedDuringIntent) {
                    const reason = sourceChangedDuringIntent ? 'The source changed while Apply was pending; the submitted snapshot was not sent to the host.' : e.message;
                    if (sourceChangedDuringIntent) {
                        // The host was never called. Drop each durable intent back to pending instead
                        // of recording a failed host outcome; the exact edited item is re-bound below.
                        for (const change of prepared) await prepareChangeProposalEvent(journalSession, change.proposalId, {
                            applyPending: undefined, submittedChange: undefined, operationOwner: change,
                        });
                        for (const change of pending) releaseChangeProposalOperation(journalSession, change.proposalId, change);
                    } else {
                        for (const change of prepared) await transitionChangeProposalEvent(journalSession, change.proposalId, 'failed', { operationOwner: change, sourceItemVersion: change.sourceItemVersion, reason });
                    }
                    for (let submittedIndex = 0; submittedIndex < pending.length; submittedIndex++) preserveLateEditAsNewProposal(pendingIndices[submittedIndex], pending[submittedIndex]);
                    pendingIndices.forEach(i => { itemStates[i] = getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === editableChanges[i].proposalId)?.status || 'pending'; itemEls[i]?.querySelectorAll('button').forEach(b => { b.disabled = itemStates[i] !== 'pending'; }); });
                    if (!sourceChangedDuringIntent) syncBlockToMessage();
                }
                pendingIndices.forEach(i => {
                    itemStates[i] = getAcknowledgedChangeJournal(journalSession).find(entry => entry.id === editableChanges[i].proposalId)?.status || 'pending';
                    itemEls[i]?.classList.remove('scp-lb-item-applied');
                    itemEls[i]?.querySelectorAll('button').forEach(b => { b.disabled = itemStates[i] !== 'pending'; });
                });
                persistState();
                countBadge.textContent = `${getPending()} pending`;
                updateFooterBtns();
                syncBlockToMessage();

                toastr.error(`Failed: ${e.message}`, EXT_DISPLAY);
                applyAllBtn.disabled = false;
                applyAllBtn.textContent = 'Apply All';
            } finally {
                if (!hostApplyStarted) for (const change of prepared) await prepareChangeProposalEvent(journalSession, change.proposalId, { applyPending: undefined, operationOwner: change });
                for (const change of pending) releaseChangeProposalOperation(journalSession, change.proposalId, change);
                applyAllBtn.textContent = 'Apply All';
                refreshJournalItems();
            }
        });
    });

    rejectAllBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (editableChanges.some((change, index) => getProposalItemVersion(change) !== initialItemVersions[index]) && !syncBlockToMessage()) {
            toastr.warning('[ChatEdit] Edited source could not be preserved, so Reject All was not recorded.', EXT_DISPLAY); return;
        }
        const pending = editableChanges.map((change, i) => ({ change, i })).filter(({ change, i }) => !isProposalSourceIdentityBlocked(journalSession, change) && itemStates[i] === 'pending' && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)));
        const rejected = [];
        for (const { change, i } of pending) {
            if (!currentCard()) return;
            if (!await transitionChangeProposalEvent(journalSession, change.proposalId, 'rejected')) {
                toastr.warning('[ChatEdit] Rejection was not confirmed in the session journal.', EXT_DISPLAY);
                continue;
            }
            if (!currentCard()) return;
            itemStates[i] = 'rejected'; itemEls[i]?.classList.add('scp-lb-item-rejected');
            itemEls[i]?.querySelectorAll('button').forEach(b => { b.disabled = true; });
            rejected.push(change);
        }
        if (!currentCard()) return;
        if (rejected.length) logChatEditHistory(rejected, 'Rejected', card.dataset.for, journalSession);
        persistState(); countBadge.textContent = `${getPending()} pending`; updateFooterBtns(); syncBlockToMessage(); checkAllResolved();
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
            item.classList.toggle('scp-lb-item-rejected', ['failed', 'rejected'].includes(itemStates[i]));
            const locked = isProposalSourceIdentityBlocked(journalSession, change) || !!entry?.readOnly || itemStates[i] !== 'pending' || !!live?.applyPending || !!live?.persistence || isChangeProposalOperationLive(live);
            item.querySelectorAll('button').forEach(button => { button.disabled = locked || (button.className === 'scp-lb-proposal-item-apply' && !validateChatChange(change).valid); });
            let reasonEl = item.querySelector('.scp-journal-action-reason');
            const reason = change.sourceIdentityAmbiguous ? 'The edited proposal ID conflicts with imported history. The source is retained and actions are disabled.' : change.sourceIdentityBusy ? 'This exact source is part of an Apply already being saved. Wait for that attempt to finish.' : itemStates[i] === 'failed' ? entry?.reason : live?.persistence ? (live.reason || 'The outcome save is unconfirmed. Check the session journal.') : '';
            if (reason && !reasonEl) { reasonEl = document.createElement('div'); reasonEl.className = 'scp-journal-action-reason'; item.appendChild(reasonEl); }
            if (reasonEl) reasonEl.textContent = reason || '';
        });
        updateFooterBtns();
    }

    footer.appendChild(applyAllBtn); footer.appendChild(rejectAllBtn);
    card.appendChild(header); card.appendChild(list); card.appendChild(footer);
    const body = msgEl.querySelector('.scp-msg-body');
    if (body) body.insertBefore(card, body.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    refreshJournalItems();
    syncBlockToMessage();
    bringWindowToFront();
}
