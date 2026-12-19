import { anchorHelp, selectionFor } from '../ui/ui-proposal-review.js';
import { populateProposalItemMeta } from '../ui/ui-proposal-template.js';
import { EXT_DISPLAY, I } from '../constants.js';
import { getSettings, saveSettings, getCurrentSession, addMessage, saveSessionsToMetadata, genId, releaseChangeProposalOperation, isChangeProposalOperationLive, getProposalSwipeIdentity, getAcknowledgedChangeJournal, getChangeJournal, recordChangeProposalEvent, prepareChangeProposalEvent, transitionChangeProposalEvent, captureChangeTargetGuard, isValidCharacterUndoData, isChangeProposalIdUnique } from '../session.js';
import { escHtml } from '../utils/util-dom.js';
import { bringWindowToFront } from '../ui/ui-window.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import { getCharFieldValue, saveCharacterField, parseCharChangesFromText, replaceCharacterChangesAtSourceSlots, removeCharacterChangesAtSourceSlots, stripCharCreationBlock, stripCharCreationBlockByRange, createCharacterAPI, groupChangesByCharacter, captureCharacterUndoPlan, resolveCharacterByAvatar } from './feature-character-engine.js';
import { openTextDiffModal } from '../utils/util-diff.js';

import { addHistoryToSwipe, _renderMsgBodyContent } from '../ui/ui-chat.js';
import { appendLBHistoryEl, acceptSiblingProposalSourceVersions, getProposalBlockVersion, getProposalItemVersion, bindProposalItemVersion, isProposalSourceIdentityBlocked } from './feature-lorebook-ui.js';

export function buildAltGreetingsPicker(container, isOverride = false) {
    if (!container) return;
    container.innerHTML = '';

    const s = getSettings();
    if (!s.charEditFields) s.charEditFields = {};
    if (Array.isArray(s.altGreetingIndices)) s.altGreetingIndices = {};
    if (!s.altGreetingIndices) s.altGreetingIndices = {};

    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const charId = char?.avatar || 'unknown';
    const greetings = char?.data?.alternate_greetings || [];

    let isEnabled = false;
    if (isOverride) {
        const sess = getCurrentSession();
        if (sess && sess.overrides && sess.overrides.charField_alternate_greetings !== undefined) {
            isEnabled = sess.overrides.charField_alternate_greetings;
        } else {
            isEnabled = !!s.charEditFields.alternate_greetings;
        }
    } else {
        isEnabled = !!s.charEditFields.alternate_greetings;
    }

    if (!isEnabled) { container.style.display = 'none'; return; }

    if (!greetings.length) {
        container.innerHTML = '<div style="font-size:11px;color:var(--scp-text-muted);font-style:italic;padding:4px">No alternate greetings found for current character.</div>';
        container.style.display = '';
        return;
    }

    let targetArray = [];
    if (isOverride) {
        const sess = getCurrentSession();
        if (sess?.overrides?.altGreetingIndices && sess.overrides.altGreetingIndices[charId]) {
            targetArray = sess.overrides.altGreetingIndices[charId];
        } else {
            targetArray = s.altGreetingIndices[charId] || [];
        }
    } else {
        targetArray = s.altGreetingIndices[charId] || [];
    }

    const label = document.createElement('div');
    label.style.cssText = 'font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--scp-text-muted,#72728a);margin-bottom:5px';
    label.textContent = 'Which greetings to include:';
    container.appendChild(label);

    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:3px;max-height:120px;overflow-y:auto;padding:4px;background:rgba(0,0,0,.15);border-radius:6px;border:1px solid rgba(255,255,255,.06)';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.style.cssText = 'font-size:10px;cursor:pointer;background:none;border:1px solid rgba(255,255,255,.1);border-radius:4px;color:var(--scp-text-muted,#888);padding:2px 8px;align-self:flex-start;margin-bottom:3px;font-family:inherit';
    allBtn.textContent = targetArray.length === greetings.length ? 'Deselect All' : 'Select All';

    allBtn.addEventListener('click', () => {
        const isAll = targetArray.length === greetings.length;
        const newArray = isAll ? [] : greetings.map((_, i) => i);
        if (isOverride) {
            const sess = getCurrentSession();
            if (!sess.overrides) sess.overrides = {};
            if (!sess.overrides.altGreetingIndices) sess.overrides.altGreetingIndices = {};
            sess.overrides.altGreetingIndices[charId] = newArray;
        } else {
            getSettings().altGreetingIndices[charId] = newArray;
        }
        saveSettings(); buildAltGreetingsPicker(container, isOverride);
    });
    wrap.appendChild(allBtn);

    greetings.forEach((greeting, idx) => {
        const isSelected = targetArray.includes(idx);
        const row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:flex-start;gap:6px;cursor:pointer;padding:3px 4px;border-radius:4px;transition:background .12s';

        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = isSelected; cb.style.cssText = 'flex-shrink:0;margin-top:2px;accent-color:var(--scp-accent,#7c6dfa)';
        cb.addEventListener('change', () => {
            let currentArr = [...targetArray];
            if (cb.checked) { if (!currentArr.includes(idx)) currentArr.push(idx); }
            else currentArr = currentArr.filter(i => i !== idx);
            currentArr.sort((a, b) => a - b);

            if (isOverride) {
                const sess = getCurrentSession();
                if (!sess.overrides) sess.overrides = {};
                if (!sess.overrides.altGreetingIndices) sess.overrides.altGreetingIndices = {};
                sess.overrides.altGreetingIndices[charId] = currentArr;
            } else {
                getSettings().altGreetingIndices[charId] = currentArr;
            }

            saveSettings();
            allBtn.textContent = currentArr.length === greetings.length ? 'Deselect All' : 'Select All';
            targetArray = currentArr;
        });

        const text = document.createElement('span');
        text.style.cssText = 'font-size:11px;color:var(--scp-text,#e2e2e6);line-height:1.4;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical';
        text.textContent = `#${idx + 1}: ${(greeting || '').slice(0, 80)}${greeting?.length > 80 ? '…' : ''}`;

        row.appendChild(cb); row.appendChild(text); wrap.appendChild(row);
    });
    container.appendChild(wrap); container.style.display = '';
}

export function refreshAltGreetingsPickers() {
    buildAltGreetingsPicker(document.getElementById('scp-ce-alt-greetings-picker'), false);
    buildAltGreetingsPicker(document.getElementById('scp-sp-ce-alt-greetings-picker'), false);
    buildAltGreetingsPicker(document.getElementById('scp-sp-ov-ce-alt-greetings-picker'), true);
}

export async function applyCharChanges(changes, char, afterMsgId = null, writeOptions = {}) {
    if (!char) { toastr.error('[CharEdit] No active character.', EXT_DISPLAY); return []; }
    const successLog = [];
    // Apply name changes last so earlier attribute edits keep using the original card name.
    const orderedChanges = changes.length > 1 && changes.some(c => c?.field === 'name')
        ? [...changes.filter(c => c?.field !== 'name'), ...changes.filter(c => c?.field === 'name')]
        : changes;

    for (const change of orderedChanges) {
        const { field, action } = change;
        if (!field) continue;
        try {
            if (field === 'alternate_greetings') {
                const greetings = [...(char.data?.alternate_greetings || [])];
                if (action === 'append') {
                    greetings.push(change.value || '');
                    await saveCharacterField(char, 'alternate_greetings', greetings, writeOptions);
                    successLog.push(change);
                } else {
                    const idx = (change.index || 1) - 1;
                    if (idx < 0 || idx >= greetings.length) { toastr.warning(`[CharEdit] Greeting index ${change.index} out of range.`, EXT_DISPLAY); continue; }

                    if (action === 'overwrite') {
                        greetings[idx] = change.value || '';
                    } else if (action === 'prepend') {
                        greetings[idx] = (change.value || '') + (greetings[idx] ? '\n\n' + greetings[idx] : '');
                    } else if (action === 'append_text') {
                        greetings[idx] = (greetings[idx] ? greetings[idx] + '\n\n' : '') + (change.value || '');
                    } else if (action === 'replace') {
                        let current = greetings[idx];
                        let allMatched = true;
                        for (const patch of (change.patches || [])) {
                            const { result, matched, reason } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace || '');
                            if (!matched) { toastr.warning(`[CharEdit] SEARCH ${reason === 'ambiguous' ? 'is ambiguous (matches several places)' : 'not found'} in greeting #${change.index}.`, EXT_DISPLAY); allMatched = false; break; }
                            current = result;
                        }
                        if (!allMatched) continue;
                        greetings[idx] = current;
                    }

                    await saveCharacterField(char, 'alternate_greetings', greetings, writeOptions);
                    successLog.push(change);
                }
            } else if (action === 'overwrite') {
                await saveCharacterField(char, field, change.value || '', writeOptions);
                successLog.push(change);
            } else if (action === 'prepend') {
                const current = String(getCharFieldValue(char, field));
                await saveCharacterField(char, field, change.value + (current ? '\n\n' + current : ''), writeOptions);
                successLog.push(change);
            } else if (action === 'append_text') {
                const current = String(getCharFieldValue(char, field));
                await saveCharacterField(char, field, (current ? current + '\n\n' : '') + change.value, writeOptions);
                successLog.push(change);
            } else if (action === 'replace') {
                let current = String(getCharFieldValue(char, field));
                let allMatched = true;
                for (const patch of (change.patches || [])) {
                    const { result, matched, reason } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace || '');
                    if (!matched) { toastr.warning(`[CharEdit] SEARCH ${reason === 'ambiguous' ? 'is ambiguous (matches several places)' : 'not found'} in field "${field}": "${(patch.search || '').slice(0, 60)}…"`, EXT_DISPLAY, { timeOut: 8000 }); allMatched = false; break; }
                    current = result;
                }
                if (!allMatched) continue;
                await saveCharacterField(char, field, current, writeOptions);
                successLog.push(change);
            }
        } catch (e) {
            if (['JOURNAL_HOST_UNAVAILABLE', 'CHARACTER_SAVE_REJECTED'].includes(e?.code)) throw e;
            console.error(`[ST-Copilot-Debug] Failed on char field "${field}":`, e);
            toastr.error(`[CharEdit] Failed on "${field}": ${e.message}`, EXT_DISPLAY, { timeOut: 10000 });
        }
    }

    return successLog;
}

