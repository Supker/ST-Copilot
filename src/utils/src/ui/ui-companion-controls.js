export function companionExpressionIcon(pose = 'excited') {
    const expressions = {
        present: '<path d="M8 14c2 2 6 2 8 0M8 9h.01M16 9h.01"/>',
        wave: '<path d="m7 9 2-1 2 1m3 0 2-1 2 1M8 14c2 3 6 3 8 0"/>',
        confident: '<path d="m7 8 4 1m2 0 4-1M8 15c3 0 6 0 8-2"/>',
        think: '<path d="M8 9h.01M16 9h.01m-6 7 4-1M15 5l3-1"/>',
        thumbs: '<path d="m7 9 2-1 2 1m3 0 2-1 2 1M8 14c2 2 6 2 8 0"/>',
        excited: '<path d="m7 10 2-2 2 2m3 0 2-2 2 2M8 14h8c0 5-8 5-8 0Z"/>',
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/>${expressions[pose] || expressions.excited}</svg>`;
}
