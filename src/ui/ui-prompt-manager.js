import { icon, actionAppearance, decorateAction } from './ui-icons.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { isImportedPromptSourceCurrent } from '../api.js';
import { readNativePromptProfile, writeNativePromptText, writeNativePromptSettings, writeNativePromptOrder, readNativePromptOrder } from '../features/feature-native-prompts.js';
import { toggle } from './ui-expansion.js';
import { enhancePromptEditor, attachPromptDrag } from './ui-prompt-editor.js';
import { beginManualJournalChange, finishManualJournalChange } from '../features/feature-journal-history.js';
import {
    getCurrentSession, getChatBucket, isActiveSessionReady, getEffectiveSettings, getSettings, saveSettings, setSessionOverride, getCurrentSessionFileId, undoSessionPromptProposal,
    getSessionRecoveryStatus, retryUncertainSessionSave, getUncertainSessionDraft, readPendingLinkSource,
    openUncertainServerSession, copyRecoverySession, forgetMissingSessionLink, retryPendingChatLink,
    attachExistingSessionFile, getChatStorageIdentity, getSessionActivationToken, getSessionRecoveryArchives,
    getSessionRecoveryArchiveDraft, abandonSessionRecoveryArchive,
} from '../session.js';
import { showCustomDialog, copyText } from '../utils/util-dom.js';
import { closeSettingsPanel } from './ui-settings.js';
import { bringWindowToFront } from './ui-window.js';

const byId = id => document.getElementById(id);
let selectedId = null;
let editor = null;

function element(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
}

function button(text, action) {
    const el = element('button', text, 'scp-action-btn');
    const appearance=actionAppearance(text);if(appearance)decorateAction(el,appearance[1],appearance[2]);
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
}

export async function undoPromptProposalFromJournal(session, proposalId) {
    const proposal = session?.promptProposalEvents?.filter(event => event?.id === proposalId).at(-1);
    if (proposal?.targetKind !== 'host') return undoSessionPromptProposal(session, proposalId);
    const isCurrent = event => isImportedPromptSourceCurrent(getEffectiveSettings(session), event);
    if (!isCurrent(proposal)) return { status: 'conflict' };
    return undoSessionPromptProposal(session, proposalId, isCurrent);
}

