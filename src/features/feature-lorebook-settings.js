import { el, input, select, field } from '../ui/ui-expansion.js';
export const LOREBOOK_SETTINGS = [
    'position',
    'outletName',
    'order',
    'trigger',
    'excludeRecursion',
    'preventRecursion',
    'delayUntilRecursion',
    'depth',
    'role',
    'selectiveLogic',
    'keysecondary',
    'scanDepth',
    'caseSensitive',
    'matchWholeWords',
    'useProbability',
    'probability',
    'generationTriggers',
    'ignoreBudget',
    'groupOverride',
    'groupWeight',
    'sticky',
    'cooldown',
    'delay',
    'characterFilter',
];
export const LOREBOOK_INSTRUCTIONS = `Native SillyTavern entry settings (omit unmodified fields):
- position: 0 Before Char, 1 After Char, 2 Before Author's Note, 3 After Author's Note, 4 In-chat at Depth, 5 Before Examples, 6 After Examples, 7 Outlet (set outlet_name).
- order: insertion priority (higher evaluated first; assembled in ascending order within a position).
- depth & role (used when position=4): depth default 4; role is 0 System, 1 User, 2 Assistant.
- trigger: "selective" (keyword driven), "constant" (always active), or "vectorized" (semantic activation).
- triggers vs generationTriggers: triggers = primary keywords; generationTriggers = generation filter array (normal, continue, impersonate, swipe, regenerate, quiet).
- keysecondary + selectiveLogic: 0 AND ANY, 1 NOT ALL, 2 NOT ANY, 3 AND ALL (checked after primary keyword match).
- Recursion: excludeRecursion (non-recursable), preventRecursion (content won't trigger other entries), delayUntilRecursion (0/false = off, positive integer = recursion level). Sticky entries follow native recursion rules.
- probability: 0–100 activation chance (%).
- Inclusion groups & budget: group, groupOverride, groupWeight, ignoreBudget; timed effects: sticky, cooldown, delay.
- Matching overrides: scanDepth, caseSensitive, matchWholeWords (null inherits global setting; regex keys override normal text matching).
- Preserve all fields not intentionally changed, including unknown extension settings. Graph relations never change activation rules.`;
export function patchLorebookSettings(entry, change) {
    for (const key of LOREBOOK_SETTINGS) {
        if (!Object.hasOwn(change, key)) continue;
        const value = change[key];
        if (key === 'trigger') {
            if (!['selective', 'constant', 'vectorized'].includes(value)) throw new Error('Invalid lorebook trigger.');
            entry.constant = value === 'constant';
            entry.vectorized = value === 'vectorized';
            entry.selective = true;
            continue;
        }
        if (key === 'characterFilter') {
            if (value === null || value === undefined) {
                delete entry.characterFilter;
                continue;
            }
            if (typeof value !== 'object' || Array.isArray(value)) {
                throw new Error('Invalid character filter.');
            }
            if (value.isExclude !== undefined && typeof value.isExclude !== 'boolean') {
                throw new Error('Invalid character filter exclusion flag.');
            }
            if (value.names !== undefined && (!Array.isArray(value.names) || value.names.some((v) => typeof v !== 'string'))) {
                throw new Error('Invalid character filter names list.');
            }
            if (value.tags !== undefined && (!Array.isArray(value.tags) || value.tags.some((v) => typeof v !== 'string'))) {
                throw new Error('Invalid character filter tags list.');
            }
            const isExclude = !!value.isExclude;
            const names = [...new Set((value.names || []).map((v) => v.trim()).filter(Boolean))];
            const tags = [...new Set((value.tags || []).map((v) => v.trim()).filter(Boolean))];
            if (!isExclude && !names.length && !tags.length) {
                delete entry.characterFilter;
            } else {
                entry.characterFilter = { isExclude, names, tags };
            }
            continue;
        }
        if (key === 'outletName') {
            if (typeof value !== 'string') throw new Error('Invalid outlet name.');
            entry.outletName = value.trim();
            continue;
        }
        if (key === 'position' && (!Number.isInteger(value) || value < 0 || value > 7))
            throw new Error('Position must be 0–7.');
        if (key === 'role' && ![0, 1, 2].includes(value)) throw new Error('Role must be 0, 1 or 2.');
        if (key === 'selectiveLogic' && ![0, 1, 2, 3].includes(value))
            throw new Error('Invalid secondary keyword logic.');
        if (
            [
                'order',
                'depth',
                'delayUntilRecursion',
                'scanDepth',
                'probability',
                'groupWeight',
                'sticky',
                'cooldown',
                'delay',
            ].includes(key) &&
            value !== null &&
            !(key === 'delayUntilRecursion' && typeof value === 'boolean') &&
            (!Number.isInteger(value) || value < 0 || value > 100000)
        )
            throw new Error('Invalid numeric lorebook setting: ' + key);
        if (key === 'probability' && value > 100) throw new Error('Probability must be 0–100.');
        if (
            ['excludeRecursion', 'preventRecursion', 'useProbability', 'ignoreBudget', 'groupOverride'].includes(key) &&
            typeof value !== 'boolean'
        )
            throw new Error('Invalid boolean lorebook setting: ' + key);
        if (['caseSensitive', 'matchWholeWords'].includes(key) && value !== null && typeof value !== 'boolean')
            throw new Error('Invalid matching option: ' + key);
        if (
            ['keysecondary', 'generationTriggers'].includes(key) &&
            (!Array.isArray(value) || value.some((v) => typeof v !== 'string'))
        )
            throw new Error('Invalid keyword/trigger array.');
        entry[key === 'generationTriggers' ? 'triggers' : key] = structuredClone(value);
        if (key === 'probability' && !Object.hasOwn(change, 'useProbability')) {
            entry.useProbability = true;
        }
    }
    return entry;
}
export function lorebookSettingsControls(base, change, { proposal = false } = {}) {
    const wrap = el('div', null, 'scp-x-split');
    const specs = [
        [
            'position',
            'Position',
            [
                [0, 'Before character'],
                [1, 'After character'],
                [2, 'Before Author’s Note'],
                [3, 'After Author’s Note'],
                [4, 'In-chat at depth'],
                [5, 'Before examples'],
                [6, 'After examples'],
                [7, 'Outlet'],
            ],
        ],
        ['outletName', 'Outlet name'],
        ['order', 'Insertion order'],
        [
            'trigger',
            'Strategy',
            [
                ['selective', 'Normal (keywords)'],
                ['constant', 'Constant'],
                ['vectorized', 'Vectorized'],
            ],
        ],
        ['depth', 'In-chat depth'],
        [
            'role',
            'In-chat role',
            [
                [0, 'System'],
                [1, 'User'],
                [2, 'Assistant'],
            ],
        ],
        [
            'excludeRecursion',
            'Non-recursable',
            [
                ['false', 'Disabled'],
                ['true', 'Enabled'],
            ],
        ],
        [
            'preventRecursion',
            'Prevent further recursion',
            [
                ['false', 'Disabled'],
                ['true', 'Enabled'],
            ],
        ],
        ['delayUntilRecursion', 'Delay until recursion (0 = off)'],
        [
            'selectiveLogic',
            'Secondary key logic',
            [
                [0, 'AND ANY'],
                [1, 'NOT ALL'],
                [2, 'NOT ANY'],
                [3, 'AND ALL'],
            ],
        ],
        ['keysecondary', 'Secondary keys (comma separated)'],
        ['scanDepth', 'Scan depth (empty = global)'],
        [
            'caseSensitive',
            'Case sensitive',
            [
                ['', 'Use global'],
                ['false', 'No'],
                ['true', 'Yes'],
            ],
        ],
        [
            'matchWholeWords',
            'Whole words',
            [
                ['', 'Use global'],
                ['false', 'No'],
                ['true', 'Yes'],
            ],
        ],
        ['probability', 'Trigger % (0–100)'],
    ];

    const fieldWraps = new Map();
    const resolveEffectivePos = () => {
        if (Object.hasOwn(change, 'position')) return Number(change.position);
        if (proposal && (change.outlet === true || String(change.outlet_name || '').trim())) return 7;
        return Number(base.position ?? 0);
    };
    const updateConditionalVisibility = () => {
        const effPos = resolveEffectivePos();
        const showDepth = effPos === 4 || (proposal && (Object.hasOwn(change, 'depth') || Object.hasOwn(change, 'role')));
        const showOutlet = effPos === 7 || (proposal && (change.outlet === true || Object.hasOwn(change, 'outletName') || String(change.outlet_name || '').trim() !== ''));
        for (const k of ['depth', 'role']) {
            const w = fieldWraps.get(k);
            if (w) w.style.display = showDepth ? '' : 'none';
        }
        const ow = fieldWraps.get('outletName');
        if (ow) ow.style.display = showOutlet ? '' : 'none';
    };

    const getDefault = (key) => {
        if (key === 'order' || key === 'probability') return 100;
        if (key === 'depth') return 4;
        if (key === 'excludeRecursion' || key === 'preventRecursion') return false;
        if (key === 'keysecondary') return [];
        if (key === 'outletName' || key === 'scanDepth' || key === 'caseSensitive' || key === 'matchWholeWords') return '';
        return 0;
    };

    for (const [key, label, options] of specs) {
        const hasChangeKey =
            key === 'outletName'
                ? Object.hasOwn(change, 'outletName') || (proposal && Object.hasOwn(change, 'outlet_name'))
                : key === 'trigger'
                  ? Object.hasOwn(change, 'trigger') || (proposal && Object.hasOwn(change, 'constant'))
                  : key === 'position'
                    ? Object.hasOwn(change, 'position') || (proposal && change.outlet === true)
                    : Object.hasOwn(change, key);

        let value;
        if (hasChangeKey) {
            if (key === 'outletName') value = change.outletName ?? change.outlet_name ?? '';
            else if (key === 'trigger') value = Object.hasOwn(change, 'trigger') ? change.trigger : (change.constant ? 'constant' : 'selective');
            else if (key === 'position') value = Object.hasOwn(change, 'position') ? change.position : 7;
            else value = change[key];
        } else if (key === 'trigger') {
            value = base.constant ? 'constant' : base.vectorized ? 'vectorized' : 'selective';
        } else if (key === 'outletName') {
            value = base.outletName ?? base.outlet_name ?? '';
        } else {
            value = base[key] ?? getDefault(key);
        }

        if (key === 'delayUntilRecursion' && typeof value === 'boolean') {
            value = value ? 1 : 0;
        }
        if ((key === 'scanDepth' || key === 'caseSensitive' || key === 'matchWholeWords') && value === null) {
            value = '';
        }

        const isText = key === 'keysecondary' || key === 'outletName';
        const node = options
            ? select(
                  proposal ? [['__keep', 'Keep original'], ...options] : options,
                  proposal && !hasChangeKey ? '__keep' : String(value),
              )
            : input(Array.isArray(value) ? value.join(', ') : value, isText ? 'text' : 'number');
        if (!options && proposal && !hasChangeKey) {
            node.value = '';
            node.placeholder = key === 'outletName' ? 'Outlet macro name…' : 'Keep original';
        }
        if (key === 'probability') {
            node.min = '0';
            node.max = '100';
        }
        node.dataset.setting = key;
        if (['excludeRecursion', 'preventRecursion', 'delayUntilRecursion'].includes(key)) {
            node.title = 'Recursion: excludeRecursion (non-recursable), preventRecursion (content won’t trigger other entries), delayUntilRecursion (0 = off, >0 = recursion level).';
        }
        node.addEventListener('change', () => {
            if (node.value === '__keep') {
                delete change[key];
                if (proposal && key === 'position') {
                    delete change.outlet;
                    delete change.outlet_name;
                    delete change.outletName;
                }
                if (proposal && key === 'trigger') delete change.constant;
                updateConditionalVisibility();
                return;
            }
            if (key === 'keysecondary') {
                change[key] = node.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
            } else if (key === 'outletName') {
                const trimmed = node.value.trim();
                if (proposal) {
                    change.outlet_name = trimmed;
                    change.outletName = trimmed;
                    if (trimmed) change.outlet = true;
                } else {
                    change.outletName = trimmed;
                }
            } else if (key === 'trigger') {
                change[key] = node.value;
                if (proposal) change.constant = node.value === 'constant';
            } else if (node.value === 'true' || node.value === 'false') {
                change[key] = node.value === 'true';
            } else if (node.value === '' && ['scanDepth', 'caseSensitive', 'matchWholeWords'].includes(key)) {
                change[key] = null;
            } else if (node.value === '' && proposal) {
                delete change[key];
            } else {
                const num = Number(node.value);
                change[key] = key === 'probability' ? Math.max(0, Math.min(100, Math.round(num))) : num;
                if (proposal && key === 'position') {
                    if (num === 7) change.outlet = true;
                    else {
                        change.outlet = false;
                        change.outlet_name = '';
                        delete change.outletName;
                    }
                }
            }
            updateConditionalVisibility();
        });
        if (key === 'outletName') {
            node.addEventListener('input', () => {
                const trimmed = node.value.trim();
                if (proposal) {
                    change.outlet_name = trimmed;
                    change.outletName = trimmed;
                } else {
                    change.outletName = trimmed;
                }
            });
        }
        const f = field(label, node);
        fieldWraps.set(key, f);
        wrap.append(f);
    }
    updateConditionalVisibility();

    if (!proposal) {
        const rawInitial = Object.hasOwn(change, 'characterFilter') ? change.characterFilter : base.characterFilter;
        const normalizeCF = (cf) => ({
            isExclude: !!(cf && typeof cf === 'object' && !Array.isArray(cf) && cf.isExclude),
            names: new Set(Array.isArray(cf?.names) ? cf.names.map((v) => String(v).trim()).filter(Boolean) : []),
            tags: new Set(Array.isArray(cf?.tags) ? cf.tags.map((v) => String(v).trim()).filter(Boolean) : []),
        });
        const cfState = normalizeCF(rawInitial);

        const ctx = (() => {
            try { return typeof SillyTavern !== 'undefined' ? SillyTavern.getContext?.() || {} : {}; }
            catch { return {}; }
        })();
        const characters = Array.isArray(ctx.characters) ? ctx.characters : [];
        const tagsList = Array.isArray(ctx.tags) ? ctx.tags : [];

        const charMap = new Map();
        for (const c of characters) {
            if (!c) continue;
            const key = c.avatar ? String(c.avatar).replace(/\.[^/.]+$/, '') : String(c.name || '').trim();
            if (!key) continue;
            const display = c.name && c.name !== key ? `${c.name} (${key})` : key;
            charMap.set(key, display);
        }
        for (const savedName of cfState.names) {
            if (!charMap.has(savedName)) charMap.set(savedName, `${savedName} (missing)`);
        }

        const tagMap = new Map();
        for (const t of tagsList) {
            if (!t || t.id === undefined || t.id === null) continue;
            tagMap.set(String(t.id), `[Tag] ${t.name || t.id}`);
        }
        for (const savedTag of cfState.tags) {
            if (!tagMap.has(savedTag)) tagMap.set(savedTag, `[Tag] ${savedTag} (missing)`);
        }

        const details = el('details', null, 'scp-lb-charfilter-section');
        if (cfState.isExclude || cfState.names.size || cfState.tags.size) details.open = true;

        const summary = el('summary', null, 'scp-lb-cf-summary');
        const summaryTitle = el('span', 'Filter to Characters / Tags', 'scp-lb-cf-title');
        const badge = el('span', '', 'scp-lb-cf-badge');
        summary.append(summaryTitle, badge);
        details.append(summary);

        const body = el('div', null, 'scp-lb-cf-body');
        const controls = el('div', null, 'scp-lb-cf-controls');
        const modeSelect = select(
            [
                ['false', 'Include only selected (Filter to)'],
                ['true', 'Exclude selected'],
            ],
            String(cfState.isExclude),
        );
        modeSelect.dataset.setting = 'characterFilterMode';
        const clearBtn = el('button', 'Clear', 'scp-action-btn scp-lb-cf-clear');
        clearBtn.type = 'button';
        controls.append(modeSelect, clearBtn);

        const chips = el('div', null, 'scp-lb-cf-chips');
        const searchInp = input('', 'search');
        searchInp.placeholder = 'Search characters or tags…';
        searchInp.setAttribute('aria-label', 'Search characters or tags');
        const list = el('div', null, 'scp-lb-cf-list');

        const commitCF = () => {
            const names = [...cfState.names];
            const tags = [...cfState.tags];
            if (!cfState.isExclude && !names.length && !tags.length) {
                change.characterFilter = null;
            } else {
                change.characterFilter = { isExclude: cfState.isExclude, names, tags };
            }
            updateBadgeAndChips();
        };

        const updateBadgeAndChips = () => {
            const nChars = cfState.names.size;
            const nTags = cfState.tags.size;
            const total = nChars + nTags;
            const parts = [];
            if (nChars) parts.push(`${nChars} char${nChars === 1 ? '' : 's'}`);
            if (nTags) parts.push(`${nTags} tag${nTags === 1 ? '' : 's'}`);
            if (!total && !cfState.isExclude) {
                badge.textContent = 'None';
                badge.classList.remove('is-active', 'is-exclude');
            } else {
                badge.textContent = `${cfState.isExclude ? 'Exclude' : 'Include'}: ${parts.join(', ') || 'none selected'}`;
                badge.classList.add('is-active');
                badge.classList.toggle('is-exclude', cfState.isExclude);
            }
            clearBtn.style.display = total || cfState.isExclude ? '' : 'none';

            chips.replaceChildren();
            for (const key of cfState.names) {
                const chip = el('span', null, 'scp-lb-cf-chip');
                const lbl = el('span', charMap.get(key) || key);
                const rm = el('button', '×', 'scp-lb-cf-chip-rm');
                rm.type = 'button';
                rm.setAttribute('aria-label', `Remove ${key}`);
                rm.addEventListener('click', () => {
                    cfState.names.delete(key);
                    const box = list.querySelector(`input[data-cf-type="character"][data-cf-key="${CSS?.escape ? CSS.escape(key) : key}"]`);
                    if (box) box.checked = false;
                    commitCF();
                });
                chip.append(lbl, rm);
                chips.append(chip);
            }
            for (const id of cfState.tags) {
                const chip = el('span', null, 'scp-lb-cf-chip scp-lb-cf-chip-tag');
                const lbl = el('span', tagMap.get(id) || `[Tag] ${id}`);
                const rm = el('button', '×', 'scp-lb-cf-chip-rm');
                rm.type = 'button';
                rm.setAttribute('aria-label', `Remove tag ${id}`);
                rm.addEventListener('click', () => {
                    cfState.tags.delete(id);
                    const box = list.querySelector(`input[data-cf-type="tag"][data-cf-key="${CSS?.escape ? CSS.escape(id) : id}"]`);
                    if (box) box.checked = false;
                    commitCF();
                });
                chip.append(lbl, rm);
                chips.append(chip);
            }
        };

        const renderList = () => {
            const q = searchInp.value.trim().toLowerCase();
            list.replaceChildren();
            let shown = 0;
            const addGroup = (map, type, set) => {
                for (const [key, label] of map.entries()) {
                    if (q && !label.toLowerCase().includes(q) && !key.toLowerCase().includes(q)) continue;
                    shown++;
                    const row = el('label', null, 'scp-lb-cf-item');
                    const box = document.createElement('input');
                    box.type = 'checkbox';
                    box.checked = set.has(key);
                    box.dataset.cfType = type;
                    box.dataset.cfKey = key;
                    box.addEventListener('change', () => {
                        if (box.checked) set.add(key);
                        else set.delete(key);
                        commitCF();
                    });
                    row.append(box, el('span', label));
                    list.append(row);
                }
            };
            addGroup(charMap, 'character', cfState.names);
            addGroup(tagMap, 'tag', cfState.tags);
            if (!shown) {
                list.append(el('div', q ? 'No matching characters or tags.' : 'No characters or tags available.', 'scp-lb-cf-empty'));
            }
        };

        modeSelect.addEventListener('change', () => {
            cfState.isExclude = modeSelect.value === 'true';
            commitCF();
        });
        clearBtn.addEventListener('click', () => {
            cfState.isExclude = false;
            cfState.names.clear();
            cfState.tags.clear();
            modeSelect.value = 'false';
            renderList();
            commitCF();
        });
        searchInp.addEventListener('input', renderList);

        renderList();
        updateBadgeAndChips();
        body.append(controls, chips, searchInp, list);
        details.append(body);
        wrap.append(details);
    }

    return wrap;
}
