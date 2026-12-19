import { anchorHelp, selectionFor } from '../ui/ui-proposal-review.js';
import { I } from '../constants.js';
import { createProposalTemplate, createProposalItemTemplate, populateProposalItemMeta } from '../ui/ui-proposal-template.js';
import { resolvePromptEditingInstructions } from './feature-prompt-defaults.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { applyNativePromptChange, parseNativePromptChanges, validatePromptSettingsPatch } from '../utils/util-prompt-patch.js';
import { sameCanonicalJson } from '../utils/util-canonical.js';
import { el } from '../ui/ui-expansion.js';
import { isReadmeDerived } from './feature-tools-engine.js';
import { activeEditablePromptNames, readNativePromptProfile, writeNativePromptText, writeNativePromptSettings, readNativePromptOrder, writeNativePromptOrder } from './feature-native-prompts.js';
import { captureChangeTargetGuard, genId, getActiveSession, getChangeJournal, getProposalSwipeIdentity,
    getSettings, getEffectiveSettings, isChangeProposalIdUnique, isChangeProposalOperationLive, isValidNativePromptUndoData,
    prepareChangeProposalEvent, recordChangeProposalEvent, releaseChangeProposalOperation, saveSessionsToMetadata,
    transitionChangeProposalEvent } from '../session.js';

// Capture the prompts selected for Copilot context. These exact strings stay bound to
// the generation even if the user changes the native preset while it is running.
export function captureNativePromptRequest(session, settings = getSettings(), read = readNativePromptProfile) {
    if (settings.nativePromptProposals === false || settings.includeSystemPrompt === false) return null;
    const messages = session?.messages || [];
    const request = messages.findLast(m => m.role === 'user' && !m._tcTemp)?.content;
    if (messages.slice(-Math.max(1, parseInt(settings.localHistoryLimit) || 50)).some(m => m.role === 'assistant' && isReadmeDerived(m))) return null;
    let profile;
    try { profile = read(); } catch { return null; }
    if (!profile?.profileId || !profile.presetName || !Array.isArray(profile.rows)) return null;
    const ids = [...(request || '').matchAll(/\[ST prompt: ([^\]\r\n]+)\]/gi)].map(m => m[1]);
    const editable = profile.rows.filter(row => row.editable && !row.marker && typeof row.content === 'string');
    const controls = settings.stPromptControls || {};
    const eligible = editable.filter(row => {
        const control = controls[JSON.stringify(['openai', profile.presetName, row.id])];
        const included = typeof control?.included === 'boolean' ? control.included : row.enabled;
        return included && (!ids.length || ids.includes(row.id));
    });
    const rows = eligible.map(({ id, name, content, settings: config }) => ({ id, name, content, ...(config ? { settings: structuredClone(config) } : {}) }));
    if (!rows.length) return null;
    const instructions = resolvePromptEditingInstructions(
        settings.promptProposalGuidance,
        activeEditablePromptNames(settings),
    );
    return { profileId: profile.profileId, presetName: profile.presetName, rows, instructions };
}

// Ignore fenced examples inside another Markdown fence. Preserve malformed or
// incomplete proposals as ordinary message text so they can be corrected.
export function readNativePromptBlocks(text) {
    const blocks = [];
    if (typeof text !== 'string') return blocks;
    let fence;
    const lines = /^([^\r\n]*)(?:\r\n|\n|\r|$)/gm;
    for (const match of text.matchAll(lines)) {
        const line = match[1];
        if (!fence) {
            const open = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
            if (open) fence = { mark: open[1], label: open[2].trim(), start: match.index, body: match.index + match[0].length };
        } else if (line.trim().length >= fence.mark.length && [...line.trim()].every(c => c === fence.mark[0]) && /^ {0,3}[^ ]/.test(line)) {
            if (['prompt-edits', 'prompt-changes', 'json'].includes(fence.label.toLowerCase())) {
                try {
                    const changes = parseNativePromptChanges(text.slice(fence.body, match.index));
                    blocks.push({ start: fence.start, end: match.index + line.length, changes });
                } catch { /* Leave invalid JSON visible. */ }
            }
            fence = null;
        }
    }
    return blocks;
}

export function stripNativePromptBlocks(text) {
    for (const block of readNativePromptBlocks(text).reverse()) text = text.slice(0, block.start) + text.slice(block.end);
    return text;
}

