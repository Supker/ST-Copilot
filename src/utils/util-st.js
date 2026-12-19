import { expandMacros } from '../session.js';
import { promptHash } from './util-text.js';

// Single source of truth for message visibility across prompt assembly, tools,
// and lorebook scanning. ST's /hide marks is_system; sc_ghosted stays hidden.
export function isMsgHidden(m, includeHidden = false) {
    if (!m) return false;
    return (!includeHidden && (!!m.is_system || !!m.is_hidden || !!(m.extra && m.extra.is_hidden))) || !!(m.extra?.sc_ghosted);
}

export function isHiddenCopilotPrompt(prompt) {
    return ['Main Prompt', 'Post-History Instructions'].includes(prompt?.name) ||
        (prompt?.system_prompt === true && ['main', 'jailbreak'].includes(prompt.identifier));
}

export function promptTextRevision(text) {
    // Encode every nonprinting character before hashing so whitespace-only changes are visible.
    return promptHash(JSON.stringify(text).replace(/\s/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
}

export function getTagsForCharacter(char) {
    if (!char) return [];
    const ctx = SillyTavern.getContext();
    const avatar = char.avatar;
    if (!avatar) return [];

    const tagMap = ctx.tagMap || {};
    const tagIds = tagMap[avatar];
    if (!Array.isArray(tagIds)) return [];

    const allTags = ctx.tags || [];
    return tagIds.map(id => {
        const found = allTags.find(t => t.id === id);
        return found ? found.name : null;
    }).filter(Boolean);
}

export function getCharInfo() {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    if (!char) return null;

    const d = char.data || {};
    const ov = ctx.chatMetadata?.character_overrides || {};

    const get = (field, macro) => {
        if (ov[field]) return ov[field];
        if (macro) {
            try { const r = expandMacros(macro); if (r && r !== macro) return r; } catch(_) {}
        }
        return d[field] || char[field] || '';
    };

    const getCharNote = () => {
        if (ov.depth_prompt && ov.depth_prompt.prompt) return ov.depth_prompt.prompt;
        return d.extensions?.depth_prompt?.prompt || char.extensions?.depth_prompt?.prompt || '';
    };

    return {
        name: char.name || 'Unknown',
        description: get('description', '{{description}}'),
        personality: get('personality', '{{personality}}'),
        scenario: get('scenario', '{{scenario}}'),
        mes_example: get('mes_example', '{{mesExamples}}'),
        character_note: getCharNote(),
        creator_notes: get('creator_notes'),
        system_prompt: get('system_prompt'),
        post_history_instructions: get('post_history_instructions'),
    };
}

export function getUserPersona({ expand = true } = {}) {
    const ctx = SillyTavern.getContext();

    try {
        let expanded = '';
        if (expand && typeof ctx.substituteParams === 'function') {
            expanded = ctx.substituteParams('{{persona}}');
        } else if (expand && typeof window.substituteParams === 'function') {
            expanded = window.substituteParams('{{persona}}');
        }
        if (expanded && expanded !== '{{persona}}') return expanded;
    } catch (_) {}

    try {
        const pu = window.power_user || ctx.powerUserSettings || {};
        let personaId = window.user_avatar || ctx.user_avatar || ctx.userAvatar || ctx.personaId || ctx.activePersonaId || ctx.active_persona_id;
        if (!personaId && typeof document !== 'undefined') {
            const selected = document.querySelector('#user_avatar_block .avatar-container.selected, #persona_container .avatar-container.selected, .persona_selected');
            if (selected) personaId = selected.getAttribute('data-avatar-id') || selected.dataset?.avatarId;
        }
        if (typeof personaId === 'object' && personaId !== null) {
            personaId = personaId.avatarId || personaId.avatar_id || personaId.user_avatar || personaId.userAvatar || personaId.id;
        }

        if (personaId && pu.persona_descriptions) {
            const pd = pu.persona_descriptions[personaId];
            if (typeof pd === 'string') return pd;
            if (typeof pd === 'object' && pd.description) return pd.description;
        }
        if (typeof pu.persona_description === 'string' && pu.persona_description) return pu.persona_description;
    } catch (_) {}

    return ctx.persona || ctx.userPersona || ctx.user_persona || '';
}

export function getAuthorsNote() {
    const ctx = SillyTavern.getContext();
    return ctx.chatMetadata?.note_prompt || ctx.authorsNote || ctx.authors_note || '';
}
export function getStRoleplayPrompts({ includeDisabled = false } = {}) {
    try {
        const ctx = SillyTavern.getContext();
        const mainApi = ctx.mainApi || window.main_api || ctx.main_api;
        if (mainApi === 'openai') {
            const cc = ctx.chatCompletionSettings;
            if (!cc || !Array.isArray(cc.prompts)) return { source: '', prompts: [] };
            const entry = (cc.prompt_order || []).find(e => String(e?.character_id) === '100001');
            if (!entry || !Array.isArray(entry.order)) return { source: '', prompts: [] };
            const reportedPreset = cc.preset_settings_openai || ctx.getPresetManager?.('openai')?.getSelectedPresetName?.();
            const preset = typeof reportedPreset === 'string' ? reportedPreset.trim() : '';
            const byId = new Map(cc.prompts.filter(p => p && typeof p.identifier === 'string' && p.identifier).map(p => [p.identifier, p]));
            const seen = new Set();
            const prompts = [];
            const ordered = includeDisabled ? [...entry.order, ...cc.prompts.filter(p => !entry.order.some(o => o.identifier === p.identifier)).map(p => ({ identifier: p.identifier, enabled: false }))] : entry.order;
            for (const o of ordered) {
                if (!o || (!includeDisabled && o.enabled === false)) continue;
                const p = byId.get(o.identifier);
                if (!p || isHiddenCopilotPrompt(p) || seen.has(p.identifier)) continue;
                seen.add(p.identifier);
                const content = typeof p.content === 'string' ? p.content : '';
                if (p.marker !== true && !content.trim()) continue;
                const marker = p.marker === true;
                const name = p.name || p.identifier;
                const role = p.role || 'system';
                prompts.push({
                    id: p.identifier, name, marker, role, enabled: o.enabled !== false, content: marker ? '' : content,
                    settings: { ...structuredClone(p), enabled: o.enabled !== false,
                        injection_position: p.injection_position ?? 0, injection_depth: p.injection_depth ?? 4,
                        injection_order: p.injection_order ?? 100, injection_trigger: p.injection_trigger || [],
                        forbid_overrides: !!p.forbid_overrides },
                    key: JSON.stringify(['openai', preset, p.identifier]),
                    stableSource: !!preset,
                    sourceRevision: promptTextRevision(JSON.stringify([
                        name, role, marker, content, p.injection_position ?? null, p.injection_depth ?? null,
                        p.injection_order ?? null, p.injection_trigger ?? null, p.forbid_overrides ?? null,
                    ])),
                });
            }
            return { source: `Chat Completion preset${preset ? ` "${preset}"` : ''}`, prompts };
        }
        const sp = ctx.powerUserSettings?.sysprompt;
        if (sp && sp.enabled && typeof sp.content === 'string' && sp.content.trim()) {
            const preset = typeof sp.name === 'string' ? sp.name.trim() : '';
            return { source: `Text Completion system prompt${preset ? ` "${preset}"` : ''}`,
                prompts: [{
                    id: 'sysprompt', name: preset || 'System Prompt', role: 'system', content: sp.content,
                    key: JSON.stringify(['text', preset, 'sysprompt']), stableSource: !!preset,
                    sourceRevision: promptTextRevision(JSON.stringify([sp.content, sp.post_history ?? null])),
                }] };
        }
    } catch (_) {}
    return { source: '', prompts: [] };
}
