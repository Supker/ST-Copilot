const MAX_LINKED_DOCUMENTS = 12;

function topicTerms(topic) {
    return [...new Set((String(topic || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu) || []).slice(0, 24))];
}

export function parseDocumentationMarkdown(markdown) {
    const sections = [];
    const links = [];
    const headingStack = [];
    let current = { heading: 'Introduction', level: 0, startLine: 1, lines: [] };
    let fence = null;
    const flush = () => {
        const body = current.lines.join('\n').trim();
        if (body) sections.push({
            heading: current.heading,
            parents: headingStack.filter(item => item.level < current.level).map(item => item.text),
            startLine: current.startLine,
            text: body,
        });
        current.lines = [];
    };
    const lines = String(markdown || '').split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const fenceMarker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (fenceMarker) {
            if (!fence) fence = fenceMarker;
            else if (fence[0] === fenceMarker[0] && fenceMarker.length >= fence.length) fence = null;
        }
        const heading = !fence && /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
        if (heading) {
            flush();
            const level = heading[1].length;
            while (headingStack.length && headingStack.at(-1).level >= level) headingStack.pop();
            const text = heading[2].trim();
            headingStack.push({ level, text });
            current = { heading: text, level, startLine: index + 2, lines: [] };
        } else {
            if (!current.lines.length && line.trim()) current.startLine = index + 1;
            current.lines.push(line);
            if (!fence) {
                const linkPattern = /(?<!!)\[([^\]]{1,160})\]\(([^)\s]{1,500})(?:\s+["'][^)]*["'])?\)/g;
                for (const match of line.matchAll(linkPattern)) {
                    links.push({ title: match[1].trim(), target: match[2] });
                    if (links.length >= MAX_LINKED_DOCUMENTS * 4) break;
                }
            }
        }
    }
    flush();
    return { sections, links: links.slice(0, MAX_LINKED_DOCUMENTS * 4) };
}

