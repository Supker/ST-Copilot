import { EXT_DISPLAY, CHAR_EDIT_FORMAT_BLOCK, CHAR_CREATE_FORMAT_BLOCK, DEFAULT_CHAR_EDIT_DIRECTIVE } from '../constants.js';
import { getSettings, getCurrentSession, saveSettings, expandReadOnlyPromptMacros } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { escHtml } from '../utils/util-dom.js';
import { _sanitizeProposedTags, applySearchReplaceToField, _repairJSON, _ensureWrapped } from '../utils/util-text.js';
import { getTagsForCharacter, getUserPersona, getAuthorsNote } from '../utils/util-st.js';
import { _getAspectEvolutiaCharFields, _getAspectEvolutiaPersonaFields } from '../integrations/integ-evolutia.js';

export function getEffectiveCharField(settings, k) {
    if (settings?.includeCharacterCard === false) return false;
    const ovKey = 'charField_' + k;
    if (settings[ovKey] !== undefined) return settings[ovKey];
    return !!(settings.charEditFields || {})[k];
}

export function isCharacterExcluded(settings, charId) {
    return (settings.charMgrExcluded || []).includes(charId);
}

export function setCharacterExcluded(settings, charId, excluded) {
    if (!Array.isArray(settings.charMgrExcluded)) settings.charMgrExcluded = [];
    const idx = settings.charMgrExcluded.indexOf(charId);
    if (excluded && idx === -1) settings.charMgrExcluded.push(charId);
    else if (!excluded && idx !== -1) settings.charMgrExcluded.splice(idx, 1);
}

export function getCharFieldOverride(settings, charId, field) {
    return (settings.charMgrFieldOverrides || {})[charId]?.[field];
}

export function setCharFieldOverride(settings, charId, field, value) {
    if (!settings.charMgrFieldOverrides) settings.charMgrFieldOverrides = {};
    if (!settings.charMgrFieldOverrides[charId]) settings.charMgrFieldOverrides[charId] = {};
    if (value === undefined) delete settings.charMgrFieldOverrides[charId][field];
    else settings.charMgrFieldOverrides[charId][field] = value;
}

export function getEffectiveCharFieldForChar(settings, charId, field) {
    const ov = getCharFieldOverride(settings, charId, field);
    return ov !== undefined ? ov : getEffectiveCharField(settings, field);
}

export function getActiveCharacterEntities() {
    const ctx = SillyTavern.getContext();
    const entities = [];
    const seen = new Set();
    const pushChar = char => {
        if (char && !seen.has(char.avatar)) {
            seen.add(char.avatar);
            entities.push({ id: char.avatar, name: char.name, avatar: char.avatar, char, isPersona: false });
        }
    };

    if (ctx.groupId != null && ctx.groupId !== '') {
        const group = (ctx.groups || []).find(g => String(g.id) === String(ctx.groupId));
        (group?.members || []).forEach(m => {
            const avatarId = typeof m === 'string' ? m : (m?.avatar || m?.id);
            pushChar((ctx.characters || []).find(c => c.avatar === avatarId));
        });
    } else {
        pushChar(ctx.characters?.[ctx.characterId]);
    }
    return entities;
}
function buildSingleCharacterBlock(settings, entity) {
    const ctx = SillyTavern.getContext();
    const { char, id: charId } = entity;
    const d = char.data || {};
    const parts = [];
    const eff = field => getEffectiveCharFieldForChar(settings, charId, field);

    const charTags = getTagsForCharacter(char);
    if (eff('tags') && charTags.length) parts.push(`<tags>\n${charTags.join(', ')}\n</tags>`);

    const sysPrompt = d.system_prompt || char.system_prompt;
    if (eff('system_prompt') && sysPrompt) parts.push(`<character_system_prompt_override>\n${sysPrompt}\n</character_system_prompt_override>`);

    const postHist = d.post_history_instructions || char.post_history_instructions;
    if (eff('post_history_instructions') && postHist) parts.push(`<post_history_instructions>\n${postHist}\n</post_history_instructions>`);

    const simple = {
        description: d.description || char.description,
        personality: d.personality || char.personality,
        scenario: d.scenario || char.scenario,
        first_mes: d.first_mes || char.first_mes,
        mes_example: d.mes_example || char.mes_example,
        creator_notes: d.creator_notes || char.creator_notes || char.creatorcomment,
    };

    if (settings.stripCreatorNotesHtml !== false && typeof simple.creator_notes === 'string') {
        simple.creator_notes = stripCreatorNotesMarkup(simple.creator_notes);
    }

    const isMainChar = char.avatar === ctx.characters?.[ctx.characterId]?.avatar;
    if (isMainChar && getSettings().useAspectEvolutia) {
        const aeFields = _getAspectEvolutiaCharFields();
        if (aeFields && aeFields.length) {
            delete simple.description;
            aeFields.forEach(f => parts.push(`<evolutia_char_field name="${escHtml(f.name)}">\n${f.content}\n</evolutia_char_field>`));
        }
    }

    for (const [key, val] of Object.entries(simple)) {
        if (eff(key) && val) parts.push(`<${key}>\n${val}\n</${key}>`);
    }

    if (eff('alternate_greetings') && Array.isArray(d.alternate_greetings) && d.alternate_greetings.length) {
        const agMap = settings.altGreetingIndices || {};
        const indices = Array.isArray(agMap[charId]) ? agMap[charId] : d.alternate_greetings.map((_, i) => i);
        const filtered = indices.filter(i => i >= 0 && i < d.alternate_greetings.length);
        if (filtered.length) {
            const gs = filtered.map(i => `  <greeting id="${i+1}">\n${d.alternate_greetings[i]}\n  </greeting>`).join('\n');
            parts.push(`<alternate_greetings>\n${gs}\n</alternate_greetings>`);
        }
    }

    if (eff('authors_note')) {
        const an = getAuthorsNote();
        if (an) parts.push(`<authors_note>\n${an}\n</authors_note>`);
    }

    if (!parts.length) return '';
    return `<character name="${escHtml(char.name)}">\n${parts.join('\n\n')}\n</character>`;
}