export async function applyCharacterProposalWithIntent(session, change, char, msgId, sourceCurrent = () => true) {
    const original = change;
    change = structuredClone(change);
    const current = captureChangeTargetGuard();
    const before = JSON.stringify(getCharFieldValue(char, change.field));
    let target = resolveCharacterByAvatar(SillyTavern.getContext(), char?.avatar);
    if (!target || JSON.stringify(getCharFieldValue(target, change.field)) !== before) throw new Error('The character target changed before confirmation.');
    if (change.field === 'authors_note') {
        const reason = "Author's Note apply is unavailable: exact chat targeting and durable metadata save acknowledgement cannot be established. No metadata was changed.";
        await transitionChangeProposalEvent(session, change.proposalId, 'failed', { reason, reversible: false });
        throw new Error(reason);
    }
    const plan = captureCharacterUndoPlan(char, change);
    try {
        if (!sourceCurrent() || !await prepareChangeProposalEvent(session, change.proposalId, {
            applyPending: true, operationOwner: change, target: `${char.avatar || char.name} / ${change.field}`,
            preview: JSON.stringify(change).slice(0, 1200), submittedChange: change, reversible: plan.reversible, reason: plan.reason, undoData: plan.undoData,
        })) throw new Error('The character intent could not be confirmed.');
        target = resolveCharacterByAvatar(SillyTavern.getContext(), char?.avatar);
        if (!current() || !sourceCurrent() || !target || JSON.stringify(getCharFieldValue(target, change.field)) !== before) {
            await prepareChangeProposalEvent(session, change.proposalId, { applyPending: undefined, operationOwner: change });
            throw new Error('The character target changed during confirmation.');
        }
        const saved = await applyCharChanges([change], target, msgId, { journaled: true, expectedValue: JSON.parse(before), isCurrent: () => current() && sourceCurrent() });
        if (!current() || !sourceCurrent()) throw new Error('The source swipe changed during the host write. Inspect the journal before retrying.');
        const confirmed = await transitionChangeProposalEvent(session, change.proposalId, saved.includes(change) ? 'applied' : 'failed', saved.includes(change) ? { operationOwner: change } : { operationOwner: change, reason: 'The character write could not be confirmed. Outcome uncertain; inspect the target before retrying.' });
        if (!confirmed || !current() || !sourceCurrent()) throw new Error('The character outcome could not be confirmed for the original session. Inspect the journal before retrying.');
        return saved.includes(change) ? [original] : [];
    } catch (error) {
        if (['JOURNAL_HOST_UNAVAILABLE','CHARACTER_SAVE_REJECTED'].includes(error?.code)) await transitionChangeProposalEvent(session, change.proposalId, 'failed', { operationOwner: change, reason: error.message, reversible: false });
        throw error;
    } finally {
        releaseChangeProposalOperation(session, change.proposalId, change);
    }
}

export async function undoCharacterProposal(undoData) {
    if (!isValidCharacterUndoData(undoData)) return { status: 'non-revertible' };
    if (undoData.field === 'alternate_greetings' && document.querySelector('dialog[open] .alternate_greetings_list')) return { status: 'conflict', reason: 'Close the SillyTavern alternate greetings form before Undo; its inputs still refer to array indexes.' };
    const ctx = SillyTavern.getContext();
    const char = resolveCharacterByAvatar(ctx, undoData.avatar);
    if (!char) return { status: 'conflict', reason: 'The character avatar is missing or ambiguous.' };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!same(getCharFieldValue(char, undoData.field), undoData.after)) return { status: 'conflict' };
    try { await saveCharacterField(char, undoData.field, structuredClone(undoData.before), { journaled: true, expectedValue: structuredClone(undoData.after) }); }
    catch (error) { return { status: 'failed', reason: error?.message || 'Character save failed.' }; }
    return same(getCharFieldValue(char, undoData.field), undoData.before)
        ? { status: 'undone' }
        : { status: 'unconfirmed', reason: 'The saved character value did not match the captured prior field.' };
}

export function inspectCharacterProposal(undoData) {
    if (!isValidCharacterUndoData(undoData)) return 'conflict';
    const char = resolveCharacterByAvatar(SillyTavern.getContext(), undoData.avatar);
    if (!char) return 'conflict';
    const current = JSON.stringify(getCharFieldValue(char, undoData.field));
    if (current === JSON.stringify(undoData.after)) return 'after';
    if (current === JSON.stringify(undoData.before)) return 'before';
    return 'conflict';
}

export function logCharEditHistory(changes, statusStr, afterMsgId = null, charName = null, originSession = getCurrentSession()) {
    if (!changes?.length) return;
    try {
        const getFieldLabel = (f) => {
            const LBLS = { name:'Name', tags:'Tags', description:'Description', personality:'Personality', scenario:'Scenario', first_mes:'First Message', mes_example:'Example Dialogue', authors_note:"Author's Note", user_persona:"User Persona", alternate_greetings:'Alternate Greetings', creator_notes:"Creator's Notes", system_prompt:'Main Prompt Override', post_history_instructions:'Post-History Instructions' };
            if (LBLS[f]) return LBLS[f];
            if (f && f.startsWith('evolutia_char:')) return `Aspect (Char): ${f.split('evolutia_char:')[1]}`;
            if (f && f.startsWith('evolutia_user:')) return `Aspect (User): ${f.split('evolutia_user:')[1]}`;
            return f || '?';
        };
        const session = originSession;
        if (getCurrentSession() !== session) return;
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');

        const newLines = changes.map(c => {
            const patches = c.patches ? ` (${c.patches.length} patch${c.patches.length !== 1 ? 'es' : ''})` : '';
            return `${icon} **${actionText}**: \`${escHtml(getFieldLabel(c.field))}\` — ${escHtml(c.action || '?')}${c.index ? ` #${c.index}` : ''}${patches}`;
        });

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines, charName)) return;

        const histText = `**System Notification** — Character card edits${charName ? ` for **${escHtml(charName)}**` : ''}:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isCharEditHistory: true, isLBHistory: true, appliedLines: [...newLines], _charName: charName || null });
        appendLBHistoryEl(msg);
    } catch (_) {}
}

export function logCharCreationHistory(creationData, statusStr, afterMsgId = null, originSession = getCurrentSession()) {
    try {
        const session = originSession;
        if (getCurrentSession() !== session) return;
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');
        const newLines = [`${icon} **${actionText}**: Character Creation Proposal for "${escHtml(creationData.name_suggestion || 'New Character')}"`];

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — Character card edits:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isCharEditHistory: true, isLBHistory: true, appliedLines: [...newLines] });
        appendLBHistoryEl(msg);
    } catch (_) {}
}

export function reconstructCharChangesBlock(pendingChanges) {
    if (!pendingChanges.length) return '';
    const encodeId = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;');
    const charAttr = c => (c.proposalId ? ` proposal_id="${encodeId(c.proposalId)}"` : '') + ((c.sourceAvatarId || c.char) ? ` char="${String(c.sourceAvatarId || c.char).replace(/"/g, "'")}"` : '');
    let xml = '```character-changes\n';
    for (const c of pendingChanges) {
        const idx = c.index ? ` index="${c.index}"` : '';
        if (c.action === 'replace') {
            xml += `<replace${charAttr(c)} field="${c.field}"${idx}>\n`;
            for (const p of c.patches) {
                xml += `<<<<<<< SEARCH\n${p.search}\n=======\n${p.replace}\n>>>>>>> REPLACE\n`;
            }
            xml += `</replace>\n`;
        } else if (c.action === 'overwrite') {
            xml += `<overwrite${charAttr(c)} field="${c.field}"${idx}>${c.value}</overwrite>\n`;
        } else if (c.action === 'append') {
            xml += `<append${charAttr(c)} field="${c.field}">${c.value}</append>\n`;
        } else if (c.action === 'prepend') {
            xml += `<prepend${charAttr(c)} field="${c.field}"${idx}>${c.value}</prepend>\n`;
        } else if (c.action === 'append_text') {
            xml += `<append_text${charAttr(c)} field="${c.field}"${idx}>${c.value}</append_text>\n`;
        }
    }
    xml += '```';
    return xml;
}

