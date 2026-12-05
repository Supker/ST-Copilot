import { escHtml } from './util-dom.js';
import { _dbgAdd } from './util-debug.js';

export function computeLCS(a, b) {
    const m = a.length, n = b.length;
    if (m === 0 || n === 0) return[];
    let prefix = 0;
    while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (suffix < m - prefix && suffix < n - prefix && a[m - suffix - 1] === b[n - suffix - 1]) suffix++;
    const leftEnd = m - suffix, rightEnd = n - suffix;
    const leftLength = leftEnd - prefix, rightLength = rightEnd - prefix;
    const middle = [];
    const cellLimit = 1_000_000;
    if (leftLength && rightLength && leftLength * rightLength <= cellLimit) {
        const dp = Array.from({ length: leftLength + 1 }, () => new Uint32Array(rightLength + 1));
        for (let i = 1; i <= leftLength; i++)
            for (let j = 1; j <= rightLength; j++)
                dp[i][j] = a[prefix + i - 1] === b[prefix + j - 1]
                    ? dp[i - 1][j - 1] + 1
                    : Math.max(dp[i - 1][j], dp[i][j - 1]);
        let i = leftLength, j = rightLength;
        while (i > 0 && j > 0) {
            if (a[prefix + i - 1] === b[prefix + j - 1]) { middle.push([prefix + i - 1, prefix + j - 1]); i--; j--; }
            else if (dp[i - 1][j] > dp[i][j - 1]) i--;
            else j--;
        }
        middle.reverse();
    } else if (leftLength && rightLength) {
        const uniquePositions = (items, start, end) => {
            const positions = new Map();
            for (let i = start; i < end; i++) {
                const value = items[i];
                if (positions.has(value)) positions.set(value, -1);
                else positions.set(value, i);
            }
            for (const [value, index] of positions) if (index < 0) positions.delete(value);
            return positions;
        };
        const rightPositions = uniquePositions(b, prefix, rightEnd);
        const candidates = [];
        for (const [value, index] of uniquePositions(a, prefix, leftEnd)) {
            const other = rightPositions.get(value);
            if (other !== undefined) candidates.push([index, other]);
        }
        const tails = [], tailIndices = [], previous = new Int32Array(candidates.length).fill(-1);
        for (let i = 0; i < candidates.length; i++) {
            const value = candidates[i][1];
            let low = 0, high = tails.length;
            while (low < high) {
                const mid = (low + high) >>> 1;
                if (tails[mid] < value) low = mid + 1; else high = mid;
            }
            tails[low] = value;
            previous[i] = low ? tailIndices[low - 1] : -1;
            tailIndices[low] = i;
        }
        if (tailIndices.length) {
            let index = tailIndices.at(-1);
            while (index >= 0) { middle.push(candidates[index]); index = previous[index]; }
            middle.reverse();
        }
    }
    const result = [];
    for (let i = 0; i < prefix; i++) result.push([i, i]);
    result.push(...middle);
    for (let i = suffix; i > 0; i--) result.push([m - i, n - i]);
    return result;
}

export function computeLineDiff(original, modified) {
    const a = original ? original.replace(/\r\n/g, '\n').split('\n') : [];
    const b = modified ? modified.replace(/\r\n/g, '\n').split('\n') : [];
    const lcs = computeLCS(a, b);
    const result =[];
    let ai = 0, bi = 0, li = 0;
    while (ai < a.length || bi < b.length) {
        if (li < lcs.length) {
            while (ai < lcs[li][0]) result.push({ type: 'removed', text: a[ai++] });
            while (bi < lcs[li][1]) result.push({ type: 'added', text: b[bi++] });
            result.push({ type: 'unchanged', text: a[ai++] });
            bi++; li++;
        } else {
            while (ai < a.length) result.push({ type: 'removed', text: a[ai++] });
            while (bi < b.length) result.push({ type: 'added', text: b[bi++] });
        }
    }
    return result;
}

export function highlightInlineDiff(oldLine, newLine) {
    const tokenize = s => s.match(/[\w]+|[^\w\s]+|\s+/g) || [];
    const a = tokenize(oldLine);
    const b = tokenize(newLine);
    const lcs = computeLCS(a, b);
    let ai = 0, bi = 0, li = 0;
    let oldHtml = '', newHtml = '';

    const wrapSegment = (text, type) => {
        if (!text) return '';
        return `<span class="scp-diff-word-${type}">${escHtml(text)}</span>`;
    };

    while (ai < a.length || bi < b.length) {
        if (li < lcs.length) {
            let r = '', ad = '';
            while (ai < lcs[li][0]) r += a[ai++];
            while (bi < lcs[li][1]) ad += b[bi++];

            oldHtml += wrapSegment(r, 'rem');
            newHtml += wrapSegment(ad, 'add');

            const match = escHtml(a[ai]);
            oldHtml += match; newHtml += match;
            ai++; bi++; li++;
        } else {
            let r = '', ad = '';
            while (ai < a.length) r += a[ai++];
            while (bi < b.length) ad += b[bi++];

            oldHtml += wrapSegment(r, 'rem');
            newHtml += wrapSegment(ad, 'add');
        }
    }
    return { oldHtml, newHtml };
}

