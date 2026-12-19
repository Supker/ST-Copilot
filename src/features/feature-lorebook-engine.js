import { LOREBOOK_SETTINGS } from './feature-lorebook-settings.js';
import { EXT_DISPLAY, EMBEDDED_BOOK_KEY, DEFAULT_LB_MANAGE_PROMPT, LB_FORMAT_BLOCK } from '../constants.js';
import { getSettings, getActiveSession, saveSettings, expandMacros, expandReadOnlyPromptMacros } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { ST_WorldInfo } from '../index.js';
import { _repairJSON } from '../utils/util-text.js';

export const wiCache = Object.create(null);
export const wiPromises = Object.create(null);

export let lastActiveEntries = [];
export const externalLorebookActivations = new Map();

let _wiExternalListenerBound = false;
let nativeWorldEditorVersion = 0;
export function setupExternalWIChangeListener() {
    if (_wiExternalListenerBound) return;
    _wiExternalListenerBound = true;
    const noteNativeEdit = event => { if (event.target?.closest?.('#WorldInfo')) nativeWorldEditorVersion++; };
    for (const type of ['input', 'change', 'click']) document.addEventListener?.(type, noteNativeEdit, true);
    const ctx = SillyTavern.getContext();
    const es = ctx.eventSource || window.eventSource;
    const et = ctx.event_types || window.event_types || {};
    if (!es) return;
    es.on(et.WORLDINFO_FORCE_ACTIVATE||'worldinfo_force_activate',entries=>{for(const entry of entries||[])if(entry?.world!==undefined&&entry?.uid!==undefined)externalLorebookActivations.set(`${entry.world}.${entry.uid}`,structuredClone(entry));});
    es.on(et.CHAT_CHANGED||'chat_id_changed',()=>externalLorebookActivations.clear());
    es.on(et.WORLDINFO_SCAN_DONE||'worldinfo_scan_done',args=>{if(args?.state?.next===0)externalLorebookActivations.clear();});
    es.on(et.WORLDINFO_UPDATED || 'worldinfo_updated', (name) => {
        if (name) delete wiCache[name];
    });
    es.on(et.WORLDINFO_SETTINGS_UPDATED || 'worldinfo_settings_updated', () => {
        for (const key of Object.keys(wiCache)) delete wiCache[key];
    });
}

function _normalizeBookLookupKey(name) {
    return String(name || '').trim().replace(/\.json$/i, '').trim();
}

export function resolveCanonicalLorebookName(rawName, { activeBooks = null, knownBooks = null } = {}) {
    if (typeof rawName !== 'string') return '';
    const trimmed = rawName.trim();
    if (!trimmed) return '';
    if (trimmed === EMBEDDED_BOOK_KEY) return EMBEDDED_BOOK_KEY;

    const embeddedDisplay = getDisplayName(EMBEDDED_BOOK_KEY);
    if (embeddedDisplay && trimmed.toLowerCase() === embeddedDisplay.trim().toLowerCase()) {
        return EMBEDDED_BOOK_KEY;
    }

    const ctx = SillyTavern.getContext();
    const active = Array.isArray(activeBooks) ? activeBooks : getActiveLorebookNames();
    const known = Array.isArray(knownBooks)
        ? knownBooks
        : (typeof ctx.getWorldInfoNames === 'function'
            ? (ctx.getWorldInfoNames() || [])
            : (Array.isArray(ST_WorldInfo?.world_names) ? ST_WorldInfo.world_names : (Array.isArray(window.world_names) ? window.world_names : [])));

    const pools = [
        active.filter(n => typeof n === 'string' && n && n !== EMBEDDED_BOOK_KEY),
        known.filter(n => typeof n === 'string' && n && n !== EMBEDDED_BOOK_KEY),
    ];

    const normalized = _normalizeBookLookupKey(trimmed);
    const normalizedLower = normalized.toLowerCase();

    for (const pool of pools) {
        if (!pool.length) continue;
        if (pool.includes(rawName)) return rawName;
        if (pool.includes(trimmed)) return trimmed;

        const exactNorm = [...new Set(pool.filter(n => _normalizeBookLookupKey(n) === normalized))];
        if (exactNorm.length === 1) return exactNorm[0];

        const ciNorm = [...new Set(pool.filter(n => _normalizeBookLookupKey(n).toLowerCase() === normalizedLower))];
        if (ciNorm.length === 1) return ciNorm[0];
    }

    return trimmed;
}

// Lorebook files come in two shapes: modern { entries: { uid: entry } } and legacy/embedded
// array form { entries: [entry, ...] }. Write paths use object semantics (entries[uid],
// delete entries[uid]) which leaves null holes on arrays and corrupts World Info files.
export function _normalizeWIBook(data) {
    if (!data || !Array.isArray(data.entries)) return;
    const obj = {};
    data.entries.forEach((e, idx) => {
        if (!e || typeof e !== 'object') return;
        const uid = e.uid ?? e.id ?? idx;
        if (e.uid === undefined) e.uid = uid;
        obj[uid] = e;
    });
    data.entries = obj;
}