function sectionScore(section, terms) {
    const heading = section.heading.toLowerCase();
    const parents = section.parents.join(' ').toLowerCase();
    const body = section.text.toLowerCase();
    let score = 0;
    for (const term of terms) {
        if (heading.includes(term)) score += 7;
        if (parents.includes(term)) score += 3;
        const hits = body.split(term).length - 1;
        score += Math.min(hits, 5);
    }
    if (/```|(?:^|\n)\s*[-*+]\s|(?:^|\n)\s*\|/.test(section.text)) score += 1;
    return score;
}

function isComplexQuestion(topic) {
    const words = String(topic || '').trim().split(/\s+/).filter(Boolean).length;
    return words >= 9 || /\b(how|why|compare|difference|troubleshoot|configure|configuration|workflow|multiple|all|explain|steps)\b/i.test(topic || '');
}

function clipSection(text, limit) {
    if (text.length <= limit) return { text, clipped: false };
    const candidate = text.slice(0, limit);
    const boundary = Math.max(candidate.lastIndexOf('\n\n'), candidate.lastIndexOf('\n'));
    const end = boundary > limit * 0.65 ? boundary : limit;
    return { text: candidate.slice(0, end).trimEnd(), clipped: true };
}

function extractRelevantText(text, terms, limit) {
    if (text.length <= limit) return { text, clipped: false };
    const blocks = [];
    let current = [];
    let fence = false;
    for (const line of text.split('\n')) {
        if (!fence && !line.trim()) {
            if (current.length) blocks.push(current.join('\n'));
            current = [];
            continue;
        }
        current.push(line);
        if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) fence = !fence;
    }
    if (current.length) blocks.push(current.join('\n'));
    const ranked = blocks.map((block, index) => ({ block, index, score: sectionScore({ heading: '', parents: [], text: block }, terms) }))
        .sort((a, b) => b.score - a.score || a.index - b.index);
    const chosen = [];
    let size = 0;
    for (const item of ranked) {
        if (terms.length && item.score === 0) continue;
        if (item.block.length > limit && !chosen.length) {
            const snippets = [];
            for (const term of terms) {
                const index = item.block.toLowerCase().indexOf(term);
                if (index < 0) continue;
                const start = Math.max(0, index - 170);
                const end = Math.min(item.block.length, index + term.length + 260);
                snippets.push((start ? '…' : '') + item.block.slice(start, end).trim() + (end < item.block.length ? '…' : ''));
            }
            const picked = snippets.length ? [...new Set(snippets)].join('\n…\n') : clipSection(item.block, limit).text;
            return { text: clipSection(picked, limit).text, clipped: true };
        }
        if (size + item.block.length > limit) continue;
        chosen.push(item);
        size += item.block.length + 2;
    }
    if (!chosen.length) return clipSection(text, limit);
    return { text: chosen.sort((a, b) => a.index - b.index).map(item => item.block).join('\n\n'), clipped: true };
}

export function selectDocumentationSections(markdown, topic, { maxChars, page = 1 } = {}) {
    const parsed = parseDocumentationMarkdown(markdown);
    const terms = topicTerms(topic);
    const complex = isComplexQuestion(topic);
    const budget = Math.max(900, Math.min(maxChars ?? (complex ? 7600 : 3600), 9000));
    const maxSections = complex ? 5 : 3;
    const ranked = parsed.sections.map((section, order) => ({ ...section, score: sectionScore(section, terms), order }))
        .sort((a, b) => b.score - a.score || a.order - b.order);
    const relevant = terms.length ? ranked.filter(section => section.score > 0) : ranked;
    const candidates = relevant.length ? relevant : ranked;
    const sectionOffset = (page - 1) * maxSections;
    const pageSections = candidates.slice(sectionOffset, sectionOffset + maxSections);
    const selected = [];
    let used = 0;
    for (const section of pageSections) {
        if (terms.length && section.score === 0) continue;
        const label = [...section.parents, section.heading].filter(Boolean).join(' > ');
        const room = budget - used - label.length - 24;
        if (room < 240) continue;
        const excerpt = extractRelevantText(section.text, terms, Math.min(complex ? 3000 : 1450, room));
        selected.push({ heading: section.heading, section_path: label, line: section.startLine, text: excerpt.text, truncated: excerpt.clipped });
        used += label.length + excerpt.text.length + 24;
    }
    if (!selected.length && candidates.length && page === 1) {
        const first = pageSections[0] || candidates[0];
        const label = [...first.parents, first.heading].filter(Boolean).join(' > ');
        const excerpt = extractRelevantText(first.text, terms, Math.min(complex ? 3000 : 1450, budget - label.length - 24));
        selected.push({ heading: first.heading, section_path: label, line: first.startLine, text: excerpt.text, truncated: excerpt.clipped });
    }
    return {
        sections: selected,
        linkedDocuments: parsed.links,
        complex,
        truncated: selected.some(section => section.truncated),
        nextPage: sectionOffset + maxSections < candidates.length ? page + 1 : null,
    };
}

function readmeBlobPrefix(readmeSource, readmePath) {
    if (typeof readmeSource !== 'string' || typeof readmePath !== 'string' || !readmePath) return null;
    try {
        const source = new URL(readmeSource);
        if (source.origin !== 'https://github.com' || source.username || source.password || source.search || source.hash) return null;
        const suffix = '/' + readmePath.split('/').map(encodeURIComponent).join('/');
        if (!source.pathname.endsWith(suffix)) return null;
        const prefix = source.pathname.slice(0, -suffix.length);
        const parts = prefix.split('/');
        if (parts.length < 5 || parts[0] !== '' || !parts[1] || !parts[2] || parts[3] !== 'blob' || !parts.slice(4).join('/')) return null;
        return prefix;
    } catch { return null; }
}

export function resolveLinkedMarkdownPath(linkTarget, repositoryPath = '', readmeSource = null) {
    if (typeof linkTarget !== 'string' || !linkTarget || linkTarget.length > 500) return null;
    if (/^[a-z][a-z\d+.-]*:/i.test(linkTarget) || linkTarget.startsWith('//')) {
        let target;
        try { target = new URL(linkTarget); } catch { return null; }
        const prefix = readmeBlobPrefix(readmeSource, repositoryPath);
        if (!prefix || target.origin !== 'https://github.com' || target.username || target.password || target.search || !target.pathname.startsWith(prefix + '/')) return null;
        const encodedPath = target.pathname.slice(prefix.length + 1);
        let segments;
        try {
            segments = encodedPath.split('/').map(segment => decodeURIComponent(segment));
        } catch { return null; }
        if (segments.some(part => !part || part === '.' || part === '..' || part.includes('/') || part.includes('\\') || part.includes('\0'))) return null;
        const path = segments.join('/');
        return /\.mdx?$/i.test(path) && path.length <= 240 ? path : null;
    }
    let decoded;
    try { decoded = decodeURIComponent(linkTarget.split(/[?#]/, 1)[0]); } catch { return null; }
    if (!decoded || decoded.includes('\\') || decoded.startsWith('/') || decoded.includes('\0')) return null;
    const base = repositoryPath ? repositoryPath.split('/').slice(0, -1) : [];
    const parts = [...base];
    for (const part of decoded.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (!parts.length) return null;
            parts.pop();
        } else {
            parts.push(part);
        }
    }
    const path = parts.join('/');
    return /\.mdx?$/i.test(path) && path.length <= 240 ? path : null;
}

export function collectLinkedMarkdownDocuments(links, readmePath = 'README.md', readmeSource = null) {
    const documents = new Map();
    for (const link of links || []) {
        const path = resolveLinkedMarkdownPath(link.target, readmePath, readmeSource);
        if (!path || documents.has(path)) continue;
        documents.set(path, { path, title: link.title || path });
        if (documents.size >= MAX_LINKED_DOCUMENTS) break;
    }
    return [...documents.values()];
}