export function processDiffLinesForInline(diffLines) {
    const result =[];
    let i = 0;
    while (i < diffLines.length) {
        if (diffLines[i].type === 'removed') {
            let remStart = i;
            while (i < diffLines.length && diffLines[i].type === 'removed') i++;
            let remEnd = i;

            let addStart = i;
            while (i < diffLines.length && diffLines[i].type === 'added') i++;
            let addEnd = i;

            const remLines = diffLines.slice(remStart, remEnd);
            const addLines = diffLines.slice(addStart, addEnd);

            let maxLen = Math.max(remLines.length, addLines.length);
            for (let j = 0; j < maxLen; j++) {
                if (j < remLines.length && j < addLines.length) {
                    const { oldHtml, newHtml } = highlightInlineDiff(remLines[j].text, addLines[j].text);
                    result.push({ type: 'removed', html: oldHtml });
                    result.push({ type: 'added', html: newHtml });
                } else if (j < remLines.length) {
                    result.push({ type: 'removed', html: escHtml(remLines[j].text) });
                } else {
                    result.push({ type: 'added', html: escHtml(addLines[j].text) });
                }
            }
        } else if (diffLines[i].type === 'added') {
            result.push({ type: 'added', html: escHtml(diffLines[i].text) });
            i++;
        } else {
            result.push({ type: 'unchanged', html: escHtml(diffLines[i].text) });
            i++;
        }
    }
    return result;
}

export function renderDiffUnified(diffLines) {
    if (!diffLines.length) return '<div style="padding:20px;color:var(--scp-text-muted);text-align:center">No changes to display</div>';
    const processed = processDiffLinesForInline(diffLines);
    return `<div class="scp-diff-unified">${processed.map(l => {
        const cls = l.type === 'added' ? 'scp-diff-add' : l.type === 'removed' ? 'scp-diff-rem' : 'scp-diff-ctx';
        const pfx = l.type === 'added' ? '+' : l.type === 'removed' ? '-' : ' ';
        return `<div class="${cls}"><span class="scp-diff-pfx">${pfx}</span>${l.html}</div>`;
    }).join('')}</div>`;
}