export async function createCharacterProposalWithIntent(session, proposalId, data, owner, sourceCurrent = () => true) {
    data = structuredClone(data);
    const current = captureChangeTargetGuard();
    try {
        if (!sourceCurrent() || !await prepareChangeProposalEvent(session, proposalId, { applyPending: true, operationOwner: owner, preview: JSON.stringify(data).slice(0, 1200), submittedChange: data }) || !current() || !sourceCurrent()) throw new Error('Character creation intent could not be confirmed.');
        await createCharacterAPI(data, { journaled: true });
        if (!current() || !sourceCurrent()) throw new Error('The active session changed during creation. Inspect the character list; this outcome is uncertain.');
        if (!await transitionChangeProposalEvent(session, proposalId, 'applied', { operationOwner: owner }) || !current() || !sourceCurrent()) throw new Error('Character creation outcome is uncertain. Inspect the character list.');
    } catch (error) {
        if (error.message !== 'Character creation intent could not be confirmed.') await transitionChangeProposalEvent(session, proposalId, 'failed', { operationOwner: owner, reason: error?.code === 'JOURNAL_HOST_UNAVAILABLE' ? error.message : `Outcome uncertain: ${error.message}` });
        throw error;
    } finally {
        releaseChangeProposalOperation(session, proposalId, owner);
    }
}


export function readCharacterJournalValue(data) {
    const char = resolveCharacterByAvatar(SillyTavern.getContext(), data?.avatar);
    if (!char) throw new Error('The character is unavailable or ambiguous.');
    return getCharFieldValue(char, data.field);
}

