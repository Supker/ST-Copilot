import { _dbgAdd } from './util-debug.js';

export function _repairJSON(raw) {
    let s = raw;
    s = s.replace(/,\s*([\}\]])/g, '$1');
    try {
        s = s.replace(/"((?:[^"\\]|\\.)*)"/g, (match, inner) => {
            const fixed = inner.replace(/(?<!\\)"/g, '\\"');
            return `"${fixed}"`;
        });
    } catch (_) {}
    const opens = (s.match(/[\[{]/g) || []).length;
    const closes = (s.match(/[\]\}]/g) || []).length;
    if (opens > closes) {
        const stack = [];
        for (const ch of s) {
            if (ch === '{') stack.push('}');
            else if (ch === '[') stack.push(']');
            else if (ch === '}' || ch === ']') stack.pop();
        }
        s += stack.reverse().join('');
    }
    return s;
}

export function _sanitizeProposedTags(value) {
    if (typeof value !== 'string') return '';
    let cleaned = value.trim();

    try {
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed)) {
            return parsed.map(t => String(t).trim()).filter(Boolean).join(', ');
        }
        if (typeof parsed === 'string') {
            cleaned = parsed.trim();
        }
    } catch (_) {}

    cleaned = cleaned.replace(/^\[\s*|\]\s*$/g, '').trim();

    const quotedMatches = [...cleaned.matchAll(/["']([^"']+)["']/g)].map(m => m[1].trim());
    if (quotedMatches.length > 0) {
        return quotedMatches.filter(Boolean).join(', ');
    }

    return cleaned.split(',')
        .map(item => item.replace(/[\[\]"']/g, '').trim())
        .filter(Boolean)
        .join(', ');
}

// ─── Anchor matching (shared by card, chat and lorebook edits) ───────────────

// A word is a run of Unicode letters/marks/numbers; every Han/Hiragana/Katakana
// character is its own token (those scripts have no spaces).
const _TOKEN_SRC = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]|(?:(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}])[\\p{L}\\p{M}\\p{N}])+';
const TOKEN_RE = new RegExp(_TOKEN_SRC, 'u');

const FUZZY_MIN_SCORE = 0.9;
const FUZZY_AMBIGUITY_MARGIN = 0.05;

function _levenshtein(a, b) {
    if (a === b) return 0;
    const l1 = a.length, l2 = b.length;
    if (l1 === 0) return l2;
    if (l2 === 0) return l1;
    let prev = new Int32Array(l2 + 1);
    let curr = new Int32Array(l2 + 1);
    for (let j = 0; j <= l2; j++) prev[j] = j;
    for (let i = 1; i <= l1; i++) {
        curr[0] = i;
        for (let j = 1; j <= l2; j++) {
            const cost = (a.charAt(i - 1) === b.charAt(j - 1)) ? 0 : 1;
            curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
        }
        const t = prev; prev = curr; curr = t;
    }
    return prev[l2];
}

function _tokenSimilarity(t1, t2) {
    if (t1 === t2) return 1.0;
    if (t1.length >= 3 && t2.length >= 3) {
        if (t1.startsWith(t2) || t2.startsWith(t1)) return 0.85;
    }
    return 1 - (_levenshtein(t1, t2) / Math.max(t1.length, t2.length));
}

