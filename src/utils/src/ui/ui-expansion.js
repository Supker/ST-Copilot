import { actionAppearance, decorateAction, icon } from './ui-icons.js';
export function el(tag, text, className = '') {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
}
function assertCurrentContext(node) {
    for (let parent = node; parent; parent = parent.parentElement) {
        if (parent._scpContextCheck && !parent._scpContextCheck()) {
            throw new Error('The active context changed. Reopen this tool before continuing.');
        }
    }
}
export function action(label, handler, className = 'scp-action-btn') {
    const node = el('button', label, className);
    const appearance = actionAppearance(label);
    if (appearance) decorateAction(node, appearance[1], appearance[2]);
    node.type = 'button';
    node.addEventListener('click', async (event) => {
        if (node.disabled) return;
        try {
            if (!node.classList.contains('scp-hbtn-close')) assertCurrentContext(node);
            await handler(event);
        } catch (error) {
            globalThis.toastr?.error(error.message || String(error), 'ST-Copilot');
        }
    });
    return node;
}
export function field(label, input) {
    const node = el('label', null, 'scp-x-field');
    node.append(el('span', label), input);
    return node;
}
export function input(value = '', type = 'text') {
    const node = el('input', null, 'scp-sp-input');
    node.type = type;
    node.value = value;
    return node;
}
export function select(options, value) {
    const node = el('select', null, 'scp-sp-select');
    for (const option of options) {
        const [id, text] = Array.isArray(option) ? option : [option, option];
        const item = el('option', text);
        item.value = id;
        node.append(item);
    }
    node.value = value;
    return node;
}
export function toggle(label, checked, handler) {
    const wrap = el('label', null, 'scp-x-switch');
    const box = input('', 'checkbox');
    box.checked = !!checked;
    box.setAttribute('aria-label', label);
    const track = el('span', null, 'scp-x-switch-track');
    track.append(el('span'));
    wrap.append(box, track, el('span', label));
    box.addEventListener('change', async () => {
        try {
            assertCurrentContext(wrap);
            await handler(box.checked);
        } catch (error) {
            box.checked = !box.checked;
            globalThis.toastr?.error(error.message);
        }
    });
    return wrap;
}
export function modal(id, title, { wide = false, onClose, isCurrent, animate = false } = {}) {
    const existing = document.getElementById(id);
    if (existing?._scpClose) existing._scpClose();
    existing?.remove();
    const previous = document.activeElement;
    const overlay = el('div', null, 'scp-modal-overlay scp-x-overlay');
    overlay.id = id;
    overlay._scpContextCheck = isCurrent;
    overlay.style.zIndex = 'var(--scp-z-modal,100040)';
    const source = document.querySelector('.scp-window');
    if (source && typeof getComputedStyle === 'function') {
        const theme = getComputedStyle(source);
        for (let i = 0; i < theme.length; i++) {
            const key = theme[i];
            if (key.startsWith('--scp-')) overlay.style.setProperty(key, theme.getPropertyValue(key));
        }
    }
    const dialog = el('section', null, 'scp-modal scp-x-dialog' + (wide ? ' scp-x-wide' : ''));
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);
    const header = el('div', null, 'scp-modal-header');
    let closing = false, entrance = [];
    const motionAllowed = () => animate && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const close = () => {
        if (closing) return;
        if (onClose?.() === false) return;
        closing = true;
        if (motionAllowed()) {
            for (const animation of entrance) animation.cancel();
            overlay.classList.add('scp-closing');
            overlay.inert = true;
            if (dialog.animate) {
                overlay.animate([{opacity:1},{opacity:0}],{duration:160,fill:'forwards'});
                dialog.animate([{transform:'translateY(0) scale(1)',opacity:1},{transform:'translateY(-8px) scale(.98)',opacity:0}],{duration:160,easing:'ease-in',fill:'forwards'});
            }
            setTimeout(() => overlay.remove(), 180);
        } else overlay.remove();
        previous?.focus?.();
    };
    overlay._scpClose = close;
    const heading = el('strong', title),
        titleIcon = {
            'Memory Manager': 'memory',
            'Context Pins': 'pin',
            'Lorebook Knowledge Graph': 'graph',
            'Lorebook Activation Inspector': 'activity',
            'Change Journal': 'history',
            'Copilot sessions': 'chat',
            'Session tags': 'tag',
            'Create tag': 'tag',
            'Edit tag': 'tag',
            'Search & Command Palette': 'terminal',
        }[title];
    if (titleIcon) heading.prepend(icon(titleIcon));
    header.append(heading, action('×', close, 'scp-hbtn scp-hbtn-close'));
    const body = el('div', null, 'scp-x-body');
    const status = el('div', '', 'scp-manager-status');
    status.setAttribute('role', 'status');
    dialog.append(header, body, status);
    overlay.append(dialog);
    document.body.append(overlay);
    overlay.style.display = 'flex';
    if (motionAllowed() && dialog.animate) {
        overlay.classList.add('scp-waapi-modal');
        requestAnimationFrame(() => {
            if (closing || !overlay.isConnected) return;
            entrance = [
                overlay.animate([{opacity:0},{opacity:1}],{duration:220,easing:'ease-out'}),
                dialog.animate([{opacity:0,transform:'translateY(-12px) scale(.97)'},{opacity:1,transform:'translateY(0) scale(1)'}],{duration:240,easing:'cubic-bezier(.16,1,.3,1)'}),
            ];
        });
    }
    overlay.addEventListener('pointerdown', (event) => {
        if (event.target === overlay) close();
    });
    overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
        if (event.key === 'Tab') {
            const nodes = [...dialog.querySelectorAll('button,input,select,textarea,[tabindex="0"]')].filter(
                (n) => !n.disabled && n.getClientRects().length,
            );
            if (!nodes.length) return;
            const edge = event.shiftKey ? nodes[0] : nodes.at(-1);
            if (document.activeElement === edge) {
                event.preventDefault();
                (event.shiftKey ? nodes.at(-1) : nodes[0]).focus();
            }
        }
    });
    requestAnimationFrame(() => dialog.querySelector('input,button')?.focus());
    return { overlay, dialog, header, body, status, close };
}
export const clone = (value) => (value === undefined ? undefined : structuredClone(value));
export function canonical(value) {
    if (value === undefined) return 'undefined';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    return (
        '{' +
        Object.keys(value)
            .sort()
            .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
            .join(',') +
        '}'
    );
}