export async function fetchWorldInfoBook(name, { fresh = false } = {}) {
    const canonical = resolveCanonicalLorebookName(name);
    if (!canonical) return null;
    if (canonical === EMBEDDED_BOOK_KEY) return getEmbeddedCharBook();

    const ctx = SillyTavern.getContext();
    if (typeof ctx.getWorldInfoNames === 'function') {
        const known = ctx.getWorldInfoNames();
        if (Array.isArray(known) && !known.includes(canonical)) {
            return null;
        }
    }

    if (fresh) {
        const pending = wiPromises[canonical];
        if (pending) await pending;
        delete wiCache[canonical]; delete wiPromises[canonical];
    }

    if (wiCache[canonical] && Date.now() - (wiCache[canonical]._ts || 0) < 30000) return wiCache[canonical];
    if (wiPromises[canonical]) return wiPromises[canonical];

    wiPromises[canonical] = (async () => {
        try {
            let data = null;
            if (typeof ctx.loadWorldInfo === 'function' && !(fresh && ST_WorldInfo?.worldInfoCache)) {
                data = await ctx.loadWorldInfo(canonical);
            } else {
                const res = await fetch('/api/worldinfo/get', {
                    method: 'POST',
                    headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: canonical }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                data = await res.json();
            }
            if (!data) return null;
            data = structuredClone(data);
            _normalizeWIBook(data);
            data._ts = Date.now();
            wiCache[canonical] = data;
            return data;
        } catch (e) {
            _dbgAdd('LB_LOAD_FILE_FAILED', { bookName: canonical, error: e.message });
            console.error(`[${EXT_DISPLAY}] WI load failed for "${canonical}":`, e);
            return null;
        } finally {
            delete wiPromises[canonical];
        }
    })();

    return wiPromises[canonical];
}

export function getEmbeddedCharBook() {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const book = char?.data?.character_book;
    if (!book?.entries?.length) return null;

    const data = { entries: {}, _embedded: true, _ts: Date.now() };

    (book.entries || []).forEach((e, idx) => {
        const uid = e.id ?? idx;
        const keys = Array.isArray(e.keys) ? e.keys : (e.key || []);
        const outlet = e.automation_id || e.automationId || e.extensions?.outlet_name || e.outletName || e.outlet_name || e.outlet || '';
        const isOutlet = Boolean(outlet);
        const isForceConstant = e.selective === false;

        data.entries[uid] = {
            uid,
            key: keys,
            keysecondary: [],
            content: e.content || '',
            comment: e.name || '',
            disable: false,
            selective: true,
            constant: !isOutlet && (e.constant === true || isForceConstant),
            position: isOutlet ? 7 : (e.position ?? 0),
            displayIndex: uid,
            automation_id: outlet,
            outletName: outlet,
            outlet: e.outlet || e.outlet_name || e.outletName || '',
            group: e.group || (isOutlet ? outlet : ''),
            role: null,
            extensions: { outlet_name: outlet },
            order: e.order ?? 100,
            probability: e.probability ?? 100,
            groupWeight: e.groupWeight ?? 100,
            depth: 4,
            useProbability: true,
            addMemo: true,
            groupOverride: false,
            sticky: 0,
            cooldown: 0,
            delay: 0,
            excludeRecursion: false,
            preventRecursion: false,
            delayUntilRecursion: false,
            ignoreBudget: false,
            vectorized: false,
            scanDepth: null,
            caseSensitive: null,
            matchWholeWords: null,
            useGroupScoring: null,
            matchPersonaDescription: false,
            matchCharacterDescription: false,
            matchCharacterPersonality: false,
            matchCharacterDepthPrompt: false,
            matchScenario: false,
            matchCreatorNotes: false
        };
    });

    return data;
}

export async function saveWorldInfoBook(name, data) {
    if (data._embedded) { toastr.warning('Cannot save embedded character books directly.', EXT_DISPLAY); return; }
    const ctx = SillyTavern.getContext();
    const payload = { ...data };
    delete payload._ts;
    _normalizeWIBook(payload);
    try {
        if (typeof ctx.saveWorldInfo === 'function' && !ST_WorldInfo?.worldInfoCache) {
            await ctx.saveWorldInfo(name, payload, true);
        } else {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, data: payload }),
            });
            if (!res.ok) {
                const errText = await res.text().catch(() => res.statusText);
                throw new Error(`HTTP ${res.status}: ${errText}`);
            }
            ST_WorldInfo?.worldInfoCache?.set(name,structuredClone(payload));
            const types=ctx.event_types||ctx.eventTypes||{};
            if(types.WORLDINFO_UPDATED)await ctx.eventSource?.emit(types.WORLDINFO_UPDATED,name,payload);
        }
    } catch (e) {
        _dbgAdd('LB_SAVE_FILE_FAILED', { bookName: name, error: e.message });
        console.error(`[${EXT_DISPLAY}] saveWorldInfoBook failed for "${name}":`, e);
        throw e;
    }
    delete wiCache[name];

    try {
        if (typeof ctx.reloadWorldInfoEditor === 'function') {
            ctx.reloadWorldInfoEditor(name, true);
        }
    } catch (_) {}
}

export function getManualLorebookHost() {
    const ctx = SillyTavern.getContext();
    if (typeof ctx.loadWorldInfo !== 'function' || typeof ctx.saveWorldInfo !== 'function' || typeof ctx.getWorldInfoNames !== 'function') return null;
    return {
        async load(name) {
            const canonical = resolveCanonicalLorebookName(name);
            if (!canonical) return null;
            if (canonical === EMBEDDED_BOOK_KEY) return getEmbeddedCharBook();
            try {
                // SillyTavern can return an empty book for an unknown name.
                if (!ctx.getWorldInfoNames?.().includes(canonical)) return null;
                const data = ST_WorldInfo?.worldInfoCache ? await fetchWorldInfoBook(canonical,{fresh:true}) : await ctx.loadWorldInfo(canonical);
                return data?.entries && typeof data.entries === 'object' && !Array.isArray(data.entries) ? data : null;
            } catch (error) {
                _dbgAdd('LB_LOAD_FILE_FAILED', { bookName: canonical, error: error.message });
                return null;
            }
        },
        async waitForNativeSaves(name) {
            // Native World Info uses a single 1000 ms debounce across books.
            // Wait long enough for any pending native save to flush, then verify
            // only the target book and the editor revision (not unrelated books
            // loaded into worldInfoCache by background scans or other extensions).
            const targetStamp = () => {
                const cached = ST_WorldInfo?.worldInfoCache?.get?.(name);
                return cached ? JSON.stringify(cached) : '';
            };
            const before = targetStamp(), editorVersion = nativeWorldEditorVersion;
            await new Promise(resolve => setTimeout(resolve, 1100));
            return () => nativeWorldEditorVersion === editorVersion && targetStamp() === before;
        },
        async requestSave(name, data) {
            const payload = { ...data };
            delete payload._ts;
            try {
                if(ST_WorldInfo?.worldInfoCache)await saveWorldInfoBook(name,payload);
                else await ctx.saveWorldInfo(name, payload, true);
                ctx.reloadWorldInfoEditor?.(name);
            } finally {
                delete wiCache[name];
            }
        },
    };
}