function _tokensWithOffsets(text) {
    const tokens = [];
    const re = new RegExp(TOKEN_RE.source, 'gu');
    let m;
    while ((m = re.exec(text)) !== null) {
        tokens.push({ text: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
    }
    return tokens;
}

export function _normalizeWithMap(text, { foldCase = false, foldUnicode = false } = {}) {
    const out = [], map = [], endMap = [];
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (/\s/.test(ch)) {
            let j = i;
            while (j + 1 < s.length && /\s/.test(s[j + 1])) j++;
            out.push(' '); map.push(i); endMap.push(j + 1);
            i = j;
            continue;
        }
        let rep = ch;
        if ('\u2018\u2019\u201A\u2032'.includes(ch)) rep = "'";
        else if ('\u201C\u201D\u201E\u2033'.includes(ch)) rep = '"';
        else if ('\u2010\u2011\u2012\u2013\u2014\u2212'.includes(ch)) rep = '-';
        else if (ch === '\u2026') rep = '...';
        if (foldUnicode) {
            if ('\u00AB\u00BB\u201F\u201B'.includes(ch)) rep = '"';
            else if (ch === '\u0451') rep = '\u0435';
            else if (ch === '\u0401') rep = '\u0415';
            if (rep === "'") rep = '"';
        }
        if (foldCase) rep = rep.toLowerCase();
        // Collapse consecutive dash runs when foldUnicode is on so "--" matches "—".
        if (foldUnicode && rep === '-' && out.length && out[out.length - 1] === '-') {
            endMap[endMap.length - 1] = i + 1;
            continue;
        }
        for (const r of rep) { out.push(r); map.push(i); endMap.push(i + 1); }
    }
    return { text: out.join(''), map, endMap };
}

function _allOccurrences(hay, needle) {
    const hits = [];
    if (!needle) return hits;
    let idx = hay.indexOf(needle);
    while (idx !== -1) {
        hits.push({ start: idx, end: idx + needle.length });
        idx = hay.indexOf(needle, idx + needle.length);
    }
    return hits;
}

/** All non-overlapping literal hits of the trimmed query; exact first, then normalized, then unicode/case-folded. */
export function _findLiteral(src, query) {
    const q = String(query ?? '').trim();
    if (!q) return [];
    const exact = _allOccurrences(src, q);
    if (exact.length) return exact;
    const ns = _normalizeWithMap(src);
    const nq = _normalizeWithMap(q).text.trim();
    if (nq) {
        const hits = _allOccurrences(ns.text, nq);
        if (hits.length) return hits.map(h => ({ start: ns.map[h.start], end: ns.endMap[h.end - 1] }));
    }
    const fs = _normalizeWithMap(src, { foldCase: true, foldUnicode: true });
    const fq = _normalizeWithMap(q, { foldCase: true, foldUnicode: true }).text.trim();
    if (!fq) return [];
    return _allOccurrences(fs.text, fq).map(h => ({ start: fs.map[h.start], end: fs.endMap[h.end - 1] }));
}

/** Windowed token-similarity search. Returns 0..2 hits (2 = a second, equally good window exists). */
function _findFuzzy(srcText, queryText, minScore = FUZZY_MIN_SCORE) {
    const srcTokens = _tokensWithOffsets(srcText);
    const queryTokens = (queryText.toLowerCase().match(new RegExp(TOKEN_RE.source, 'gu'))) || [];
    if (!queryTokens.length || !srcTokens.length) return [];
    // Bound worst-case O(N * Q * W^2) work so huge lorebooks/anchors never freeze the UI.
    if (queryTokens.length > 80 || srcTokens.length * queryTokens.length > 250000) return [];

    const minWin = Math.max(1, queryTokens.length - 1);
    const maxWin = queryTokens.length + 1;
    const cands = [];
    let best = 0;
    for (let win = minWin; win <= maxWin; win++) {
        for (let i = 0; i <= srcTokens.length - win; i++) {
            const compareCount = Math.max(queryTokens.length, win);
            let total = 0;
            for (let j = 0; j < compareCount; j++) {
                const qT = queryTokens[j];
                const wT = srcTokens[i + j]?.text;
                if (j < win && qT && wT) total += _tokenSimilarity(qT, wT);
            }
            const score = total / compareCount;
            if (score > best) best = score;
            if (score >= minScore - FUZZY_AMBIGUITY_MARGIN) cands.push({ i, e: i + win - 1, score });
        }
    }
    if (best < minScore) return [];

    const top = cands.filter(c => c.score === best)[0];
    const second = cands
        .filter(c => (c.e < top.i || c.i > top.e) && c.score >= best - FUZZY_AMBIGUITY_MARGIN)
        .sort((a, b) => b.score - a.score)[0];

    const toRange = (c) => {
        let startPos = srcTokens[c.i].start;
        let endPos = srcTokens[c.e].end;
        const qLower = queryText.toLowerCase();
        const lastQTok = queryTokens[queryTokens.length - 1];
        const lastTokIdx = qLower.lastIndexOf(lastQTok);
        if (lastTokIdx !== -1) {
            const trail = queryText.slice(lastTokIdx + lastQTok.length).match(/^[^\p{L}\p{M}\p{N}]+/u);
            if (trail && srcText.slice(endPos, endPos + trail[0].length) === trail[0]) endPos += trail[0].length;
        }
        const firstQTok = queryTokens[0];
        const firstTokIdx = qLower.indexOf(firstQTok);
        if (firstTokIdx > 0) {
            const lead = queryText.slice(0, firstTokIdx).match(/[^\p{L}\p{M}\p{N}]+$/u);
            if (lead && srcText.slice(startPos - lead[0].length, startPos) === lead[0]) startPos -= lead[0].length;
        }
        return { start: startPos, end: endPos, score: c.score };
    };
    const hits = [toRange(top)];
    if (second) hits.push(toRange(second));
    return hits;
}

/** literal hits, else fuzzy hits. */
function _locatePart(text, query) {
    const lit = _findLiteral(text, query);
    if (lit.length) return lit;
    return _findFuzzy(text, query);
}

export function locateAnchor(src, searchText) {
    const srch = String(searchText ?? '');
    if (!srch.trim()) return { reason: 'not_found' };

    const whole = _findLiteral(src, srch);
    if (whole.length === 1) return { hit: whole[0] };
    if (whole.length > 1) return { reason: 'ambiguous' };

    let sepIdx = srch.indexOf(' || '), sepLen = 4;
    if (sepIdx === -1) { sepIdx = srch.indexOf('||'); sepLen = 2; }
    if (sepIdx > 0 && srch.length - sepIdx - sepLen > 0) {
        const first = srch.slice(0, sepIdx).trim();
        const last = srch.slice(sepIdx + sepLen).trim();
        if (first && last) {
            const fh = _locatePart(src, first);
            if (fh.length === 0) return { reason: 'not_found' };
            if (fh.length > 1) return { reason: 'ambiguous' };
            const rest = src.slice(fh[0].end);
            const lh = _locatePart(rest, last);
            if (lh.length === 0) return { reason: 'not_found' };
            if (lh.length > 1) return { reason: 'ambiguous' };
            return { hit: { start: fh[0].start, end: fh[0].end + lh[0].end } };
        }
    }

    const fuzzy = _findFuzzy(src, srch.trim());
    if (fuzzy.length === 0) return { reason: 'not_found' };
    if (fuzzy.length > 1) return { reason: 'ambiguous' };
    return { hit: fuzzy[0] };
}

export function applySearchReplaceToField(fieldContent, searchText, replaceText) {
    if (!fieldContent) return { result: replaceText || '', matched: true };
    const src = fieldContent;
    const repl = replaceText || '';
    const found = locateAnchor(src, searchText);
    if (found.hit) {
        return {
            result: src.slice(0, found.hit.start) + repl + src.slice(found.hit.end),
            matched: true,
        };
    }
    _dbgAdd('PATCH_ANCHOR_FAILED', { search: searchText, srcLength: src.length, reason: found.reason });
    return { result: src, matched: false, reason: found.reason };
}

export function applyBulkReplacement(content, search, replace) {
    const src = String(content ?? '');
    const srch = String(search ?? '');
    const repl = String(replace ?? '');
    if (!srch.trim()) return { result: src, matched: false };
    if (srch.includes('||')) {
        const r = applySearchReplaceToField(src, srch, repl);
        return { result: r.result, matched: r.matched };
    }
    const WORD = '[\\p{L}\\p{M}\\p{N}_]';
    const chars = Array.from(srch);
    const isWord = ch => new RegExp(WORD, 'u').test(ch);
    let pattern = srch.replace(/[.*+?^${}()|[\]\\\-]/g, '\\$&');
    if (isWord(chars[0])) pattern = `(?<!${WORD})` + pattern;
    if (isWord(chars[chars.length - 1])) pattern += `(?!${WORD})`;
    const re = new RegExp(pattern, 'gu');
    let matched = false;
    const result = src.replace(re, () => { matched = true; return repl; });
    return { result, matched };
}

export function _ensureWrapped(text, tag) {
    if (!text || !text.trim()) return '';
    let t = text.trim();
    const open = `<${tag}>`;
    const close = `</${tag}>`;

    t = t.replace(new RegExp(`^<${tag}>\\s*`, 'i'), '');
    t = t.replace(new RegExp(`\\s*</${tag}>$`, 'i'), '');

    return `${open}\n${t}\n${close}`;
}

// ─── Prompt-default migration helper ─────────────────────────────────────────

export function promptHash(text) {
    const str = String(text || '').replace(/\s+/g, ' ').trim();
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// ─── Reasoning clock (one per stream) ────────────────────────────────────────

export function createReasoningClock(now = () => performance.now()) {
    let start = null, last = null, prevLen = 0;
    return (reasoning, text) => {
        const len = reasoning ? reasoning.length : 0;
        const grew = len > prevLen;
        if (grew) prevLen = len;
        const t = now();
        if (grew) { if (start === null) start = t; last = t; }
        if (start === null) return { ms: null, done: false };
        const done = !grew && !!String(text || '').trim();
        return { ms: (done ? last : t) - start, done };
    };
}
