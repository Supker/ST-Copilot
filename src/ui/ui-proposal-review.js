function element(tag, name, text) {
    const el = document.createElement(tag);
    el.className = name;
    if (text !== undefined) el.textContent = text;
    return el;
}

export function selectionFor(items, pending, button, refresh) {
    const boxes = new Map(), label = button.textContent;
    function selected(i) { return pending(i) && boxes.get(i)?.checked; }
    function sync() {
        let count = 0;
        for (const [i, box] of boxes) {
            box.hidden = !pending(i);
            if (box.hidden) box.checked = false;
            if (box.checked) count++;
            items[i].classList?.toggle('scp-picked', box.checked);
        }
        if (!button.textContent.includes('Applying')) button.textContent = count ? 'Apply selected (' + count + ')' : label;
        return count;
    }
    if (items.filter((_, i) => pending(i)).length > 1) items.forEach((item, i) => {
        if (!pending(i)) return;
        const header = item.querySelector('.scp-lb-proposal-item-header');
        if (!header) return;
        const box = element('input', 'scp-pick');
        box.type = 'checkbox';
        box.title = 'Select for batch apply';
        box.setAttribute('aria-label', 'Select change ' + (i + 1));
        box.addEventListener('click', event => event.stopPropagation());
        box.addEventListener('change', () => { sync(); refresh?.(); });
        header.insertBefore(box, header.firstChild || null);
        boxes.set(i, box);
    });
    return { sync, includes: i => ![...boxes.keys()].some(selected) || selected(i) };
}

export function similarAnchors(source, query) {
    const clean = s => s.toLowerCase().replace(/\s+/g, ' ').trim();
    const grams = s => {
        const set = new Set();
        for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
        return set;
    };
    const needle = clean(query);
    if (needle.length < 2) return [];
    const wanted = grams(needle);
    const candidates = new Map();
    const lines = source.split('\n');
    const height = query.split('\n').length;
    for (let i = 0; i < lines.length; i++) {
        const block = lines.slice(i, i + Math.min(height, 40)).join('\n');
        for (const part of [block, ...lines[i].split(/(?<=[.!?。！？])\s+/u)]) {
            const value = part.trim();
            if (!value || value === query || candidates.has(value)) continue;
            const tokens = grams(clean(value));
            let common = 0;
            for (const token of tokens) if (wanted.has(token)) common++;
            const score = 2 * common / (tokens.size + wanted.size);
            if (score >= .24) candidates.set(value, score);
        }
    }
    return [...candidates].sort((a,b) => b[1] - a[1]).filter(([s]) => source.indexOf(s) === source.lastIndexOf(s)).slice(0,3).map(([s]) => s);
}

export function anchorHelp(panel, input, source) {
    const find = element('button', 'scp-review-link', 'Find similar anchor');
    find.type = 'button';
    const options = element('div', 'scp-anchor-results');
    options.setAttribute('aria-live', 'polite');
    input.addEventListener('input', () => options.replaceChildren());
    find.addEventListener('click', () => {
        options.replaceChildren();
        if (input.disabled) return;
        const matches = similarAnchors(source() || '', input.value);
        if (!matches.length) options.textContent = 'No unique match. Try a longer phrase from the original.';
        for (const match of matches) {
            const pick = element('button', 'scp-anchor-pick', match);
            pick.type = 'button';
            pick.title = match;
            pick.addEventListener('click', () => {
                if (input.disabled) return;
                input.value = match;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.focus();
            });
            options.appendChild(pick);
        }
    });
    panel.append(find, options);
}

