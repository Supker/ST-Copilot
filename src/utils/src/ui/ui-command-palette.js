import {
    getSettings,
    saveSettings,
    getCurrentSession,
    getActiveSession,
    getChatBucket,
    createSession,
    getChatStorageIdentity,
    getSessionActivationToken,
} from '../session.js';
import { state } from '../state.js';
import { el, action, input, field, modal } from './ui-expansion.js';
import { getSessionTags, openSessionOrganizer, showSession } from '../features/feature-session-organizer.js';
import {
    getActiveLorebookNames,
    fetchWorldInfoBook,
    wiEntriesToArray,
} from '../features/feature-lorebook-engine.js';
import { getMemories, openMemoryManager } from '../features/feature-memory.js';
import { readNativePromptProfile } from '../features/feature-native-prompts.js';
import { getContextPins, openContextPins, openPinSource } from '../features/feature-context-pins.js';
import { allChatJournalRecords, openJournalHistory } from '../features/feature-journal-history.js';
import { icon } from './ui-icons.js';

export function fuzzyScore(query, text) {
    query = query.toLocaleLowerCase();
    text = text.toLocaleLowerCase();
    if (!query) return 1;
    if (text.includes(query)) return 100 - query.length * 0.01;
    let position = -1,
        score = 0;
    for (const char of query) {
        const next = text.indexOf(char, position + 1);
        if (next < 0) return 0;
        score += next === position + 1 ? 3 : 1;
        position = next;
    }
    return score / text.length;
}
async function openSettings(tab) {
    const ui = await import('./ui-settings.js');
    ui.openSettingsPanel();
    if (tab) document.querySelector(`[data-sptab="${tab}"]`)?.click();
}
async function openPrompt(id) {
    const ui = await import('./ui-prompt-manager.js');
    ui.openPromptManager(id);
}
async function openEntry(book, uid) {
    const ui = await import('../features/feature-lorebook-ui.js');
    await ui.openLorebookManager();
    await ui.viewLorebookEntries(book);
    const entry = wiEntriesToArray(await fetchWorldInfoBook(book)).find((e) => String(e.uid) === String(uid));
    if (!entry) throw new Error('This entry is no longer available.');
    ui.showEntryDetail(entry, book);
}
function commands() {
    const session = getActiveSession(false);
    return [
        [
            'open',
            'Copilot: Open Window',
            'open показать открыть',
            async () => {
                (await import('./ui-window.js')).showWindow();
            },
        ],
        [
            'close',
            'Copilot: Close Window',
            'hide закрыть',
            async () => {
                (await import('./ui-window.js')).hideWindow();
            },
        ],
        [
            'toggle',
            'Copilot: Toggle Window',
            'window окно',
            async () => {
                (await import('./ui-window.js')).toggleVisibility();
            },
            'Alt+Shift+C',
        ],
        [
            'input',
            'Copilot: Focus Input',
            'write message ввод сообщение',
            async () => {
                (await import('./ui-window.js')).showWindow();
                document.getElementById('scp-input')?.focus();
            },
        ],
        ['settings', 'Copilot: Open Settings', 'preferences настройки', () => openSettings()],
        [
            'session-new',
            'Session: Create New Session',
            'new создать сессию',
            async () => {
                (await import('./ui-window.js')).showWindow();
                document.getElementById('scp-new-sess-btn')?.click();
            },
        ],
        [
            'sessions',
            'Session: Switch / Search Sessions',
            'session switch поиск сессии',
            () => openSessionOrganizer(),
        ],
        [
            'session-pinned',
            'Session: Open Pinned Sessions',
            'favorite избранное',
            () => openSessionOrganizer({ pinnedOnly: true }),
        ],
        [
            'session-pin',
            session?.pinned ? 'Session: Unpin Current Session' : 'Session: Pin Current Session',
            'pin закрепить',
            () => {
                if (!session) throw new Error('No active session.');
                session.pinned = !session.pinned;
                return import('../session.js').then((m) => m.saveSessionsToMetadata());
            },
        ],
        [
            'session-tags',
            'Session: Manage Tags',
            'tags теги группировка',
            () => openSessionOrganizer({ tagsOnly: true }),
        ],
        [
            'session-rename',
            'Session: Rename Current Session',
            'rename переименовать',
            () => openSessionOrganizer(),
        ],
        ['session-branch', 'Session: Branch from Message', 'branch ответвление', () => chooseBranch()],
        ['prompts', 'Open Prompt Manager', 'prompt system промпты', () => openPrompt()],
        [
            'characters',
            'Open Character Manager',
            'characters персонажи',
            async () => {
                (await import('../features/feature-character-manager-ui.js')).openCharacterManager();
            },
        ],
        [
            'lorebooks',
            'Open Lorebook Manager',
            'world info лорбук',
            async () => {
                (await import('../features/feature-lorebook-ui.js')).openLorebookManager();
            },
        ],
        ['memory', 'Open Memory Manager', 'memory memories память', () => openMemoryManager()],
        ['journal', 'Open Journal', 'history undo redo история', () => openJournalHistory()],
        ['pins', 'Open Context Pins', 'context pin контекст закрепления', () => openContextPins()],
        [
            'graph',
            'Open Lorebook Graph',
            'graph связи граф',
            async () => {
                return (await import('../features/feature-lorebook-graph.js')).openLorebookGraph();
            },
        ],
        [
            'activation',
            'Open Lorebook Activation Inspector',
            'activation inspect активация',
            async () => {
                return (
                    await import('../features/feature-activation-inspector.js')
                ).openActivationInspector();
            },
        ],
        [
            'test-activation',
            'Test Lorebook Activation',
            'test activation проверить',
            async () => {
                return (await import('../features/feature-activation-inspector.js')).openActivationInspector({
                    test: true,
                });
            },
        ],
        [
            'search-lorebook',
            'Search Lorebook Entries',
            'find lorebook поиск лорбука',
            () => openCommandPalette('# '),
        ],
        ['focus-graph', 'Focus Graph on Lorebook Entry', 'graph node узел', () => chooseGraphNode()],
        [
            'context',
            'Inspect Raw Context Payload',
            'raw payload tokens контекст токены',
            async () => {
                return (await import('./ui-widgets.js')).openInspector();
            },
        ],
        [
            'search-roleplay',
            'Search Roleplay History',
            'roleplay chat messages история ролевой',
            async () => {
                (await import('./ui-window.js')).showWindow();
                (await import('./ui-chat.js')).openChatPicker();
            },
        ],
        [
            'pending',
            'Review Pending Changes',
            'proposal proposed pending изменения предложения',
            () => openJournalHistory({ pendingOnly: true }),
        ],
        [
            'pending-lorebook',
            'Open Proposed Lorebook Changes',
            'proposals lorebook изменения лорбука',
            () => openJournalHistory({ query: 'lorebook', pendingOnly: true }),
        ],
        [
            'pending-memory',
            'Open Proposed Memory Changes',
            'proposed memory память предложения',
            () => openMemoryManager({ pendingOnly: true }),
        ],
        [
            'model',
            'AI: Switch Model / Connection',
            'model api profile модель профиль',
            () => openSettings('global'),
        ],
        ['quick-run', 'AI: Run Quick Prompt', 'quick prompt быстрые промпты', () => openCommandPalette('! ')],
        ['quick-manage', 'AI: Manage Quick Prompts', 'quick settings быстрые', () => openSettings('prompts')],
        [
            'shortcuts',
            'Configure Keyboard Shortcuts',
            'keyboard hotkeys сочетания',
            () => configurePaletteHotkey(),
        ],
        [
            'memory-approval',
            'Configure Require Memory Approval',
            'approve memory подтверждение памяти',
            () => {
                return openSettings('memory');
            },
        ],
    ].map(([id, label, keywords, run, shortcut]) => ({
        id,
        label,
        keywords,
        run,
        shortcut,
        type: 'Commands',
        disabled: !session && ['session-pin', 'session-rename', 'session-branch'].includes(id),
        ...(!session && ['session-pin', 'session-rename', 'session-branch'].includes(id)
            ? { detail: 'Unavailable: no active Copilot session.' }
            : {}),
    }));
}
async function chooseBranch() {
    const view = modal('scp-branch-select', 'Choose a message to branch from'),
        session = getCurrentSession();
    if (!session?.messages.length) {
        view.body.append(el('p', 'This session has no messages.'));
        return;
    }
    for (const message of session.messages) {
        if (!['user', 'assistant'].includes(message.role) || message._streamPending) continue;
        view.body.append(
            action(message.role + ': ' + message.content.slice(0, 180), async () => {
                view.close();
                await (
                    await import('../features/feature-session-organizer.js')
                ).branchFromMessage(message.id);
            }),
        );
    }
}
async function chooseGraphNode() {
    const view = modal('scp-graph-node-select', 'Choose a graph entry'),
        search = input('', 'search'),
        list = el('div', null, 'scp-x-body'),
        rows = [];
    view.body.append(search, list);
    for (const book of getActiveLorebookNames()) {
        const data = await fetchWorldInfoBook(book);
        for (const entry of wiEntriesToArray(data)) rows.push({ book, entry });
    }
    const updateSelection = () => {
        for (const item of list.querySelectorAll('[role=option]')) {
            const active = item.id === 'scp-palette-result-' + selection;
            item.classList.toggle('active', active);
            item.setAttribute('aria-selected', String(active));
        }
        if (current.length) box.setAttribute('aria-activedescendant', 'scp-palette-result-' + selection);
        else box.removeAttribute('aria-activedescendant');
    };
    const render = () => {
        list.replaceChildren();
        for (const { book, entry } of rows
            .filter((row) =>
                (row.entry.comment + ' ' + row.book)
                    .toLocaleLowerCase()
                    .includes(search.value.toLocaleLowerCase()),
            )
            .slice(0, 100))
            list.append(
                action((entry.comment || entry.uid) + ' · ' + book, async () => {
                    view.close();
                    const graph = await import('../features/feature-lorebook-graph.js');
                    graph.openLorebookGraph({ focusId: graph.graphNodeId(book, entry.uid) });
                }),
            );
    };
    search.addEventListener('input', render);
    render();
}
export async function localSearchRecords(mode = '') {
    const rows = [],
        add = (type, label, detail, run, id) =>
            rows.push({ type, label, detail, keywords: detail, run, id: id || type + ':' + label }),
        ctx = SillyTavern.getContext();
    if (!mode || mode === '@')
        for (const char of ctx.characters || [])
            add(
                'Characters',
                char.name,
                char.data?.description || char.description || '',
                async () => {
                    (await import('../features/feature-character-manager-ui.js')).openCharacterManagerAt(
                        char.avatar,
                    );
                },
                'char:' + char.avatar,
            );
    if (!mode || mode === '#')
        for (const book of getActiveLorebookNames()) {
            const data = await fetchWorldInfoBook(book);
            for (const entry of wiEntriesToArray(data))
                add(
                    'Lorebook entries',
                    entry.comment || '#' + entry.uid,
                    book + ' · ' + (entry.key || []).join(', ') + ' · ' + entry.content,
                    () => openEntry(book, entry.uid),
                    'entry:' + book + entry.uid,
                );
        }
    if (!mode || mode === '$')
        for (const memory of Object.values(getMemories()))
            add(
                'Memories',
                memory.key,
                memory.scope + ' · ' + memory.value,
                () => openMemoryManager({ focusId: memory.id }),
                'memory:' + memory.id,
            );
    if (!mode || mode === '!')
        for (const prompt of getSettings().quickPrompts || [])
            add(
                'Quick Prompts',
                prompt.label,
                prompt.text,
                async () => {
                    if (state.generating) throw new Error('Wait for generation to finish.');
                    const ui = await import('./ui-window.js');
                    ui.showWindow();
                    const box = document.getElementById('scp-input');
                    if (box) {
                        box.value = prompt.text;
                        box.dispatchEvent(new Event('input', { bubbles: true }));
                        box.focus();
                    }
                    document.getElementById('scp-send-btn')?.click();
                },
                'qp:' + prompt.id,
            );
    if (mode) return rows;
    for (const prompt of readNativePromptProfile().rows)
        add('Prompts', prompt.name, prompt.content, () => openPrompt(prompt.id), 'prompt:' + prompt.id);
    for (const session of getChatBucket().sessions) {
        const tags = (session.tags || [])
            .map((id) => getSessionTags()[id]?.name)
            .filter(Boolean)
            .join(', ');
        add(
            'Sessions',
            session.name,
            tags + ' · ' + session.messages.length + ' messages',
            () => showSession(session),
            'session:' + session.id,
        );
        for (const message of session.messages)
            add(
                'Copilot messages',
                session.name + ' · ' + message.role,
                message.content,
                () => showSession(session, message.id),
                'message:' + message.id,
            );
    }
    for (let index = 0; index < (ctx.chat || []).length; index++) {
        const message = ctx.chat[index];
        add(
            'Roleplay history',
            '#' + index + ' · ' + (message.name || ''),
            message.mes || '',
            async () => {
                const node = document.querySelector('#chat .mes[mesid="' + index + '"]');
                if (node) node.scrollIntoView({ block: 'center', behavior: 'smooth' });
                else {
                    (await import('./ui-chat.js')).openChatPicker();
                    const search = document.getElementById('scp-picker-search');
                    if (search) {
                        search.value = message.mes.slice(0, 60);
                        search.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }
            },
            'rp:' + index,
        );
    }
    for (const { entry } of allChatJournalRecords())
        add(
            'Journal',
            entry.target,
            entry.status + ' · ' + entry.preview,
            () => openJournalHistory({ objectId: entry.objectId, query: entry.target }),
            'journal:' + entry.id,
        );
    for (const pin of getContextPins())
        add('Context Pins', pin.label, pin.text, () => openPinSource(pin), 'pin:' + pin.id);
    return rows;
}
export function configurePaletteHotkey() {
    return openSettings('global');
}
let paletteRevision = 0;
export function openCommandPalette(initial = '') {
    const revision = ++paletteRevision,
        view = modal('scp-command-palette', 'Search & Command Palette', { animate: true }),
        identity = getChatStorageIdentity(),
        activation = getSessionActivationToken();
    view.overlay.classList.add('scp-palette');
    const box = input(initial);
    box.classList.add('scp-palette-input');
    box.placeholder = 'Search anything, or > @ # $ !';
    box.setAttribute('role', 'combobox');
    box.setAttribute('aria-expanded', 'true');
    box.setAttribute('aria-controls', 'scp-palette-results');
    box.setAttribute('aria-autocomplete', 'list');
    const hint = el('div', null, 'scp-palette-modes'),
        list = el('div', null, 'scp-palette-results');
    for (const [prefix, label] of [
        ['', 'All'],
        ['>', 'Commands'],
        ['@', 'Characters'],
        ['#', 'Lorebooks'],
        ['$', 'Memory'],
        ['!', 'Quick Prompts'],
    ]) {
        const modeButton = action(
            label,
            () => {
                box.value = prefix ? prefix + ' ' : '';
                update();
                box.focus();
            },
            'scp-palette-mode',
        );
        modeButton.dataset.prefix = prefix;
        hint.append(modeButton);
    }
    list.id = 'scp-palette-results';
    list.setAttribute('role', 'listbox');
    view.body.append(box, hint, list);
    let current = [],
        selection = 0,
        timer,
        generation = 0,
        recordsPromise = null;
    const highlighted = (text, query) => {
        const span = el('span', null, 'scp-palette-label');
        const lower = text.toLocaleLowerCase(),
            term = query.toLocaleLowerCase();
        const index = term ? lower.indexOf(term) : -1;
        if (index < 0) {
            const found = new Set();
            let position = -1;
            for (const char of term) {
                position = lower.indexOf(char, position + 1);
                if (position < 0) {
                    found.clear();
                    break;
                }
                found.add(position);
            }
            for (let i = 0; i < text.length; i++)
                span.append(found.has(i) ? el('mark', text[i]) : document.createTextNode(text[i]));
        } else
            span.append(
                document.createTextNode(text.slice(0, index)),
                el('mark', text.slice(index, index + term.length)),
                document.createTextNode(text.slice(index + term.length)),
            );
        return span;
    };
    const typeIcons = {
        'Recent commands': 'history',
        Commands: 'terminal',
        Characters: 'user',
        'Lorebook entries': 'book',
        Memories: 'memory',
        'Quick Prompts': 'ai',
        Prompts: 'file',
        Sessions: 'chat',
        'Copilot messages': 'chat',
        'Roleplay history': 'chat',
        Journal: 'history',
        'Context Pins': 'pin',
    };
    const updateSelection = () => {
        for (const item of list.querySelectorAll('[role=option]')) {
            const active = item.id === 'scp-palette-result-' + selection;
            item.classList.toggle('active', active);
            item.setAttribute('aria-selected', String(active));
        }
        if (current.length) box.setAttribute('aria-activedescendant', 'scp-palette-result-' + selection);
        else box.removeAttribute('aria-activedescendant');
    };
    const render = () => {
        list.replaceChildren();
        let group = '';
        current.forEach((row, index) => {
            if (row.type !== group) {
                group = row.type;
                const heading = el('div', null, 'scp-palette-group');
                heading.append(icon(typeIcons[group]), el('span', group));
                list.append(heading);
            }
            const button = action(
                '',
                () => execute(row),
                'scp-palette-result' + (index === selection ? ' active' : ''),
            );
            const labelRow = el('span', null, 'scp-palette-result-heading');
            labelRow.append(
                icon(typeIcons[row.type]),
                highlighted(row.label, box.value.trim().replace(/^[>@#$!]\s*/, '')),
            );
            if ((getSettings().recentCommands || []).includes(row.id))
                labelRow.append(el('small', 'Recent', 'scp-palette-recent'));
            button.append(labelRow);
            button.addEventListener('pointerenter', () => {
                selection = index;
                for (const item of list.querySelectorAll('[role=option]')) {
                    const active = item === button;
                    item.classList.toggle('active', active);
                    item.setAttribute('aria-selected', String(active));
                }
                box.setAttribute('aria-activedescendant', button.id);
            });
            button.disabled = !!row.disabled;
            button.id = 'scp-palette-result-' + index;
            button.setAttribute('role', 'option');
            button.setAttribute('aria-selected', String(index === selection));
            if (row.detail) button.append(el('small', row.detail.slice(0, 200), 'scp-x-muted'));
            if (row.shortcut) button.append(el('kbd', row.shortcut));
            list.append(button);
        });
        if (!current.length)
            list.append(el('p', 'No matches. Try another search or a prefix.', 'scp-x-empty'));
        updateSelection();
    };
    const execute = async (row) => {
        if (row.disabled) throw new Error(row.detail);
        if (identity !== getChatStorageIdentity() || activation !== getSessionActivationToken())
            throw new Error('The active chat or session changed. Reopen the palette.');
        const recent = (getSettings().recentCommands ||= []);
        getSettings().recentCommands = [row.id, ...recent.filter((id) => id !== row.id)].slice(0, 20);
        saveSettings();
        view.close();
        await row.run();
    };
    const update = async () => {
        const mine = ++generation,
            text = box.value.trim(),
            mode = /^[>@#$!]/.test(text) ? text[0] : '',
            query = mode ? text.slice(1).trim() : text;
        for (const control of hint.children)
            control.classList.toggle('active', control.dataset.prefix === mode);
        view.status.textContent =
            mode === '>'
                ? 'Commands'
                : mode === '@'
                  ? 'Characters'
                  : mode === '#'
                    ? 'Lorebook entries'
                    : mode === '$'
                      ? 'Memory'
                      : mode === '!'
                        ? 'Quick Prompts'
                        : 'Global search · current chat and its Copilot sessions';
        let rows = commands();
        if (mode !== '>') {
            view.status.textContent += ' · Searching locally…';
            if (!recordsPromise) recordsPromise = localSearchRecords();
            const records = await recordsPromise;
            rows = mode
                ? records.filter(
                      (row) =>
                          ({
                              '@': 'Characters',
                              '#': 'Lorebook entries',
                              $: 'Memories',
                              '!': 'Quick Prompts',
                          })[mode] === row.type,
                  )
                : [...rows, ...records];
        }
        if (mine !== generation || revision !== paletteRevision || !view.overlay.isConnected) return;
        const recent = getSettings().recentCommands || [];
        current = rows
            .map((row) => ({ ...row, score: fuzzyScore(query, row.label + ' ' + (row.keywords || '')) }))
            .filter((row) => row.score > 0)
            .sort(
                (a, b) =>
                    b.score - a.score ||
                    (recent.indexOf(a.id) < 0 ? 999 : recent.indexOf(a.id)) -
                        (recent.indexOf(b.id) < 0 ? 999 : recent.indexOf(b.id)),
            )
            .slice(0, 80);
        if (!query)
            current = current.map((row) =>
                row.type === 'Commands' && recent.includes(row.id)
                    ? { ...row, type: 'Recent commands' }
                    : row,
            );
        current.sort(
            (a, b) =>
                Number(b.type === 'Recent commands') - Number(a.type === 'Recent commands') ||
                a.type.localeCompare(b.type),
        );
        selection = 0;
        render();
        view.status.textContent = view.status.textContent.replace(' · Searching locally…', '');
    };
    box.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => update().catch((error) => (view.status.textContent = error.message)), 120);
    });
    box.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            selection =
                (selection + (event.key === 'ArrowDown' ? 1 : -1) + current.length) %
                Math.max(1, current.length);
            updateSelection();
            document.getElementById('scp-palette-result-' + selection)?.scrollIntoView({ block: 'nearest' });
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            if (current[selection])
                execute(current[selection]).catch((error) => globalThis.toastr?.error(error.message));
        }
    });
    update().catch((error) => (view.status.textContent = error.message));
    requestAnimationFrame(() => box.focus());
    return view;
}
export function setupCommandPalette() {
    document.addEventListener(
        'keydown',
        (event) => {
            if (event.isComposing || event.repeat) return;
            if (getSettings().commandPaletteHotkeyEnabled === false) return;
            const binding = (getSettings().commandPaletteHotkey || 'Alt+Shift+P').toLowerCase().split('+'),
                key = binding.pop();
            if (
                event.key.toLowerCase() !== key ||
                event.ctrlKey !== binding.includes('ctrl') ||
                event.altKey !== binding.includes('alt') ||
                event.shiftKey !== binding.includes('shift') ||
                event.metaKey !== binding.includes('meta')
            )
                return;
            event.preventDefault();
            event.stopPropagation();
            openCommandPalette();
        },
        true,
    );
}