/** Remove embedded markup and executable/style content from Creator's Notes for context only. */
export function stripCreatorNotesMarkup(value) {
    if (typeof value !== 'string' || !value) return '';
    const decodeEntities = source => source.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code) => {
        if (code[0] === '#') {
            const number = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return Number.isInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '';
        }
        return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[code.toLowerCase()];
    });
    const text = decodeEntities(value)
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
        // A quoted attribute can contain '>' without ending the tag.
        .replace(/<\/?([a-z][\w:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi,
            (_, tag) => /^(?:br|p|div|li|tr|h[1-6]|blockquote|pre|section|article|hr)$/i.test(tag) ? '\n' : ' ');
    return text.split('\n').map(line => line.replace(/[\t\f\v ]+/g, ' ').trim()).filter(Boolean).join('\n').trim();
}

export function buildCharacterContextBlock(settings) {
    if (settings?.includeCharacterCard === false) return '';
    const entities = getActiveCharacterEntities();
    if (!entities.length) return '';
    const excluded = new Set(settings.charMgrExcluded || []);
    const blocks = entities
        .filter(ent => !excluded.has(ent.id))
        .map(ent => buildSingleCharacterBlock(settings, ent))
        .filter(Boolean);
    if (!blocks.length) return '';
    return `<characters>\n${blocks.join('\n\n')}\n</characters>`;
}

export function buildCharEditAIInstructions(settings, { previewState = null } = {}) {
    if (!settings.charEditAIEnabled) return '';
    const baseFields = ['name', 'tags', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'authors_note', 'alternate_greetings', 'creator_notes', 'system_prompt', 'post_history_instructions'];
    const fieldsList = baseFields.filter(k => k === 'name' || getEffectiveCharField(settings, k));

    if (settings.includeUserPersonality && !fieldsList.includes('user_persona')) {
        fieldsList.push('user_persona');
    }
    const enabledFields = fieldsList.join(', ') || 'all fields';

    const aeCharFields = settings.useAspectEvolutia ? _getAspectEvolutiaCharFields() : null;
    const aeUserFields = settings.useAspectEvolutia && settings.includeUserPersonality ? _getAspectEvolutiaPersonaFields() : null;

    let evolutiaDocs = '';
    if (aeCharFields || aeUserFields) {
        evolutiaDocs = `\n\n<aspect_evolutia_integration>\nDynamic fields are currently managing descriptions. To edit them, target their specific virtual names.\n`;
        if (aeCharFields && aeCharFields.length) {
            evolutiaDocs += `Character Aspect Fields:\n` + aeCharFields.map(f => `- Field: "evolutia_char:${f.name}"`).join('\n') + `\n`;
        }
        if (aeUserFields && aeUserFields.length) {
            evolutiaDocs += `User Aspect Fields:\n` + aeUserFields.map(f => `- Field: "evolutia_user:${f.name}"`).join('\n') + `\n`;
        }
        evolutiaDocs += `Example: <replace field="evolutia_char:FieldName">...</replace>\n</aspect_evolutia_integration>`;
    }

    const rawCharEditPrompt = settings.charEditPrompt
        ? expandReadOnlyPromptMacros(settings.charEditPrompt, { settings, previewState, keepNames: true })
        : DEFAULT_CHAR_EDIT_DIRECTIVE.trim();
    const base = rawCharEditPrompt
        .replace('{{char_edit_fields}}', enabledFields)
        .replace('{{char_edit_format}}', CHAR_EDIT_FORMAT_BLOCK)
        .replace('{{char_create_format}}', CHAR_CREATE_FORMAT_BLOCK);

    return _ensureWrapped(`${base}${evolutiaDocs}`, 'character_management');
}

function _levenshtein(a, b) {
    a = String(a); b = String(b);
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            dp[i][j] = a[i-1] === b[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
        }
    }
    return dp[m][n];
}

export function resolveCharacterByName(aiName, entities = null) {
    if (!aiName) return null;
    const ctx = SillyTavern.getContext();
    const list = entities || getActiveCharacterEntities();
    if (!list.length) return null;

    let found = list.find(e => e.char.name === aiName);
    if (found) return found.char;

    const normAi = aiName.toLowerCase().trim();
    found = list.find(e => e.char.name.toLowerCase().trim() === normAi);
    if (found) return found.char;

    found = list.find(e => {
        const n = e.char.name.toLowerCase().trim();
        return n.includes(normAi) || normAi.includes(n);
    });
    if (found) return found.char;

    if (list.length === 1) {
        const userName = (ctx.name1 || '').toLowerCase().trim();
        if (normAi !== userName) return list[0].char;
    }

    let best = null, bestDist = Infinity;
    for (const e of list) {
        const dist = _levenshtein(normAi, e.char.name.toLowerCase().trim());
        if (dist < bestDist) { bestDist = dist; best = e.char; }
    }
    if (best && bestDist <= 2) return best;

    return null;
}

export function groupChangesByCharacter(changes) {
    const ctx = SillyTavern.getContext();
    const entities = getActiveCharacterEntities();
    const groups = new Map();
    const isGroup = !!ctx.groupId;
    for (const change of changes) {
        // Group identity comes from the host context, not current member count. Names
        // are accepted only when unique; avatar IDs are the stable group member key.
        let resolvedChar = null;
        if (change.char && isGroup) {
            const requested = String(change.char).trim();
            const byAvatar = entities.filter(entity => String(entity.avatar) === requested);
            const byName = entities.filter(entity => String(entity.char.name || '').trim().toLowerCase() === requested.toLowerCase());
            if (byAvatar.length === 1) resolvedChar = byAvatar[0].char;
            else if (byAvatar.length === 0 && byName.length === 1) resolvedChar = byName[0].char;
        } else if (change.char) {
            resolvedChar = resolveCharacterByName(change.char, entities);
        }
        if (!resolvedChar) {
            // In a group chat never guess which card an edit belongs to (user_persona is not tied to a card).
            if (isGroup && (change.char || change.field !== 'user_persona')) {
                _dbgAdd('CHAR_ROUTE_UNRESOLVED', { char: change.char || null, field: change.field, action: change.action });
                toastr.warning(change.char
                    ? `[CharEdit] Character "${change.char}" is not a unique active group member \u2014 edit to "${change.field}" skipped.`
                    : `[CharEdit] Edit to "${change.field}" has no target character in a group chat \u2014 skipped.`, EXT_DISPLAY, { timeOut: 8000 });
                continue;
            }
            if (!isGroup && entities.length === 1) resolvedChar = entities[0].char;
            else resolvedChar = ctx.characters?.[ctx.characterId] || entities[0]?.char || null;
        }
        if (!resolvedChar) continue;
        const key = resolvedChar.avatar;
        if (!groups.has(key)) groups.set(key, { char: resolvedChar, changes: [] });
        groups.get(key).changes.push(change);
    }
    return Array.from(groups.values());
}

const _EDIT_BLOCK_NAMES = 'character-(?:changes|edits?)';
const _CREATE_BLOCK_NAMES = 'character-(?:creation|create)';

/** Closed fenced block first; otherwise an unterminated one running to the end of the text (streaming). */
function _findFencedBlock(text, namesPattern) {
    const closed = String(text || '').match(new RegExp('```(' + namesPattern + ')(?![\\w-])[ \\t]*\\r?\\n?([\\s\\S]*?)```'));
    if (closed) return { raw: closed[0], name: closed[1], content: closed[2], start: closed.index, end: closed.index + closed[0].length, closed: true };
    const open = String(text || '').match(new RegExp('```(' + namesPattern + ')(?![\\w-])[ \\t]*\\r?\\n?([\\s\\S]*)$'));
    return open ? { raw: open[0], name: open[1], content: open[2], start: open.index, end: open.index + open[0].length, closed: false } : null;
}

/** Return every exact closed block and, when present, only the final open streaming block. */
function _findFencedBlocks(text, namesPattern) {
    const source = String(text || '');
    const closedRe = new RegExp('```(' + namesPattern + ')(?![\\w-])[ \\t]*\\r?\\n?([\\s\\S]*?)```', 'g');
    const blocks = [];
    let match, lastEnd = 0;
    while ((match = closedRe.exec(source)) !== null) {
        blocks.push({ raw: match[0], name: match[1], content: match[2], start: match.index, end: closedRe.lastIndex, closed: true });
        lastEnd = closedRe.lastIndex;
    }
    const tail = source.slice(lastEnd);
    const openRe = new RegExp('(?:^|\\r?\\n)[ \\t]*```(' + namesPattern + ')(?![\\w-])[ \\t]*\\r?\\n?([\\s\\S]*)$');
    const open = openRe.exec(tail);
    if (open) {
        const start = lastEnd + open.index + open[0].indexOf('```');
        const raw = source.slice(start);
        blocks.push({ raw, name: open[1], content: open[2], start, end: source.length, closed: false });
    }
    return blocks;
}

function _extractFencedBlock(text, namesPattern) {
    return _findFencedBlock(text, namesPattern)?.content ?? null;
}

function _extractFencedBlocks(text, namesPattern) {
    return _findFencedBlocks(text, namesPattern).map(block => block.content);
}

function _stripFencedBlock(text, namesPattern) {
    return text
        .replace(new RegExp('```' + namesPattern + '(?![\\w-])[\\s\\S]*?```', 'g'), '')
        .replace(new RegExp('```' + namesPattern + '(?![\\w-])[\\s\\S]*', 'g'), '')
        .trim();
}