export function getDisplayName(name) {
    if (name === EMBEDDED_BOOK_KEY) {
        const ctx = SillyTavern.getContext();
        const char = ctx.characters?.[ctx.characterId];
        return `[${char?.name || 'Character'} Book]`;
    }
    return name;
}

export function lorebookCharacters(ctx = SillyTavern.getContext()) {
    if (ctx.groupId == null || ctx.groupId === '') return [ctx.characters?.[ctx.characterId]].filter(Boolean);
    const group = ctx.groups?.find(g => String(g.id) === String(ctx.groupId));
    const avatars = new Set((group?.members || []).map(m => typeof m === 'string' ? m : m?.avatar || m?.id));
    return (ctx.characters || []).filter(c => c?.avatar && avatars.has(c.avatar));
}

const characterKey = char => char.avatar?.replace(/\.[^/.]+$/, '');

function characterBooks(ctx) {
    const bindings = ST_WorldInfo?.world_info?.charLore || window.world_info?.charLore || [];
    const names = new Set();
    for (const char of lorebookCharacters(ctx)) {
        const primary = char.data?.extensions?.world || char.world;
        if (primary && typeof primary === 'string') names.add(primary);
        const key = characterKey(char);
        if (!key || !Array.isArray(bindings)) continue;
        for (const row of bindings) {
            if (row?.name !== key && row?.name !== char.avatar) continue;
            if (Array.isArray(row.extraBooks)) for (const book of row.extraBooks) {
                if (book && typeof book === 'string') names.add(book);
            }
        }
    }
    return names;
}

export function getActiveLorebookNames() {
    const ctx = SillyTavern.getContext();
    const names = new Set();

    const globalBooks = ST_WorldInfo?.selected_world_info || window.selected_world_info ||[];
    if (Array.isArray(globalBooks)) {
        globalBooks.forEach(n => n && names.add(n));
    }

    for (const name of characterBooks(ctx)) names.add(name);

    const wiKey = ST_WorldInfo?.METADATA_KEY || window.WI_METADATA_KEY || 'world_info';
    const chatWorldName = ctx.chatMetadata?.[wiKey];
    if (chatWorldName && typeof chatWorldName === 'string') names.add(chatWorldName);

    const personaWorldName = ctx.powerUserSettings?.persona_description_lorebook;
    if (personaWorldName && typeof personaWorldName === 'string') names.add(personaWorldName);

    return [...names].filter(Boolean);
}

export function getBookSourceType(name) {
    if (name === EMBEDDED_BOOK_KEY) return 'embedded';
    const ctx = SillyTavern.getContext();

    const globalBooks = ST_WorldInfo?.selected_world_info || window.selected_world_info || [];
    if (Array.isArray(globalBooks) && globalBooks.includes(name)) {
        return 'global';
    }

    if (characterBooks(ctx).has(name)) return 'character';

    const wiKey = ST_WorldInfo?.METADATA_KEY || window.WI_METADATA_KEY || 'world_info';
    if (ctx.chatMetadata?.[wiKey] === name) return 'chat';

    if (ctx.powerUserSettings?.persona_description_lorebook === name) return 'persona';

    return 'manual';
}

export function wiEntriesToArray(data) {
    if (!data?.entries) return [];
    return Object.values(data.entries).sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid));
}

// Tool-facing visibility: excluded books and ST-disabled entries stay hidden
// unless explicitly forced on via lorebookEntryOverrides === true.
export function isBookVisibleToTools(name, settings) {
    return !(settings?.lorebookExcludedBooks || []).includes(name);
}

export function isEntryVisibleToTools(bookName, entry, settings) {
    if (!entry) return false;
    if (!entry.disable) return true;
    const overrides = settings?.lorebookEntryOverrides || {};
    return overrides[getEntryOverrideKey(bookName, entry)] === true;
}

export function keywordMatchEntry(keys, text) {
    if (!keys?.length || !text) return false;
    const lower = text.toLowerCase();
    return keys.some(k => {
        if (!k) return false;
        try {
            const m = k.match(/^\/(.+)\/([gimsuy]*)$/);
            if (m) return new RegExp(m[1], m[2]).test(text);
        } catch (_) {}
        return lower.includes(k.toLowerCase());
    });
}

export function getKeywordTriggeredEntries(allBooksData, text1, text2) {
    const scanText = [text1, text2].filter(Boolean).join('\n');
    const results = {};
    for (const [bookName, data] of Object.entries(allBooksData)) {
        const entries = wiEntriesToArray(data);
        const matched = entries.filter(e => !e.disable && (keywordMatchEntry(e.key, scanText) || keywordMatchEntry(e.keysecondary, scanText)));
        if (matched.length) results[bookName] = matched;
    }
    return results;
}

