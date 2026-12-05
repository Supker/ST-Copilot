import { el, toggle } from './ui-expansion.js';

export function multiSelectDropdown(label, options = [], { selected = 'all', allLabel = 'All' } = {}) {
    const root = el('details', null, 'scp-x-multi-select');
    root.setAttribute('aria-label', label);
    const summary = el('summary', null, 'scp-x-multi-select-summary'),
        title = el('span', label),
        value = el('span', null, 'scp-x-multi-select-value'),
        panel = el('div', null, 'scp-x-multi-select-options');
    summary.append(title, value);
    root.append(summary, panel);
    let rows = [], selectedIds = new Set(), allSelected = selected === 'all', selectAllFuture = selected === 'all', onChange = null;
    const values = () => [...selectedIds];
    const updateSummary = () => {
        value.textContent = !rows.length ? 'No options' : allSelected ? allLabel : !selectedIds.size ? 'None' :
            selectedIds.size <= 2 ? rows.filter(row => selectedIds.has(row.value)).map(row => row.label).join(' · ') : selectedIds.size + ' selected';
        summary.setAttribute('aria-label', label + ': ' + value.textContent);
    };
    const renderOptions = () => {
        panel.replaceChildren();
        for (const row of rows) {
            const choice = toggle(row.label, selectedIds.has(row.value), checked => {
                if (checked) selectedIds.add(row.value);
                else selectedIds.delete(row.value);
                allSelected = rows.length > 0 && selectedIds.size === rows.length;
                selectAllFuture = allSelected;
                updateSummary();
                onChange?.(values());
            });
            choice.classList.add('scp-x-multi-select-option');
            panel.append(choice);
        }
        updateSummary();
    };
    const control = {
        element: root,
        getSelected: () => new Set(selectedIds),
        setSelected(next, { notify = false } = {}) {
            const wanted = next === 'all' ? new Set(rows.map(row => row.value)) : new Set(next || []);
            selectedIds = new Set(rows.filter(row => wanted.has(row.value)).map(row => row.value));
            allSelected = rows.length > 0 && selectedIds.size === rows.length;
            selectAllFuture = allSelected;
            renderOptions();
            if (notify) onChange?.(values());
        },
        setOptions(next, { notify = false } = {}) {
            const preserveAll = allSelected || selectAllFuture;
            rows = [...new Map((next || []).map(option => {
                const [value, text] = Array.isArray(option) ? option : [option.value, option.label];
                return [String(value), { value: String(value), label: String(text) }];
            })).values()];
            selectedIds = preserveAll ? new Set(rows.map(row => row.value)) : new Set(rows.filter(row => selectedIds.has(row.value)).map(row => row.value));
            allSelected = rows.length > 0 && selectedIds.size === rows.length;
            selectAllFuture = preserveAll;
            renderOptions();
            if (notify) onChange?.(values());
        },
        onChange(callback) { onChange = callback; },
    };
    control.setOptions(options);
    if (selected !== 'all') control.setSelected(selected);
    return control;
}
