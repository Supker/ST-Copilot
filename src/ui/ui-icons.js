const paths = {
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    pin: '<path d="m15 3 6 6-4 1-3 5-1 4-3-3-6 6 6-6-3-3 4-1 5-3z"/>',
    pinFilled: '<path fill="currentColor" d="m15 3 6 6-4 1-3 5-1 4-3-3-3-3 4-1 5-3z"/><path d="m10 16-6 6"/>',
    pinOff: '<path d="m15 3 6 6-4 1-3 5-1 4-3-3-6 6 6-6-3-3 4-1 5-3z"/>',
    book: '<path d="M3 4h6a4 4 0 0 1 3 2 4 4 0 0 1 3-2h6v15h-6a4 4 0 0 0-3 2 4 4 0 0 0-3-2H3zM12 6v15"/>',
    memory: '<path d="M9 4a3 3 0 0 0-5 3 4 4 0 0 0-1 7 4 4 0 0 0 6 5m6-15a3 3 0 0 1 5 3 4 4 0 0 1 1 7 4 4 0 0 1-6 5M9 3v18m6-18v18M5 10h4m6 3h4"/>',
    user: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    code: '<path d="m8 5-7 7 7 7m8-14 7 7-7 7m-3-16-2 20"/>',
    graph: '<circle cx="5" cy="5" r="3"/><circle cx="19" cy="7" r="3"/><circle cx="11" cy="20" r="3"/><path d="m8 5 8 2M6 8l4 9m7-7-4 7"/>',
    activity: '<path d="M2 12h5l3-9 4 18 3-9h5"/>',
    history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7m2-4v6l4 2"/>',
    terminal: '<path d="m4 5 6 7-6 7m9 0h7"/>',
    settings:
        '<path d="M4 5h16M4 12h16M4 19h16"/><circle cx="8" cy="5" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="19" r="2"/>',
    file: '<path d="M14 2H5v20h14V7zM14 2v6h5M8 12h8m-8 4h8"/>',
    tools: '<path d="m4 3 4 4-2 3-4-4a6 6 0 0 0 8 8l8 8 4-4-8-8a6 6 0 0 0-8-8z"/>',
    ai: '<path d="m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3zm7-1v4m-2-2h4"/>',
    plus: '<path d="M12 4v16M4 12h16"/>',
    edit: '<path d="m16 3 5 5-13 13H3v-5zM14 5l5 5"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    close: '<path d="m5 5 14 14M5 19 19 5"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
    link: '<path d="m10 7 3-3a5 5 0 0 1 7 7l-3 3m-3 3-3 3a5 5 0 0 1-7-7l3-3m1 6 8-8"/>',
    reset: '<path d="M3 10a9 9 0 1 1 2 8M3 3v7h7"/>',
    fit: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
    expand: '<path d="M8 3H3v5m0-5 7 7m6-7h5v5m0-5-7 7M3 16v5h5m-5 0 7-7m11 2v5h-5m5 0-7-7"/>',
    filter: '<path d="M3 4h18l-7 8v7l-4 2v-9z"/>',
    tag: '<path d="M3 3h8l11 11-8 8L3 11z"/><circle cx="7.5" cy="7.5" r="1"/>',
    layers: '<path d="m12 2 10 6-10 6L2 8zm-9 11 9 6 9-6m-18 5 9 6 9-6"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 11v6m0-10h.01"/>',
    lock: '<rect x="4" y="10" width="16" height="12" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/>',
    chat: '<path d="M21 15a3 3 0 0 1-3 3H8l-6 4V5a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3z"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    grip: '<circle cx="8" cy="5" r="1"/><circle cx="16" cy="5" r="1"/><circle cx="8" cy="12" r="1"/><circle cx="16" cy="12" r="1"/><circle cx="8" cy="19" r="1"/><circle cx="16" cy="19" r="1"/>',
    arrowUp: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14m-6-6 6 6 6-6"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 4.2A10.7 10.7 0 0 1 12 4c6 0 10 8 10 8a18.5 18.5 0 0 1-3.1 4.2M6.1 6.1C3.6 7.8 2 12 2 12s4 8 10 8a10.4 10.4 0 0 0 4-.8"/>',
};
export function iconSvg(name, className = '') {
    const cls = ('scp-icon ' + className).trim();
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="${cls}">${paths[name] || paths.file}</svg>`;
}
export function icon(name, className = '') {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('fill', 'none');
    node.setAttribute('stroke', 'currentColor');
    node.setAttribute('stroke-width', '1.7');
    node.setAttribute('stroke-linecap', 'round');
    node.setAttribute('stroke-linejoin', 'round');
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('class', 'scp-icon ' + className);
    node.innerHTML = paths[name] || paths.file;
    return node;
}
export function decorateAction(node, name, tone) {
    node.prepend(icon(name));
    if (tone) node.classList.add('scp-tone-' + tone);
    return node;
}
export function actionAppearance(label) {
    const rules = [
        [/^(?:AI |Analyze)/i, 'ai', 'ai'],
        [/^(?:Stop)/i, 'stop', 'danger'],
        [/^(?:Delete|Remove|Reject)/i, 'trash', 'danger'],
        [/^(?:Apply|Accept|Save|Create tag|Pin text|Add$)/i, 'check', 'success'],
        [/^(?:Edit|Rename|Update)/i, 'edit'],
        [/^(?:Copy)/i, 'copy'],
        [/^(?:History|Object history|Undo|Redo|Recover)/i, 'history'],
        [/^(?:Source|Open in|Open source)/i, 'link'],
        [/^(?:Reset|Refresh)/i, 'reset'],
        [/^(?:Pin|Unpin)/i, 'pin'],
        [/^(?:Tags|Create tag)/i, 'tag'],
        [/^Organize Sessions/i, 'layers'],
        [/^(?:Diff)/i, 'code'],
        [/^(?:Consolidate)/i, 'layers'],
    ];
    return rules.find(([pattern]) => pattern.test(label));
}