function _parseTagAttrs(attrStr) {
    const attrs = {};
    const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m;
    while ((m = re.exec(attrStr || '')) !== null) attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
    if (attrs.proposal_id) attrs.proposal_id = attrs.proposal_id.replace(/&(?:amp|quot|lt|gt|apos);/g, entity => ({ '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&apos;': "'" })[entity]);
    return attrs;
}

function _encodeCharacterTagText(value) {
    return String(value ?? '').replace(/&/g, '&#38;').replace(/</g, '&#60;').replace(/>/g, '&#62;').replace(/`/g, '&#96;');
}

function _decodeCharacterTagText(value) {
    return String(value ?? '').replace(/&#(38|60|62|96);/g, (_, code) => ({ 38: '&', 60: '<', 62: '>', 96: '`' })[code]);
}

function _matchTagsWithAttrs(xml, tagName) {
    const out = [];
    const source = String(xml || '');
    const stack = [];
    let cursor = 0;
    while (cursor < source.length) {
        const start = source.indexOf('<', cursor);
        if (start < 0) break;
        if (source.startsWith('<!--', start)) {
            const end = source.indexOf('-->', start + 4);
            if (end < 0) break;
            cursor = end + 3; continue;
        }
        if (source.startsWith('<![CDATA[', start)) {
            const end = source.indexOf(']]>', start + 9);
            if (end < 0) break;
            cursor = end + 3; continue;
        }
        // Diff fences and prose may contain angle brackets. Only scan real XML-like tokens;
        // in particular `<<<<<<< SEARCH` must not start an attribute-quote scan.
        if (!/[A-Za-z/!?]/.test(source[start + 1] || '')) { cursor = start + 1; continue; }
        let end = start + 1, quote = null;
        for (; end < source.length; end++) {
            const ch = source[end];
            if (quote) { if (ch === quote) quote = null; }
            else if (ch === '"' || ch === "'") quote = ch;
            else if (ch === '>') break;
        }
        if (end >= source.length) break;
        const token = source.slice(start + 1, end);
        const close = /^\s*\/\s*([A-Za-z][\w:-]*)/.exec(token);
        if (close) {
            const name = close[1];
            const top = stack.at(-1);
            if (top?.name === name) {
                stack.pop();
                if (!stack.length && name === tagName) {
                    out.push({
                        attrs: _parseTagAttrs(top.attrs), content: source.slice(top.contentStart, start),
                        start: top.start, end: end + 1, contentStart: top.contentStart, contentEnd: start,
                    });
                }
            }
            cursor = end + 1; continue;
        }
        const open = /^\s*([A-Za-z][\w:-]*)([\s\S]*)$/.exec(token);
        if (!open) { cursor = end + 1; continue; }
        const selfClosing = /\/\s*$/.test(open[2]);
        const name = open[1];
        // When already inside the target tag, ignore unrelated inner XML/HTML/RP tags (e.g. <setting_overview>, <START>, <br>)
        // so unclosed inner tags never break matching the outer closing tag, while still ignoring target tags nested inside unknown outer tags.
        if (stack.length && stack[0].name === tagName && name !== tagName) {
            cursor = end + 1; continue;
        }
        if (!selfClosing) stack.push({ name, attrs: open[2], start, contentStart: end + 1 });
        cursor = end + 1;
    }
    return out;
}

const _FIELD_ALIASES = {
    first_message: 'first_mes', greeting: 'first_mes',
    example_dialogue: 'mes_example', example_dialogues: 'mes_example', mes_examples: 'mes_example', examples: 'mes_example',
    main_prompt: 'system_prompt', system_prompt_override: 'system_prompt',
    post_history: 'post_history_instructions', jailbreak: 'post_history_instructions',
    persona: 'user_persona', persona_description: 'user_persona',
    alternate_greeting: 'alternate_greetings', alt_greetings: 'alternate_greetings',
    author_note: 'authors_note', authors_notes: 'authors_note',
    creator_note: 'creator_notes', creatornotes: 'creator_notes', creatorcomment: 'creator_notes', creator_comment: 'creator_notes',
};

export function normalizeCharField(field) {
    const f = String(field ?? '').trim();
    if (/^evolutia_(?:char|user):/i.test(f)) return f;
    const key = f.toLowerCase().replace(/[\s-]+/g, '_');
    return _FIELD_ALIASES[key] || key;
}

const _DIFF_MARKER_RE = /<{5,}[ \t]*(?:SEARCH|ANCHOR)/;

export function parseAnchorPatches(content) {
    const patches = [];
    const openRe = /<{5,}[ \t]*(?:SEARCH|ANCHOR)(?![A-Za-z])/g;
    const opens = [];
    let m;
    while ((m = openRe.exec(content)) !== null) opens.push({ start: m.index, end: m.index + m[0].length });

    for (let i = 0; i < opens.length; i++) {
        const segEnd = i + 1 < opens.length ? opens[i + 1].start : content.length;
        const seg = content.slice(opens[i].end, segEnd);
        const sep = /(?:^|\r?\n)[ \t]*={5,}[ \t]*(?=\r?\n|$)/.exec(seg);
        if (!sep) continue;

        const anchor = seg.slice(0, sep.index).replace(/^[ \t]*\r?\n/, '').trim();
        if (!anchor) continue;

        let rest = seg.slice(sep.index + sep[0].length).replace(/^\r?\n/, '');
        const close = /(?:^|\r?\n)[ \t]*>{5,}[ \t]*REPLACE/.exec(rest);
        const replacement = close ? rest.slice(0, close.index) : rest.replace(/(?:\r?\n)+$/, '');
        patches.push({ search: anchor, replace: replacement });
    }
    return patches;
}

export function parseCharChangesFromText(text) {
    const blocks = _findFencedBlocks(text, _EDIT_BLOCK_NAMES);
    if (!blocks.length) return null;
    const allChanges = [];
    const sanitizeIf = (field, v) => field === 'tags' ? _sanitizeProposedTags(v) : v;

    for (const [blockIndex, block] of blocks.entries()) {
    const xml = block.content;
    const contentOffset = block.start + block.raw.indexOf(block.content);
    const changes = [];
    const replaceByKey = {};
    const tagRanges = [];
    const withSlot = (item, tagName, match) => {
        item.sourceOriginalProposalId = item.proposalId || null;
        item.sourceBlockIndex = blockIndex;
        item.sourceTagName = tagName;
        item.sourceTagStart = contentOffset + match.start;
        item.sourceTagEnd = contentOffset + match.end;
        item.sourceContentStart = contentOffset + match.contentStart;
        item.sourceContentEnd = contentOffset + match.contentEnd;
        const range = { start: match.start, end: match.end, tagName, item, sourceTagStart: item.sourceTagStart, sourceTagEnd: item.sourceTagEnd,
            sourceContentStart: item.sourceContentStart, sourceContentEnd: item.sourceContentEnd,
            patchCount: item.action === 'replace' ? item.patches?.length || 0 : 0 };
        const sourceRange = { ...range }; delete sourceRange.item;
        item.sourceRanges = [sourceRange];
        tagRanges.push(range);
        return item;
    };
    for (const match of _matchTagsWithAttrs(xml, 'replace')) {
        const { attrs, content } = match;
        const field = normalizeCharField(attrs.field);
        if (!attrs.field || !field) continue;
        const charName = attrs.char || null;
        const index = attrs.index ? parseInt(attrs.index, 10) : undefined;
        const key = `${attrs.proposal_id || ''}::${charName || ''}::${field}${index !== undefined ? `_${index}` : ''}`;

        const decodedContent = _decodeCharacterTagText(content);
        const patches = parseAnchorPatches(content).map(p => ({ search: sanitizeIf(field, _decodeCharacterTagText(p.search)), replace: sanitizeIf(field, _decodeCharacterTagText(p.replace)) }));
        if (!patches.length) {
            // A diff marker without a parsable patch (also the normal state while a patch is still streaming)
            // must never degrade into a full overwrite.
            if (_DIFF_MARKER_RE.test(content)) {
                _dbgAdd('CHAR_PATCH_UNPARSEABLE', { field, char: charName, preview: content.slice(0, 160) });
                continue;
            }
            const value = attrs.value_encoding === 'escaped-v1' ? decodedContent : decodedContent.trim();
            const item = withSlot({ proposalId: attrs.proposal_id, field, action: 'overwrite', value: sanitizeIf(field, value), char: charName }, 'replace', match);
            if (index !== undefined) item.index = index;
            changes.push(item);
            continue;
        }
        if (!replaceByKey[key]) {
            const item = withSlot({ proposalId: attrs.proposal_id, field, action: 'replace', patches, char: charName }, 'replace', match);
            if (index !== undefined) item.index = index;
            replaceByKey[key] = item;
        } else {
            replaceByKey[key].patches.push(...patches);
            const range = withSlot({ proposalId: attrs.proposal_id, field, action: 'replace', patches, char: charName }, 'replace', match).sourceRanges[0];
            replaceByKey[key].sourceRanges.push(range);
        }
    }
    for (const item of Object.values(replaceByKey)) changes.push(item);

    for (const match of _matchTagsWithAttrs(xml, 'overwrite')) {
        const { attrs, content } = match;
        if (!attrs.field) continue;
        const field = normalizeCharField(attrs.field);
        const decoded = _decodeCharacterTagText(content);
        const value = attrs.value_encoding === 'escaped-v1' ? decoded : decoded.trim();
        const item = withSlot({ proposalId: attrs.proposal_id, field, action: 'overwrite', value: sanitizeIf(field, value), char: attrs.char || null }, 'overwrite', match);
        if (attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    // <append>: "add a new greeting" for alternate_greetings, plain end-of-field text for everything else.
    for (const match of _matchTagsWithAttrs(xml, 'append')) {
        const { attrs, content } = match;
        if (!attrs.field) continue;
        const field = normalizeCharField(attrs.field);
        const action = field === 'alternate_greetings' ? 'append' : 'append_text';
        const decoded = _decodeCharacterTagText(content);
        const value = attrs.value_encoding === 'escaped-v1' ? decoded : decoded.trim();
        const item = withSlot({ proposalId: attrs.proposal_id, field, action, value: sanitizeIf(field, value), char: attrs.char || null }, 'append', match);
        if (action === 'append_text' && attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    for (const match of _matchTagsWithAttrs(xml, 'prepend')) {
        const { attrs, content } = match;
        if (!attrs.field) continue;
        const field = normalizeCharField(attrs.field);
        const decoded = _decodeCharacterTagText(content);
        const value = attrs.value_encoding === 'escaped-v1' ? decoded : decoded.trim();
        const item = withSlot({ proposalId: attrs.proposal_id, field, action: 'prepend', value: sanitizeIf(field, value), char: attrs.char || null }, 'prepend', match);
        if (attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    for (const match of _matchTagsWithAttrs(xml, 'append_text')) {
        const { attrs, content } = match;
        if (!attrs.field) continue;
        const field = normalizeCharField(attrs.field);
        const decoded = _decodeCharacterTagText(content);
        const value = attrs.value_encoding === 'escaped-v1' ? decoded : decoded.trim();
        const item = withSlot({ proposalId: attrs.proposal_id, field, action: 'append_text', value: sanitizeIf(field, value), char: attrs.char || null }, 'append_text', match);
        if (attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    tagRanges.sort((a, b) => a.start - b.start);
    tagRanges.forEach((range, itemIndex) => { range.item.sourceSlotIndex ??= itemIndex; });
    if (_DIFF_MARKER_RE.test(xml) && /<replace\b[^>]*>[\s\S]*$/.test(xml) && !/<replace\b[^>]*>[\s\S]*?<\/replace\s*>/.test(xml)) {
        _dbgAdd('CHAR_PATCH_UNPARSEABLE', { preview: xml.slice(-160) });
    }
    // A duplicate explicit ID is malformed input; derive a stable slot-specific replacement.
    for (const change of changes) {
        change.sourceSlotIndex = tagRanges.findIndex(range => range.item === change);
        allChanges.push(change);
    }
    }

    const ids = new Set();
    for (const change of allChanges) if (change.proposalId) ids.add(change.proposalId);
    const generatedOccurrences = new Map();
    if (!allChanges.length) return null;
    allChanges.forEach((change, index) => {
        const explicit = typeof change.proposalId === 'string' && change.proposalId.trim();
        if (explicit && !allChanges.slice(0, index).some(prior => prior.proposalId === change.proposalId)) return;
        const stableFields = { ...change };
        delete stableFields.proposalId;
        delete stableFields.sourceOriginalProposalId;
        delete stableFields.char;
        delete stableFields.sourceTagStart; delete stableFields.sourceTagEnd; delete stableFields.sourceContentStart; delete stableFields.sourceContentEnd;
        delete stableFields.sourceBlockIndex; delete stableFields.sourceTagName; delete stableFields.sourceSlotIndex; delete stableFields.sourceTagIndex;
        delete stableFields.sourceRanges;
        const serialized = JSON.stringify(stableFields);
        let hash = 2166136261;
        for (let i = 0; i < serialized.length; i++) { hash ^= serialized.charCodeAt(i); hash = Math.imul(hash, 16777619); }
        const stableKey = (hash >>> 0).toString(36);
        const occurrence = generatedOccurrences.get(stableKey) || 0;
        generatedOccurrences.set(stableKey, occurrence + 1);
        const base = `character_${stableKey}_${occurrence}`;
        let candidate = base, suffix = 0;
        while (ids.has(candidate)) candidate = `${base}_${++suffix}`;
        change.proposalId = candidate;
        ids.add(candidate);
    });
    return allChanges;
}

/** Patch only the text body of the exact parsed XML tags; all other source bytes remain untouched. */
export function replaceCharacterChangesAtSourceSlots(text, updates) {
    let source = String(text || '');
    const parsed = parseCharChangesFromText(source) || [];
    const replacements = [];
    for (const update of updates || []) {
        const matches = parsed.filter(change => change.sourceBlockIndex === update.sourceBlockIndex && change.sourceSlotIndex === update.sourceSlotIndex);
        if (matches.length !== 1 || !Number.isInteger(matches[0].sourceContentStart) || !Number.isInteger(matches[0].sourceContentEnd)) return null;
        const current = matches[0];
        if (current.sourceTagName !== update.sourceTagName || current.action !== update.action || current.field !== update.field) return null;
        const renderPatchGroup = patches => (patches || []).map(patch => `\n<<<<<<< SEARCH\n${_encodeCharacterTagText(patch.search || patch.anchor || '')}\n=======\n${_encodeCharacterTagText(patch.replace || '')}\n>>>>>>> REPLACE\n`).join('');
        if (update.action === 'replace') {
            const ranges = current.sourceRanges?.length ? current.sourceRanges : [{ sourceContentStart: current.sourceContentStart, sourceContentEnd: current.sourceContentEnd, patchCount: (current.patches || []).length }];
            let patchIndex = 0;
            ranges.forEach((range, rangeIndex) => {
                const remaining = (update.patches || []).length - patchIndex;
                const count = rangeIndex === ranges.length - 1 ? remaining : Math.min(Math.max(0, range.patchCount || 0), remaining);
                const group = (update.patches || []).slice(patchIndex, patchIndex + count);
                patchIndex += count;
                replacements.push({ start: range.sourceContentStart, end: range.sourceContentEnd, content: renderPatchGroup(group) });
            });
        } else {
            replacements.push({ start: current.sourceContentStart, end: current.sourceContentEnd, content: _encodeCharacterTagText(update.value ?? '') });
            const opening = source.slice(current.sourceTagStart, current.sourceContentStart);
            const encodingAttr = /\bvalue_encoding\s*=\s*(["'])(.*?)\1/;
            const existingEncoding = encodingAttr.exec(opening);
            if (existingEncoding) {
                const valueStart = current.sourceTagStart + existingEncoding.index + existingEncoding[0].indexOf(existingEncoding[2]);
                replacements.push({ start: valueStart, end: valueStart + existingEncoding[2].length, content: 'escaped-v1' });
            } else {
                replacements.push({ start: current.sourceContentStart - 1, end: current.sourceContentStart - 1, content: ' value_encoding="escaped-v1"' });
            }
        }
        if (typeof update.proposalId === 'string' && update.proposalId && update.proposalId !== current.proposalId) {
            const ranges = current.sourceRanges?.length ? current.sourceRanges : [current];
            for (const range of ranges) {
                const tagStart = range.sourceTagStart ?? current.sourceTagStart;
                const contentStart = range.sourceContentStart ?? current.sourceContentStart;
                const opening = source.slice(tagStart, contentStart);
                const attrRe = /(\bproposal_id\s*=\s*)(["'])(.*?)\2|(\bproposal_id\s*=\s*)([^\s>]+)/;
                const attr = attrRe.exec(opening);
                if (attr) {
                    const prefixLength = attr[1]?.length ?? attr[4].length;
                    const quoteLength = attr[2] ? 1 : 0;
                    const valueStart = tagStart + attr.index + prefixLength + quoteLength;
                    const valueEnd = valueStart + (attr[3] ?? attr[5]).length;
                    replacements.push({ start: valueStart, end: valueEnd, content: update.proposalId.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') });
                } else {
                    const insertAt = contentStart - 1;
                    replacements.push({ start: insertAt, end: insertAt, content: ` proposal_id="${update.proposalId.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"` });
                }
            }
        }
    }
    replacements.sort((a, b) => b.start - a.start);
    for (const replacement of replacements) source = source.slice(0, replacement.start) + replacement.content + source.slice(replacement.end);
    const reparsed = parseCharChangesFromText(source) || [];
    for (const update of updates || []) {
        const actual = reparsed.find(change => change.sourceBlockIndex === update.sourceBlockIndex && change.sourceSlotIndex === update.sourceSlotIndex);
        if (!actual || actual.proposalId !== update.proposalId || actual.field !== update.field || actual.action !== update.action || (update.action === 'replace'
            ? JSON.stringify(actual.patches) !== JSON.stringify(update.patches)
            : String(actual.value ?? '') !== String(update.value ?? ''))) return null;
    }
    return source;
}

export function hasOpaqueCharacterChangeSource(text) {
    const blocks = _findFencedBlocks(text, _EDIT_BLOCK_NAMES);
    if (!blocks.length) return false;
    const parsed = parseCharChangesFromText(text) || [];
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
        const body = blocks[blockIndex].content;
        const ranges = [];
        for (const change of parsed) {
            if (change.sourceBlockIndex !== blockIndex) continue;
            for (const range of change.sourceRanges || []) {
                if (Number.isInteger(range.start) && Number.isInteger(range.end) && range.end > range.start) {
                    ranges.push([range.start, range.end]);
                }
            }
        }
        ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const merged = [];
        for (const [start, end] of ranges) {
            if (merged.length && start <= merged[merged.length - 1][1]) {
                merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], end);
            } else {
                merged.push([start, end]);
            }
        }
        let cursor = 0;
        const outsideParts = [];
        for (const [start, end] of merged) {
            if (start > cursor) outsideParts.push(body.slice(cursor, start));
            cursor = Math.max(cursor, end);
        }
        if (cursor < body.length) outsideParts.push(body.slice(cursor));
        for (const part of outsideParts) {
            const withoutComments = part.replace(/<!--[\s\S]*?-->/g, '');
            if (withoutComments.includes('<!--') || withoutComments.trim()) return true;
        }
    }
    return false;
}

export function _repairCharChangesXML(raw) {
    let s = raw;
    const TAGS = ['replace', 'overwrite', 'append_text', 'append', 'prepend'];

    // Close tags that were opened but never closed (truncated output). Diff markers are NOT repaired:
    // a half-written patch is detected and skipped by the parser instead.
    for (const tag of TAGS) {
        const openRe = new RegExp(`<${tag}(\\s[^>]*)?>`, 'g');
        const closeRe = new RegExp(`</${tag}\\s*>`, 'g');
        let openMatch;
        const opens = [];
        while ((openMatch = openRe.exec(s)) !== null) opens.push(openMatch.index);
        if (opens.length === 0) continue;
        const closes = [];
        let cm;
        while ((cm = closeRe.exec(s)) !== null) closes.push(cm.index);
        if (opens.length <= closes.length) continue;

        for (let i = 0; i < opens.length; i++) {
            const openStart = opens[i];
            const nextOpen = opens[i + 1] ?? Infinity;
            const closeAfterOpen = closes.find(ci => ci > openStart && ci < nextOpen);
            if (closeAfterOpen === undefined) {
                const insertAt = nextOpen === Infinity ? s.length : nextOpen;
                s = s.slice(0, insertAt) + `</${tag}>` + s.slice(insertAt);
                const shift = tag.length + 3;
                for (let j = i + 1; j < opens.length; j++) opens[j] += shift;
                for (let j = 0; j < closes.length; j++) { if (closes[j] >= insertAt) closes[j] += shift; }
                closes.push(insertAt);
                closes.sort((x, y) => x - y);
            }
        }
    }
    return s;
}

/** Remove only terminal tags (or an otherwise empty fence) from their original ranges. */
export function removeCharacterChangesAtSourceSlots(text, parsed, terminal) {
    const source = String(text || '');
    if (!terminal.size) return source;
    const blocks = _findFencedBlocks(source, _EDIT_BLOCK_NAMES);
    const removed = new Set();
    let result = source;
    for (let index = blocks.length - 1; index >= 0; index--) {
        const block = blocks[index];
        const changes = parsed.filter(change => change.sourceBlockIndex === index && terminal.has(change));
        if (!changes.length || hasOpaqueCharacterChangeSource(block.raw)) continue;
        const ranges = changes.flatMap(change => change.sourceRanges).sort((a, b) => b.start - a.start);
        let remaining = block.content;
        for (const { start, end } of ranges) remaining = remaining.slice(0, start) + remaining.slice(end);
        const contentStart = block.raw.indexOf(block.content);
        const replacement = remaining.trim() ? block.raw.slice(0, contentStart) + remaining + block.raw.slice(contentStart + block.content.length) : '';
        result = result.slice(0, block.start) + replacement + result.slice(block.end);
        changes.forEach(change => removed.add(change));
    }
    // Removing an earlier duplicate can change a later fallback ID. Retain
    // the original source whenever cleanup would reassign a sibling owner.
    const identities = changes => changes.map(change => [change.proposalId, change.sourceOriginalProposalId]);
    const expected = parsed.filter(change => !removed.has(change));
    const actual = parseCharChangesFromText(result) || [];
    return JSON.stringify(identities(actual)) === JSON.stringify(identities(expected)) ? result : source;
}

export function stripCharChangesBlock(text) {
    const closedRe = new RegExp('```' + _EDIT_BLOCK_NAMES + '(?![\\w-])[ \\t]*\\r?\\n?[\\s\\S]*?```', 'g');
    let source = String(text || ''), preservedUnknown = false;
    source = source.replace(closedRe, block => {
        if (parseCharChangesFromText(block)?.length && !hasOpaqueCharacterChangeSource(block)) return '';
        preservedUnknown = true;
        return block;
    });
    const markerRe = new RegExp('```' + _EDIT_BLOCK_NAMES + '(?![\\w-])', 'g');
    const openMarker = [...source.matchAll(markerRe)].at(-1)?.index;
    if (openMarker !== undefined && source.indexOf('```', openMarker + 3) === -1) {
        const openBlock = source.slice(openMarker);
        if (parseCharChangesFromText(openBlock)?.length && !hasOpaqueCharacterChangeSource(openBlock)) source = source.slice(0, openMarker);
        else preservedUnknown = true;
    }
    return preservedUnknown ? source : source.trim();
}

export function insertCharChangesBeforeOpenTail(text, block) {
    const source = String(text || '');
    if (!block) return source;
    const markers = [...source.matchAll(/```character-(?:changes|edits?)(?![\w-])/g)];
    const marker = markers.at(-1);
    if (marker && source.indexOf('```', marker.index + 3) === -1) {
        const before = source.slice(0, marker.index).trimEnd();
        const tail = source.slice(marker.index);
        return `${before}${before ? '\n\n' : ''}${block}\n\n${tail}`;
    }
    return `${source}${source ? '\n\n' : ''}${block}`;
}

export function parseCharCreationFromText(text) {
    const extracted = _extractFencedBlock(text, _CREATE_BLOCK_NAMES);
    if (extracted === null) return null;
    const raw = extracted.trim();
    if (!raw) return null;
    const fixTags = (data) => {
        if (data.tags) data.tags = _sanitizeProposedTags(Array.isArray(data.tags) ? JSON.stringify(data.tags) : String(data.tags));
        return data;
    };
    try {
        const data = JSON.parse(raw);
        if (typeof data !== 'object' || Array.isArray(data)) return null;
        return fixTags(data);
    } catch (_) {}
    try {
        const data = JSON.parse(_repairJSON(raw));
        if (typeof data !== 'object' || Array.isArray(data)) return null;
        return fixTags(data);
    } catch (_) { return null; }
}

export function getCharCreationBlockRange(text) {
    return _findFencedBlock(text, _CREATE_BLOCK_NAMES);
}

export function stripCharCreationBlockByRange(text, expectedRaw) {
    const block = getCharCreationBlockRange(text);
    if (!block || block.raw !== expectedRaw) return text;
    return `${String(text).slice(0, block.start)}${String(text).slice(block.end)}`.trim();
}

export function stripCharCreationBlock(text) {
    return _stripFencedBlock(text, _CREATE_BLOCK_NAMES);
}

export function getCharFieldValue(char, fieldId, { personaId = null } = {}) {
    if (fieldId === 'user_persona') {
        if (typeof personaId === 'string' && personaId) {
            const settings = window.power_user || SillyTavern.getContext().powerUserSettings || {};
            const descriptor = settings.persona_descriptions?.[personaId];
            return typeof descriptor === 'string' ? descriptor : descriptor?.description || '';
        }
        return getUserPersona();
    }
    if (fieldId === 'tags') return getTagsForCharacter(char).join(', ');

    if (fieldId.startsWith('evolutia_char:')) {
        const aeName = fieldId.split('evolutia_char:')[1];
        const fields = _getAspectEvolutiaCharFields();
        const f = fields?.find(x => String(x.name).trim().toLowerCase() === String(aeName).trim().toLowerCase());
        return f ? f.content : '';
    }
    if (fieldId.startsWith('evolutia_user:')) {
        const aeName = fieldId.split('evolutia_user:')[1];
        const fields = _getAspectEvolutiaPersonaFields();
        const f = fields?.find(x => String(x.name).trim().toLowerCase() === String(aeName).trim().toLowerCase());
        return f ? f.content : '';
    }

    if (fieldId === 'name') return char.name || '';
    const d = char.data || {};
    if (fieldId === 'authors_note') return getAuthorsNote();
    if (fieldId === 'alternate_greetings') return d.alternate_greetings || [];
    if (fieldId === 'system_prompt') return d.system_prompt || char.system_prompt || '';
    if (fieldId === 'post_history_instructions') return d.post_history_instructions || char.post_history_instructions || '';
    if (fieldId === 'creator_notes') return d.creator_notes || char.creator_notes || char.creatorcomment || '';
    return d[fieldId] || char[fieldId] || '';
}

export function resolveCharacterByAvatar(ctx, avatar) {
    if (typeof avatar !== 'string' || !avatar) return null;
    const matches = (ctx?.characters || []).filter(char => char?.avatar === avatar);
    return matches.length === 1 ? matches[0] : null;
}

/** Capture only fields whose target identity and write API are stable enough for exact undo. */
export function captureCharacterUndoPlan(char, change) {
    const regularFields = new Set(['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions']);
    if (!char?.avatar || !change?.field || (!regularFields.has(change.field) && change.field !== 'alternate_greetings')) {
        return { reversible: false, reason: 'This character field does not have a conflict-checked undo adapter.' };
    }
    const before = structuredClone(getCharFieldValue(char, change.field));
    let after;
    if (change.field === 'alternate_greetings') {
        after = [...(Array.isArray(before) ? before : [])];
        if (change.action === 'append') after.push(change.value || '');
        else {
            const index = (change.index || 1) - 1;
            if (index < 0 || index >= after.length) return { reversible: false, reason: 'The alternate greeting target could not be captured exactly.' };
            const current = String(after[index] || '');
            if (change.action === 'overwrite') after[index] = change.value || '';
            else if (change.action === 'prepend') after[index] = (change.value || '') + (current ? '\n\n' + current : '');
            else if (change.action === 'append_text') after[index] = (current ? current + '\n\n' : '') + (change.value || '');
            else if (change.action === 'replace') {
                let next = current;
                for (const patch of (change.patches || [])) {
                    const result = applySearchReplaceToField(next, patch.search || patch.anchor || '', patch.replace || '');
                    if (!result.matched) return { reversible: false, reason: 'An alternate greeting anchor was not uniquely matched.' };
                    next = result.result;
                }
                after[index] = next;
            } else return { reversible: false, reason: 'This alternate greeting action cannot be safely reversed.' };
        }
    } else {
        const current = String(before ?? '');
        if (change.action === 'overwrite') after = change.value || '';
        else if (change.action === 'prepend') after = (change.value || '') + (current ? '\n\n' + current : '');
        else if (change.action === 'append_text') after = (current ? current + '\n\n' : '') + (change.value || '');
        else if (change.action === 'replace') {
            after = current;
            for (const patch of (change.patches || [])) {
                const result = applySearchReplaceToField(after, patch.search || patch.anchor || '', patch.replace || '');
                if (!result.matched) return { reversible: false, reason: 'A character field anchor was not uniquely matched.' };
                after = result.result;
            }
        } else return { reversible: false, reason: 'This character action cannot be safely reversed.' };
    }
    if (change.field === 'name') after = after.trim();
    return { reversible: true, undoData: { avatar: char.avatar, field: change.field, before, after, ...(change.field === 'name' ? { nameMode: 'display' } : {}) } };
}

/** Is this character the one currently selected in SillyTavern? */
function _isSelectedCharacter(ctx, char) {
    const cur = ctx.characters?.[ctx.characterId];
    return !!(cur && char && cur.avatar === char.avatar);
}

function _isOpenInEditor(ctx, char) {
    try {
        if (ctx.menuType === 'create') return false;
        if (document.querySelector('#form_create[actiontype="createcharacter"]')) return false;
    } catch (_) {}
    return _isSelectedCharacter(ctx, char);
}

/** Emits CHARACTER_EDITED once, with the id looked up by avatar. */
function _emitCharacterEdited(ctx, char) {
    const es = ctx.eventSource || window.eventSource;
    const et = ctx.event_types || window.event_types;
    if (!es || !et?.CHARACTER_EDITED) return;
    let id = (ctx.characters || []).findIndex(c => c && c.avatar === char.avatar);
    if (id < 0) id = ctx.characterId;
    es.emit(et.CHARACTER_EDITED, { detail: { id, character: char } });
}

const _characterWrites = new Map();
export function serializeCharacterWrite(avatar, work) {
    if (typeof avatar !== 'string' || !avatar) return Promise.reject(new Error('Character avatar is unavailable.'));
    const result = (_characterWrites.get(avatar) || Promise.resolve()).catch(() => {}).then(work);
    _characterWrites.set(avatar, result);
    result.finally(() => { if (_characterWrites.get(avatar) === result) _characterWrites.delete(avatar); }).catch(() => {});
    return result;
}

export function saveCharacterField(char, fieldId, newValue, { journaled = false, expectedValue = getCharFieldValue(char, fieldId), isCurrent = () => true, personaId = null } = {}) {
    if (fieldId === 'user_persona' && !journaled && (typeof personaId !== 'string' || !personaId.trim())) return Promise.reject(new Error('The selected persona ID is unavailable.'));
    if (fieldId === 'name') {
        newValue = typeof newValue === 'string' ? newValue.trim() : '';
        if (!newValue) return Promise.reject(new Error('Character name cannot be empty.'));
        if (newValue === '.') return Promise.reject(new Error('Enter a valid character name.'));
    }
    const expected = JSON.stringify(expectedValue), value = structuredClone(newValue);
    const noteContext = fieldId === 'authors_note' ? SillyTavern.getContext() : null;
    const noteMetadata = noteContext?.chatMetadata;
    const noteChat = noteContext?.chat;
    const lock = noteContext ? 'authors-note' : char?.avatar || (fieldId === 'user_persona' ? (personaId || 'unsupported-persona') : fieldId.startsWith('evolutia_user:') ? 'unsupported-persona' : '');
    return serializeCharacterWrite(lock, async () => {
        if (noteContext) {
            const context = SillyTavern.getContext();
            if (context.chatMetadata !== noteMetadata || context.chat !== noteChat || JSON.stringify(getAuthorsNote()) !== expected) throw new Error("Author's Note changed while waiting for its write lock.");
        }
        if (!isCurrent() || (char?.avatar && (resolveCharacterByAvatar(SillyTavern.getContext(), char.avatar) !== char || JSON.stringify(getCharFieldValue(char, fieldId)) !== expected))) throw new Error('Character target changed while waiting for its write lock.');
        if (journaled && !['name','description','personality','scenario','first_mes','mes_example','creator_notes','system_prompt','post_history_instructions','alternate_greetings'].includes(fieldId)) { const error = new Error('Journal writes are unavailable for this field: its target cannot be restored safely. No character data was changed.'); error.code = 'JOURNAL_HOST_UNAVAILABLE'; throw error; }
        return _saveCharacterField(char, fieldId, value, { personaId });
    });
}

async function _saveCharacterField(char, fieldId, newValue, { personaId = null } = {}) {
    const ctx = SillyTavern.getContext();
    const beforeValue = structuredClone(getCharFieldValue(char, fieldId));
    if (fieldId === 'user_persona') {
        if (typeof personaId !== 'string' || !personaId.trim()) throw new Error('The selected persona ID is unavailable.');
        const settings = window.power_user || ctx.powerUserSettings;
        if (!settings) throw new Error('Persona settings are unavailable.');
        if (!settings.persona_descriptions) settings.persona_descriptions = {};
        const existing = settings.persona_descriptions[personaId];
        settings.persona_descriptions[personaId] = { ...(existing && typeof existing === 'object' ? existing : {}), description: newValue };
        const selected = typeof document !== 'undefined' ? document.querySelector('#user_avatar_block .avatar-container.selected, #persona_container .avatar-container.selected, .persona_selected') : null;
        const selectedId = selected?.getAttribute?.('data-avatar-id') || selected?.dataset?.avatarId;
        const isActive = selectedId === personaId;
        if (isActive) settings.persona_description = newValue;
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        else if (typeof window.saveSettingsDebounced === 'function') window.saveSettingsDebounced();
        if (isActive && ctx.eventSource?.emit && ctx.eventTypes?.PERSONA_UPDATED != null) await ctx.eventSource.emit(ctx.eventTypes.PERSONA_UPDATED, personaId);
        return;
    }
    if (fieldId.startsWith('evolutia_user:')) throw new Error('Persona aspect writes are unavailable in the manual editor.');

    if (fieldId.startsWith('evolutia_char:')) {
        const aeName = fieldId.split('evolutia_char:')[1];
        const AE_KEY = 'st-description-swap-fields';
        if (!char.data.extensions) char.data.extensions = {};
        const state = structuredClone(char.data.extensions[AE_KEY]);
        if (!state) throw new Error('Evolutia state missing');
        const activeId = state.activeAlterEgoId || 'base';
        const alterEgos = Array.isArray(state.alterEgos) ? state.alterEgos : [];
        const activeEgo = alterEgos.find(a => a.id === activeId) || alterEgos[0];
        const fields = Array.isArray(activeEgo?.fields) ? activeEgo.fields : (Array.isArray(state.fields) ? state.fields : []);

        const f = fields.find(x => {
            const rawName = String(x.name || '').trim().toLowerCase();
            const rawId = String(x.id || '').trim().toLowerCase();
            const searchTarget = String(aeName).trim().toLowerCase();
            return rawName === searchTarget || rawId === searchTarget;
        });
        if (!f) throw new Error(`Aspect field "${aeName}" not found`);

        f.content = newValue;

        const payload = {
            name: char.name,
            avatar: char.avatar,
            data: {
                extensions: {
                    [AE_KEY]: state
                }
            }
        };

        const res = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => res.statusText);
            throw new Error(`HTTP ${res.status}: ${errText}`);
        }

        char.data.extensions[AE_KEY] = state;
        _emitCharacterEdited(SillyTavern.getContext(), char);
        return;
    }

    if (fieldId === 'authors_note') {
        // Manual edits use the host's native metadata save.
        ctx.chatMetadata ||= {};
        ctx.chatMetadata.note_prompt = newValue;
        if (typeof ctx.saveMetadata === 'function') ctx.saveMetadata();
        else saveSettings();

        for (const id of ['note_prompt', 'note_textarea', 'chat_anote_textarea', 'anote_textarea', 'extension_floating_prompt']) {
            const element = document.getElementById(id);
            if (!element) continue;
            element.value = newValue;
            element.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
    }

    if (fieldId === 'tags') {
        const newTagsNames = typeof newValue === 'string'
            ? newValue.split(',').map(t => t.trim()).filter(Boolean)
            : (Array.isArray(newValue) ? newValue : []);
        const avatar = char.avatar;
        const payload = {
            avatar_url: avatar,
            ch_name: char.name || 'Unknown',
            field: 'tags',
            value: newTagsNames
        };

        const res = await fetch('/api/characters/edit-attribute', {
            method: 'POST',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error(`Tags save failed: HTTP ${res.status}`);

        if (ctx.tagMap && ctx.tags) {
            const currentTagIds = ctx.tagMap[avatar] || [];
            const toUnlink = currentTagIds.filter(id => {
                const tagObj = ctx.tags.find(t => t.id === id);
                return tagObj && !newTagsNames.some(n => n.toLowerCase() === tagObj.name.toLowerCase());
            });
            if (toUnlink.length > 0) {
                ctx.tagMap[avatar] = currentTagIds.filter(id => !toUnlink.includes(id));
                if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
                else if (typeof window.saveSettingsDebounced === 'function') window.saveSettingsDebounced();
            }
        }
        if (!char.data) char.data = {};
        char.data.tags = newTagsNames;
        char.tags = newTagsNames;

        if (typeof ctx.importTags === 'function') {
            try {
                await ctx.importTags(char, { importSetting: 3 });
            } catch(e) { console.warn("[ST-Copilot] Failed to import tags via core context:", e); }
        }

        _emitCharacterEdited(ctx, char);
        return;
    }

    if (!char.data) char.data = {};

    const payload = {
        avatar_url: char.avatar,
        ch_name: char.name || 'Unknown',
        field: fieldId,
        value: newValue
    };

    let res = await fetch('/api/characters/edit-attribute', {
        method: 'POST',
        headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (res.status === 400 && /invalid field/i.test(errText)) {
            // Field missing from an older card (e.g. system_prompt): merge it in instead.
            res = await fetch('/api/characters/merge-attributes', {
                method: 'POST',
                headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ avatar: char.avatar, data: { [fieldId]: newValue } }),
            });
            if (!res.ok) {
                const err2 = await res.text().catch(() => res.statusText);
                throw new Error(`HTTP ${res.status}: ${err2 || errText}`);
            }
        } else {
            throw new Error(`HTTP ${res.status}${errText ? ': ' + errText : ''}`);
        }
    }

    const reported = await res.clone?.().json().catch(() => null);
    if (reported?.ok === false || reported?.writeResult === false) { const error = new Error('Character save was rejected by SillyTavern (HTTP 200).'); error.code = 'CHARACTER_SAVE_REJECTED'; throw error; }

    const liveTarget = resolveCharacterByAvatar(SillyTavern.getContext(), char.avatar);
    if (liveTarget !== char || JSON.stringify(getCharFieldValue(char, fieldId)) !== JSON.stringify(beforeValue)) {
        throw new Error('Character save was acknowledged after its local target changed. Outcome uncertain; inspect the character before retrying.');
    }
    if (fieldId === 'alternate_greetings') char.data.alternate_greetings = newValue;
    else {
        char.data[fieldId] = newValue;
        char[fieldId] = newValue;
        if (fieldId === 'creator_notes') char.creatorcomment = newValue;
    }

    // ST's editor form + its autosave only belong to the character open in the editor.
    const liveCtx = SillyTavern.getContext();
    if (_isOpenInEditor(liveCtx, char)) {
        const domMap = {
            name: 'character_name_pole',
            description: 'description_textarea',
            personality: 'personality_textarea',
            scenario: 'scenario_pole',
            first_mes: 'firstmessage_textarea',
            mes_example: 'mes_example_textarea',
            creator_notes: 'creator_notes_textarea',
            system_prompt: 'system_prompt_textarea',
            post_history_instructions: 'post_history_instructions_textarea',
        };

        if (domMap[fieldId]) {
            const el = document.getElementById(domMap[fieldId]);
            if (el && _isOpenInEditor(SillyTavern.getContext(), char) && (el.value === beforeValue || el.value === newValue)) {
                // The HTTP write is already acknowledged. Do not start a second live-editor autosave.
                el.value = newValue;
            }
        } else if (fieldId === 'alternate_greetings') {
            const greetings = Array.isArray(newValue) ? newValue : [];
            const blocks = document.querySelectorAll('dialog[open] .alternate_greeting');
            blocks.forEach(block => {
                const idx = Number(block.dataset.index), el = block.querySelector('.alternate_greeting_text');
                if (_isOpenInEditor(SillyTavern.getContext(), char) && el && el.value === beforeValue?.[idx] && greetings[idx] !== undefined) el.value = greetings[idx];
            });
        }
    }

    _emitCharacterEdited(ctx, char);
}

export async function createCharacterAPI(data, { journaled = true } = {}) {
    const ctx = SillyTavern.getContext();
    const refresh = ctx.getCharacters || window.getCharacters;
    if (typeof refresh !== 'function' || !Array.isArray(ctx.characters)) {
        const error = new Error('Character refresh is unavailable. HTTP 200 alone cannot confirm creation. No character was created.');
        error.code = 'JOURNAL_HOST_UNAVAILABLE';
        throw error;
    }
    const existing = new Set(ctx.characters?.map(c => c.avatar));

    _dbgAdd('CHAR_CREATE_START', { data });

    const tagsString = Array.isArray(data.tags)
        ? data.tags.join(', ')
        : (typeof data.tags === 'string' ? data.tags : '');

    const formData = new FormData();
    formData.append('ch_name', data.name || 'New Character');
    formData.append('description', data.description || '');
    formData.append('personality', data.personality || '');
    formData.append('scenario', data.scenario || '');
    formData.append('first_mes', data.first_mes || '');
    formData.append('mes_example', data.mes_example || '');
    formData.append('tags', tagsString);

    const headers = { ...ctx.getRequestHeaders() };
    delete headers['Content-Type'];

    // Once dispatched, even a lost response may have left a saved PNG. Never
    // advertise a safe retry unless the request was rejected before dispatch.
    try {
        let res;
        try {
            res = await fetch('/api/characters/create', {
                method: 'POST',
                headers,
                body: formData,
                cache: 'no-cache',
            });
        } catch (err) {
            console.error('[ST-Copilot-Debug] Network error during character post:', err);
            _dbgAdd('CHAR_CREATE_NET_ERR', { error: err.message, stack: err.stack });
            throw err;
        }

        if (!res.ok) {
            const errText = await res.text().catch(() => res.statusText);
            console.error(`[ST-Copilot-Debug] API returned HTTP Error ${res.status}: ${errText}`);
            _dbgAdd('CHAR_CREATE_HTTP_ERR', { status: res.status, text: errText });
            throw new Error(`HTTP ${res.status}: ${errText}`);
        }

        const newAvatar = (await res.text()).trim();
        _dbgAdd('CHAR_CREATE_SERVER_OK', { avatar: newAvatar });
        if (!/^[^/\\]+\.png$/i.test(newAvatar) || existing.has(newAvatar)) {
            throw new Error('Character creation outcome is uncertain. Verify the returned avatar before retrying.');
        }
        // A successful creation response alone is insufficient on older hosts.
        const check = await fetch('/api/characters/get', {
            method: 'POST', headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ avatar_url: newAvatar }), cache: 'no-store',
        });
        const saved = check.ok ? await check.json() : null;
        if (!saved || saved.avatar !== newAvatar || !saved.name) {
            throw new Error('Character creation outcome is uncertain. The new card could not be verified.');
        }
        await refresh.call(ctx);
        const chars = SillyTavern.getContext().characters || window.characters || [];
        const foundChar = chars.find(c => c.avatar === newAvatar);
        if (foundChar) {
            _dbgAdd('CHAR_CREATE_CACHE_FOUND', { name: foundChar.name, tags: foundChar.tags });

            if (typeof ctx.importTags === 'function') {
                try {
                    const importResult = await ctx.importTags(foundChar, { importSetting: 3 });
                    _dbgAdd('CHAR_CREATE_IMPORT_TAGS_DONE', { result: importResult });
                } catch (importErr) {
                    console.error('[ST-Copilot-Debug] Exception inside importTags():', importErr);
                    _dbgAdd('CHAR_CREATE_IMPORT_TAGS_FAIL', { error: importErr.message, stack: importErr.stack });
                }
            } else {
                _dbgAdd('CHAR_CREATE_IMPORT_TAGS_MISSING', { reason: 'ctx.importTags is not a function' });
            }
        } else {
            console.error(`[ST-Copilot-Debug] Character "${newAvatar}" is missing from ST cache!`);
            _dbgAdd('CHAR_CREATE_CACHE_MISSING', { avatar: newAvatar });
            throw new Error('Character creation outcome is uncertain: the created character is absent after refresh.');
        }

        try {
            if (typeof window.PrintCharacterList === 'function') {
                window.PrintCharacterList();
            }
            const es = ctx.eventSource || window.eventSource;
            const et = ctx.event_types || window.event_types;
            if (es && et?.CHARACTERS_UPDATED) {
                es.emit(et.CHARACTERS_UPDATED);
            }
        } catch(e) {
            console.warn('[ST-Copilot-Debug] UI redraw error:', e);
        }

        return true;
    } catch (cause) {
        const error = new Error(`Character creation outcome is uncertain: ${cause.message}. Inspect the character list before creating another card.`, { cause });
        error.code = 'CHARACTER_CREATION_UNCERTAIN';
        throw error;
    }
}