/** File-level recovery remains available even when its original proposal session is deleted. */
export function buildStorageRecoveryRow() {
    const fileId = getCurrentSessionFileId();
    const recovery = getSessionRecoveryStatus(fileId);
    if (!fileId || !recovery) return null;
    const row = element('div', undefined, 'scp-pm-row scp-storage-card scp-storage-card-warn');
    const loadFailure = recovery.status.startsWith('load-');
    const note = element('div', recovery.deletedConfirmed
        ? 'The old session file was deleted. Its RAM-only draft can be exported before starting fresh; it may be lost on reload or tab close.'
        : recovery.status === 'load-capacity'
            ? 'Recovery storage is full. This chat is blocked before creating a new session. Export or explicitly abandon an archived recovery draft, then retry.'
        : loadFailure
        ? 'The session file could not be loaded safely. Its original link is preserved; retry when storage is available. Any unsaved RAM-only draft may be lost on reload or tab close.'
        : recovery.status === 'reset-unconfirmed'
        ? 'Session deletion could not be confirmed. Saving is paused; export the RAM-only draft before reload or tab close, when it may be lost, and retry Clear All.'
        : recovery.status === 'conflict'
            ? 'The saved session differs from the local RAM-only draft. Export it before opening the server version, reload or tab close, when it may be lost.'
            : 'Session changes are not confirmed on the server. Retry or export the RAM-only draft before reload or tab close, when it may be lost.', 'scp-storage-card-note');
    const identity = getChatStorageIdentity(), activation = getSessionActivationToken();
    const sameActivation = () => getSessionActivationToken() === activation;
    const sameChatOwner = () => JSON.stringify(JSON.parse(getChatStorageIdentity()).slice(0, 3)) === JSON.stringify(JSON.parse(identity).slice(0, 3));
    const current = () => sameActivation() && getChatStorageIdentity() === identity && getCurrentSessionFileId() === fileId &&
        (loadFailure || recovery.status === 'link-unconfirmed' || isActiveSessionReady());
    const refreshView = async (valid = sameActivation) => {
        const [chat, app] = await Promise.all([import('./ui-chat.js'), import('../index.js')]);
        if (!valid() || !isActiveSessionReady()) return;
        chat.renderSession?.(getCurrentSession()); app.refreshSessionDropdown?.(); refreshSessionStorage();
    };
    const refreshCommittedBinding = async result => {
        const expected = result?.activationToken || activation;
        const expectedFileId = result?.bodyInstalled === true && result.fileId ? result.fileId : fileId;
        const valid = () => sameChatOwner() && getCurrentSessionFileId() === expectedFileId && getSessionActivationToken() === expected;
        if (valid()) await refreshView(valid);
    };
    if (recovery.status === 'link-unconfirmed') note.textContent = 'The file was saved. Retry reuses it and checks the on-disk chat header; the link stays unconfirmed until that exact header pointer is observed. A later ordinary SillyTavern save may persist the in-memory pointer. An unacknowledged RAM-only draft may be lost on reload or tab close.';
    if (recovery.status === 'link-unconfirmed') row.append(button('Retry chat link', async () => {
        if (!current()) return;
        const result = await retryPendingChatLink();
        if (result.status === 'link-unconfirmed' || result.status === 'confirmed') await refreshCommittedBinding(result);
        else if (result.status !== 'stale' && current()) note.textContent = 'The saved file could not be safely linked. Its original file remains unchanged.';
    }));
    if (recovery.status === 'load-ownerless') note.textContent = 'Session storage from an older or different Copilot build was found; ownership cannot be verified. Use Copy into this chat to open it here, or export it. The original is kept.';
    if (recovery.status === 'load-copy') note.textContent = 'This branch still points to its parent session. The parent is read-only here. Search for an existing branch file below, or explicitly create a new branch copy.';
    row.append(note);
    if (recovery.status === 'load-ownerless') row.append(button('Copy into this chat', async () => {
        if (!current()) return;
        const result = await copyRecoverySession(fileId);
        if (result.bodyInstalled === true && result.fileId === getCurrentSessionFileId() && sameChatOwner() &&
            getSessionActivationToken() === result.activationToken) await refreshCommittedBinding(result);
        else note.textContent = 'Copy was not confirmed. Retry to use the same destination.';
    }));
    if (recovery.status === 'load-copy') row.append(button(recovery.knownCopy ? 'Retry known branch copy' : 'Create new branch copy', async () => {
        if (!current()) return;
        const ok = await showCustomDialog({ type: 'confirm', title: 'Create a new branch copy?',
            message: 'Search for an existing branch session first. The file list may be incomplete, so another copy may already exist. Create a new copy from the parent session?' });
        if (!ok || !current()) return;
        const result = await copyRecoverySession(fileId);
        if (result.bodyInstalled === true && result.fileId === getCurrentSessionFileId() && sameChatOwner() &&
            getSessionActivationToken() === result.activationToken) await refreshCommittedBinding(result);
        else if (current()) note.textContent = 'Copy was not confirmed. Retry to use the same destination file.';
    }));
    if (!['reset-unconfirmed', 'link-unconfirmed', 'load-copy'].includes(recovery.status)) row.append(button(loadFailure ? 'Retry session load' : 'Retry session save check', async () => {
        if (!current()) return;
        const result = await retryUncertainSessionSave(fileId);
        if (result.bodyInstalled === true && sameChatOwner() && !!result.fileId && result.fileId === getCurrentSessionFileId())
            await refreshCommittedBinding(result);
        else if (current()) refreshSessionStorage();
    }));
    if (loadFailure && recovery.status !== 'load-capacity') row.append(button(recovery.deletedConfirmed ? 'Start fresh after confirmed deletion' : 'Detach link and start fresh', async () => {
        if (!current()) return;
        const ok = await showCustomDialog({ type: 'confirm', title: recovery.deletedConfirmed ? 'Start a fresh session?' : 'Detach link and start fresh?',
            message: recovery.deletedConfirmed
                ? 'The old file was deleted. Export the RAM-only draft first if needed, then start a fresh session?'
                : 'Unlink the old session file from this chat and start a fresh empty session? Any existing file on disk is kept and will NOT be deleted.' });
        if (!ok || !current()) return;
        const result = await forgetMissingSessionLink(fileId, { forceDetach: true });
        if ((result.status === 'cleared' || result.status === 'cleared-unconfirmed') && sameChatOwner()) {
            const expected = getSessionActivationToken();
            await refreshView(() => sameChatOwner() && getSessionActivationToken() === expected && getCurrentSessionFileId() === result.fileId);
        }
        else if (result.status === 'archive-full' && sameChatOwner() && current()) note.textContent = 'The recovery archive is full. Export or explicitly abandon an older archived draft, then retry Start fresh. This chat remains linked and write-blocked.';
        else if (sameChatOwner() && current()) note.textContent = 'Could not detach the link because the chat state changed. Please retry.';
    }));
    row.append(button('Export session recovery draft', async () => {
        if (!current()) return;
        const local = getUncertainSessionDraft(fileId) || await readPendingLinkSource(fileId);
        if (!current()) return;
        if (!local) { note.textContent = 'The source file could not be read safely. Retry when storage is available.'; return; }
        const url = URL.createObjectURL(new Blob([JSON.stringify(local, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = fileId; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }));
    if (recovery.status === 'conflict') row.append(button('Open server session version', async () => {
        if (!current()) return;
        if (await openUncertainServerSession(fileId)) {
            const expected = getSessionActivationToken();
            await refreshView(() => sameChatOwner() && getSessionActivationToken() === expected && getCurrentSessionFileId() === fileId);
        }
        else note.textContent = 'Could not open the server version. Retry the save check.';
    }));
    return row;
}

/** An opt-in, incomplete loose-file scan; selecting a candidate performs the strict check. */
export function buildFileSearchRow() {
    const identity = getChatStorageIdentity(), activation = getSessionActivationToken();
    const parts = JSON.parse(identity);
    if (!parts[2]) return null;
    const current = () => getSessionActivationToken() === activation && getChatStorageIdentity() === identity;
    const row = element('div', undefined, 'scp-pm-row scp-storage-search');
    const status = element('div', 'Reconnect an older session file to this chat. Scanning may omit some files; choose a candidate below or paste its exact file ID to verify ownership.', 'scp-storage-search-status');
    const input = element('input', undefined, 'scp-sp-input scp-storage-search-input'); input.placeholder = 'copilot_sess_…json (exact file ID)';
    const list = element('div', undefined, 'scp-storage-candidates');
    const choose = async fileId => {
        if (!current()) return;
        const result = await attachExistingSessionFile(fileId);
        if (result.status !== 'link-unconfirmed') { if (current()) status.textContent = 'File not attached: it was unavailable, belongs to another chat, or the current session is not empty.'; return; }
        const after = getSessionActivationToken();
        const [chat, app] = await Promise.all([import('./ui-chat.js'), import('../index.js')]);
        if (after !== getSessionActivationToken() || getCurrentSessionFileId() !== result.fileId) return;
        chat.renderSession?.(getCurrentSession()); app.refreshSessionDropdown?.(); refreshSessionStorage();
    };
    row.append(status, input, button('Verify and attach exact file', () => choose(input.value.trim())), button('Scan loose files', async () => {
        if (!current()) return;
        status.textContent = 'Scanning loose files…';
        try {
            const { discoverSessionFileCandidates } = await import('../features/feature-storage-cleanup.js');
            const candidates = await discoverSessionFileCandidates();
            if (!current()) return;
            list.replaceChildren(...candidates.map(id => button(id, () => choose(id))));
            status.textContent = candidates.length ? `Found ${candidates.length} candidate file${candidates.length === 1 ? '' : 's'}. Click one to verify its owner and chat (the scan may omit files).` : 'No candidates found in this scan; files may have been omitted.';
        } catch (_) { if (current()) status.textContent = 'Scan unavailable; files may have been omitted. You can enter an exact file ID.'; }
    }), list);
    return row;
}

export function buildRecoveryArchiveRows() {
    return getSessionRecoveryArchives().map(archive => {
        const row = element('div', undefined, 'scp-pm-row scp-storage-card scp-storage-card-archive');
        const note = element('div', `RAM recovery draft for ${archive.fileId}. This draft lives in memory only and may be lost on reload or tab close.`, 'scp-storage-card-note');
        row.append(note, button('Export archived recovery draft', () => {
            const draft = getSessionRecoveryArchiveDraft(archive.key, archive.revision);
            if (!draft) { note.textContent = 'This recovery draft is no longer available for the current owner and chat.'; return; }
            const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a'); link.href = url; link.download = archive.fileId; link.click();
            setTimeout(() => URL.revokeObjectURL(url), 0);
        }));
        row.append(button('Abandon archived recovery draft', async () => {
            const ok = await showCustomDialog({ type: 'confirm', title: 'Abandon this recovery draft?',
                message: `This removes the RAM-only recovery copy for ${archive.fileId}. Export it first if you may need it.` });
            if (!ok) return;
            if (abandonSessionRecoveryArchive(archive.key, archive.revision)) refreshSessionStorage();
            else note.textContent = 'This archived draft changed or belongs to another chat; it was not abandoned.';
        }));
        return row;
    });
}

function buildStorageOverviewSection(fileId, recovery, archiveCount) {
    const bucket = getChatBucket();
    const sessions = Array.isArray(bucket?.sessions) ? bucket.sessions : [];
    const totalMessages = sessions.reduce((sum, s) => sum + (Array.isArray(s?.messages) ? s.messages.length : 0), 0);
    const activeSess = sessions.find(s => s.id === bucket?.activeSessionId);
    const hasIssue = Boolean(recovery || archiveCount > 0);
    const stateTone = hasIssue ? 'warn' : fileId ? 'ok' : 'idle';
    const stateLabel = hasIssue ? 'Attention needed' : fileId ? 'Synced & healthy' : 'Waiting for first message';

    const wrap = element('div', undefined, 'scp-storage-overview');

    const intro = element('div', undefined, 'scp-storage-intro');
    const introTitle = element('div', 'What are session files?', 'scp-storage-intro-title');
    const introText = element(
        'p',
        'Each SillyTavern chat stores its Copilot conversations, branches, and per-session overrides in a dedicated JSON file inside SillyTavern’s user/files folder. Normally this works automatically — use this window to inspect your linked file, recover unsaved drafts after a network hiccup, or reconnect a file after branching or restoring backups.',
        'scp-storage-intro-desc'
    );
    intro.append(introTitle, introText);

    const statusCard = element('div', undefined, 'scp-storage-status-card');
    const statusHead = element('div', undefined, 'scp-storage-status-head');
    statusHead.append(
        element('span', 'Current chat storage', 'scp-storage-status-title'),
        element('span', stateLabel, `scp-storage-pill scp-storage-pill-${stateTone}`)
    );

    const fileRow = element('div', undefined, 'scp-storage-file-row');
    const fileLabel = element('span', 'Linked file', 'scp-storage-meta-label');
    const fileCode = element('code', fileId || 'Not created yet (saves automatically on first message)', 'scp-storage-file-id');
    fileRow.append(fileLabel, fileCode);
    if (fileId) {
        const copyBtn = element('button', 'Copy ID', 'scp-action-btn scp-storage-copy-btn');
        copyBtn.type = 'button';
        copyBtn.title = 'Copy exact session file ID';
        copyBtn.addEventListener('click', async () => {
            try { await copyText?.(fileId); } catch (_) { navigator.clipboard?.writeText?.(fileId); }
            copyBtn.textContent = 'Copied';
            setTimeout(() => { copyBtn.textContent = 'Copy ID'; }, 1400);
        });
        fileRow.append(copyBtn);
    }

    const stats = element('div', undefined, 'scp-storage-stats');
    const statItem = (label, value) => {
        const box = element('div', undefined, 'scp-storage-stat');
        box.append(element('span', label, 'scp-storage-meta-label'), element('strong', String(value), 'scp-storage-stat-val'));
        return box;
    };
    stats.append(
        statItem('Sessions', sessions.length),
        statItem('Messages', totalMessages),
        statItem('Active session', activeSess?.name || 'None')
    );

    statusCard.append(statusHead, fileRow, stats);
    wrap.append(intro, statusCard);
    return wrap;
}

export function openSessionStorageModal() {
    const modal = byId('scp-storage-modal');
    if (!modal) return;
    byId('scp-sess-panel')?.classList.remove('open');
    byId('scp-sess-trigger')?.classList.remove('open');
    modal.style.display = 'flex';
    bringWindowToFront(modal);
    refreshSessionStorage();
    byId('scp-storage-close')?.focus();
}

function refreshSessionStorage() {
    const pane = byId('scp-storage-modal');
    if (!pane || pane.style.display === 'none') return;
    const fileId = getCurrentSessionFileId();
    const recovery = buildStorageRecoveryRow();
    const archives = buildRecoveryArchiveRows();
    const search = buildFileSearchRow();
    const nodes = [buildStorageOverviewSection(fileId, recovery, archives.length)];
    const issueRows = [recovery, ...archives].filter(Boolean);
    if (issueRows.length) {
        const section = element('div', undefined, 'scp-storage-section');
        section.append(element('div', 'Recovery & unsaved drafts', 'scp-storage-section-title'), ...issueRows);
        nodes.push(section);
    } else {
        const healthy = element('div', undefined, 'scp-storage-ok-banner');
        healthy.append(
            element('span', 'All synced', 'scp-storage-ok-badge'),
            element('span', 'No recovery actions are needed for this chat.', 'scp-storage-ok-text')
        );
        nodes.push(healthy);
    }
    if (search) {
        const advanced = element('details', undefined, 'scp-storage-details');
        if (recovery) advanced.open = true;
        const summary = element('summary', 'Reconnect or find an existing session file', 'scp-storage-details-summary');
        advanced.append(summary, search);
        nodes.push(advanced);
    }
    byId('scp-storage-body').replaceChildren(...nodes);
}

function resetEditor() {
    editor = null;
    byId('scp-pm-editor')?.replaceChildren();
}

async function canDiscard() {
    const draft = editor;
    if (!draft) return true;
    if (draft.saving) return false;
    if (draft.changed() && !await showCustomDialog({
        type: 'confirm', title: 'Discard this draft?', message: 'Your changes to this preset prompt have not been saved.',
    })) return false;
    return editor === draft;
}

export async function closePromptManager() {
    if (!await canDiscard()) return;
    resetEditor();
    byId('scp-pm-modal').style.display = 'none';
    byId('scp-menu-trigger')?.focus();
}

function beginEdit(profile, row) {
    const area = byId('scp-pm-editor');
    const form = element('div', undefined, 'scp-pm-edit-grid');
    const inputs = {};
    const add = (key, label, choices, type = 'text') => {
        const wrap = element('label', undefined, 'scp-pm-edit-field');
        wrap.append(element('span', label));
        const input = element(choices ? 'select' : key === 'content' ? 'textarea' : 'input');
        input.className = key === 'content' ? 'scp-sp-textarea' : 'scp-sp-input';
        if (choices) for (const [value, text] of choices) {
            const option = element('option', text); option.value = value; input.append(option);
        }
        else if (key !== 'content') input.type = type;
        if (type === 'checkbox') input.checked = !!row.settings[key];
        else input.value = key === 'injection_trigger' ? row.settings[key].join(', ') : row.settings[key];
        if (key === 'content') { input.rows = 12; wrap.classList.add('scp-pm-edit-content'); }
        inputs[key] = input;
        if(type==='checkbox'){
            wrap.classList.add('scp-x-switch');const label=wrap.firstChild;label.remove();const track=element('span',undefined,'scp-x-switch-track');track.append(element('span'));wrap.append(input,track,label);
        }else wrap.append(input);
        form.append(wrap);
    };
    add('name', 'Name');
    add('role', 'Role', [['system','System'],['user','User'],['assistant','Assistant']]);
    add('injection_position', 'Position', [['0','Relative'],['1','In-chat @ Depth']]);
    add('injection_depth', 'Depth', null, 'number');
    add('injection_order', 'Order', null, 'number');
    add('injection_trigger', 'Triggers (comma separated; empty = all types)');
    add('enabled', 'Enabled in SillyTavern', null, 'checkbox');
    add('forbid_overrides', 'Forbid overrides', null, 'checkbox');
    add('content', 'Prompt');
    const value = () => Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key,
        input.type === 'checkbox' ? input.checked : ['injection_depth','injection_order','injection_position'].includes(key) ? Number(input.value) :
        key === 'injection_trigger' ? input.value.split(',').map(v => v.trim()).filter(Boolean) : input.value]));
    const target = { profileId: profile.profileId, presetName: profile.presetName, id: row.id };
    const draft = { target, field: inputs.content, changed: () => JSON.stringify(Object.keys(row.settings).map(key => value()[key])) !== JSON.stringify(Object.values(row.settings)),
        activation: getSessionActivationToken(), saving: false };
    editor = draft;
    const note = element('div', '', 'scp-sp-hint'); note.setAttribute('role', 'status');
    const save = button('Save to preset', async () => {
        if (editor !== draft || draft.saving) return;
        const next = value();
        if (!draft.changed()) { resetEditor(); refreshPromptManager(); return; }
        draft.saving = true;
        save.disabled = true; Object.values(inputs).forEach(input => { input.disabled = true; });
        let receipt;
        try {
            receipt=await beginManualJournalChange('native-prompt',profile.presetName+' / '+row.name,{...target,before:row.content,after:next.content,beforeSettings:row.settings,afterSettings:next});
            await writeNativePromptSettings(target, row.settings, next,
                () => editor === draft && draft.activation === getSessionActivationToken());
            finishManualJournalChange(receipt,true);
            if (editor === draft) { resetEditor(); refreshPromptManager(); byId('scp-pm-status').textContent = 'Saved to ' + profile.presetName + '.'; }
        } catch (error) { if(receipt)finishManualJournalChange(receipt,false,error.message);note.textContent = error.message; }
        finally { draft.saving = save.disabled = false; Object.values(inputs).forEach(input => { input.disabled = false; }); }
    });
    const actions = element('div', undefined, 'scp-pm-toolbar');
    actions.append(button('Diff', () => openTextDiffModal('Prompt settings: current -> draft', JSON.stringify(row.settings, null, 2), JSON.stringify(value(), null, 2))),
        save, button('Cancel', async () => { if (await canDiscard()) { resetEditor(); refreshPromptManager(); } }));
    area.replaceChildren(element('strong', 'Edit ' + row.name), form, actions, note);
    enhancePromptEditor(area, inputs.content, profile, row);
    refreshPromptManager(); inputs.name.focus(); area.scrollIntoView?.({ block: 'nearest' });
}

async function savePromptOrder(profile,identifiers){
    const beforeOrder=readNativePromptOrder();if(!beforeOrder)throw new Error('The native prompt order is unavailable.');
    const visibleIds = new Set(profile.rows.filter(row => row.attached).map(row => row.id));
    const visibleOrder = beforeOrder.filter(id => visibleIds.has(id));
    if (identifiers.length === visibleOrder.length && new Set(identifiers).size === visibleOrder.length && identifiers.every(id => visibleIds.has(id))) {
        let index = 0;
        identifiers = beforeOrder.map(id => visibleIds.has(id) ? identifiers[index++] : id);
    }
    const receipt=await beginManualJournalChange('native-prompt',profile.presetName+' / Prompt order',{profileId:profile.profileId,presetName:profile.presetName,id:'__prompt_order__',kind:'order',before:JSON.stringify(beforeOrder),after:JSON.stringify(identifiers),beforeOrder,afterOrder:identifiers});
    try{await writeNativePromptOrder(profile,identifiers,receipt.current);finishManualJournalChange(receipt,true);}catch(error){finishManualJournalChange(receipt,false,error.message);throw error;}
}

export function openPromptManager(promptId = null) {
    const modal = byId('scp-pm-modal');
    if (!modal) return;
    if (modal.style.display === 'none') {
        selectedId = null;
        byId('scp-pm-search').value = '';
        byId('scp-pm-filter').value = 'all';
    }
    modal.style.display = 'flex';
    bringWindowToFront(modal);
    if(promptId)selectedId=promptId;
    refreshPromptManager();
    byId('scp-pm-search')?.focus();
}

export function refreshPromptManager() {
    refreshSessionStorage();
    const modal = byId('scp-pm-modal');
    if (!modal || modal.style.display === 'none') return;
    const profile = readNativePromptProfile();
    const rows = profile.rows;
    const effective = getEffectiveSettings(getCurrentSession());
    const contextEnabled = !!effective.includeSystemPrompt;
    if (editor && (editor.target.profileId !== profile.profileId || editor.target.presetName !== profile.presetName ||
        editor.activation !== getSessionActivationToken() || !rows.some(row => row.id === editor.target.id && row.editable))) resetEditor();
    const title = byId('scp-pm-profile');
    if (title) title.textContent = profile.presetName || 'Active SillyTavern preset';
    byId('scp-pm-scope-note').textContent = profile.presetName ? 'SillyTavern preset · ' + profile.presetName : '';
    const status = byId('scp-pm-status'), list = byId('scp-pm-list');
    list.replaceChildren();
    if (!rows.length) {
        list.append(element('p', profile.reason || 'This preset has no prompts.', 'scp-journal-empty'));
        status.textContent = '';
        return;
    }
    const search = byId('scp-pm-search')?.value.trim().toLowerCase() || '';
    const filter = byId('scp-pm-filter')?.value || 'all';
    const visible = rows.filter(row => (filter !== 'included' || row.enabled) && (filter !== 'excluded' || !row.enabled) &&
        (filter !== 'editable' || row.editable) && [row.name, row.id, row.content].some(value => value?.toLowerCase().includes(search)));
    const entry = visible.find(row => row.id === selectedId) || visible[0];
    status.textContent = profile.reason || `${visible.length} of ${rows.length} prompts \u00b7 Copilot context ${contextEnabled ? 'enabled' : 'disabled in Settings'}. Preset edits affect every chat using it.`;
    if (!entry) { list.append(element('p', 'No prompts match your filters.', 'scp-journal-empty')); return; }
    const library = element('div', undefined, 'scp-pm-library');
    const nav = element('div', undefined, 'scp-pm-nav');
    nav.setAttribute('role', 'group'); nav.setAttribute('aria-label', 'Preset prompts');
    for (const item of visible) {
        const choice = button(item.name || item.id, async () => {
            if (!await canDiscard()) return;
            resetEditor();
            selectedId = item.id; refreshPromptManager();
            list.querySelector('.scp-pm-nav [aria-pressed="true"]')?.focus();
        });
        choice.setAttribute('aria-pressed', String(item === entry));
        const navRow = element('div', undefined, 'scp-pm-nav-row');
        navRow.dataset.promptId = item.id;
        navRow.dataset.enabled = String(item.enabled);
        const key = JSON.stringify(['openai', profile.presetName, item.id]);
        const switchControl = toggle('Copilot context', false, () => {});
        const include = switchControl.querySelector('input');
        include.checked = typeof effective.stPromptControls?.[key]?.included === 'boolean' ? effective.stPromptControls[key].included : item.enabled;
        include.disabled = !contextEnabled;
        include.title = contextEnabled ? 'Send this prompt to Copilot' : 'Enable preset prompt context in Copilot Settings';
        include.setAttribute('aria-label', 'Include ' + item.name + ' in Copilot context');
        include.addEventListener('change', () => {
            const controls = structuredClone(getEffectiveSettings().stPromptControls || {});
            controls[key] = { ...controls[key], included: include.checked };
            if (isActiveSessionReady()) setSessionOverride('stPromptControls', controls);
            else { getSettings().stPromptControls = controls; saveSettings(); }
            refreshPromptManager();
        });
        const meta = element('small', `${item.enabled ? 'ST on' : 'ST off'} · ${item.role} · ~${Math.ceil(item.content.length / 3.5)} tkns`, 'scp-pm-nav-meta');
        choice.append(meta);
        navRow.append(switchControl, choice);
        const handle = button('', () => {});handle.append(icon('grip'));handle.className='scp-pm-drag';handle.title='Drag to reorder SillyTavern prompts. Arrow keys move this prompt.';handle.setAttribute('aria-label','Move '+item.name);
        handle.disabled=!!search||filter!=='all'||!item.attached||!!editor;
        handle.addEventListener('keydown',async event=>{
            if(!['ArrowUp','ArrowDown'].includes(event.key)||handle.disabled)return;event.preventDefault();
            const ids=rows.filter(r=>r.attached).map(r=>r.id),index=ids.indexOf(item.id),next=index+(event.key==='ArrowUp'?-1:1);if(next<0||next>=ids.length)return;
            [ids[index],ids[next]]=[ids[next],ids[index]];try{await savePromptOrder(profile,ids);refreshPromptManager();}catch(error){status.textContent=error.message;}
        });
        if(item.attached)navRow.append(handle);nav.append(navRow);
    }
    const detail = element('article', undefined, 'scp-pm-row');
    detail.dataset.enabled = String(entry.enabled);
    detail.dataset.role = entry.role;
    detail.append(element('strong', entry.name || entry.id), element('div',
        [entry.marker ? 'Dynamic marker' : entry.role, entry.enabled ? 'Enabled in ST' : 'Disabled in ST', entry.settings?.injection_position === 1 ? 'In-chat @ ' + entry.settings.injection_depth : 'Relative', 'Order ' + (entry.settings?.injection_order ?? 100), 'Triggers: ' + (entry.settings?.injection_trigger?.join(', ') || 'all types'), entry.settings?.forbid_overrides ? 'Overrides forbidden' : '', entry.id].filter(Boolean).join(' · '), 'scp-sp-hint'));
    if (entry.reason && !entry.marker) detail.append(element('div', entry.reason, 'scp-sp-hint'));
    detail.append(element('pre', entry.content || (entry.marker ? 'SillyTavern fills this marker when it builds the prompt.' : '(Empty prompt)'), 'scp-pm-text'));
    if ((entry.editable||entry.marker) && entry.settings && !editor) {
        const nativeSwitch=toggle('Enabled in SillyTavern · changes this preset for all chats',entry.enabled,async enabled=>{
            const target={profileId:profile.profileId,presetName:profile.presetName,id:entry.id},next={...entry.settings,enabled};
            const receipt=await beginManualJournalChange('native-prompt',profile.presetName+' / '+entry.name,{...target,before:entry.content,after:entry.content,beforeSettings:entry.settings,afterSettings:next});
            try{await writeNativePromptSettings(target,entry.settings,next,receipt.current);finishManualJournalChange(receipt,true);refreshPromptManager();}catch(error){finishManualJournalChange(receipt,false,error.message);throw error;}
        });detail.append(nativeSwitch);
    }
    if (entry.editable && !editor) {
        const actions = element('div', undefined, 'scp-pm-toolbar');
        actions.append(button('Edit prompt', () => beginEdit(profile, entry)));
        detail.append(actions);
    }
    library.append(nav, detail);
    if(!search&&filter==='all'&&!editor)attachPromptDrag(nav,async ids=>{await savePromptOrder(profile,ids.filter(id=>rows.find(row=>row.id===id)?.attached));refreshPromptManager();});
    list.append(library);
}

export function setupPromptManagerListeners() {
    for (const id of ['scp-pm-modal', 'scp-storage-modal', 'scp-journal-modal']) {
        const modal = byId(id);
        modal?.addEventListener('keydown', event => {
            if (event.key !== 'Tab') return;
            const controls = [...modal.querySelectorAll('button, input, select, textarea, summary, [tabindex="0"]')]
                .filter(el => !el.disabled && el.getClientRects().length);
            const end = event.shiftKey ? controls[0] : controls.at(-1);
            if (end && document.activeElement === end) {
                event.preventDefault();
                (event.shiftKey ? controls.at(-1) : controls[0]).focus();
            }
        });
    }
    byId('scp-pm-refresh')?.addEventListener('click', refreshPromptManager);
    byId('scp-pm-search')?.addEventListener('input', refreshPromptManager);
    byId('scp-pm-filter')?.addEventListener('change', refreshPromptManager);
    const ctx = SillyTavern.getContext(), events = ctx.event_types || {};
    for (const name of ['CONNECTION_PROFILE_LOADED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED', 'OAI_PRESET_CHANGED_AFTER', 'PRESET_CHANGED']) {
        ctx.eventSource?.on(events[name] || name.toLowerCase(), refreshPromptManager);
    }
    byId('scp-open-pm')?.addEventListener('click', openPromptManager);
    byId('scp-sp-open-pm')?.addEventListener('click', () => { closeSettingsPanel(); openPromptManager(); });
    byId('scp-pm-close')?.addEventListener('click', closePromptManager);
    const closeStorage = () => {
        byId('scp-storage-modal').style.display = 'none';
        byId('scp-storage-body').replaceChildren();
        bringWindowToFront();
        byId('scp-sess-trigger')?.focus();
    };
    byId('scp-session-storage-btn')?.addEventListener('click', openSessionStorageModal);
    byId('scp-storage-close')?.addEventListener('click', closeStorage);
    for (const [id, close] of [['scp-pm-modal', closePromptManager], ['scp-storage-modal', closeStorage]]) {
        const modal = byId(id);
        modal?.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
        modal?.addEventListener('click', e => { if (e.target === modal) close(); });
    }
}