export function renderCharCreationCard(creationData, msgEl) {
    const journalSession = getCurrentSession();
    const sourceMessage = journalSession.messages.find(message => message.id === msgEl.dataset.id);
    const sourceSwipeIndex = sourceMessage?.swipeIndex || 0;
    const sourceSwipeIdentity = getProposalSwipeIdentity(journalSession, msgEl.dataset.id);
    let sourceVersion = JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]);
    let proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'character-creation');
    const activeTarget = captureChangeTargetGuard();
    const currentCard = () => JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]) === sourceVersion && activeTarget() && !!sourceMessage && journalSession.messages.includes(sourceMessage) && (sourceMessage.swipeIndex || 0) === sourceSwipeIndex && (sourceMessage.swipes?.[sourceSwipeIndex]?.journalId || 'original') === sourceSwipeIdentity;
    const legacyId = `character_creation_${msgEl.dataset.id}`;
    const journal = getChangeJournal(journalSession);
    const originMatches = item => item?.source === 'character' && item.sourceMessageId === msgEl.dataset.id &&
        (item.sourceSwipeId ? item.sourceSwipeId === sourceSwipeIdentity : Number(item.sourceSwipeIndex || 0) === Number(sourceSwipeIndex || 0));
    const legacyEntry = journal.find(entry => entry.id === legacyId && originMatches(entry));
    const baseProposalId = sourceSwipeIndex === 0 && legacyEntry
        ? legacyId : `character_creation_${msgEl.dataset.id}_${sourceSwipeIdentity}`;
    const creationBlockVersion = getProposalBlockVersion(sourceMessage, 'character-creation') || '';
    let creationHash = 2166136261, creationHash2 = 5381;
    for (let i = 0; i < creationBlockVersion.length; i++) {
        const code = creationBlockVersion.charCodeAt(i);
        creationHash = Math.imul(creationHash ^ code, 16777619);
        creationHash2 = Math.imul(creationHash2, 33) ^ code;
    }
    const creationBlockHash = `${(creationHash >>> 0).toString(16)}${(creationHash2 >>> 0).toString(16)}`;
    const versionedProposalId = `${baseProposalId}_${creationBlockHash}`;
    const priorVersionRows = journal.filter(item => item.id === baseProposalId);
    const priorVersionEntry = priorVersionRows.find(originMatches) || null;
    const priorIsTerminal = priorVersionEntry && ['applied', 'rejected', 'failed', 'undone'].includes(priorVersionEntry.status);
    const unknownLegacyTerminal = priorIsTerminal && !priorVersionEntry.sourceBlockVersion;
    const canReuseBaseId = !priorVersionRows.length || priorVersionEntry?.readOnly || (priorVersionEntry && !unknownLegacyTerminal &&
        (!priorVersionEntry.sourceBlockVersion || priorVersionEntry.sourceBlockVersion === creationBlockHash));
    let proposalId = canReuseBaseId ? baseProposalId : versionedProposalId;
    let proposalIdAmbiguous = false;
    if (proposalId !== baseProposalId) {
        let resolved = false;
        for (let suffix = 0; suffix < 1000; suffix++) {
            const candidate = suffix ? `${versionedProposalId}_${suffix}` : versionedProposalId;
            const collisions = journal.filter(item => item.id === candidate);
            if (!collisions.length) { proposalId = candidate; resolved = true; break; }
            if (collisions.length === 1 && originMatches(collisions[0]) && collisions[0].sourceBlockVersion === creationBlockHash) { proposalId = candidate; resolved = true; break; }
        }
        proposalIdAmbiguous = !resolved;
    }
    const entry = proposalIdAmbiguous ? null : (priorVersionEntry && proposalId === baseProposalId ? priorVersionEntry : journal.find(item => item.id === proposalId && originMatches(item)) || recordChangeProposalEvent(journalSession, { id: proposalId, source: 'character', sourceMessageId: msgEl.dataset.id, sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity, sourceBlockVersion: creationBlockHash, target: 'Create character', preview: JSON.stringify(creationData).slice(0, 1200), reversible: false, reason: 'Created characters cannot be safely removed by journal undo.' }));
    if (entry?.status === 'pending' && !entry.readOnly && !entry.sourceBlockVersion) entry.sourceBlockVersion = creationBlockHash;
    const acknowledged = proposalIdAmbiguous ? { readOnly: true } : getAcknowledgedChangeJournal(journalSession).find(item => item.id === proposalId);
    const exactOwner = !proposalIdAmbiguous && isChangeProposalIdUnique(journalSession, proposalId) && originMatches(entry) && entry.sourceBlockVersion === creationBlockHash;
    if (acknowledged?.readOnly || !exactOwner) {
        const notice = document.createElement('div');
        notice.className = 'scp-lb-proposal-card scp-char-creation-card scp-char-creation-readonly';
        notice.dataset.for = msgEl.dataset.id;
        notice.textContent = 'Character Create proposal retained. Its journal identity or source version is ambiguous, so actions are disabled.';
        msgEl.querySelector(`.scp-char-creation-card[data-for="${msgEl.dataset.id}"]`)?.remove();
        const body = msgEl.querySelector('.scp-msg-body');
        if (body) body.appendChild(notice); else msgEl.after(notice);
        return;
    }
    if (['applied', 'rejected', 'undone'].includes(acknowledged.status) && currentCard()) {
        if (!originMatches(entry) || entry.sourceBlockVersion !== creationBlockHash || getProposalBlockVersion(sourceMessage, 'character-creation') !== proposalBlockVersion) return;
        if (getProposalBlockVersion(sourceMessage, 'character-creation') !== proposalBlockVersion) return;
        sourceMessage.content = stripCharCreationBlockByRange(sourceMessage.content, proposalBlockVersion);
        if (sourceMessage.swipes) sourceMessage.swipes[sourceSwipeIndex].content = sourceMessage.content;
        acceptSiblingProposalSourceVersions(msgEl.dataset.id, null, msgEl);
        saveSessionsToMetadata();
        return;
    }
    if (acknowledged.status !== 'pending' || entry.applyPending || entry.persistence || isChangeProposalOperationLive(entry)) return;
    const editableData = {
        name: creationData.name_suggestion || '',
        description: creationData.description || '',
        personality: creationData.personality || '',
        scenario: creationData.scenario || '',
        first_mes: creationData.first_mes || '',
        mes_example: creationData.mes_example || '',
        tags: Array.isArray(creationData.tags) ? creationData.tags.join(', ') : (creationData.tags || ''),
    };

    const FIELDS = [
        { key: 'name',        label: 'Name',            multiline: false },
        { key: 'tags',        label: 'Tags',             multiline: false, hint: 'comma-separated' },
        { key: 'description', label: 'Description',      multiline: true, rows: 4 },
        { key: 'personality', label: 'Personality',      multiline: true, rows: 3 },
        { key: 'scenario',    label: 'Scenario',         multiline: true, rows: 3 },
        { key: 'first_mes',   label: 'First Message',    multiline: true, rows: 3 },
        { key: 'mes_example', label: 'Example Dialogue', multiline: true, rows: 3 },
    ];

    const card = document.createElement('div');
    card.className = 'scp-lb-proposal-card scp-char-creation-card';
    card.dataset.for = msgEl.dataset.id;
    card._currentCard = currentCard;
    card._proposalSourceBlockMatches = () => getProposalBlockVersion(sourceMessage, 'character-creation') === proposalBlockVersion;
    card._acceptSourceVersion = () => { if (getProposalBlockVersion(sourceMessage, 'character-creation') === proposalBlockVersion) sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]); };
    card._acceptOwnRenderedSourceVersion = () => { proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'character-creation'); sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]); };

    const stripAndRemove = () => {
        if (!currentCard() || !isChangeProposalIdUnique(journalSession, proposalId) || !originMatches(entry) || entry.sourceBlockVersion !== creationBlockHash || getProposalBlockVersion(sourceMessage, 'character-creation') !== proposalBlockVersion) return;
        const session = journalSession;
        const msg = session.messages.find(m => m.id === card.dataset.for);
        if (msg) {
            msg.content = stripCharCreationBlockByRange(msg.content, proposalBlockVersion);
            if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
            acceptSiblingProposalSourceVersions(card.dataset.for, card, msgEl);
            saveSessionsToMetadata();
        }
        card.remove();
    };

    const header = document.createElement('div');
    header.className = 'scp-lb-proposal-header';
    const headerLeft = document.createElement('div');
    headerLeft.style.cssText = 'display:flex;align-items:center;gap:8px;flex:1;min-width:0';
    headerLeft.innerHTML = `<span class="scp-lb-proposal-icon" style="color:var(--scp-success);display:flex"><i class="fa-solid fa-user-plus"></i></span><span class="scp-lb-proposal-title">New Character Proposal</span>`;
    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'scp-lb-proposal-dismiss'; dismissBtn.innerHTML = I.x; dismissBtn.title = 'Dismiss';
    dismissBtn.addEventListener('click', async () => {
        if (!currentCard() || !await transitionChangeProposalEvent(journalSession, proposalId, 'rejected', { reason: 'Dismissed by owner.' }) || !currentCard()) return;
        logCharCreationHistory(editableData, 'Dismissed', card.dataset.for);
        stripAndRemove();
    });
    header.appendChild(headerLeft); header.appendChild(dismissBtn);
    card.appendChild(header);

    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:11px;color:var(--scp-text-muted);padding:6px 2px 4px;font-style:italic';
    hint.textContent = 'Review and edit the proposed character. Name is required.';
    card.appendChild(hint);

    const fieldsWrap = document.createElement('div');
    fieldsWrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:4px';
    const inputs = {};
    for (const f of FIELDS) {
        const row = document.createElement('div');
        row.className = 'scp-lb-pe-row';
        const lbl = document.createElement('label');
        lbl.className = 'scp-lb-pe-label';
        lbl.textContent = f.label + (f.key === 'name' ? ' *' : '');
        let inp;
        if (f.multiline) {
            inp = document.createElement('textarea');
            inp.rows = f.rows || 3;
            inp.className = 'scp-lb-pe-textarea';
            inp.style.minHeight = `${(f.rows || 3) * 20}px`;
        } else {
            inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'scp-lb-pe-input';
        }
        inp.value = editableData[f.key];
        inp.addEventListener('input', () => { editableData[f.key] = inp.value; });
        inputs[f.key] = inp;
        row.appendChild(lbl); row.appendChild(inp);
        fieldsWrap.appendChild(row);
    }
    card.appendChild(fieldsWrap);

    const footer = document.createElement('div');
    footer.className = 'scp-lb-proposal-footer';
    footer.style.marginTop = '10px';

    const createBtn = document.createElement('button');
    createBtn.className = 'scp-lb-proposal-apply';
    createBtn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Create Character';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'scp-lb-proposal-reject';
    cancelBtn.textContent = 'Cancel';

    createBtn.addEventListener('click', async () => {
        if (!currentCard() || createBtn.disabled) return;
        if (!editableData.name?.trim()) {
            toastr.warning('Character name is required.', EXT_DISPLAY);
            inputs.name.focus();
            return;
        }
        const actionSourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        const sourceCurrent = () => currentCard() && JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]) === actionSourceVersion;
        const proposal = structuredClone(editableData);
        createBtn.disabled = true;
        createBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Creating…';
        try {
            await createCharacterProposalWithIntent(journalSession, proposalId, proposal, creationData, sourceCurrent);
            if (!sourceCurrent()) return;
            logCharCreationHistory(proposal, 'Applied', card.dataset.for, journalSession);
            toastr.success(`Character "${escHtml(proposal.name)}" created!`, EXT_DISPLAY);
            stripAndRemove();
        } catch (e) {
            if (!sourceCurrent()) return;
            await transitionChangeProposalEvent(journalSession, proposalId, 'failed', { reason: `Outcome uncertain: ${e.message}` });
            console.error('[ST-Copilot-Debug] Character creation UI error:', e);
            toastr.error(`Failed: ${e.message}`, EXT_DISPLAY, { timeOut: 10000 });
            if (e?.code === 'JOURNAL_HOST_UNAVAILABLE') {
                createBtn.disabled = true;
                createBtn.title = e.message;
                createBtn.textContent = 'Creation unavailable';
                card.dataset.journalBlockReason = e.message;
            } else {
                createBtn.disabled = false;
                createBtn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Create Character';
            }
        }
    });
    cancelBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (!await transitionChangeProposalEvent(journalSession, proposalId, 'rejected')) return;
        if (!currentCard()) return;
        logCharCreationHistory(editableData, 'Rejected', card.dataset.for, journalSession);
        stripAndRemove();
    });

    footer.appendChild(createBtn); footer.appendChild(cancelBtn);
    card.appendChild(footer);
    card.style.margin = '8px 0 0 0';
    const bodyEl = msgEl.querySelector('.scp-msg-body');
    if (bodyEl) bodyEl.insertBefore(card, bodyEl.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    bringWindowToFront();
}

const _characterCardParsedIds = new WeakMap();

function _matchCharacterSourceSlot(change, parsed) {
    return parsed.find(item => item.proposalId === _characterCardParsedIds.get(change) &&
        item.sourceOriginalProposalId === change.sourceOriginalProposalId &&
        getProposalItemVersion({ ...item, sourceAvatarId: change.sourceAvatarId }) === change.sourceItemVersion);
}