export function getEntryOverrideKey(bookName, entry) {
    let entryName = String(entry.comment || entry.name || '').trim();
    if (!entryName && entry.key && entry.key.length) {
        entryName = entry.key.join('_').slice(0, 40);
    }
    entryName = String(entryName).replace(/[\r\n]+/g, ' ').trim();
    return entryName ? `${bookName}_${entryName}` : `${bookName}_${entry.uid}`;
}

export async function buildLorebookContextBlock(settings, {
    session, activeEntries = [], preview = false, checkCurrent,
} = {}) {
    checkCurrent?.();
    if(settings.lorebookEnabled===false){if(!preview)lastActiveEntries=[];return '';}
    const selectedBooks = settings.lorebookSelectedBooks || [];
    const excludedBooks = new Set(settings.lorebookExcludedBooks || []);
    const loadedBooks = Object.create(null);
    const _activeNamesSet = new Set(getActiveLorebookNames());

    await Promise.all([..._activeNamesSet].map(async name => {
        if (excludedBooks.has(name)) return;
        const data = await fetchWorldInfoBook(name);
        checkCurrent?.();
        if (data) loadedBooks[name] = data;
    }));
    checkCurrent?.();

    if (!Object.keys(loadedBooks).length) {
        if (!preview) lastActiveEntries = activeEntries;
        return '';
    }
    const storedOverrides = settings.lorebookEntryOverrides;
    const overrides = { ...storedOverrides };

    let keywordEntries = {};
    {
        const { evaluateLorebooks } = await import('./feature-activation-inspector.js');
        const result = await evaluateLorebooks(loadedBooks, {session,preview,publish:!preview,settings});
        checkCurrent?.();
        for (const entry of result.allActivatedEntries) (keywordEntries[entry.world] ||= []).push({...entry,content:result.renderedContents.get(JSON.stringify([entry.world,entry.uid]))??entry.content});
    }

    const toInject = {};
    const outletLines = [];
    let overridesChanged = false;

    for (const [bookName, data] of Object.entries(loadedBooks)) {
        for (const rawEntry of wiEntriesToArray(data)) {
            const entry=keywordEntries[bookName]?.find(row=>String(row.uid)===String(rawEntry.uid))||rawEntry;
            if (!entry.content) continue;

            const oldKey = `${bookName}_${entry.uid}`;
            const newKey = getEntryOverrideKey(bookName, entry);

            if (oldKey !== newKey && overrides[oldKey] !== undefined) {
                overrides[newKey] = overrides[oldKey];
                delete overrides[oldKey];
                overridesChanged = true;
            }

            const override = overrides[newKey];
            if (override === false) continue;

            const manualInclude = selectedBooks.includes(bookName) && !entry.disable;
            const keywordInclude = keywordEntries[bookName]?.some(e => e.uid === entry.uid);

            if (override === true || manualInclude || keywordInclude) {
                const outletField = (entry.outlet || entry.outlet_name || entry.outletName || entry.automation_id || entry.automationId || '').trim();
                const isOutletPos = String(entry.position).toLowerCase() === 'outlet' || String(entry.position) === '7';
                const finalOutletName = outletField || (isOutletPos ? (entry.group || '').trim() : '');
                const isOutlet = isOutletPos;

                if (isOutlet) {
                    if (!entry.disable) {
                        outletLines.push(`### ${entry.comment || `Entry #${entry.uid}`} (uid: ${entry.uid}, book: "${getDisplayName(bookName)}") [outlet name: ${finalOutletName}]\n${entry.content}`);
                        activeEntries.push({
                            bookName,
                            displayName: getDisplayName(bookName),
                            entryName: entry.comment || `#${entry.uid}`,
                            uid: entry.uid,
                        });
                    }
                    continue;
                }

                if (!toInject[bookName]) toInject[bookName] = [];
                toInject[bookName].push(entry);
            }
        }
    }

    if (!preview && overridesChanged && storedOverrides) {
        Object.assign(storedOverrides, overrides);
        for (const key of Object.keys(storedOverrides)) {
            if (!Object.hasOwn(overrides, key)) delete storedOverrides[key];
        }
        saveSettings();
    }

    if (!Object.keys(toInject).length && !outletLines.length) {
        if (!preview) lastActiveEntries = activeEntries;
        return '';
    }

    let block = '\n\n<lorebook_context>\n';
    for (const [bookName, entries] of Object.entries(toInject)) {
        let hasValidEntries = false;
        let bookBlock = `## ${getDisplayName(bookName)}\n`;

        for (const e of entries.sort((a,b)=>(a.order??100)-(b.order??100))) {
            hasValidEntries = true;
            bookBlock += `### ${e.comment || `Entry #${e.uid}`} (uid: ${e.uid})`;
            if (e.key?.length) bookBlock += ` [keys: ${e.key.slice(0, 5).join(', ')}]`;
            bookBlock += `\n${e.content}\n\n`;

            activeEntries.push({
                bookName,
                displayName: getDisplayName(bookName),
                entryName: e.comment || `#${e.uid}`,
                uid: e.uid,
            });
        }
        if (hasValidEntries) block += bookBlock;
    }

    if (outletLines.length) {
        block += `## Outlet Entries (injected only where an outlet::<name> macro is manually placed elsewhere, not directly)\n${outletLines.join('\n\n')}\n\n`;
    }

    if (!preview) lastActiveEntries = activeEntries;
    if (block === '\n\n<lorebook_context>\n') return '';

    block += '</lorebook_context>';
    return block;
}

export function buildLBAIInstructions(settings, activeEntries = lastActiveEntries, { previewState = null } = {}) {
    if (!settings.lorebookAIManageEnabled) return '';
    const excludedBooks = new Set(settings.lorebookExcludedBooks || []);
    const activeBooks = [...new Set([...activeEntries.map(e => e.displayName || e.bookName), ...getActiveLorebookNames()])].filter(b => !excludedBooks.has(b));
    const activeBooksStr = activeBooks.length > 0 ? activeBooks.map(b => `"${b}"`).join(', ') : 'None';

    let rawPrompt = settings.lorebookManagePrompt
        ? expandReadOnlyPromptMacros(settings.lorebookManagePrompt, { settings, previewState })
        : DEFAULT_LB_MANAGE_PROMPT;

    if (!rawPrompt.includes('{{active_lorebooks}}')) {
        if (rawPrompt.includes('Format requirment:')) {
            rawPrompt = rawPrompt.replace('Format requirment:', `Active lorebooks: {{active_lorebooks}}\n\nFormat requirment:`);
        } else {
            rawPrompt = `Active lorebooks: {{active_lorebooks}}\n\n` + rawPrompt;
        }
    }

    const prompt = rawPrompt
        .replace('{{active_lorebooks}}', activeBooksStr)
        .replace('{{lorebook_output}}', LB_FORMAT_BLOCK);

    return `<lorebook_management>\n${prompt}\nFor a new lorebook requested by the user, propose an add with a new worldName and its first entry. In groups include "character" with the exact owner name. Use existing books for other edits.\n</lorebook_management>`;
}

export function _parseLBDiffPatch(str) {
    const m = str.match(/<<<<<<< (?:SEARCH|ANCHOR)\r?\n([\s\S]*?)\r?\n=+\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/);
    return m ? { search: m[1], replace: m[2] } : null;
}

export function _sanitizeLBChanges(changes) {
    if (!Array.isArray(changes)) return null;
    const valid = [];
    const ids = new Set();
    const reservedIds = new Set(changes.filter(c => c && typeof c === 'object' && typeof c.proposalId === 'string' && c.proposalId.trim()).map(c => c.proposalId));
    for (const c of changes) {
        if (!c || typeof c !== 'object') continue;
        if (!['add', 'edit', 'patch', 'prepend', 'append', 'delete'].includes(c.action)) continue;
        if (!c.worldName && !c.name && c.uid == null) continue;
        if (c.triggers === 'original' || c.triggers === 'keep' || c.triggers === undefined || c.triggers === null) {
            c.triggers = null;
        } else if (!Array.isArray(c.triggers)) {
            c.triggers = String(c.triggers).split(',').map(s => s.trim()).filter(Boolean);
        }
        if (c.constant !== undefined) c.constant = !!c.constant;
        if (Object.hasOwn(c, 'patches')) {
            if (c.action !== 'patch' || !Array.isArray(c.patches)) continue;
            const parsedPatches = c.patches.map(p => {
                if (typeof p === 'string') return _parseLBDiffPatch(p);
                if (!p || typeof p !== 'object' || Array.isArray(p) || typeof (p.search || p.anchor) !== 'string' || typeof p.replace !== 'string') return null;
                if (p && typeof p === 'object') {
                    p.search = p.search || p.anchor;
                    if (p.search !== undefined) return p;
                }
                return null;
            });
            if (!parsedPatches.length || parsedPatches.some(patch => !patch)) continue;
            c.patches = parsedPatches;
        }
        if (c.action === 'patch' && (!Array.isArray(c.patches) || !c.patches.length)) continue;
        if (typeof c.proposalId !== 'string' || !c.proposalId.trim()) c.proposalId = _uniqueLorebookProposalId(c, ids, reservedIds);
        else if (ids.has(c.proposalId)) c.proposalId = _uniqueLorebookProposalId(c, ids, reservedIds);
        ids.add(c.proposalId);
        valid.push(c);
    }
    return valid.length ? valid : null;
}

function _stableLorebookProposalId(change, seen) {
    const fields = Object.fromEntries(Object.entries(change).filter(([key]) => !['proposalId', 'sourceItemVersion', 'sourceBlockVersion', 'sourceOriginalProposalId', 'sourceBlockIndex', 'sourceItemIndex'].includes(key)).sort(([a], [b]) => a.localeCompare(b)));
    const input = JSON.stringify(fields);
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) { hash ^= input.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    const base = `lorebook_${(hash >>> 0).toString(36)}`;
    let id = base, suffix = 0;
    while (seen.has(id)) id = `${base}_${++suffix}`;
    return id;
}

function _uniqueLorebookProposalId(change, seen, reserved = new Set()) {
    const base = _stableLorebookProposalId(change, new Set());
    let candidate = base, suffix = 0;
    while (seen.has(candidate) || reserved.has(candidate)) candidate = `${base}_${++suffix}`;
    return candidate;
}

const _LB_CHANGE_ACTIONS = new Set(['add', 'edit', 'patch', 'prepend', 'append', 'delete']);

const _SUBMITTED_LB_FIELDS = new Set([...LOREBOOK_SETTINGS, 'proposalId', 'sourceItemVersion', 'action', 'worldName', 'character', 'name', 'originalName', 'uid', 'content', 'comment', 'triggers', 'constant', 'outlet', 'outlet_name', 'position', 'group', 'patches', 'sourceAvatarId', 'sourceBlockIndex', 'sourceItemIndex']);

/** Freeze only the proposal's target and submitted values; omit parser/UI-only live state. */
export function createSubmittedLBChange(change) {
    const snapshot = {};
    for (const [key, value] of Object.entries(change || {})) if (_SUBMITTED_LB_FIELDS.has(key)) snapshot[key] = structuredClone(value);
    return snapshot;
}

/** Keep a mixed recognized/forward-compatible block intact during source normalization. */
export function hasUnknownLBChangeItems(text) {
    const source = String(text || '');
    const raws = [];
    const blockRe = /```lorebook-changes(?![\w-])[ \t]*\r?\n?([\s\S]*?)```/g;
    let match, lastEnd = 0;
    while ((match = blockRe.exec(source)) !== null) { raws.push({ raw: match[1].trim(), closed: true }); lastEnd = blockRe.lastIndex; }
    const trailingOpen = source.slice(lastEnd).match(/(?:^|\r?\n)[ \t]*```lorebook-changes(?![\w-])[ \t]*\r?\n?([\s\S]*)$/);
    if (trailingOpen) raws.push({ raw: trailingOpen[1].trim(), closed: false });
    return raws.some(({ raw }) => {
        if (!raw.trim()) return false;
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (_) {}
        if (!parsed) try { parsed = JSON.parse(_repairJSON(raw)); } catch (_) { return true; }
        if (!Array.isArray(parsed?.changes)) return true;
        try { return (_sanitizeLBChanges(structuredClone(parsed.changes))?.length || 0) !== parsed.changes.length; }
        catch (_) { return true; }
    });
}

function _skipJsonWhitespace(source, index) { while (/\s/.test(source[index] || '') && index < source.length) index++; return index; }

function _skipJsonValue(source, index) {
    const first = source[index];
    if (first === '"') {
        let escaped = false;
        for (let i = index + 1; i < source.length; i++) {
            if (escaped) escaped = false;
            else if (source[i] === '\\') escaped = true;
            else if (source[i] === '"') return i + 1;
        }
        return -1;
    }
    if (first === '{' || first === '[') {
        const stack = [first === '{' ? '}' : ']'];
        let inString = false, escaped = false;
        for (let i = index + 1; i < source.length; i++) {
            const ch = source[i];
            if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
            if (ch === '"') { inString = true; continue; }
            if (ch === '{') stack.push('}');
            else if (ch === '[') stack.push(']');
            else if (ch === '}' || ch === ']') { if (stack.pop() !== ch) return -1; if (!stack.length) return i + 1; }
        }
        return -1;
    }
    let i = index;
    while (i < source.length && !/[\s,}\]]/.test(source[i])) i++;
    return i > index ? i : -1;
}

function _jsonArrayRanges(source, property) {
    // Match JSON.parse's root-property lookup and last-duplicate-key behavior. A nested
    // metadata.changes array must never be used to patch the top-level proposal array.
    let i = _skipJsonWhitespace(source, 0);
    if (source[i++] !== '{') return null;
    let selected = null;
    while (i < source.length) {
        i = _skipJsonWhitespace(source, i);
        while (source[i] === ',') i = _skipJsonWhitespace(source, i + 1);
        if (source[i] === '}') break;
        const keyStart = i, keyEnd = _skipJsonValue(source, i);
        if (keyEnd < 0) return null;
        let key;
        try { key = JSON.parse(source.slice(keyStart, keyEnd)); } catch (_) { return null; }
        i = _skipJsonWhitespace(source, keyEnd);
        if (source[i++] !== ':') return null;
        i = _skipJsonWhitespace(source, i);
        const valueStart = i, valueEnd = _skipJsonValue(source, i);
        if (valueEnd < 0) return null;
        if (key === property && source[valueStart] === '[') {
            const ranges = [];
            let cursor = valueStart + 1, valid = false;
            while (cursor < valueEnd - 1) {
                cursor = _skipJsonWhitespace(source, cursor);
                if (source[cursor] === ',') { cursor++; continue; }
                if (source[cursor] === ']') { valid = true; break; }
                const start = cursor;
                cursor = _skipJsonValue(source, cursor);
                if (cursor < 0 || cursor > valueEnd - 1) return null;
                ranges.push({ start, end: cursor });
            }
            if (source[_skipJsonWhitespace(source, valueEnd - 1)] === ']') valid = true;
            selected = valid ? ranges : null;
        } else if (key === property) selected = null;
        i = valueEnd;
    }
    return selected;
}

function _canonicalLBJSON(value) {
    if (Array.isArray(value)) return value.map(_canonicalLBJSON);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).filter(key => !(key === 'triggers' && value[key] === null)).sort().map(key => [key, _canonicalLBJSON(value[key])]));
    return value;
}

export function replaceLBChangesAtSourceSlots(text, updates) {
    const source = String(text || '');
    if (!Array.isArray(updates) || !updates.length) return source;
    const blocks = [];
    const closedRe = /```lorebook-changes(?![\w-])[ \t]*\r?\n?([\s\S]*?)```/g;
    let match, lastEnd = 0;
    while ((match = closedRe.exec(source)) !== null) {
        const contentStart = match.index + match[0].indexOf(match[1]);
        blocks.push({ content: match[1], contentStart, blockIndex: blocks.length });
        lastEnd = closedRe.lastIndex;
    }
    const tail = source.slice(lastEnd).match(/(?:^|\r?\n)[ \t]*```lorebook-changes(?![\w-])[ \t]*\r?\n?([\s\S]*)$/);
    if (tail) {
        const contentStart = lastEnd + tail.index + tail[0].indexOf(tail[1]);
        blocks.push({ content: tail[1], contentStart, blockIndex: blocks.length });
    }
    const replacements = [];
    for (const block of blocks) {
        const { content, blockIndex } = block;
        let data;
        try { data = JSON.parse(content); } catch (_) { try { data = JSON.parse(_repairJSON(content)); } catch (_) { continue; } }
        if (!Array.isArray(data?.changes)) continue;
        const ranges = _jsonArrayRanges(content, 'changes');
        if (!ranges || ranges.length !== data.changes.length) continue;
        for (const change of updates.filter(item => item.sourceBlockIndex === blockIndex && Number.isInteger(item.sourceItemIndex))) {
            const range = ranges[change.sourceItemIndex];
            const original = data.changes[change.sourceItemIndex];
            if (!range || !original || typeof original !== 'object' || Array.isArray(original)) return null;
            const originalId = typeof original.proposalId === 'string' && original.proposalId ? original.proposalId : null;
            if (change.sourceOriginalProposalId !== undefined && change.sourceOriginalProposalId !== originalId) return null;
            const { sourceBlockIndex: ignoredBlock, sourceItemIndex: ignoredIndex, sourceOriginalProposalId, sourceAvatarId, ...item } = change;
            const serialized = JSON.stringify(item).replace(/`/g, '\\u0060');
            if (JSON.stringify(_canonicalLBJSON(original)) !== JSON.stringify(_canonicalLBJSON(item))) replacements.push({ start: block.contentStart + range.start, end: block.contentStart + range.end, content: serialized });
        }
    }
    if (!updates.every(update => blocks.some(block => block.blockIndex === update.sourceBlockIndex))) return null;
    let result = source;
    replacements.sort((a, b) => b.start - a.start);
    for (const replacement of replacements) result = result.slice(0, replacement.start) + replacement.content + result.slice(replacement.end);
    return result;
}

export function parseLBChangesFromText(text) {
    const source = String(text || '');
    const raws = [];
    const blockRe = /```lorebook-changes(?![\w-])[ \t]*\r?\n?([\s\S]*?)```/g;
    let match, lastEnd = 0;
    while ((match = blockRe.exec(source)) !== null) { raws.push({ raw: match[1].trim(), blockIndex: raws.length }); lastEnd = blockRe.lastIndex; }
    const trailingOpen = source.slice(lastEnd).match(/(?:^|\r?\n)[ \t]*```lorebook-changes(?![\w-])[ \t]*\r?\n?([\s\S]*)$/);
    if (trailingOpen) raws.push({ raw: trailingOpen[1].trim(), blockIndex: raws.length });
    const changes = [];
    for (const { raw, blockIndex } of raws) {
        if (!raw) continue;
        let blockChanges = null;
        try { const data = JSON.parse(raw); if (Array.isArray(data.changes)) blockChanges = data.changes; } catch (_) {}
        if (!blockChanges) try { const data = JSON.parse(_repairJSON(raw)); if (Array.isArray(data.changes)) blockChanges = data.changes; } catch (_) {}
        if (!blockChanges) try {
            const lines = raw.split('\n');
            const fixed = lines.map(line => line.replace(/("(?:content|name|comment|search|replace|triggers)":\s*)"((?:[^"\\]|\\.)*)"/, (match, prefix, val) => `${prefix}"${val.replace(/(?<!\\)"/g, '\\"')}"`)).join('\n');
            const data = JSON.parse(fixed); if (Array.isArray(data.changes)) blockChanges = data.changes;
        } catch (_) {}
        if (blockChanges) {
            blockChanges.forEach((change, sourceItemIndex) => { if (change && typeof change === 'object') { change.sourceOriginalProposalId = typeof change.proposalId === 'string' ? change.proposalId : null; change.sourceBlockIndex = blockIndex; change.sourceItemIndex = sourceItemIndex; } });
            changes.push(...blockChanges);
        }
        else _dbgAdd('LB_PROPOSAL_PARSING_FAILED', { rawText: raw.slice(0, 300) + (raw.length > 300 ? '...' : '') });
    }
    return changes.length ? _sanitizeLBChanges(changes) : null;
}

export function stripLBChangesBlock(text) {
    let source = String(text || ''), preservedUnknown = false;
    source = source.replace(/```lorebook-changes(?![\w-])[ \t]*\r?\n?[\s\S]*?```/g, block => {
        if (parseLBChangesFromText(block)?.length) return '';
        preservedUnknown = true;
        return block;
    });
    const openMarker = [...source.matchAll(/```lorebook-changes(?![\w-])/g)].at(-1)?.index;
    if (openMarker !== undefined && source.indexOf('```', openMarker + 3) === -1) {
        const openBlock = source.slice(openMarker);
        if (parseLBChangesFromText(openBlock)?.length) source = source.slice(0, openMarker);
        else preservedUnknown = true;
    }
    return preservedUnknown ? source : source.trim();
}

export function insertLBChangesBeforeOpenTail(text, block) {
    const source = String(text || '');
    if (!block) return source;
    const markers = [...source.matchAll(/```lorebook-changes(?![\w-])/g)];
    const marker = markers.at(-1);
    if (marker && source.indexOf('```', marker.index + 3) === -1) {
        const before = source.slice(0, marker.index).trimEnd();
        const tail = source.slice(marker.index);
        return `${before}${before ? '\n\n' : ''}${block}\n\n${tail}`;
    }
    return `${source}${source ? '\n\n' : ''}${block}`;
}

export function newLorebookOwner(character, members = lorebookCharacters()) {
    if (!character) return members.length === 1 ? members[0] : null;
    const matches = members.filter(c => c.avatar === character || c.name === character);
    return matches.length === 1 ? matches[0] : null;
}

// /get can return an empty template for a missing file. Only a successful
// directory listing can confirm absence before a proposed creation.
export async function canCreateLorebook(name) {
    const ctx = SillyTavern.getContext();
    if (!name || name === EMBEDDED_BOOK_KEY || /[<>:"/\\|?*\x00-\x1f]|[. ]$|\.json$/i.test(name) ||
        /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ||
        new TextEncoder().encode(name).length > 250 || typeof ctx.updateWorldInfoList !== 'function') return false;
    const same = other => _normalizeBookLookupKey(other).toLowerCase() === name.toLowerCase();
    const known = ctx.getWorldInfoNames?.();
    if (!Array.isArray(known) || known.some(same) || getActiveLorebookNames().some(same)) return false;
    const response = await fetch('/api/worldinfo/list', { method: 'POST', headers: ctx.getRequestHeaders(), body: '{}' });
    if (!response.ok) return false;
    const books = await response.json();
    return Array.isArray(books) && books.every(book => typeof book?.file_id === 'string' && !same(book.file_id));
}

export async function bindNewLorebookToCharacter(bookName, avatar) {
    const ctx = SillyTavern.getContext();
    const char = newLorebookOwner(avatar);
    if (!char || !ctx.getWorldInfoNames?.().includes(bookName)) return false;
    const key = characterKey(char);
    const world = ST_WorldInfo?.world_info || window.world_info;
    if (!key || !world) return false;
    const linked = () => world.charLore?.some(row => row.name === key && row.extraBooks?.includes(bookName));
    if (linked()) return true;
    if (typeof ST_WorldInfo?.charUpdateAddAuxWorld === 'function') {
        await ST_WorldInfo.charUpdateAddAuxWorld(char.avatar, bookName);
    } else {
        if (typeof ctx.saveSettingsDebounced !== 'function') return false;
        const bindings = world.charLore ||= [];
        let row = bindings.find(item => item.name === key);
        if (!row) { row = { name: key, extraBooks: [] }; bindings.push(row); }
        (row.extraBooks ||= []).push(bookName);
        ctx.saveSettingsDebounced();
    }
    return !!linked();
}

export async function resolveLBChangeTarget(change, strictBook = false, { fresh = false, loadBook = fetchWorldInfoBook, requireComplete = false } = {}) {
    let bookName = resolveCanonicalLorebookName(change.worldName || '');
    const hasUid = change.uid !== undefined && change.uid !== null && change.uid !== '';
    const wantedName = String(change.originalName || change.name || '').trim().toLowerCase();
    const nameKey = en => String(en.comment || `Entry #${en.uid}`).trim().toLowerCase();

    // A uid is authoritative inside the named book. Without one, only an EXACT (case-insensitive) name counts,
    // and only when exactly one entry carries it. Never guess by "contains".
    const exactMatches = (bookData) => {
        if (!bookData?.entries) return [];
        const list = Object.values(bookData.entries);
        if (hasUid) return list.filter(en => String(en.uid) === String(change.uid));
        if (!wantedName) return [];
        return list.filter(en => nameKey(en) === wantedName);
    };

    let data = null;
    let origEntry = null;

    if (bookName) {
        data = await loadBook(bookName, { fresh });
        const hits = exactMatches(data);
        if (hits.length === 1) origEntry = hits[0];
    }
    const known = SillyTavern.getContext().getWorldInfoNames?.();
    const missing = !bookName || (Array.isArray(known) && !known.includes(bookName) && !getActiveLorebookNames().includes(bookName));
    if (!data && missing && !strictBook && change.action !== 'add' && !hasUid && wantedName) {
        // Book omitted or nonexistent: accept only a single exact hit across all active books.
        const found = [];
        for (const name of getActiveLorebookNames()) {
            const bd = await loadBook(name, { fresh }).catch(() => null);
            if (!bd && requireComplete) return { bookName: '', data: null, origEntry: null };
            for (const entry of exactMatches(bd)) found.push({ name, bd, entry });
        }
        if (found.length === 1) { bookName = found[0].name; data = found[0].bd; origEntry = found[0].entry; }
    }

    if (!data) {
        console.warn(`[${EXT_DISPLAY}] resolveLBChangeTarget: no book data found`, {
            change, resolvedBookName: bookName, activeBooks: getActiveLorebookNames(), cacheKeys: Object.keys(wiCache)
        });
    } else if (!origEntry && change.action !== 'add') {
        console.warn(`[${EXT_DISPLAY}] resolveLBChangeTarget: entry not found (or ambiguous)`, {
            wantedName, targetUid: hasUid ? change.uid : null,
            entries: Object.values(data.entries || {}).map(e => ({ uid: e.uid, comment: e.comment, key: e.key?.slice(0, 3) }))
        });
    }
    return { bookName, data, origEntry };
}

export async function expandOutletsAsync(text, depth = 0, checkCurrent) {
    checkCurrent?.();
    if (!text || typeof text !== 'string' || !text.includes('{{outlet::') || depth > 3) return text;

    const outletRegex = /\{\{outlet::(.*?)\}\}/gi;
    const matches = [...new Set([...text.matchAll(outletRegex)].map(m => m[1]))];

    if (!matches.length) return text;

    const activeNames = getActiveLorebookNames();

    if (!activeNames.includes(EMBEDDED_BOOK_KEY)) {
        activeNames.push(EMBEDDED_BOOK_KEY);
    }

    const loadedBooks = [];
    for (const name of activeNames) {
        checkCurrent?.();
        const data = await fetchWorldInfoBook(name);
        checkCurrent?.();
        if (data) loadedBooks.push(data);
    }

    let result = text;
    for (const name of matches) {
        const searchName = name.trim();
        const matchedEntries = [];

        for (const book of loadedBooks) {
            const entries = Object.values(book.entries || {});
            for (const e of entries) {
                const outletField = (e.outlet || e.outlet_name || e.outletName || e.automation_id || e.automationId || '').trim();
                const isOutletPos = String(e.position) === '7' || String(e.position).toLowerCase() === 'outlet';
                const finalOutletName = outletField || (isOutletPos ? (e.group || '').trim() : '');

                if (!e.disable && finalOutletName === searchName) {
                    matchedEntries.push(e);
                }
            }
        }

        const replacementText = matchedEntries.map(e => {
            checkCurrent?.();
            return expandMacros(e.content || '');
        }).join('\n');

        const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`\\{\\{outlet::${escapedName}\\}\\}`, 'g');

        result = result.replace(regex, replacementText);
    }

    if (result.includes('{{outlet::')) {
        result = await expandOutletsAsync(result, depth + 1, checkCurrent);
        checkCurrent?.();
    }

    return result;
}