export function renderDiffSplit(original, modified) {
    const a = original ? original.replace(/\r\n/g, '\n').split('\n') : [];
    const b = modified ? modified.replace(/\r\n/g, '\n').split('\n') : [];
    const lcs = computeLCS(a, b);
    const rows =[];
    let ai = 0, bi = 0, li = 0;

    const processMismatch = (startA, endA, startB, endB) => {
        const remLines = [], addLines =[];
        let currAi = startA, currBi = startB;
        while (currAi < endA) remLines.push(a[currAi++]);
        while (currBi < endB) addLines.push(b[currBi++]);

        const maxLen = Math.max(remLines.length, addLines.length);
        for (let j = 0; j < maxLen; j++) {
            let htmlA = '', htmlB = '', clsA = '', clsB = '';
            if (j < remLines.length && j < addLines.length) {
                const { oldHtml, newHtml } = highlightInlineDiff(remLines[j], addLines[j]);
                htmlA = oldHtml; htmlB = newHtml;
                clsA = 'scp-diff-rem'; clsB = 'scp-diff-add';
            } else if (j < remLines.length) {
                htmlA = escHtml(remLines[j]); clsA = 'scp-diff-rem';
            } else if (j < addLines.length) {
                htmlB = escHtml(addLines[j]); clsB = 'scp-diff-add';
            }
            rows.push(`<tr><td class="${clsA}">${htmlA}</td><td class="${clsB}">${htmlB}</td></tr>`);
        }
    };

    while (ai < a.length || bi < b.length) {
        if (li < lcs.length) {
            processMismatch(ai, lcs[li][0], bi, lcs[li][1]);
            ai = lcs[li][0]; bi = lcs[li][1];
            rows.push(`<tr class="scp-diff-ctx"><td>${escHtml(a[ai++])}</td><td>${escHtml(b[bi++])}</td></tr>`);
            li++;
        } else {
            processMismatch(ai, a.length, bi, b.length);
            ai = a.length; bi = b.length;
        }
    }
    return `<table class="scp-diff-split-table"><thead><tr><th>Original</th><th>Modified</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function stableJson(value) {
    if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
    if (value && typeof value === 'object')
        return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
    return JSON.stringify(value);
}

const propertyLabels = {
    content: 'Content', enabled: 'Enabled', order: 'Order', position: 'Position',
    name: 'Name', comment: 'Name / Comment', role: 'Role', depth: 'Depth',
    injection_depth: 'Depth', injection_order: 'Injection order', injection_position: 'Injection position',
    injection_trigger: 'Generation triggers', generationTriggers: 'Generation triggers',
    excludeRecursion: 'Non-recursable', preventRecursion: 'Prevent further recursion',
    delayUntilRecursion: 'Delay until recursion', constant: 'Constant activation',
    trigger: 'Activation trigger', vectorized: 'Vectorized activation',
    key: 'Primary keywords', keysecondary: 'Secondary keywords', triggers: 'Triggers',
    forbid_overrides: 'Prevent overrides', scanDepth: 'Scan depth',
    caseSensitive: 'Case sensitive', matchWholeWords: 'Whole words',
    useProbability: 'Use probability', probability: 'Probability',
    ignoreBudget: 'Ignore budget', groupOverride: 'Prioritize in group', groupWeight: 'Group weight',
    sticky: 'Sticky', cooldown: 'Cooldown', delay: 'Delay',
};
const propertyKey = path => String(path || '').split('.').at(-1);
const propertyStatus = change => change.before === undefined ? 'Added' : change.after === undefined ? 'Removed' : '';
const emptyPropertyChange = change => (change.before === undefined && change.after === '') || (change.after === undefined && change.before === '');
const propertyHeading = change => `<div class="scp-diff-property-name" data-property="${escHtml(change.path)}" title="${escHtml(change.path)}">${escHtml(Object.hasOwn(propertyLabels, propertyKey(change.path)) ? propertyLabels[propertyKey(change.path)] : change.path)}${propertyStatus(change) ? `<small class="scp-diff-status">${propertyStatus(change)}</small>` : ''}</div>`;
const emptyPropertyValues = change => `<div class="scp-diff-property-values"><pre class="scp-diff-rem scp-diff-text-content">${change.before === undefined ? '(missing)' : '(empty text)'}</pre><pre class="scp-diff-add scp-diff-text-content">${change.after === undefined ? '(missing)' : '(empty text)'}</pre></div>`;
function displayJsonValue(value, path = '') {
    if (value === undefined) return '(missing)';
    if (typeof value === 'boolean') return value ? 'On' : 'Off';
    const key = propertyKey(path);
    if (key === 'position' && Number.isInteger(value)) return ['Before character','After character','Before Author’s Note','After Author’s Note','In-chat','Before examples','After examples','Outlet'][value] ?? String(value);
    if (key === 'injection_position' && Number.isInteger(value)) return ['Relative','In-chat'][value] ?? String(value);
    if (key === 'role' && Number.isInteger(value)) return ['System','User','Assistant'][value] ?? String(value);
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
}

export function computeStructuredDiff(originalText, modifiedText) {
    let before, after;
    try { before = JSON.parse(originalText); after = JSON.parse(modifiedText); }
    catch { return null; }
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return null;
    const changes = [];
    const add = (path, oldValue, newValue) => {
        if (stableJson(oldValue) !== stableJson(newValue)) changes.push({ path: path || '(root)', before: oldValue, after: newValue });
    };
    const walk = (oldValue, newValue, path) => {
        if (stableJson(oldValue) === stableJson(newValue)) return;
        if (Array.isArray(oldValue) && Array.isArray(newValue)) {
            const keyed = list => list.every(item => item && typeof item === 'object' && !Array.isArray(item) &&
                (typeof item.identifier === 'string' || typeof item.id === 'string')) &&
                new Set(list.map(item => item.identifier ?? item.id)).size === list.length;
            if (keyed(oldValue) && keyed(newValue)) {
                const keyOf = item => item.identifier ?? item.id;
                const oldKeys = oldValue.map(keyOf), newKeys = newValue.map(keyOf);
                if (stableJson(oldKeys) !== stableJson(newKeys)) add(path ? `${path}.order` : 'order', oldKeys, newKeys);
                const oldMap = new Map(oldValue.map(item => [keyOf(item), item]));
                const newMap = new Map(newValue.map(item => [keyOf(item), item]));
                for (const key of [...new Set([...oldKeys, ...newKeys])].sort())
                    walk(oldMap.get(key), newMap.get(key), `${path}[${key}]`);
                return;
            }
            add(path, oldValue, newValue);
            return;
        }
        const oldObject = oldValue && typeof oldValue === 'object' && !Array.isArray(oldValue);
        const newObject = newValue && typeof newValue === 'object' && !Array.isArray(newValue);
        if (oldObject && newObject) {
            for (const key of [...new Set([...Object.keys(oldValue), ...Object.keys(newValue)])].sort())
                walk(Object.hasOwn(oldValue, key) ? oldValue[key] : undefined, Object.hasOwn(newValue, key) ? newValue[key] : undefined, path ? `${path}.${key}` : key);
            return;
        }
        add(path, oldValue, newValue);
    };
    walk(before, after, '');
    return changes;
}

export function renderStructuredDiffSplit(changes) {
    if (!changes.length) return '<div style="padding:20px;color:var(--scp-text-muted);text-align:center">No changes to display</div>';
    return `<div class="scp-diff-semantic">${changes.map(change => {
        const before = change.before === undefined ? '' : displayJsonValue(change.before, change.path);
        const after = change.after === undefined ? '' : displayJsonValue(change.after, change.path);
        const body = emptyPropertyChange(change) ? emptyPropertyValues(change) : typeof change.before === 'string' || typeof change.after === 'string'
            ? renderDiffSplit(before, after)
            : `<div class="scp-diff-property-values"><pre class="scp-diff-rem scp-diff-text-content">${escHtml(before)}</pre><pre class="scp-diff-add scp-diff-text-content">${escHtml(after)}</pre></div>`;
        return `<section class="scp-diff-property">${propertyHeading(change)}${body}</section>`;
    }).join('')}</div>`;
}

export function renderStructuredDiffUnified(changes) {
    if (!changes.length) return '<div style="padding:20px;color:var(--scp-text-muted);text-align:center">No changes to display</div>';
    return `<div class="scp-diff-unified scp-diff-semantic">${changes.map(change => {
        if (emptyPropertyChange(change)) return `<section class="scp-diff-property">${propertyHeading(change)}${emptyPropertyValues(change)}</section>`;
        if (typeof change.before === 'string' || typeof change.after === 'string')
            return `<section class="scp-diff-property">${propertyHeading(change)}${renderDiffUnified(computeLineDiff(change.before ?? '', change.after ?? ''))}</section>`;
        const rows = [propertyHeading(change)];
        if (change.before !== undefined) rows.push(`<div class="scp-diff-rem"><span class="scp-diff-pfx">-</span><pre class="scp-diff-text-content">${escHtml(displayJsonValue(change.before, change.path))}</pre></div>`);
        if (change.after !== undefined) rows.push(`<div class="scp-diff-add"><span class="scp-diff-pfx">+</span><pre class="scp-diff-text-content">${escHtml(displayJsonValue(change.after, change.path))}</pre></div>`);
        return `<section class="scp-diff-property">${rows.join('')}</section>`;
    }).join('')}</div>`;
}

export function openTextDiffModal(title, originalText, newText) {
    _dbgAdd('LB_DIFF_MODAL_TOGGLE', { title });

    const modal = document.getElementById('scp-diff-modal');
    if (!modal) return;
    const previousFocus = document.activeElement;
    const close = () => { modal.style.display = 'none'; previousFocus?.focus?.(); };
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', title);
    const closeButton = document.getElementById('scp-diff-close');
    if (closeButton) closeButton.onclick = close;
    modal.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === 'Tab') {
            const controls = [...modal.querySelectorAll('button,input,select,textarea,[tabindex="0"]')].filter(node=>!node.disabled&&node.getClientRects().length);
            if (document.activeElement === (event.shiftKey ? controls[0] : controls.at(-1))) {
                event.preventDefault(); (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
            }
        }
    };

    const structured = computeStructuredDiff(originalText, newText);
    const diffLines = computeLineDiff(originalText, newText);
    const titleEl = modal.querySelector('.scp-diff-modal-title');
    if (titleEl) titleEl.textContent = title;

    const body = document.getElementById('scp-diff-body');
    if (body) body.innerHTML = structured ? renderStructuredDiffSplit(structured) : renderDiffSplit(originalText, newText);

    modal.querySelectorAll('[data-diff-tab]').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.diffTab === 'split');
        tab.onclick = () => {
            modal.querySelectorAll('[data-diff-tab]').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            if (body) {
                body.innerHTML = structured
                    ? (tab.dataset.diffTab === 'split' ? renderStructuredDiffSplit(structured) : renderStructuredDiffUnified(structured))
                    : (tab.dataset.diffTab === 'split' ? renderDiffSplit(originalText, newText) : renderDiffUnified(diffLines));
            }
        };
    });
    // Nested manager/journal previews must be above their originating modal.
    document.body?.appendChild(modal);
    modal.style.display = 'flex';
    closeButton?.focus();
    import('../ui/ui-window.js').then(m => m.bringWindowToFront());
}
