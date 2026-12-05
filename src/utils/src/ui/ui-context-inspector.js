import { icon } from './ui-icons.js';
import { copyText } from '../utils/util-dom.js';
import { readXmlAttribute } from '../utils/util-xml.js';
import { messageSourceMeta } from '../state.js';
import { getCurrentSession, getChatBucket } from '../session.js';
import { el, action } from './ui-expansion.js';

const colors = ['#73b9ef', '#ad90db', '#83c9a0', '#e6b66f', '#db8da8', '#6ccbd0', '#b5bc72'];
export function contextTokenBreakdown(messages) {
    const counts = {};
    const add = (name, length) => {
        counts[name] = (counts[name] || 0) + length;
    };
    for (const message of messages) {
        const text =
            typeof message.content === 'string'
                ? message.content
                : (message.content || []).map((p) => (p.type === 'text' ? p.text : '[Image]')).join('\n');
        const base = message.role === 'system' ? 'Copilot instructions' : 'Copilot history';
        let remaining = text.length;
        const tags = {
            st_roleplay_prompt: 'SillyTavern prompts',
            lorebook_context: 'Lorebooks',
            persistent_memory: 'Memory',
            installed_extensions: 'Extension inventory',
            roleplay_context: 'Roleplay history',
            context_pins: 'Context Pins',
            character_information: 'Characters & persona',
            user_persona: 'Characters & persona',
        };
        const spans = [];
        for (const [tag, name] of Object.entries(tags)) {
            const re = new RegExp('<' + tag + '\\b[^>]*>[\\s\\S]*?<\\/' + tag + '>', 'g');
            for (const match of text.matchAll(re))
                spans.push({ start: match.index, end: match.index + match[0].length, name });
        }
        spans.sort((a, b) => a.start - b.start || b.end - a.end);
        let end = 0;
        for (const span of spans) {
            if (span.start < end) continue;
            add(span.name, span.end - span.start);
            remaining -= span.end - span.start;
            end = span.end;
        }
        add(base, Math.max(0, remaining));
    }
    const rows = Object.entries(counts)
        .filter(([, length]) => length > 0)
        .map(([label, length]) => ({ label, tokens: Math.ceil(length / 3.5) }));
    const total = rows.reduce((sum, row) => sum + row.tokens, 0);
    return {
        total,
        rows: rows.map((row, index) => ({
            ...row,
            percent: total ? (row.tokens / total) * 100 : 0,
            color: colors[index % colors.length],
        })),
    };
}
export function enhanceContextInspector(root, messages, sectionsFor, sectionsById = new Map()) {
    const inspector = root.querySelector('.scp-ctx-inspector'),
        nav = root.querySelector('.scp-ctx-nav'),
        body = root.querySelector('.scp-ctx-body');
    if (!inspector || !nav || !body) return;
    const sectionIcon = (text) =>
        /editing/i.test(text) ? 'edit' : /pin/i.test(text)
            ? 'pin'
            : /memory/i.test(text)
              ? 'memory'
              : /lorebook|world/i.test(text)
                ? 'book'
                : /persona|character/i.test(text)
                  ? 'user'
                  : /tool/i.test(text)
                    ? 'tools'
                    : /system|instruction/i.test(text)
                      ? 'settings'
                      : /history|roleplay|copilot/i.test(text)
                        ? 'chat'
                        : 'file';
    const settingsKey = 'st-copilot:context-tree',
        widthKey = 'st-copilot:context-nav-width';
    let expanded = {};
    try {
        expanded = JSON.parse(localStorage.getItem(settingsKey) || '{}');
        nav.style.width = Math.max(150, Math.min(420, Number(localStorage.getItem(widthKey)) || 230)) + 'px';
        nav.style.flexBasis = nav.style.width;
    } catch (_) {}
    const controls = el('div', null, 'scp-ctx-tree-actions');
    const rawById = new Map();
    const buttons = [...nav.querySelectorAll('button[data-t]')];
    const buttonsById = new Map(buttons.map(button => [button.dataset.t, button]));
    const anchorsById = new Map([...body.querySelectorAll('[id]')].map(anchor => [anchor.id, anchor]));
    const groups = new Map();
    const groupFor = (label) => {
        if (groups.has(label)) return groups.get(label);
        const group = el('details', null, 'scp-ctx-tree-group'),
            summary = el('summary');
        summary.append(icon(sectionIcon(label)), el('span', label));
        group.dataset.treeKey = label;
        group.open = expanded[label] !== false;
        group.append(summary);
        nav.append(group);
        groups.set(label, group);
        group.addEventListener('toggle', () => {
            if (nav.querySelector('input[type=search]')?.value.trim()) return;
            expanded[label] = group.open;
            try {
                localStorage.setItem(settingsKey, JSON.stringify(expanded));
            } catch (_) {}
        });
        return group;
    };
    messages.forEach((message, index) => {
        const id = 'scp-ctx-b' + index,
            raw =
                typeof message.content === 'string'
                    ? message.content
                    : (message.content || []).map((p) => (p.type === 'text' ? p.text : '[Image]')).join('\n');
        rawById.set(id, raw);
        const sections = sectionsById.get(id) || sectionsFor(raw, id);
        sections.forEach((section) => rawById.set(section.id, raw.slice(section.start, section.end)));
        const rootButton = buttonsById.get(id);
        if (!rootButton) return;
        const baseLabel =
            message.role === 'system'
                ? 'System'
                : /^\s*<context_pins>/.test(raw)
                  ? 'Context Pins'
                  : /^\s*<roleplay_context\b/.test(raw)
                    ? 'Roleplay History'
                    : 'Copilot History';
        if (message.role === 'system') rootButton.remove();
        else groupFor(baseLabel).append(rootButton);
        let promptGroup = null;
        for (const section of sections) {
            const button = buttonsById.get(section.id);
            if (!button) continue;
            const content = rawById.get(section.id) || '';
            if (section.nested && promptGroup && /^<prompt\b/.test(content)) {
                promptGroup.append(button);
                continue;
            }
            const label = /^<(?:memory_system|character_management|chat_messages_editing|lorebook_management|prompt_management|prompt_editing_instructions)\b/.test(content)
                ? 'Editing Instructions'
                : /^<persistent_memory\b/.test(content)
                ? 'Memory'
                : /^<(?:lorebook_context|character_information|user_persona|chat_group_members)\b/.test(
                        content,
                    )
                  ? 'World Information'
                  : /^<roleplay_context\b/.test(content)
                    ? 'Roleplay History'
                    : /^<(?:context_pins|copilot_context_policy)\b/.test(content)
                      ? 'Context Pins'
                      : message.role === 'system'
                        ? 'System'
                        : baseLabel;
            const group = groupFor(label);
            if (/^<st_roleplay_prompt\b/.test(content)) {
                promptGroup = el('details', null, 'scp-ctx-tree-subgroup');
                promptGroup.dataset.treeKey = 'SillyTavern prompts';
                promptGroup.open = expanded['SillyTavern prompts'] !== false;
                const subSummary = el('summary');
                subSummary.append(icon('layers'), el('span', 'SillyTavern prompts'));
                promptGroup.append(subSummary, button);
                group.append(promptGroup);
                const subgroup = promptGroup;
                subgroup.addEventListener('toggle', (event) => {
                    if (event.target !== subgroup || nav.querySelector('input[type=search]')?.value.trim())
                        return;
                    expanded['SillyTavern prompts'] = subgroup.open;
                    try {
                        localStorage.setItem(settingsKey, JSON.stringify(expanded));
                    } catch (_) {}
                });
            } else {
                group.append(button);
                promptGroup = null;
            }
        }
    });
    controls.append(
        action('Expand all', () => nav.querySelectorAll('details').forEach((n) => (n.open = true))),
        action('Collapse all', () => nav.querySelectorAll('details').forEach((n) => (n.open = false))),
    );
    const navCloseBtn = el('button', null, 'scp-ctx-nav-close');
    navCloseBtn.type = 'button';
    navCloseBtn.setAttribute('aria-label', 'Close sections menu');
    navCloseBtn.append(icon('close'));
    nav.querySelector('.scp-ctx-nav-summary')?.append(navCloseBtn);
    nav.prepend(controls);

    const navBackdrop = el('div', null, 'scp-ctx-nav-backdrop');
    inspector.append(navBackdrop);
    const setNavOpen = (open) => {
        inspector.classList.toggle('scp-ctx-nav-open', !!open);
        navToggleBtn.setAttribute('aria-expanded', String(!!open));
    };
    navCloseBtn.addEventListener('click', () => setNavOpen(false));
    navBackdrop.addEventListener('click', () => setNavOpen(false));

    const navigationButtons = buttons.filter(button => button.parentElement === nav || nav.contains(button));
    const searchText = new Map();
    for (const button of navigationButtons) {
        const row = el('div', null, 'scp-ctx-nav-row');
        button.before(row);
        row.append(button);
        const title = button.querySelector('span');
        button.prepend(icon(sectionIcon(button.querySelector('span')?.textContent || button.textContent)));
        button.title = title?.textContent || button.textContent;
        button.addEventListener('click', () => {
            setNavOpen(false);
            navigate(button);
        });
    }

    const resolveSource = (id) => {
        if (!id) return null;
        const raw = (rawById.get(id) || '').trimStart();
        const blockMatch = /^scp-ctx-b(\d+)$/.exec(id);
        const msg = blockMatch ? messages[Number(blockMatch[1])] : null;
        const meta = msg ? messageSourceMeta.get(msg) : null;

        if (raw.startsWith('<persistent_memory')) return { type: 'memory' };
        if (raw.startsWith('<installed_extensions')) return { type: 'settings', tab: 'tools', targetId: 'scp-sp-tools-list' };
        if (raw.startsWith('<lorebook_context')) return { type: 'lorebook' };
        if (raw.startsWith('<context_pins')) return { type: 'pins' };
        if (raw.startsWith('<st_roleplay_prompt')) return { type: 'prompt-manager', promptId: null };
        if (/^<prompt\b/.test(raw)) {
            const openTag = raw.slice(0, raw.indexOf('>') + 1);
            return { type: 'prompt-manager', promptId: readXmlAttribute(openTag, 'id') || null };
        }
        if (/^<user_persona\b/.test(raw)) return { type: 'persona' };
        if (/^<(?:character_information|characters|chat_group_members)\b/.test(raw)) return { type: 'character' };
        if (/^<system_prompt\b/.test(raw)) return { type: 'settings', tab: 'global', targetId: 'scp-sp-sysprompt' };
        if (/^<memory_system\b/.test(raw)) return { type: 'settings', tab: 'memory', targetId: 'scp-sp-memory-prompt' };
        if (/^<lorebook_management\b/.test(raw)) return { type: 'settings', tab: 'global', targetId: 'scp-sp-lb-manage-prompt' };
        if (/^<character_management\b/.test(raw)) return { type: 'settings', tab: 'global', targetId: 'scp-sp-char-edit-prompt' };
        if (/^<chat_messages_editing\b/.test(raw)) return { type: 'settings', tab: 'global', targetId: 'scp-sp-chat-edit-prompt' };
        if (/^<(?:prompt_management|prompt_editing_instructions)\b/.test(raw)) return { type: 'settings', tab: 'global', targetId: 'scp-sp-proposal-guidance' };
        if (/^<tool_calls_system\b/.test(raw)) return { type: 'settings', tab: 'tools', targetId: 'scp-sp-tools-enabled' };
        if (/^<roleplay_context\b/.test(raw) || meta?.kind === 'roleplay') {
            let chatIndex = meta?.lastChatIndex ?? null;
            for (const m of raw.matchAll(/<msg\b[^>]*\bindex="(\d+)"/g)) chatIndex = Number(m[1]);
            return { type: 'roleplay', chatIndex };
        }
        if (meta?.kind === 'copilot') return { type: 'copilot', sessionId: meta.sessionId, messageId: meta.messageId };
        if (meta?.kind === 'draft') return { type: 'draft' };
        if (meta?.kind === 'acknowledgement') return { type: 'settings', tab: 'global', targetId: 'scp-sp-context-ack-text' };
        if (msg && msg.role !== 'system' && raw && !raw.startsWith('<')) {
            const session = getCurrentSession?.();
            const found = session?.messages?.find((m) => String(m.content || '').trim() === raw.trim());
            if (found?.id) return { type: 'copilot', sessionId: session.id, messageId: found.id };
        }
        return null;
    };

    const flashHighlight = (node) => {
        if (!node) return;
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
        node.classList.remove('scp-source-highlight');
        void node.offsetWidth;
        node.classList.add('scp-source-highlight');
        setTimeout(() => node.classList.remove('scp-source-highlight'), 1800);
    };

    const sectionToolbar = el('div', null, 'scp-ctx-section-tools'),
        navToggleBtn = el('button', null, 'scp-ctx-nav-toggle'),
        currentTitle = el('span', 'Context');
    navToggleBtn.type = 'button';
    navToggleBtn.setAttribute('aria-label', 'Toggle sections navigation');
    navToggleBtn.setAttribute('aria-expanded', 'false');
    navToggleBtn.append(icon('menu'), el('span', 'Sections'));
    navToggleBtn.addEventListener('click', () => setNavOpen(!inspector.classList.contains('scp-ctx-nav-open')));

    let activeButton = null;
    const copy = action('Copy section', async () => {
        await copyText(rawById.get(activeButton?.dataset.t) || '');
    });
    const edit = action('Open source', async () => {
        const source = resolveSource(activeButton?.dataset.t);
        if (!source) return;
        document.getElementById('scp-modal-close')?.click();
        if (source.type === 'memory')
            return (await import('../features/feature-memory.js')).openMemoryManager();
        if (source.type === 'lorebook')
            return (await import('../features/feature-lorebook-ui.js')).openLorebookManager();
        if (source.type === 'pins')
            return (await import('../features/feature-context-pins.js')).openContextPins();
        if (source.type === 'prompt-manager')
            return (await import('./ui-prompt-manager.js')).openPromptManager(source.promptId || null);
        if (source.type === 'persona')
            return (await import('../features/feature-character-manager-ui.js')).openCharacterManagerAt('__persona__', 'user_persona');
        if (source.type === 'character')
            return (await import('../features/feature-character-manager-ui.js')).openCharacterManager();
        if (source.type === 'settings') {
            const settingsUI = await import('./ui-settings.js');
            settingsUI.openSettingsPanel(source.tab || 'global');
            if (source.targetId) {
                setTimeout(() => {
                    const target = document.getElementById(source.targetId);
                    if (!target) return;
                    flashHighlight(target.closest('.scp-sp-group, .scp-sp-field') || target);
                    if (typeof target.focus === 'function') target.focus({ preventScroll: true });
                }, 120);
            }
            return;
        }
        if (source.type === 'draft') {
            (await import('./ui-window.js')).showWindow();
            const inputEl = document.getElementById('scp-input');
            if (inputEl) {
                inputEl.focus();
                flashHighlight(inputEl);
            }
            return;
        }
        if (source.type === 'copilot') {
            const currentSession = getCurrentSession?.();
            if (currentSession && currentSession.id === source.sessionId) {
                (await import('./ui-window.js')).showWindow();
                const msgNode = [...document.querySelectorAll('.scp-msg')].find(
                    (node) => node.dataset.id === source.messageId,
                );
                if (msgNode) {
                    flashHighlight(msgNode);
                    return;
                }
            }
            const session = getChatBucket?.()?.sessions?.find((s) => s.id === source.sessionId) || currentSession;
            if (session) {
                return (await import('../features/feature-session-organizer.js')).showSession(session, source.messageId);
            }
            return;
        }
        if (source.type === 'roleplay') {
            (await import('./ui-window.js')).hideWindow();
            const target = source.chatIndex != null
                ? document.querySelector(`#chat .mes[mesid="${source.chatIndex}"]`)
                : [...document.querySelectorAll('#chat .mes')].at(-1);
            if (target) flashHighlight(target);
        }
    });
    sectionToolbar.append(navToggleBtn, currentTitle, copy, edit);
    body.prepend(sectionToolbar);
    const tailSpace = el('div', null, 'scp-ctx-tail-space');
    tailSpace.setAttribute('aria-hidden', 'true');
    body.append(tailSpace);
    const sizeTailSpace = () => {
        tailSpace.style.height = Math.max(0, body.clientHeight - sectionToolbar.offsetHeight - 18) + 'px';
    };
    body._scpPrepareScroll = sizeTailSpace;
    const activate = (button) => {
        if (!button || activeButton === button) return;
        activeButton = button;
        for (const item of navigationButtons) {
            item.classList.toggle('active', item === button);
            if (item === button) item.setAttribute('aria-current', 'location');
            else item.removeAttribute('aria-current');
        }
        for (let parent = button.parentElement; parent && parent !== nav; parent = parent.parentElement)
            if (parent.tagName === 'DETAILS') parent.open = true;
        currentTitle.textContent = button.querySelector('span')?.textContent || button.textContent;
        const source = resolveSource(button.dataset.t);
        edit.hidden = !source;
        const bounds = button.getBoundingClientRect(),
            container = nav.getBoundingClientRect();
        if (bounds.top < container.top + 8) nav.scrollTop -= container.top + 8 - bounds.top;
        else if (bounds.bottom > container.bottom - 8) nav.scrollTop += bounds.bottom - container.bottom + 8;
    };
    let locked = null,
        settleTimer,
        scrollFrame,
        navigationFrame;
    const scan = () => {
        scrollFrame = null;
        if (locked) return;
        const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 3;
        const top = atEnd
            ? body.getBoundingClientRect().bottom - 12
            : body.getBoundingClientRect().top + sectionToolbar.offsetHeight + 12;
        let selected = null,
            nearest = -Infinity;
        for (const button of navigationButtons) {
            const anchor = anchorsById.get(button.dataset.t),
                position = anchor?.getBoundingClientRect().top;
            if (position !== undefined && position <= top && position >= nearest) {
                selected = button;
                nearest = position;
            }
        }
        activate(selected || navigationButtons[0]);
    };
    const unlock = () => {
        locked = null;
        clearTimeout(settleTimer);
        if (navigationFrame) cancelAnimationFrame(navigationFrame);
        navigationFrame = null;
        scan();
    };
    const navigate = (button) => {
        const target = anchorsById.get(button.dataset.t);
        if (!target) return;
        locked = button;
        activate(button);
        clearTimeout(settleTimer);
        body.style.scrollBehavior = 'auto';
        const align = () => {
            sizeTailSpace();
            body.scrollTo({
                top: target.getBoundingClientRect().top - body.getBoundingClientRect().top +
                    body.scrollTop - sectionToolbar.offsetHeight - 6,
                behavior: 'auto',
            });
        };
        align();
        if (navigationFrame) cancelAnimationFrame(navigationFrame);
        navigationFrame = requestAnimationFrame(() => {
            if (locked !== button || !body.isConnected) return;
            align();
            navigationFrame = requestAnimationFrame(() => {
                navigationFrame = null;
                if (locked === button && body.isConnected) align();
            });
        });
        settleTimer = setTimeout(unlock, 800);
    };
    body.addEventListener(
        'scroll',
        () => {
            if (locked) {
                clearTimeout(settleTimer);
                settleTimer = setTimeout(unlock, 150);
                return;
            }
            if (!scrollFrame) scrollFrame = requestAnimationFrame(scan);
        },
        { passive: true },
    );
    for (const name of ['wheel', 'touchstart']) body.addEventListener(name, unlock, { passive: true });
    body.addEventListener('keydown', (event) => {
        if (['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) unlock();
    });
    requestAnimationFrame(() => { sizeTailSpace();scan(); });
    const search = nav.querySelector('input[type=search]');
    search?.addEventListener('input', () => {
        const query = search.value.trim().toLocaleLowerCase();
        for (const button of navigationButtons) {
            if (query && !searchText.has(button))
                searchText.set(button, (button.textContent + ' ' + (rawById.get(button.dataset.t) || '')).toLocaleLowerCase());
            button.hidden = !!query && !searchText.get(button).includes(query);
            button.closest('.scp-ctx-nav-row').hidden = button.hidden;
            if (query && !button.hidden) button.closest('details').open = true;
        }
        for (const group of nav.querySelectorAll('details')) {
            group.hidden =
                !!query && ![...group.querySelectorAll('button[data-t]')].some((button) => !button.hidden);
            if (!query) group.open = expanded[group.dataset.treeKey] !== false;
        }
    });
    const divider = el('div', null, 'scp-ctx-resizer');
    divider.setAttribute('role', 'separator');
    divider.setAttribute('aria-label', 'Navigation width');
    divider.tabIndex = 0;
    nav.after(divider);
    let resizing = false;
    divider.addEventListener('pointerdown', (event) => {
        resizing = true;
        divider.setPointerCapture(event.pointerId);
        event.preventDefault();
    });
    const resize = (width) => {
        nav.style.width = Math.max(150, Math.min(420, width, inspector.clientWidth * 0.5)) + 'px';
        nav.style.flexBasis = nav.style.width;
        try {
            localStorage.setItem(widthKey, String(parseInt(nav.style.width)));
        } catch (_) {}
    };
    divider.addEventListener('pointermove', (event) => {
        if (resizing) resize(event.clientX - nav.getBoundingClientRect().left);
    });
    divider.addEventListener('pointerup', () => (resizing = false));
    divider.addEventListener('pointercancel', () => (resizing = false));
    divider.addEventListener('keydown', (event) => {
        if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault();
            resize(nav.clientWidth + (event.key === 'ArrowLeft' ? -15 : 15));
        }
    });
    root.parentElement?.querySelector('.scp-ctx-breakdown')?.remove();
    const chart = el('div', null, 'scp-ctx-breakdown'),
        data = contextTokenBreakdown(messages),
        bar = el('div', null, 'scp-ctx-bar'),
        legend = el('div', null, 'scp-ctx-legend'),
        head = el('button', null, 'scp-ctx-breakdown-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');
    head.append(
        el('strong', 'Total context ≈ ' + data.total.toLocaleString() + ' tokens · text estimates'),
        icon('chevron'),
    );
    head.addEventListener('click', () => {
        const expandedNow = chart.classList.toggle('scp-ctx-breakdown-open');
        head.setAttribute('aria-expanded', String(expandedNow));
    });
    chart.append(head);
    for (const row of data.rows) {
        const segment = el('div');
        segment.style.width = row.percent + '%';
        segment.style.background = row.color;
        segment.title = row.label + ': ≈ ' + row.tokens;
        bar.append(segment);
        const button = action(
            '● ' + row.label + ' · ' + row.tokens.toLocaleString() + ' · ' + row.percent.toFixed(1) + '%',
            () => {
                const terms = {
                    Lorebooks: 'lorebook_context',
                    Memory: 'persistent_memory',
                    'Context Pins': 'context_pins',
                    'Roleplay history': 'roleplay_context',
                    'SillyTavern prompts': 'st_roleplay_prompt',
                    'Characters & persona': 'character_information',
                };
                const tag = terms[row.label];
                const target = tag
                    ? [...rawById].find(([, raw]) => raw.trimStart().startsWith('<' + tag))
                    : [...rawById].find(([id]) => {
                          const index = Number(/^scp-ctx-b(\d+)$/.exec(id)?.[1]);
                          return (
                              Number.isInteger(index) &&
                              (row.label === 'Copilot instructions'
                                  ? messages[index]?.role === 'system'
                                  : messages[index]?.role === 'assistant')
                          );
                      });
                if (target) {
                    const control = buttonsById.get(target[0]);
                    for (
                        let group = control?.parentElement;
                        group && group !== nav;
                        group = group.parentElement
                    )
                        if (group.tagName === 'DETAILS') group.open = true;
                    control?.click();
                }
            },
        );
        button.style.color = row.color;
        legend.append(button);
    }
    chart.append(bar, legend);
    root.parentElement?.append(chart);
}
