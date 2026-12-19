import { icon } from '../ui/ui-icons.js';
import { getSettings, saveSettings, getCurrentSession, getChatBucket } from '../session.js';
import {
    openContextPins,
    pinRoleplayMessage,
    addContextPin,
    getContextPins,
    toggleRoleplayPin,
    syncMessageContextPins,
    syncPinButton,
    syncRoleplayPinButtonVisibility,
} from './feature-context-pins.js';
import { openMemoryManager, expireTemporaryMemories } from './feature-memory.js';
import { openJournalHistory } from './feature-journal-history.js';
import { openSessionOrganizer } from './feature-session-organizer.js';
import { openCommandPalette, setupCommandPalette } from '../ui/ui-command-palette.js';
import { action, el, toggle } from '../ui/ui-expansion.js';

export function setupExpansion() {
    const refreshContextCount = () => import('../ui/ui-chat.js').then(ui => ui.updateMsgCount(getCurrentSession()));
    for (const event of ['scp-settings-updated', 'scp-context-pins-updated', 'scp-session-updated'])
        document.addEventListener(event, refreshContextCount);
    const menu = document.getElementById('scp-menu-panel');
    const groups = {};
    for (const [key, title] of [
        ['managers', 'Managers'],
        ['context', 'Context & world'],
        ['history', 'History & actions'],
    ]) {
        const group = el('section', null, 'scp-menu-section');
        group.append(el('div', title, 'scp-menu-section-title'));
        groups[key] = group;
    }
    const existing = (id, label, name, group) => {
        const button = document.getElementById(id);
        if (!button) return;
        button.replaceChildren(icon(name), el('span', label));
        groups[group].append(button);
    };
    existing('scp-menu-char-item', 'Character Manager', 'user', 'managers');
    existing('scp-menu-lb-item', 'Lorebook Manager', 'book', 'managers');
    existing('scp-menu-journal-item', 'Journal', 'history', 'history');
    const addMenu = (label, name, group, run) => {
        const button = action(
            '',
            async () => {
                menu?.classList.remove('open');
                document.getElementById('scp-menu-trigger')?.classList.remove('active');
                await run();
            },
            'scp-menu-item',
        );
        button.append(icon(name), el('span', label));
        groups[group].append(button);
    };
    addMenu('Memory Manager', 'memory', 'managers', () => openMemoryManager());
    existing('scp-menu-prompt-item', 'Prompt Manager', 'file', 'managers');
    addMenu('Lorebook Knowledge Graph', 'graph', 'context', () =>
        import('./feature-lorebook-graph.js').then((m) => m.openLorebookGraph()),
    );
    addMenu('Activation Inspector', 'activity', 'context', () =>
        import('./feature-activation-inspector.js').then((m) => m.openActivationInspector()),
    );
    addMenu('Context Pins', 'pin', 'context', () => openContextPins());
    addMenu('Command Palette', 'terminal', 'history', () => openCommandPalette());
    addMenu('Sessions & Tags', 'tag', 'history', () => openSessionOrganizer());

    if (menu) menu.replaceChildren(...Object.values(groups));
    const menuTrigger = document.getElementById('scp-menu-trigger');
    menu?.setAttribute('role', 'menu');
    menuTrigger?.setAttribute('aria-haspopup', 'menu');
    menuTrigger?.setAttribute('aria-expanded', 'false');
    if (menu)
        new MutationObserver(() =>
            menuTrigger?.setAttribute('aria-expanded', String(menu.classList.contains('open'))),
        ).observe(menu, { attributes: true, attributeFilter: ['class'] });
    for (const button of menu?.querySelectorAll('button') || []) button.setAttribute('role', 'menuitem');
    menuTrigger?.addEventListener('click', (event) => {
        const bounds = menuTrigger.getBoundingClientRect(),
            windowBounds = menuTrigger.closest('.scp-window')?.getBoundingClientRect();
        if (menu)
            menu.style.maxHeight =
                Math.max(
                    120,
                    Math.min(
                        innerHeight - bounds.bottom - 14,
                        (windowBounds?.bottom || innerHeight) - bounds.bottom - 12,
                    ),
                ) + 'px';
        menuTrigger.setAttribute('aria-expanded', String(menu?.classList.contains('open')));
        if (event.detail === 0 && menu?.classList.contains('open')) menu.querySelector('button')?.focus();
    });
    menu?.addEventListener('keydown', (event) => {
        const buttons = [...menu.querySelectorAll('button')],
            index = buttons.indexOf(document.activeElement);
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            buttons[
                event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? buttons.length - 1
                      : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            ]?.focus();
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            menu.classList.remove('open');
            menuTrigger?.classList.remove('active');
            menuTrigger?.setAttribute('aria-expanded', 'false');
            menuTrigger?.focus();
        }
    });
    document
        .getElementById('scp-new-sess-btn')
        ?.after(
            action('Organize Sessions', () => openSessionOrganizer(), 'scp-sess-new-btn'),
        );
    const memoryPane = document.getElementById('scp-sp-pane-memory');
    if (memoryPane) {
        memoryPane.prepend(
            action('Open Memory Manager', () => openMemoryManager()),
        );
    }
    const updateViewport = () => {
        const viewport = window.visualViewport;
        document.documentElement.style.setProperty(
            '--scp-viewport-height',
            (viewport?.height || window.innerHeight) + 'px',
        );
        document.documentElement.style.setProperty('--scp-viewport-top', (viewport?.offsetTop || 0) + 'px');
    };
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    updateViewport();
    let scheduled = false;
    let scheduledTimer = null;
    const addPins = () => {
        scheduled = false;
        scheduledTimer = null;
        const shouldHidePin = !!getSettings().hideRoleplayMessagePins;
        if (shouldHidePin) {
            for (const old of document.querySelectorAll('#chat .scp-rp-pin')) {
                syncRoleplayPinButtonVisibility(old, true);
            }
            return;
        }
        const pins = getContextPins();
        const stampKeys = new Set();
        const origKeys = new Set();
        for (const pin of pins) {
            if (pin.type !== 'roleplay' || !pin.source) continue;
            if (pin.source.stamp) stampKeys.add(`${pin.source.name}\0${pin.source.stamp}`);
            else origKeys.add(`${pin.source.name}\0${pin.source.original}`);
        }
        const chatArr = SillyTavern.getContext().chat || [];
        for (const message of document.querySelectorAll('#chat .mes[mesid]')) {
            const controls = message.querySelector('.extraMesButtons') || message.querySelector('.mes_buttons');
            if (!controls) continue;
            const old = message.querySelector('.scp-rp-pin');
            if (old) {
                if (old.parentElement !== controls) controls.prepend(old);
                syncRoleplayPinButtonVisibility(old, false);
            }
            const record = chatArr[Number(message.getAttribute('mesid'))];
            const pinned = !!(record && (
                stampKeys.has(`${record.name}\0${String(record.send_date ?? '')}`) ||
                origKeys.has(`${record.name}\0${record.mes}`)
            ));
            if (old) {
                syncPinButton(old, pinned);
                continue;
            }
            const button = action(
                '',
                () => {
                    const isPinned = toggleRoleplayPin(Number(message.getAttribute('mesid')));
                    globalThis.toastr?.success(isPinned ? 'Message pinned to Copilot context.' : 'Message unpinned.');
                },
                'mes_button scp-rp-pin',
            );
            syncPinButton(button, pinned);
            syncRoleplayPinButtonVisibility(button, false);
            controls.prepend(button);
        }
    };
    const scheduleAddPins = () => {
        if (scheduled) return;
        scheduled = true;
        if (getSettings().performanceMode) {
            scheduledTimer = setTimeout(addPins, 250);
        } else {
            requestAnimationFrame(addPins);
        }
    };
    document.addEventListener('scp-context-pins-updated', () => {
        addPins();
        const pins = getContextPins(), session = getCurrentSession();
        for (const button of document.querySelectorAll('.scp-copilot-pin')) {
            const pinned = pins.some(pin => pin.type === 'copilot' && pin.source.sessionId === session?.id && pin.source.messageId === button.dataset.messageId);
            syncPinButton(button, pinned);
        }
        const chatArr = SillyTavern.getContext().chat || [];
        for (const button of document.querySelectorAll('.scp-picker-pin')) {
            const record = chatArr[Number(button.dataset.index)];
            syncPinButton(button, !!record && pins.some(pin => pin.type === 'roleplay' && (pin.source.stamp
                ? pin.source.stamp === String(record.send_date ?? '') && pin.source.name === record.name
                : pin.source.original === record.mes && pin.source.name === record.name)));
        }
    });
    document.addEventListener('scp-session-updated', () => syncMessageContextPins());
    document.addEventListener('scp-settings-updated', scheduleAddPins);
    const chat = document.getElementById('chat');
    if (chat) {
        new MutationObserver((mutations) => {
            const touchedMes = mutations.some(m =>
                [...m.addedNodes, ...m.removedNodes].some(n => n.nodeType === 1 && (n.classList?.contains('mes') || n.querySelector?.('.mes'))),
            );
            if (touchedMes) scheduleAddPins();
        }).observe(chat, { childList: true });
        addPins();
    }
    const ctx = SillyTavern.getContext(),
        types = ctx.event_types || ctx.eventTypes || {};
    for (const name of ['MESSAGE_RECEIVED', 'MESSAGE_SENT', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'CHAT_CHANGED'])
        if (types[name])
            ctx.eventSource?.on(types[name], (index) => {
                try {
                    syncMessageContextPins(name === 'MESSAGE_SWIPED' ? { roleplaySwipedIndex: Number(index) } : {});
                    expireTemporaryMemories();
                    scheduleAddPins();
                } catch (error) {
                    console.warn('ST-Copilot: memory expiration could not be recorded', error);
                }
            });
    setupCommandPalette();
}
