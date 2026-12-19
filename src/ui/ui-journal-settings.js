import { snapshotPlan } from '../features/feature-journal-policy.js';
import { getSettings, saveSettings, getChangeJournal, persistChangeJournal, isChangeProposalOperationLive } from '../session.js';
import { isIndexedDbJournalAvailable } from '../features/feature-local-journal.js';

export function createJournalSettingsPanel() {
    const details = document.createElement('details');
    details.className = 'scp-journal-prefs';
    details.dataset.journalField = 'prefs';

    const summary = document.createElement('summary');
    summary.innerHTML = '<i class="fa-solid fa-sliders"></i> Undo settings ';
    const usage = document.createElement('span');
    usage.className = 'scp-journal-usage';
    usage.dataset.journalField = 'usage';
    summary.appendChild(usage);

    const grid = document.createElement('div');
    grid.className = 'scp-retention-grid';

    const makeSelect = (labelText, field, options) => {
        const label = document.createElement('label');
        label.textContent = labelText;
        const select = document.createElement('select');
        select.className = 'scp-sp-select';
        select.dataset.journalField = field;
        for (const [value, text] of options) {
            const opt = document.createElement('option');
            opt.value = String(value);
            opt.textContent = text;
            select.appendChild(opt);
        }
        label.appendChild(select);
        return label;
    };

    const daysLabel = makeSelect('Keep snapshots', 'days', [
        [0, 'No time limit'],
        [7, '7 days'],
        [30, '30 days'],
        [90, '90 days'],
    ]);
    const sizeLabel = makeSelect('Space per session', 'size', [
        [0, 'No size limit'],
        [1, '1 MB'],
        [5, '5 MB'],
        [10, '10 MB'],
        [25, '25 MB'],
    ]);

    const undoLabel = document.createElement('label');
    undoLabel.className = 'scp-undo-toggle';
    const undoCheck = document.createElement('input');
    undoCheck.type = 'checkbox';
    undoCheck.dataset.journalField = 'undo';
    undoLabel.append(undoCheck, ' Save Undo for new edits');

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'scp-action-btn';
    saveBtn.dataset.journalField = 'save';
    saveBtn.textContent = 'Save settings';

    grid.append(daysLabel, sizeLabel, undoLabel, saveBtn);

    const headerRow = document.createElement('div');
    headerRow.className = 'scp-journal-prefs-meta';
    const storageBadge = document.createElement('span');
    storageBadge.className = 'scp-journal-storage-badge';
    storageBadge.textContent = isIndexedDbJournalAvailable()
        ? 'Storage: IndexedDB'
        : 'Storage: Browser localStorage';
    const usageClone = document.createElement('span');
    usageClone.className = 'scp-journal-usage';
    usageClone.dataset.journalField = 'usage-inline';
    headerRow.append(storageBadge, usageClone);

    const policy = document.createElement('p');
    policy.className = 'scp-journal-policy';
    policy.dataset.journalField = 'policy';
    policy.setAttribute('role', 'status');
    policy.textContent = 'Limits apply to completed snapshots across sessions on save. Older snapshots lose Diff and Undo. Pending edits stay intact.';

    details.append(summary, headerRow, grid, policy);
    return details;
}

export function journalSettings(session, current, refresh, root = null) {
    const field = id =>
        (root?.querySelector?.(`[data-journal-field="${id}"]`)) ||
        document.getElementById('scp-journal-' + id);
    const panel = field('prefs');
    if (!panel || !session) return;
    const days = field('days'), size = field('size'), undo = field('undo');
    const save = field('save'), status = field('policy');
    if (!days || !size || !undo || !save || !status) return;
    const usageEl = field('usage');
    const usageInlineEl = field('usage-inline');
    const settings = getSettings(), saved = settings.journalPolicy || {};
    const policy = () => ({ days: Number(days.value), mb: Number(size.value), undo: undo.checked });
    days.value = String(saved.days || 0);
    size.value = String(saved.mb || 0);
    undo.checked = saved.undo !== false;
    const preview = () => {
        const { total, expired } = snapshotPlan(getChangeJournal(session), policy(), Date.now(), isChangeProposalOperationLive);
        const usageText = (total / 1048576).toFixed(2) + ' MB in this session';
        if (usageEl) usageEl.textContent = usageText;
        if (usageInlineEl) usageInlineEl.textContent = usageText;
        status.textContent = expired.length
            ? expired.length + ' saved snapshots will lose Diff and Undo in this session. Pending changes are protected.'
            : 'Limits apply to completed snapshots in each session when saved. Pending changes are protected.';
        save.textContent = expired.length ? 'Save and remove ' + expired.length : 'Save settings';
        return expired.length;
    };
    days.onchange = size.onchange = undo.onchange = preview;
    preview();
    save.onclick = async () => {
        if (!current() || save.disabled) return;
        const count = preview();
        if (count && !window.confirm('Remove ' + count + ' Undo snapshots here and apply these limits to other sessions on their next save? This cannot be undone.')) return;
        const old = settings.journalPolicy;
        settings.journalPolicy = policy();
        save.disabled = true;
        try {
            if (count && !await persistChangeJournal(session)) throw new Error('Journal save failed. Your previous limits were restored.');
            saveSettings();
            if (current()) {
                refresh();
                status.textContent = 'Settings saved. ' + (undo.checked ? 'Undo is on.' : 'New changes will have no Undo.');
            }
        } catch (error) {
            settings.journalPolicy = old;
            status.textContent = error.message;
        } finally { save.disabled = false; }
    };
}