export function filterNativePromptHistory(text, msg, session) {
    const swipe = msg.swipes?.[msg.swipeIndex || 0];
    if (!swipe || swipe.content !== msg.content) return text;
    const journal = getChangeJournal(session);
    const blocks = readNativePromptBlocks(text);
    let offset = 0;
    const replacements = blocks.map(block => {
        const changes = block.changes.filter((change, index) => {
            const row = swipe.nativePromptCards?.find(row => row.index === offset + index && row.source === JSON.stringify(change));
            const entries = row ? journal.filter(entry => entry.id === row.id) : [];
            const entry = entries.length === 1 ? entries[0] : null;
            return !(['applied', 'rejected', 'undone'].includes(entry?.status) && !entry.persistence && !entry.readOnly &&
                !entry.applyPending && !entry.undoPending && !entry.replayPending &&
                entry.source === 'native-prompt' && entry.sourceMessageId === msg.id &&
                entry.sourceSwipeId === (swipe.journalId || 'original'));
        });
        offset += block.changes.length;
        return { ...block, retained: changes };
    });
    for (const block of replacements.reverse()) {
        if (block.retained.length === block.changes.length) continue;
        const replacement = block.retained.length
            ? '```prompt-changes\n' + JSON.stringify({ changes: block.retained }, null, 2).replace(/`/g, '\\u0060') + '\n```'
            : '';
        text = text.slice(0, block.start) + replacement + text.slice(block.end);
    }
    return text;
}

export function bindNativePromptReply(session, msg, snapshot, firstNewItem = 0) {
    if (!snapshot || !msg || msg.role !== 'assistant' || isReadmeDerived(msg) || getActiveSession(false) !== session || getEffectiveSettings(session).nativePromptProposals === false) return;
    const swipe = msg.swipes?.[msg.swipeIndex || 0];
    if (!swipe || swipe.content !== msg.content) return;
    const proposals = readNativePromptBlocks(msg.content).flatMap(block => block.changes);
    if (!proposals.length) return;
    const swipeId = getProposalSwipeIdentity(session, msg.id);
    const cards = swipe.nativePromptCards ||= [];
    for (const [index, change] of proposals.entries()) {
        if (index < firstNewItem || cards.some(card => card.index === index)) continue;
        const target = snapshot.rows.find(row => row.id === change.id);
        if (!target || snapshot.rows.filter(row => row.id === change.id).length !== 1) continue;
        let after, patch, anchorError;
        try {
            patch = change.settings ? validatePromptSettingsPatch(change.settings) : {};
            if (Object.keys(patch).length && !target.settings) continue;
        } catch { continue; }
        try { after = applyNativePromptChange(target.content, change); }
        catch (error) {
            if (!change.replacements.length && !change.operations?.some(op => op.target)) continue;
            // Keep the captured source available for repairing a missed anchor.
            after = target.content;
            anchorError = error.message;
        }
        const id = genId('native_prompt');
        const undo = { profileId: snapshot.profileId, presetName: snapshot.presetName, id: target.id, before: target.content, after };
        if (target.settings) {
            undo.beforeSettings = structuredClone(target.settings);
            undo.afterSettings = { ...structuredClone(target.settings), ...structuredClone(patch), content: patch.content ?? after };
            undo.after = undo.afterSettings.content;
        }
        const title = snapshot.presetName + ' / ' + (target.name || target.id);
        const preview = promptChangePreview(change);
        const entry = recordChangeProposalEvent(session, { id, source: 'native-prompt', sourceMessageId: msg.id,
            sourceSwipeIndex: msg.swipeIndex || 0, sourceSwipeId: swipeId, target: title, preview, diffData: undo });
        cards.push({ id: entry.id, index, source: JSON.stringify(change), undo, ...(anchorError ? { anchorError } : {}) });
    }
    if (cards.length) saveSessionsToMetadata();
}

function promptChangePreview(change) {
    const parts = [];
    for (const replacement of change.replacements || []) parts.push('Replace exact text:\n− ' + replacement.find + '\n+ ' + replacement.replace);
    for (const operation of change.operations || []) {
        const label = operation.type.replaceAll('_', ' ');
        parts.push(label + (operation.target ? ' around: ' + operation.target : '') + (operation.text !== undefined ? '\n' + operation.text : ''));
    }
    if (change.settings && Object.keys(change.settings).length) parts.push('Settings: ' + JSON.stringify(change.settings, null, 2));
    return parts.join('\n\n');
}

function nativeTarget(undo, read = readNativePromptProfile) {
    if (!isValidNativePromptUndoData(undo)) return null;
    const current = read();
    if (current.profileId !== undo.profileId || current.presetName !== undo.presetName) return null;
    const rows = current.rows.filter(r => r.id === undo.id && r.editable && !r.marker);
    return rows.length === 1 ? rows[0] : null;
}

export function inspectNativePrompt(undo) {
    try {
        if(undo?.kind==='order'){
            const profile=readNativePromptProfile();if(profile.presetName!==undo.presetName||profile.profileId!==undo.profileId)return 'unavailable';
            const order=JSON.stringify(readNativePromptOrder());return order===JSON.stringify(undo.afterOrder)?'after':order===JSON.stringify(undo.beforeOrder)?'before':'conflict';
        }
        const target = nativeTarget(undo);
        if (!target) return 'unavailable';
        return undo.beforeSettings ? sameCanonicalJson(target.settings, undo.beforeSettings) ? 'before' : sameCanonicalJson(target.settings, undo.afterSettings) ? 'after' : 'conflict' : target.content === undo.before ? 'before' : target.content === undo.after ? 'after' : 'conflict';
    } catch { return 'unavailable'; }
}

export async function undoNativePrompt(undo, isCurrent) {
    if (!isCurrent() || inspectNativePrompt(undo) !== 'after') return { status: 'conflict' };
    try {
        if (undo.kind==='order') await writeNativePromptOrder(undo,undo.beforeOrder,isCurrent);
        else if (undo.beforeSettings) await writeNativePromptSettings(undo, undo.afterSettings, undo.beforeSettings, isCurrent);
        else await writeNativePromptText(undo, undo.after, undo.before, isCurrent);
        return { status: 'undone' };
    } catch (error) { return { status: 'unconfirmed', reason: error.message }; }
}

const nativeBatchSessions = new WeakSet();
export function renderNativePromptCards(msg, wrap, session = getActiveSession(false)) {
    renderNativePromptReview(msg, wrap, session);
}

export function renderNativePromptReview(msg, wrap, session = getActiveSession(false), reviewBody = null) {
    const body = reviewBody || wrap.querySelector('.scp-msg-body');
    if (!body) return;
    body.querySelectorAll('.scp-native-prompt-review-frame').forEach(el => el.remove());
    if (msg.role !== 'assistant' || msg._streamPending || isReadmeDerived(msg) || !session?.messages.includes(msg)) return;
    const swipeIndex = msg.swipeIndex || 0, swipe = msg.swipes?.[swipeIndex];
    const items = readNativePromptBlocks(msg.content).flatMap(block => block.changes);
    if (!items.length) return;
    const { card: frame, header, dismissButton, list, footer: batchFooter } = createProposalTemplate({
        title: 'Proposed Prompt Changes', count: `${items.length} changes`, iconHtml: I.edit,
    });
    frame.className += ' scp-native-prompt-review-frame scp-native-prompt-card';
    frame.dataset.for = msg.id;
    dismissButton.title = 'Dismiss all';
    dismissButton.disabled = true;
    frame.append(header, list, batchFooter);
    const actions = body.querySelector('.scp-msg-actions');
    if (actions) body.insertBefore(frame, actions);
    else body.append(frame);
    const current = captureChangeTargetGuard();
    const pendingIds = [], pendingCards = [];
    for (const [index, change] of items.entries()) {
        const signature = JSON.stringify(change), row = swipe?.nativePromptCards?.find(c => c.index === index && c.source === signature);
        const entry = row && getChangeJournal(session).find(e => e.id === row.id);
        const sourceCurrent = () => current() && getActiveSession(false) === session && session.messages.includes(msg) &&
            msg.swipes?.[msg.swipeIndex || 0] === swipe && swipe?.content === msg.content &&
            JSON.stringify(readNativePromptBlocks(msg.content).flatMap(block => block.changes)[index]) === signature &&
            !msg._streamPending && !isReadmeDerived(msg) && row && swipe.nativePromptCards?.includes(row) && getChangeJournal(session).includes(entry) && entry?.source === 'native-prompt' && entry.sourceMessageId === msg.id &&
            entry.sourceSwipeId === swipe.journalId && isChangeProposalIdUnique(session, entry.id) && !entry.readOnly;
        const { item: card, header: itemHeader, meta: itemMeta, actions } = createProposalItemTemplate('scp-lb-proposal-edit scp-native-prompt-card');
        card.dataset.for = msg.id;
        card.dataset.proposalId = entry?.id || '';
        const badge = document.createElement('div'); badge.className = 'scp-sp-hint';
        const preview = document.createElement('div'); preview.className = 'scp-lb-proposal-preview';
        const previewText = promptChangePreview(change);
        const isLong = previewText.length > 120;
        preview.textContent = isLong ? previewText.slice(0, 120) + '…' : previewText;
        if (isLong) {
            let expanded = false;
            preview.title = 'Click to expand'; preview.style.cursor = 'pointer';
            preview.addEventListener('click', event => {
                event.stopPropagation();
                if (window.getSelection()?.toString()) return;
                expanded = !expanded;
                preview.textContent = expanded ? previewText : previewText.slice(0, 120) + '…';
                preview.style.whiteSpace = expanded ? 'pre-wrap' : '';
            });
        }
        if (entry?.status === 'applied') card.className += ' scp-lb-item-applied';
        if (entry?.status === 'rejected') card.className += ' scp-lb-item-rejected';
        const actionMeta = change.content !== undefined && !change.replacements?.length
            ? { label: 'Overwrite', icon: 'reset' }
            : change.replacements?.length
                ? { label: `Replace${change.replacements.length > 1 ? ` (${change.replacements.length})` : ''}`, icon: 'edit' }
                : { label: 'Edit', icon: 'edit' };
        populateProposalItemMeta(itemMeta, {
            title: entry?.target || change.id,
            action: actionMeta.label,
            actionIcon: actionMeta.icon,
            subtitleExtra: [badge],
        });
        itemHeader.append(itemMeta, actions); card.append(itemHeader, preview); list.append(card);
        const bound = sourceCurrent() && (row.anchorError || isValidNativePromptUndoData(row.undo));
        if (!bound) { badge.textContent = 'Read-only proposal. Request a new proposal for this prompt in the active preset.'; continue; }
        badge.textContent = row.anchorError && entry.status === 'pending' ? row.anchorError : 'SillyTavern prompt · ' + (entry.persistence || entry.status);
        const diff = document.createElement('button'); diff.type = 'button'; diff.className = 'scp-lb-proposal-diff-btn'; diff.title = 'View diff'; diff.setAttribute('aria-label', 'View diff'); diff.innerHTML = I.diff;
        diff.addEventListener('click', () => openTextDiffModal(entry.target, row.undo.beforeSettings ? JSON.stringify(row.undo.beforeSettings, null, 2) : row.undo.before, row.undo.afterSettings ? JSON.stringify(row.undo.afterSettings, null, 2) : row.undo.after));
        if (entry.status !== 'pending' || entry.applyPending || entry.persistence || isChangeProposalOperationLive(entry)) {
            actions.append(diff);
            continue;
        }
        pendingIds.push(entry.id); pendingCards.push(card);
        const apply = document.createElement('button'), reject = document.createElement('button');
        apply.type = reject.type = 'button'; apply.className = 'menu_button scp-lb-proposal-item-manual scp-lb-proposal-item-apply'; reject.className = 'scp-lb-proposal-item-reject';
        apply.textContent = 'Apply'; apply.title = 'Apply and keep a local snapshot for Undo.'; reject.textContent = '✕'; reject.title = 'Reject this change'; reject.setAttribute('aria-label', 'Reject this change');

        const canUse = () => sourceCurrent() && card.isConnected && entry.status === 'pending' && !entry.persistence;
        const refresh = () => {
            if (!current() || !wrap.isConnected) return;
            renderNativePromptReview(msg, wrap, session, reviewBody);
        };
        const notifyDecision = async status => {
            const chat = await import('../ui/ui-chat.js');
            if (!sourceCurrent()) return;
            const label = status === 'applied' ? '✓ **ACCEPTED**' : '✕ **REJECTED**';
            chat.addHistoryToSwipe?.(msg.id, [`${label}: ✎ EDIT SillyTavern prompt "${entry.target}"`]);
        };
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'scp-lb-proposal-edit-toggle'; edit.textContent = '✎'; edit.title = 'Edit before applying'; edit.setAttribute('aria-label', 'Edit before applying');
        edit.addEventListener('click', () => {
            if (!canUse() || isChangeProposalOperationLive(entry)) return;
            const existing = card.querySelector('.scp-native-prompt-editor');
            if (existing) { existing.remove(); apply.disabled = !!row.anchorError; return; }
            apply.disabled = true;
            const panel = document.createElement('div'); panel.className = 'scp-lb-proposal-edit-panel scp-native-prompt-editor';
            const field = document.createElement('textarea'); field.className = 'scp-lb-pe-textarea'; field.rows = 8;
            field.value = row.undo.after; field.setAttribute('aria-label', 'Edit proposed prompt text');
            const save = document.createElement('button'), cancel = document.createElement('button');
            save.type = cancel.type = 'button'; save.className = cancel.className = 'scp-action-btn';
            save.textContent = 'Save proposal'; cancel.textContent = 'Cancel';
            cancel.addEventListener('click', () => { panel.remove(); apply.disabled = !!row.anchorError; });
            const draft = structuredClone(change);
            const status = el('div', '', 'scp-sp-hint');
            status.setAttribute('role', 'status');
            let generated = row.undo.after;
            function updatePreview() {
                try {
                    generated = applyNativePromptChange(row.undo.before, draft);
                    field.value = generated;
                    field.disabled = save.disabled = false;
                    status.textContent = '';
                } catch (error) {
                    status.textContent = error.message;
                    field.value = '';
                    field.disabled = save.disabled = true;
                }
            }
            const anchors = [];
            // Editing the final text converts the patch to full content. Rebuilding
            // from anchors at that point would silently discard the user's draft.
            field.addEventListener('input', () => {
                if (!anchors.length) return;
                const manual = field.value !== generated;
                for (let i = 1; i < anchors.length; i += 2) anchors[i].disabled = manual;
                for (const button of panel.querySelectorAll('.scp-review-link')) button.disabled = manual;
                for (const choices of panel.querySelectorAll('.scp-anchor-results')) choices.replaceChildren();
                status.textContent = manual
                    ? 'Saving will replace the full prompt. Undo your text edits to adjust anchors again.'
                    : '';
            });
            for (const [i, op] of (draft.operations || draft.replacements).entries()) {
                const key = op.target !== undefined ? 'target' : 'find';
                if (op[key] === undefined) continue;
                const anchor = document.createElement('textarea');
                anchor.className = 'scp-lb-pe-textarea scp-native-prompt-anchor';
                anchor.value = op[key]; anchor.rows = 2;
                const label = 'Anchor ' + (i + 1) + ' · ' + (op.type || 'replace').replaceAll('_', ' ');
                anchor.setAttribute('aria-label', label);
                anchor.addEventListener('input', () => { op[key] = anchor.value; updatePreview(); });
                anchors.push(el('label', label), anchor);
            }
            if (row.anchorError) updatePreview();
            save.addEventListener('click', async () => {
                if (!canUse() || save.disabled || isChangeProposalOperationLive(entry)) return;
                const revised = field.value === generated ? draft : row.undo.beforeSettings
                    ? { id: change.id, replacements: [], settings: { ...change.settings, content: field.value } }
                    : { id: change.id, replacements: [], operations: [{ type: 'full_content', text: field.value }] };
                try {
                    const content = applyNativePromptChange(row.undo.before, revised);
                    if (content === row.undo.before && sameCanonicalJson(row.undo.beforeSettings, row.undo.afterSettings)) throw new Error('The proposal does not change the prompt.');
                } catch (error) { status.textContent = error.message; return; }
                let offset = 0;
                const block = readNativePromptBlocks(msg.content).find(block => {
                    if (index < offset + block.changes.length) return true;
                    offset += block.changes.length; return false;
                });
                if (!block) return;
                save.disabled = true;
                const previous = msg.content;
                if (!await transitionChangeProposalEvent(session, entry.id, 'rejected') || !sourceCurrent() || previous !== msg.content) { save.disabled = false; return; }
                block.changes[index - offset] = revised;
                const text = '```prompt-changes\n' + JSON.stringify({ changes: block.changes }, null, 2).replace(/`/g, '\\u0060') + '\n```';
                msg.content = swipe.content = msg.content.slice(0, block.start) + text + msg.content.slice(block.end);
                swipe.nativePromptCards = swipe.nativePromptCards.filter(item => item !== row);
                bindNativePromptReply(session, msg, { profileId: row.undo.profileId, presetName: row.undo.presetName,
                    rows: [{ id: row.undo.id, name: row.undo.beforeSettings?.name || change.id, content: row.undo.before, settings: row.undo.beforeSettings }] });
                refresh();
            });
            panel.append(el('label', 'Proposed text'), field);
            for (let i = 1; i < anchors.length; i += 2) {
                panel.append(anchors[i-1], anchors[i]);
                anchorHelp(panel, anchors[i], () => row.undo.before);
            }
            panel.append(status, save, cancel);
            card.append(panel);
            (row.anchorError ? anchors[1] : field)?.focus();
        });
        apply.disabled = !!row.anchorError;
        diff.disabled = !!row.anchorError;
        actions.append(edit, diff, apply, reject);
        const rejectAction = async () => {
            if (!canUse() || isChangeProposalOperationLive(entry)) return;
            apply.disabled = reject.disabled = true;
            if (await transitionChangeProposalEvent(session, entry.id, 'rejected')) { await notifyDecision('rejected'); refresh(); }
            else { badge.textContent = 'The session file did not confirm this rejection.'; reject.disabled = false; }
        };
        reject.addEventListener('click', rejectAction);
        const applyAction = async () => {
            if (!canUse() || isChangeProposalOperationLive(entry)) return;
            if (apply.disabled || row.anchorError) return;
            const allowed = () => sourceCurrent() && getEffectiveSettings(session).nativePromptProposals !== false;
            if (!allowed() || inspectNativePrompt(row.undo) !== 'before') { badge.textContent = 'The preset, prompt text, or proposal setting changed. Request a fresh edit.'; return; }
            apply.disabled = reject.disabled = true;
            const owner = {};
            try {
                if (!await prepareChangeProposalEvent(session, entry.id, { undoData: row.undo, reversible: true, applyPending: true, operationOwner: owner })) {
                    badge.textContent = 'The session file did not confirm the apply request.'; return;
                }
                if (!allowed()) { badge.textContent = 'The active source changed.'; return; }
                if (row.undo.beforeSettings) await writeNativePromptSettings(row.undo, row.undo.beforeSettings, row.undo.afterSettings, allowed);
                else await writeNativePromptText(row.undo, row.undo.before, row.undo.after, allowed);
                if (await transitionChangeProposalEvent(session, entry.id, 'applied', { operationOwner: owner })) { await notifyDecision('applied'); refresh(); }
                else badge.textContent = 'Preset saved. Open the Journal to check the session record.';
            } catch (error) {
                badge.textContent = error.message || 'The preset save could not be confirmed. Open the Journal to check it.';
            } finally {
                releaseChangeProposalOperation(session, entry.id, owner);
                if (sourceCurrent() && !entry.applyPending && !entry.persistence && entry.status === 'pending') apply.disabled = reject.disabled = false;
            }
        };
        apply.addEventListener('click', applyAction);
        card._applyProposal = applyAction;
        card._rejectProposal = rejectAction;
    }
    if (pendingIds.length) {
        const footer = batchFooter;
        footer.className += ' scp-native-prompt-card scp-native-prompt-batch';
        for (const [label, method, outcome, className] of [['Apply All', '_applyProposal', 'applied', 'scp-lb-proposal-apply'], ['Reject All', '_rejectProposal', 'rejected', 'scp-lb-proposal-reject']]) {
            const button = document.createElement('button'); button.type = 'button'; button.textContent = label; button.className = className;
            button.disabled = nativeBatchSessions.has(session);
            const selection = outcome === 'applied' ? selectionFor(pendingCards, () => true, button) : null;
            const runBatch = async () => {
                if (nativeBatchSessions.has(session)) return;
                if (body.querySelector('.scp-native-prompt-editor')) {
                    toastr.warning('Save or cancel the open prompt edit first.');
                    return;
                }
                nativeBatchSessions.add(session);
                footer.querySelectorAll('button').forEach(button => { button.disabled = true; });
                try {
                    for (const id of pendingIds.filter((_, i) => !selection || selection.includes(i))) {
                        if (!current()) break;
                        const target = [...body.querySelectorAll('.scp-native-prompt-card')].find(card => card.dataset.proposalId === id);
                        if (!target?.[method]) continue;
                        await target[method]();
                        if (getChangeJournal(session).find(entry => entry.id === id)?.status !== outcome) break;
                    }
                } finally {
                    nativeBatchSessions.delete(session);
                    if (current() && wrap.isConnected) {
                        renderNativePromptReview(msg, wrap, session, reviewBody);
                    }
                }
            };
            button.addEventListener('click', runBatch);
            if (outcome === 'rejected') {
                dismissButton.disabled = nativeBatchSessions.has(session);
                dismissButton.addEventListener('click', runBatch);
            }
            footer.append(button);
        }
    }
}