function _syncAllCardsToMessage(msgId, originSession = getCurrentSession(), msgEl = null, preserveUnroutableSource = false) {
    const session = getCurrentSession();
    if (session !== originSession) return;
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return;
    const cards = (msgEl?.querySelectorAll?.(`.scp-char-proposal-card[data-for="${msgId}"]`) || document.querySelectorAll(`.scp-char-proposal-card[data-for="${msgId}"]`));
    if (!cards.length) return;
    if ([...cards].some(card => card._currentCard && !card._currentCard())) return;
    const parsedSource = parseCharChangesFromText(msg.content) || [];
    const edited = [];
    cards.forEach(card => (card._editableChanges || []).forEach(change => {
        if (change.sourceItemVersion && getProposalItemVersion(change) !== change.sourceItemVersion) edited.push(change);
    }));
    if (edited.length) {
        const swipeIndex = msg.swipeIndex || 0;
        const swipeId = getProposalSwipeIdentity(session, msgId);
        const previewSession = { ...session, changeJournal: structuredClone(getChangeJournal(session)) };
        const reserved = new Set(parsedSource.map(change => change.proposalId).filter(Boolean));
        const planned = edited.map(change => ({ ...structuredClone(change), sourceItemVersion: getProposalItemVersion(change) }));
        for (const change of planned) {
            bindProposalItemVersion(previewSession, change, 'character', msgId, swipeIndex, swipeId, reserved);
            if (change.sourceIdentityAmbiguous) return false;
        }
        const patched = replaceCharacterChangesAtSourceSlots(msg.content, planned);
        if (patched === null) return false;
        const reparsed = parseCharChangesFromText(patched) || [];
        for (const plannedChange of planned) {
            const actual = reparsed.find(change => change.sourceBlockIndex === plannedChange.sourceBlockIndex && change.sourceSlotIndex === plannedChange.sourceSlotIndex);
            const exactTarget = actual && { ...actual, sourceAvatarId: plannedChange.sourceAvatarId, characterDisplayName: plannedChange.characterDisplayName };
            if (!actual || actual.proposalId !== plannedChange.proposalId || getProposalItemVersion(exactTarget) !== getProposalItemVersion(plannedChange)) return false;
        }
        planned.forEach((plannedChange, index) => {
            edited[index].proposalId = plannedChange.proposalId;
            edited[index].sourceItemVersion = plannedChange.sourceItemVersion;
        });
        msg.content = patched;
        if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = patched;
        for (const card of cards) {
            for (const change of card._editableChanges || []) {
                if (!edited.includes(change)) continue;
                const previousId = change.proposalId;
                const entry = bindProposalItemVersion(session, change, 'character', msgId, swipeIndex, swipeId, reserved);
                if (!entry) recordChangeProposalEvent(session, {
                    id: change.proposalId, source: 'character', sourceMessageId: msgId, sourceSwipeIndex: msg.swipeIndex || 0,
                    sourceSwipeId: getProposalSwipeIdentity(session, msgId), sourceItemVersion: change.sourceItemVersion,
                    target: `${change.sourceAvatarId || change.char || 'Character'} / ${change.field || 'unknown field'}`,
                    preview: `${change.action}: ${String(change.value || '').slice(0, 1200)}`, reversible: false,
                    reason: 'Edited source is persisted before any Apply attempt.',
                });
                const index = card._editableChanges.indexOf(change);
                change.sourceOriginalProposalId = change.proposalId;
                _characterCardParsedIds.set(change, change.proposalId);
                if (previousId !== change.proposalId && card.querySelectorAll) {
                    const row = card.querySelectorAll('.scp-lb-proposal-item')[index];
                    if (row) row.dataset.journalId = change.proposalId;
                }
            }
            card._acceptOwnRenderedSourceVersion?.();
        }
        // A successful source-slot edit is already the canonical owner update. Keep those exact
        // bytes and do not strip/reconstruct them during the same edit decision.
        acceptSiblingProposalSourceVersions(msgId, null, msgEl);
        saveSessionsToMetadata();
        return true;
    }
    if (preserveUnroutableSource) return true;
    const acknowledged = new Map(getAcknowledgedChangeJournal(session).map(entry => [entry.id, entry]));
    const terminal = new Set();
    const parsedTargets = groupChangesByCharacter(parsedSource);
    for (const card of cards) {
        for (const change of card._editableChanges || []) {
            const entry = acknowledged.get(change.proposalId);
            if (!['applied', 'rejected', 'undone'].includes(entry?.status) || isProposalSourceIdentityBlocked(session, change) ||
                entry.readOnly || entry.sourceItemVersion !== change.sourceItemVersion) continue;
            const currentTarget = parsedTargets.find(group => group.char.avatar === change.sourceAvatarId);
            const exactSource = _matchCharacterSourceSlot(change, currentTarget?.changes || []);
            if (exactSource) terminal.add(exactSource);
        }
    }
    const updated = removeCharacterChangesAtSourceSlots(msg.content, parsedSource, terminal);
    if (updated === msg.content) return true;
    msg.content = updated;
    if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
    acceptSiblingProposalSourceVersions(msgId, null, msgEl);
    saveSessionsToMetadata();
    return true;
}

function _buildCharProposalCardForCharacter(changes, msgEl, char, reservedProposalIds = null, preserveUnroutableSource = false) {
    const msgId = msgEl.dataset.id;
    const editableChanges = changes.map(c => JSON.parse(JSON.stringify(c)));
    editableChanges.forEach(change => {
        _characterCardParsedIds.set(change, change.proposalId);
        change.sourceAvatarId = char.avatar;
        change.characterDisplayName = char.name;
    });
    const journalSession = getCurrentSession();
    const sourceMessage = journalSession.messages.find(message => message.id === msgEl.dataset.id);
    const sourceSwipeIndex = sourceMessage?.swipeIndex || 0;
    const sourceSwipeIdentity = getProposalSwipeIdentity(journalSession, msgEl.dataset.id);
    let sourceVersion = JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]);
    let proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'character-changes');
    const activeTarget = captureChangeTargetGuard();
    const currentCard = () => JSON.stringify([sourceMessage?.content, sourceMessage?.swipes?.[sourceSwipeIndex]?.content]) === sourceVersion && activeTarget() && !!sourceMessage && journalSession.messages.includes(sourceMessage) && (sourceMessage.swipeIndex || 0) === sourceSwipeIndex && (sourceMessage.swipes?.[sourceSwipeIndex]?.journalId || 'original') === sourceSwipeIdentity;
    reservedProposalIds ||= new Set(editableChanges.map(change => change.proposalId).filter(Boolean));
    const itemStates = editableChanges.map(change => {
        let entry = bindProposalItemVersion(journalSession, change, 'character', msgId, sourceSwipeIndex, sourceSwipeIdentity, reservedProposalIds);
        if (!entry) {
            const target = `${char.avatar || char.name} / ${change.field || 'unknown field'}${change.index ? ` #${change.index}` : ''}`;
            const preview = change.action === 'replace' ? (change.patches || []).map(p => `${p.search || ''} -> ${p.replace || ''}`).join('\n') : String(change.value || '');
            entry = recordChangeProposalEvent(journalSession, {
                id: change.proposalId, source: 'character', sourceMessageId: msgId, sourceSwipeIndex, sourceSwipeId: sourceSwipeIdentity, sourceItemVersion: change.sourceItemVersion,
                target, preview: `${change.action}: ${preview}`.slice(0, 1200), reversible: false,
                reason: 'The exact character field value is captured before apply.',
            });
        }
        return isProposalSourceIdentityBlocked(journalSession, change) ? 'pending' : entry.status;
    });

    const getFieldLabel = (f) => {
        const LBLS = { name:'Name', tags:'Tags', description:'Description', personality:'Personality', scenario:'Scenario', first_mes:'First Message', mes_example:'Example Dialogue', authors_note:"Author's Note", user_persona:"User Persona", alternate_greetings:'Alternate Greetings', creator_notes:"Creator's Notes", system_prompt:'Main Prompt Override', post_history_instructions:'Post-History Instructions' };
        if (LBLS[f]) return LBLS[f];
        if (f && f.startsWith('evolutia_char:')) return `Aspect (Char): ${f.split('evolutia_char:')[1]}`;
        if (f && f.startsWith('evolutia_user:')) return `Aspect (User): ${f.split('evolutia_user:')[1]}`;
        return f || '?';
    };

    const card = document.createElement('div');
    card.className = 'scp-lb-proposal-card scp-char-proposal-card';
    card.dataset.for = msgId;
    card.style.margin = '8px 0 0 0';
    card._editableChanges = editableChanges;
    card._itemStates = itemStates;
    card._currentCard = currentCard;
    card._acceptSourceVersion = () => {
        const currentChanges = parseCharChangesFromText(sourceMessage.content) || [];
        const group = groupChangesByCharacter(currentChanges).find(group => group.char.avatar === char.avatar);
        const pending = editableChanges.filter((change, index) => itemStates[index] === 'pending');
        const currentSlots = pending.map(change => _matchCharacterSourceSlot(change, group?.changes || []));
        if (currentSlots.some(slot => !slot) || new Set(currentSlots).size !== currentSlots.length) return;
        pending.forEach((change, index) => {
            const { sourceBlockIndex, sourceSlotIndex, sourceRanges } = currentSlots[index];
            Object.assign(change, { sourceBlockIndex, sourceSlotIndex, sourceRanges });
        });
        proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'character-changes');
        sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
    };
    card._acceptOwnRenderedSourceVersion = () => { proposalBlockVersion = getProposalBlockVersion(sourceMessage, 'character-changes'); sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]); };

    const getPending = () => itemStates.filter(s => s === 'pending').length;
    const checkAllResolved = () => {
        if (!currentCard()) return;
        if (!currentCard() || getPending() > 0 || itemStates.includes('failed')) return;
        card.remove();
        const remaining = document.querySelectorAll(`.scp-char-proposal-card[data-for="${msgId}"]`);
        if (!remaining.length) {
            const msg = getCurrentSession().messages.find(m => m.id === msgId);
            if (msg) _renderMsgBodyContent(msgEl, msg);
        }
    };
    const persistEditedSourceBeforeDecision = () => {
        const edited = editableChanges.some(change => getProposalItemVersion(change) !== change.sourceItemVersion);
        if (!edited) return false;
        if (!_syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource)) {
            toastr.warning('[CharEdit] The edited source could not be verified and saved. No rejection was recorded.', EXT_DISPLAY);
            return true;
        }
        toastr.info('[CharEdit] The edited text is now a separate pending proposal. Review it again before rejecting.', EXT_DISPLAY);
        refreshJournalItems();
        return true;
    };

    const validateReplaceChange = (change) => {
        let current;
        if (change.field === 'alternate_greetings') {
            const idx = (change.index || 1) - 1;
            current = (char.data?.alternate_greetings || [])[idx] || '';
        } else {
            current = String(getCharFieldValue(char, change.field));
        }
        for (const patch of (change.patches || [])) {
            const { matched, result, reason } = applySearchReplaceToField(current, patch.search || '', patch.replace || '');
            if (!matched) return { valid: false, reason: `SEARCH ${reason === 'ambiguous' ? 'ambiguous (matches several places)' : 'not found'}: "${(patch.search || '').slice(0, 50)}"` };
            current = result;
        }
        return { valid: true };
    };

    const getAppliedResult = (change) => {
        if (change.action === 'overwrite') return change.value || '';
        if (change.field === 'alternate_greetings' && change.action === 'append') return change.value || '';
        let current;
        if (change.field === 'alternate_greetings') {
            const idx = (change.index || 1) - 1;
            current = (char.data?.alternate_greetings || [])[idx] || '';
        } else {
            current = String(getCharFieldValue(char, change.field));
        }
        if (change.action === 'prepend') return (change.value || '') + (current ? '\n\n' + current : '');
        if (change.action === 'append_text') return (current ? current + '\n\n' : '') + (change.value || '');
        for (const patch of (change.patches || [])) {
            const { result } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace || '');
            current = result;
        }
        return current;
    };

    const header = document.createElement('div');
    header.className = 'scp-lb-proposal-header';
    const headerLeft = document.createElement('div');
    headerLeft.style.cssText = 'display:flex;align-items:center;gap:8px;flex:1;min-width:0';
    const countBadge = document.createElement('span');
    countBadge.className = 'scp-lb-proposal-count';
    countBadge.textContent = `${editableChanges.length} pending`;
    headerLeft.innerHTML = `<span class="scp-lb-proposal-icon" style="color:var(--scp-accent);display:flex"><i class="fa-solid fa-user-pen"></i></span><span class="scp-lb-proposal-title">Proposed Edits: ${escHtml(char.name)}</span>`;
    headerLeft.appendChild(countBadge);
    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'scp-lb-proposal-dismiss'; dismissBtn.innerHTML = I.x; dismissBtn.title = 'Dismiss';
    dismissBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (persistEditedSourceBeforeDecision()) return;
        const dismissed = [];
        for (let i = 0; i < editableChanges.length; i++) {
            const change = editableChanges[i];
            if (!currentCard()) return;
            if (!isProposalSourceIdentityBlocked(journalSession, change) && itemStates[i] === 'pending' && await transitionChangeProposalEvent(journalSession, change.proposalId, 'rejected', { reason: 'Dismissed by owner.' })) {
                if (!currentCard()) return;
                itemStates[i] = 'rejected'; dismissed.push(change);
            }
        }
        if (dismissed.length) logCharEditHistory(dismissed, 'Dismissed', msgId, char.name, journalSession);
        _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);
        refreshJournalItems(); checkAllResolved();
    });
    header.appendChild(headerLeft); header.appendChild(dismissBtn);

    const list = document.createElement('div');
    list.className = 'scp-lb-proposal-list';

    const itemEls = editableChanges.map((c, ci) => {
        const item = document.createElement('div');
        item.className = `scp-lb-proposal-item ${c.action === 'append' ? 'scp-lb-proposal-add' : 'scp-lb-proposal-edit'}`;
        item.dataset.journalId = c.proposalId;

        const hdr = document.createElement('div');
        hdr.className = 'scp-lb-proposal-item-header';

        const meta = document.createElement('div');
        meta.className = 'scp-lb-proposal-item-meta';
        const patchCount = c.patches?.length > 1 ? ` (${c.patches.length})` : '';
        const actionMeta = c.action === 'append' ? { label: 'Add', icon: 'plus' }
            : c.action === 'overwrite' ? { label: 'Overwrite', icon: 'reset' }
            : c.action === 'prepend' ? { label: 'Prepend', icon: 'arrowUp' }
            : c.action === 'append_text' ? { label: 'Append', icon: 'arrowDown' }
            : { label: `Replace${patchCount}`, icon: 'edit' };
        populateProposalItemMeta(meta, {
            title: `${getFieldLabel(c.field)}${c.index ? ` #${c.index}` : ''}`,
            action: actionMeta.label,
            actionIcon: actionMeta.icon,
        });

        const btns = document.createElement('div');
        btns.className = 'scp-lb-proposal-item-btns';

        if (c.action === 'replace' || c.action === 'overwrite' || c.action === 'prepend' || c.action === 'append_text') {
            const diffBtn = document.createElement('button');
            diffBtn.className = 'scp-lb-proposal-diff-btn'; diffBtn.title = 'View diff'; diffBtn.innerHTML = I.diff;
            diffBtn.addEventListener('click', e => {
                e.stopPropagation();
                const change = editableChanges[ci];
                let original;
                if (change.field === 'alternate_greetings') {
                    const idx = (change.index || 1) - 1;
                    original = (char.data?.alternate_greetings || [])[idx] || '';
                } else {
                    original = String(getCharFieldValue(char, change.field));
                }
                const result = getAppliedResult(change);
                const title = `Diff: ${getFieldLabel(c.field)}${c.index?` #${c.index}`:''} (${char.name})`;
                openTextDiffModal(title, original, result);
            });
            btns.appendChild(diffBtn);
        }

        const editToggleBtn = document.createElement('button');
        editToggleBtn.className = 'scp-lb-proposal-edit-toggle'; editToggleBtn.title = 'Edit before applying'; editToggleBtn.textContent = '✎';
        btns.appendChild(editToggleBtn);

        const applyBtn = document.createElement('button');
        applyBtn.className = 'scp-lb-proposal-item-apply'; applyBtn.title = 'Apply'; applyBtn.textContent = '✓';

        if (c.action === 'replace') {
            const { valid, reason } = validateReplaceChange(editableChanges[ci]);
            if (!valid) {
                applyBtn.disabled = true;
                applyBtn.title = reason || 'Cannot apply';
                item.style.borderLeftColor = 'var(--scp-danger)';
                const warn = document.createElement('div');
                warn.style.cssText = 'font-size:10px;color:var(--scp-danger);margin-top:4px';
                warn.textContent = `\u26A0 ${reason || 'SEARCH text not found — this edit may be outdated.'}`;
                meta.appendChild(warn);
            }
        }

        applyBtn.addEventListener('click', async e => {
            e.stopPropagation();
            if (!currentCard()) return;
            if (isProposalSourceIdentityBlocked(journalSession, editableChanges[ci]) || itemStates[ci] !== 'pending' || applyBtn.disabled) return;
            applyBtn.disabled = true; applyBtn.textContent = '\u2026';

            try {
                if (getProposalItemVersion(editableChanges[ci]) !== editableChanges[ci].sourceItemVersion && !_syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource)) throw new Error('Edited character source could not be durably preserved; Apply is blocked.');
                const sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
                const sourceCurrent = () => currentCard() && JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]) === sourceVersion;
                const change = structuredClone(editableChanges[ci]);
                const savedChanges = await applyCharacterProposalWithIntent(journalSession, change, char, msgId, sourceCurrent);
                if (!savedChanges.includes(change)) {
                    const journalFailed = getAcknowledgedChangeJournal(journalSession).some(e => e.id === change.proposalId && e.status === 'failed');
                    if (journalFailed) { itemStates[ci] = 'failed'; _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource); }
                    toastr.error('[CharEdit] Change was not saved; the journal records failure only after its save is confirmed.', EXT_DISPLAY);
                    applyBtn.disabled = false; applyBtn.textContent = '\u2713';
                    return;
                }
                if (!getAcknowledgedChangeJournal(journalSession).some(e => e.id === change.proposalId && e.status === 'applied')) {
                    toastr.warning('[CharEdit] Character saved, but the journal status could not be confirmed. It remains pending in the journal.', EXT_DISPLAY);
                    applyBtn.disabled = false; applyBtn.textContent = '\u2713';
                    return;
                }
                if (!currentCard()) return;
                logCharEditHistory([change], 'Applied', msgId, char.name, journalSession);
                toastr.success(`[CharEdit] Change applied to ${char.name}.`, EXT_DISPLAY);
                itemStates[ci] = 'applied'; _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);

                item.classList.add('scp-lb-item-applied');
                btns.querySelectorAll('button').forEach(b => { b.disabled = true; });
                countBadge.textContent = `${getPending()} pending`; updateFooter();
                checkAllResolved();
            } catch (err) {
                if (!currentCard()) return;
                const lateEditPersisted = _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);
                if (!lateEditPersisted) toastr.warning('[CharEdit] A later editor value could not be confirmed in the proposal source; it remains visible for recovery.', EXT_DISPLAY);
                toastr.error(`Failed: ${err.message}`, EXT_DISPLAY);
                applyBtn.disabled = false; applyBtn.textContent = '\u2713';
            } finally {
                refreshJournalItems();
            }
        });

        const rejectBtn = document.createElement('button');
        rejectBtn.className = 'scp-lb-proposal-item-reject'; rejectBtn.title = 'Reject'; rejectBtn.textContent = '\u2715';
        rejectBtn.addEventListener('click', async e => {
            e.stopPropagation();
            if (!currentCard()) return;
            if (getProposalItemVersion(editableChanges[ci]) !== editableChanges[ci].sourceItemVersion) { persistEditedSourceBeforeDecision(); return; }
            if (isProposalSourceIdentityBlocked(journalSession, editableChanges[ci]) || itemStates[ci] !== 'pending' || isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === editableChanges[ci].proposalId))) return;
            if (isProposalSourceIdentityBlocked(journalSession, editableChanges[ci]) || !await transitionChangeProposalEvent(journalSession, editableChanges[ci].proposalId, 'rejected')) {
                toastr.warning('[CharEdit] Rejection was not confirmed in the session journal.', EXT_DISPLAY);
                return;
            }
            if (!currentCard()) return;
            itemStates[ci] = 'rejected';
            item.classList.add('scp-lb-item-rejected');
            btns.querySelectorAll('button').forEach(b => { b.disabled = true; });
            logCharEditHistory([editableChanges[ci]], 'Rejected', msgId, char.name, journalSession);
            countBadge.textContent = `${getPending()} pending`; updateFooter();
            _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);
            checkAllResolved();
        });

        btns.appendChild(applyBtn); btns.appendChild(rejectBtn);
        hdr.appendChild(meta); hdr.appendChild(btns);
        item.appendChild(hdr);

        const buildPreviewText = () => {
            const change = editableChanges[ci];
            if (change.action === 'replace' && change.patches?.length) {
                return change.patches.map((p, pi) => {
                    const s = (p.search || '').replace(/\n/g, '\u21B5').slice(0, 80);
                    const r = (p.replace || '').replace(/\n/g, '\u21B5').slice(0, 80);
                    return `Patch ${pi+1}: "${s}" \u2192 "${r}"`;
                }).join('\n');
            }
            return change.value || '';
        };

        const previewEl = document.createElement('div');
        previewEl.className = 'scp-lb-proposal-preview';
        previewEl.style.whiteSpace = 'pre-wrap';
        let _expanded = false;
        const refreshPreview = () => {
            const raw = buildPreviewText();
            previewEl.textContent = (!_expanded && raw.length > 140) ? raw.slice(0, 140) + '\u2026' : raw;
        };
        refreshPreview();
        previewEl.style.cursor = 'pointer';
        previewEl.title = 'Click to expand/collapse';
        previewEl.addEventListener('click', e => {
            if (window.getSelection()?.toString().length > 0) return;
            e.stopPropagation();
            _expanded = !_expanded;
            refreshPreview();
        });
        item.appendChild(previewEl);

        const editPanel = document.createElement('div');
        editPanel.className = 'scp-lb-proposal-edit-panel';
        editPanel.style.display = 'none';

        const mkRow = (labelHtml, el) => {
            const row = document.createElement('div');
            row.className = 'scp-lb-pe-row';
            const lbl = document.createElement('label');
            lbl.className = 'scp-lb-pe-label'; lbl.innerHTML = labelHtml;
            row.appendChild(lbl); row.appendChild(el); return row;
        };

        const sourceText = () => c.field === 'alternate_greetings'
            ? char.data?.alternate_greetings?.[(editableChanges[ci].index || 1) - 1] || ''
            : String(getCharFieldValue(char, c.field) ?? '');
        const rebuildEditPanel = () => {
            editPanel.innerHTML = '';
            const change = editableChanges[ci];
            if (change.action === 'replace') {
                (change.patches || []).forEach((patch, pi) => {
                    const pHdr = document.createElement('div');
                    pHdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:4px';
                    pHdr.innerHTML = `<span style="font-size:10px;font-weight:700;color:var(--scp-accent);text-transform:uppercase;letter-spacing:.04em">Patch ${pi+1}</span>`;
                    if (change.patches.length > 1) {
                        const delP = document.createElement('button');
                        delP.style.cssText = 'background:none;border:none;color:var(--scp-danger);cursor:pointer;font-size:11px;padding:0;font-family:var(--scp-font)';
                        delP.textContent = '\u2715 Remove';
                        delP.addEventListener('click', () => {
                            change.patches.splice(pi, 1);
                            rebuildEditPanel();
                            const { valid } = validateReplaceChange(change); applyBtn.disabled = !valid;
                            refreshPreview();
                        });
                        pHdr.appendChild(delP);
                    }
                    editPanel.appendChild(pHdr);

                    const searchTa = document.createElement('textarea');
                    searchTa.className = 'scp-lb-pe-textarea'; searchTa.rows = 2; searchTa.value = patch.search || '';
                    searchTa.placeholder = 'first unique words || last unique words';
                    searchTa.addEventListener('input', () => { editableChanges[ci].patches[pi].search = searchTa.value; });
                    editPanel.appendChild(mkRow('Anchor', searchTa));

                    const replaceTa = document.createElement('textarea');
                    replaceTa.className = 'scp-lb-pe-textarea'; replaceTa.rows = 3; replaceTa.value = patch.replace || '';
                    replaceTa.addEventListener('input', () => { change.patches[pi].replace = replaceTa.value; refreshPreview(); });
                    anchorHelp(editPanel, searchTa, sourceText);
                        editPanel.appendChild(mkRow('Replace', replaceTa));

                    if (pi < change.patches.length - 1) {
                        const sep = document.createElement('div');
                        sep.style.cssText = 'height:1px;background:rgba(255,255,255,.07);margin:8px 0';
                        editPanel.appendChild(sep);
                    }
                });

                const addPatchBtn = document.createElement('button');
                addPatchBtn.className = 'scp-action-btn'; addPatchBtn.style.marginTop = '8px';
                addPatchBtn.innerHTML = `${I.plus}<span>Add Patch</span>`;
                addPatchBtn.addEventListener('click', () => { change.patches.push({ search: '', replace: '' }); rebuildEditPanel(); });
                editPanel.appendChild(addPatchBtn);
            } else {
                const valueTa = document.createElement('textarea');
                valueTa.className = 'scp-lb-pe-textarea'; valueTa.rows = 5; valueTa.value = change.value || '';
                valueTa.addEventListener('input', () => { change.value = valueTa.value; refreshPreview(); });
                editPanel.appendChild(mkRow('Value', valueTa));
            }
        };
        rebuildEditPanel();
        item.appendChild(editPanel);

        editToggleBtn.addEventListener('click', e => {
            e.stopPropagation();
            const isOpen = editPanel.style.display !== 'none';
            editPanel.style.display = isOpen ? 'none' : 'flex';
            previewEl.style.display = isOpen ? '' : 'none';
            editToggleBtn.classList.toggle('active', !isOpen);
            if (!isOpen) rebuildEditPanel();
        });

        list.appendChild(item);
        return item;
    });

    const footer = document.createElement('div');
    footer.className = 'scp-lb-proposal-footer';
    const applyAllBtn = document.createElement('button');
    applyAllBtn.className = 'scp-lb-proposal-apply'; applyAllBtn.textContent = 'Apply All';
    const rejectAllBtn = document.createElement('button');
    rejectAllBtn.className = 'scp-lb-proposal-reject'; rejectAllBtn.textContent = 'Reject All';

    const selection = selectionFor(itemEls, i => itemStates[i] === 'pending', applyAllBtn, () => updateFooter());
    function updateFooter() {
        selection.sync();
        const p = getPending();
        applyAllBtn.style.display = p > 0 ? '' : 'none';
        rejectAllBtn.style.display = p > 0 ? '' : 'none';
        const actionable = editableChanges.some((change, i) => selection.includes(i) && !isProposalSourceIdentityBlocked(journalSession, change) && itemStates[i] === 'pending' && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)) && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.applyPending && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.persistence);
        applyAllBtn.disabled = !actionable || applyAllBtn.textContent.includes('Applying');
        rejectAllBtn.disabled = !actionable;
    }
    updateFooter();

    applyAllBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (editableChanges.some(change => getProposalItemVersion(change) !== change.sourceItemVersion) && !_syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource)) {
            toastr.error('Edited character source could not be durably preserved; Apply All is blocked.', EXT_DISPLAY);
            return;
        }
        const pendingIndices = [];
        editableChanges.forEach((change, i) => { if (selection.includes(i) && !isProposalSourceIdentityBlocked(journalSession, change) && itemStates[i] === 'pending' && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)) && !getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)?.persistence) pendingIndices.push(i); });
        const sourceVersion = JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]);
        const sourceCurrent = () => currentCard() && JSON.stringify([sourceMessage.content, sourceMessage.swipes?.[sourceSwipeIndex]?.content]) === sourceVersion;
        const pending = pendingIndices.map(i => structuredClone(editableChanges[i]));
        if (!pending.length) return;
        applyAllBtn.disabled = true; applyAllBtn.textContent = 'Applying\u2026';
        const prepared = [];
        const savedChanges = [];
        const current = captureChangeTargetGuard();
        let hostApplyStarted = false;
        try {
            for (const change of pending) {
                    if (!currentCard()) return;
                if (!current()) throw new Error('The active session changed.');
                prepared.push(change);
                hostApplyStarted = true;
                savedChanges.push(...await applyCharacterProposalWithIntent(journalSession, change, char, msgId, sourceCurrent));
            }
            const accepted = [];
            for (const index of pendingIndices) {
                const change = pending[pendingIndices.indexOf(index)];
                const applied = savedChanges.includes(change);
                const status = applied ? 'applied' : 'failed';
                const confirmed = getAcknowledgedChangeJournal(journalSession).some(e => e.id === change.proposalId && e.status === status);
                if (!confirmed) {
                    toastr.warning('[CharEdit] A character outcome could not be confirmed in the session journal.', EXT_DISPLAY);
                    continue;
                }
                if (!currentCard()) return;
                itemStates[index] = status;
                if (applied) {
                    accepted.push(change);
                    itemEls[index]?.classList.add('scp-lb-item-applied');
                }
                itemEls[index]?.querySelectorAll('button').forEach(b => { b.disabled = true; });
            }
            if (accepted.length) {
                logCharEditHistory(accepted, 'Applied', msgId, char.name, journalSession);
                toastr.success(`[CharEdit] ${accepted.length} change(s) applied to ${char.name}.`, EXT_DISPLAY);
            }
            _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);
            countBadge.textContent = `${getPending()} pending`; updateFooter();
            checkAllResolved();
        } catch (e) {
            if (!currentCard()) return;
            if (!hostApplyStarted) for (const change of prepared) await prepareChangeProposalEvent(journalSession, change.proposalId, { applyPending: undefined, operationOwner: change });
            const lateEditPersisted = _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);
            if (!lateEditPersisted) toastr.warning('[CharEdit] A later editor value could not be confirmed in the proposal source; it remains visible for recovery.', EXT_DISPLAY);
            toastr.error(`Failed: ${e.message}`, EXT_DISPLAY);
            applyAllBtn.disabled = false; applyAllBtn.textContent = 'Apply All';
        } finally {
            applyAllBtn.textContent = 'Apply All';
            refreshJournalItems();
        }
    });
    rejectAllBtn.addEventListener('click', async () => {
        if (!currentCard()) return;
        if (persistEditedSourceBeforeDecision()) return;
        const pending = editableChanges.map((change, i) => ({ change, i })).filter(({ change, i }) => !isProposalSourceIdentityBlocked(journalSession, change) && itemStates[i] === 'pending' && !isChangeProposalOperationLive(getChangeJournal(journalSession).find(entry => entry.id === change.proposalId)));
        const rejected = [];
        for (const { change, i } of pending) {
            if (!currentCard()) return;
            if (!await transitionChangeProposalEvent(journalSession, change.proposalId, 'rejected')) {
                toastr.warning('[CharEdit] Rejection was not confirmed in the session journal.', EXT_DISPLAY);
                continue;
            }
            if (!currentCard()) return;
            itemStates[i] = 'rejected'; itemEls[i]?.classList.add('scp-lb-item-rejected');
            itemEls[i]?.querySelectorAll('button').forEach(b => { b.disabled = true; });
            rejected.push(change);
        }
        if (!currentCard()) return;
        if (rejected.length) logCharEditHistory(rejected, 'Rejected', msgId, char.name, journalSession);
        countBadge.textContent = `${getPending()} pending`; updateFooter();
        _syncAllCardsToMessage(msgId, journalSession, msgEl, preserveUnroutableSource);
        checkAllResolved();
    });

    function refreshJournalItems() {
        if (!currentCard()) return;
        const acknowledged = getAcknowledgedChangeJournal(journalSession);
        editableChanges.forEach((change, i) => {
            const entry = acknowledged.find(entry => entry.id === change.proposalId);
            const live = getChangeJournal(journalSession).find(entry => entry.id === change.proposalId);
            itemStates[i] = isProposalSourceIdentityBlocked(journalSession, change) ? 'pending' : (entry?.status || 'pending');
            const item = itemEls[i];
            const locked = isProposalSourceIdentityBlocked(journalSession, change) || !!entry?.readOnly || itemStates[i] !== 'pending' || !!live?.applyPending || !!live?.persistence || isChangeProposalOperationLive(live);
            item.classList.toggle('scp-lb-item-applied', itemStates[i] === 'applied');
            item.querySelectorAll('input, textarea').forEach(input => { input.disabled = locked; });
            item.querySelectorAll('button').forEach(button => { button.disabled = locked || (button.className === 'scp-lb-proposal-item-apply' && change.action === 'replace' && !validateReplaceChange(change).valid); });
            const reason = change.sourceIdentityAmbiguous ? 'The edited proposal ID conflicts with imported history. The source is retained and actions are disabled.' : change.sourceIdentityBusy ? 'This exact source is part of an Apply already being saved. Wait for that attempt to finish.' : !isChangeProposalIdUnique(journalSession, change.proposalId) ? 'Duplicate proposal ID. This imported history is read-only; source retained.' : itemStates[i] === 'failed' ? entry?.reason : live?.persistence ? 'The journal outcome is unconfirmed. Inspect it before retrying.' : '';
            if (reason) { let el = item.querySelector('.scp-journal-action-reason'); if (!el) { el = document.createElement('div'); el.className = 'scp-journal-action-reason'; item.appendChild(el); } el.textContent = reason; }
        });
        updateFooter();
    }

    refreshJournalItems();
    footer.appendChild(applyAllBtn); footer.appendChild(rejectAllBtn);
    card.appendChild(header); card.appendChild(list); card.appendChild(footer);
    return card;
}

export function renderCharProposalCard(changes, msgEl) {
    if (!changes?.length) return;
    const msgId = msgEl.dataset.id;
    msgEl.querySelectorAll(`.scp-char-proposal-card[data-for="${msgId}"]`).forEach(c => c.remove());

    const groups = groupChangesByCharacter(changes);
    if (!groups.length) return;
    const routed = new Set(groups.flatMap(group => group.changes));
    const preserveUnroutableSource = changes.some(change => !routed.has(change));
    // Reserve every source ID before splitting the shared block into cards per persona.
    const reservedProposalIds = new Set(changes.map(change => change.proposalId).filter(Boolean));

    const body = msgEl.querySelector('.scp-msg-body');
    const swipeBar = body?.querySelector('.scp-swipe-bar');

    groups.forEach(({ char, changes: charChanges }) => {
        const card = _buildCharProposalCardForCharacter(charChanges, msgEl, char, reservedProposalIds, preserveUnroutableSource);
        if (body) body.insertBefore(card, swipeBar);
        else msgEl.after(card);
    });
    _syncAllCardsToMessage(msgId, getCurrentSession(), msgEl, preserveUnroutableSource);
    bringWindowToFront();
}
