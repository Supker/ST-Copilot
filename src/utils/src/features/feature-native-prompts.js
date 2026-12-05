import { isHiddenCopilotPrompt } from '../utils/util-st.js';
import { sameCanonicalJson } from '../utils/util-canonical.js';

const orderId = '100001'; // SillyTavern Chat Completion Prompt Manager's global order.
const busyPresets = new Set();

function hostState() {
    const ctx = globalThis.SillyTavern?.getContext?.();
    const cm = ctx?.extensionSettings?.connectionManager;
    const profileId = cm?.selectedProfile || '';
    const profiles = (cm?.profiles || []).filter(p => p?.id === profileId);
    const profile = profiles.length === 1 ? profiles[0] : null;
    const result = { profileId, profileName: profile?.name || '', presetName: '', rows: [] };
    const select = document.getElementById('connection_profiles');
    const spinner = document.getElementById('connection_profile_spinner');
    if ((select && (select.value || '') !== profileId) || (spinner && !spinner.classList.contains('hidden'))) {
        return { result, reason: 'SillyTavern is switching connection profiles.' };
    }
    const mainApi = ctx?.mainApi || globalThis.window?.main_api;
    const mode = mainApi ? (mainApi === 'openai' ? 'cc' : 'tc') : profile?.mode || 'cc';
    if (mode === 'tc') {
        const system = ctx?.powerUserSettings?.sysprompt;
        result.presetName = system?.name || '';
        if (typeof system?.content === 'string') result.rows.push({
            id: 'sysprompt', name: system.name || 'System prompt', role: 'system', content: system.content,
            enabled: !!system.enabled, editable: false, marker: false,
            reason: 'Edit this system prompt in SillyTavern Advanced Formatting.',
        });
        return { result, reason: 'Text Completion uses Advanced Formatting instead of a Chat Completion prompt list.' };
    }
    const manager = ctx?.getPresetManager?.('openai');
    const cc = ctx?.chatCompletionSettings;
    const selected = manager?.getSelectedPresetName?.();
    const active = cc?.preset_settings_openai || selected;
    result.profileId = profileId || 'active-preset';
    result.presetName = active || '';
    const preset = active && manager?.getCompletionPresetByName?.(active);
    if (!preset || !Array.isArray(preset.prompts)) return { result, reason: 'The active Chat Completion preset is missing or has no native prompt definitions.' };
    if (active && selected && active !== selected) return { result, reason: 'SillyTavern is changing the active preset.' };
    const live = cc;
    if (!Array.isArray(live?.prompts)) return { result, reason: 'The active preset is still loading.' };
    return { ctx, result, manager, preset, live };
}

function matches(prompts, id) {
    return (prompts || []).filter(row => row?.identifier === id);
}

function draftReason(id, liveText) {
    const popup = document.getElementById('completion_prompt_manager_popup');
    const save = document.getElementById('completion_prompt_manager_popup_entry_form_save');
    if (popup?.classList.contains('openDrawer') && save?.dataset.pmPrompt === id) return 'Finish editing this prompt in SillyTavern before changing it here.';
    const quick = document.getElementById(id + '_prompt_quick_edit_textarea');
    if (quick && quick.value !== liveText) return 'Finish the pending Quick Edit in SillyTavern first.';
    return '';
}

function describe(state) {
    const { result, preset, manager, live } = state;
    if (state.reason) return { ...result, reason: state.reason };
    const source = live || preset;
    const lists = (Array.isArray(source.prompt_order) ? source.prompt_order : []).filter(group => String(group?.character_id) === orderId);
    const order = lists.length === 1 && Array.isArray(lists[0].order) ? lists[0].order : [];
    const definitions = source.prompts.filter(p => typeof p?.identifier === 'string' && p.identifier);
    const ids = new Set([...order.map(p => p?.identifier), ...definitions.map(p => p.identifier)]);
    for (const id of ids) {
        const localRows = matches(definitions, id);
        if (!localRows.length) continue;
        if (isHiddenCopilotPrompt(localRows[0])) continue;
        const prompt = localRows[0], stored = matches(preset.prompts, id), placement = matches(order, id);
        const marker = prompt.marker === true;
        let reason = '';
        if (localRows.length !== 1 || stored.length !== 1 || placement.length > 1 || lists.length > 1) reason = 'This prompt does not have a unique saved target.';
        else if (marker || stored[0].marker) reason = 'SillyTavern fills this marker during generation.';
        else if (typeof prompt.content !== 'string' || typeof stored[0].content !== 'string') reason = 'This prompt has no editable text.';
        else if (live && prompt.content !== stored[0].content) reason = 'Save or discard this prompt’s unsaved SillyTavern changes first.';
        else if (live) reason = draftReason(id, prompt.content);
        if (!reason && typeof manager.savePreset !== 'function') reason = 'This host cannot save a native preset.';
        result.rows.push({ id, name: prompt.name || id, role: prompt.role || 'system', content: marker ? '' : prompt.content || '',
            enabled: placement[0]?.enabled === true, attached: placement.length > 0, marker, editable: !reason, reason,
            settings: nativePromptSettings(prompt, placement[0]?.enabled === true) });
    }
    return result;
}

export function readNativePromptProfile() {
    try { return describe(hostState()); }
    catch { return { profileId: '', profileName: '', presetName: '', rows: [], reason: 'SillyTavern could not read the selected preset.' }; }
}

export function activeEditablePromptNames(settings) {
    if (settings.includeSystemPrompt === false || settings.nativePromptProposals === false) return '';
    const profile = readNativePromptProfile(), controls = settings.stPromptControls || {};
    return profile.rows.filter(row => {
        const included = controls[JSON.stringify(['openai', profile.presetName, row.id])]?.included;
        return row.editable && !row.marker && (typeof included === 'boolean' ? included : row.enabled);
    }).map(row => row.name || row.id).join('\n');
}

export function nativePromptSettings(prompt, enabled) {
    return { name: prompt.name || prompt.identifier, role: prompt.role || 'system', content: prompt.content || '',
        injection_position: prompt.injection_position ?? 0, injection_depth: prompt.injection_depth ?? 4,
        injection_order: prompt.injection_order ?? 100, injection_trigger: prompt.injection_trigger || [],
        forbid_overrides: !!prompt.forbid_overrides, enabled };
}

export function readNativePromptOrder() {
    const state=hostState();if(state.reason)return null;
    const group=state.live.prompt_order?.find(g=>String(g.character_id)===orderId);
    return group?.order?.map(item=>item.identifier)||[];
}

export async function refreshNativePromptManager(loadHostModule = () => {
    const path = '/scripts/openai.js';
    return import(path);
}) {
    const manager = globalThis.SillyTavern?.getContext?.()?.promptManager || (await loadHostModule())?.promptManager;
    if (typeof manager?.render !== 'function') return false;
    manager.render(false);
    return true;
}

export async function writeNativePromptOrder(profile, identifiers, isCurrent = () => true, refresh = refreshNativePromptManager) {
    const state=hostState(),view=describe(state);
    if(state.reason||!isCurrent()||view.profileId!==profile.profileId||view.presetName!==profile.presetName)throw new Error('The active preset changed. Reopen Prompt Manager.');
    if(busyPresets.has(view.presetName))throw new Error('Another preset change is being saved.');
    const group=state.live.prompt_order?.find(g=>String(g.character_id)===orderId);
    const storedGroup=state.preset.prompt_order?.find(g=>String(g.character_id)===orderId);
    if(!group||!storedGroup||JSON.stringify(group.order)!==JSON.stringify(storedGroup.order))throw new Error('Save the pending SillyTavern prompt order first.');
    if(identifiers.length!==group.order.length||new Set(identifiers).size!==identifiers.length||identifiers.some(id=>!group.order.some(item=>item.identifier===id)))throw new Error('Only attached prompts can be reordered. Clear search and filters first.');
    const before=JSON.stringify(group.order),snapshot=JSON.stringify(state.preset),outgoing=structuredClone(state.preset);
    const reorder=order=>identifiers.map(id=>order.find(item=>item.identifier===id));
    outgoing.prompt_order.find(g=>String(g.character_id)===orderId).order=reorder(outgoing.prompt_order.find(g=>String(g.character_id)===orderId).order);
    busyPresets.add(view.presetName);
    try{
        await state.manager.savePreset(view.presetName,outgoing,{skipUpdate:true});
        if(JSON.stringify(state.manager.getCompletionPresetByName(view.presetName))!==snapshot||JSON.stringify(group.order)!==before)throw new Error('The preset changed during saving. Reopen it to verify the order.');
        storedGroup.order=structuredClone(outgoing.prompt_order.find(g=>String(g.character_id)===orderId).order);
        group.order=reorder(group.order);state.ctx.saveSettingsDebounced?.();
        await refresh();
    }finally{busyPresets.delete(view.presetName);}
}

export async function writeNativePromptSettings(target, expected, next, isCurrent = () => true) {
    if (!next || Object.keys(next).some(key => !['name','role','content','enabled','injection_position','injection_depth','injection_order','injection_trigger','forbid_overrides'].includes(key)) || typeof next.enabled !== 'boolean' || typeof next.forbid_overrides !== 'boolean' || typeof next.name !== 'string' || !['system','user','assistant'].includes(next.role) ||
        typeof next.content !== 'string' || ![0,1].includes(next.injection_position) ||
        !Number.isInteger(next.injection_depth) || next.injection_depth < 0 || next.injection_depth > 10000 ||
        !Number.isInteger(next.injection_order) || Math.abs(next.injection_order) > 100000 ||
        !Array.isArray(next.injection_trigger) || next.injection_trigger.some(v => !['normal','continue','impersonate','swipe','regenerate','quiet'].includes(v))) throw new Error('Invalid prompt settings.');
    return writeNativePromptText(target, expected.content, next.content, isCurrent, { expected, next });
}

export async function writeNativePromptText(target, expectedText, nextText, isCurrent = () => true, config = null) {
    if (typeof expectedText !== 'string' || typeof nextText !== 'string' || !target?.id || !target.presetName) throw new Error('Invalid native prompt target or text.');
    if (busyPresets.has(target.presetName)) throw new Error('Another change to this preset is being saved.');
    const state = hostState(), view = describe(state);
    const row = view.rows.find(item => item.id === target.id);
    if (!isCurrent() || view.profileId !== target.profileId || view.presetName !== target.presetName) throw new Error('The selected profile or preset has changed.');
    const markerToggle = row?.marker && row.reason === 'SillyTavern fills this marker during generation.' && config && Object.keys(config.expected).every(key => key === 'enabled' || sameCanonicalJson(config.expected[key], config.next[key]));
    if (!row?.editable && !markerToggle) throw new Error(row?.reason || view.reason || 'The native prompt is unavailable.');
    if (row.content !== expectedText) throw new Error('The native prompt has changed. Review its current text before saving.');
    if (config && !sameCanonicalJson(row.settings, config.expected)) throw new Error('The prompt settings changed. Reopen the editor.');
    if (!config && expectedText === nextText) return;
    const snapshot = JSON.stringify(state.preset);
    const outgoing = structuredClone(state.preset);
    const apply = (preset, next) => {
        const prompt = matches(preset.prompts, target.id)[0];
        if (config) {
            const { enabled, ...fields } = next;
            Object.assign(prompt, structuredClone(fields));
            let group = preset.prompt_order?.find(g => String(g.character_id) === orderId);
            if (!group) { preset.prompt_order ||= []; preset.prompt_order.push(group = { character_id: Number(orderId), order: [] }); }
            let placement = matches(group.order, target.id)[0];
            if (!placement) group.order.push(placement = { identifier: target.id });
            placement.enabled = !!enabled;
        } else prompt.content = nextText;
    };
    apply(outgoing, config?.next);
    busyPresets.add(target.presetName);
    try {
        // skipUpdate prevents the host from selecting this preset and reapplying unrelated settings.
        await state.manager.savePreset(target.presetName, outgoing, { skipUpdate: true });
        const stored = state.manager.getCompletionPresetByName(target.presetName);
        if (!stored || JSON.stringify(stored) !== snapshot) throw new Error('SillyTavern acknowledged the write, but the preset also changed while saving. Reopen the preset to verify it.');
        const ctx = globalThis.SillyTavern.getContext();
        const live = ctx.chatCompletionSettings;
        const activeName = live?.preset_settings_openai || state.manager.getSelectedPresetName?.();
        const active = activeName === target.presetName;
        const liveRows = active ? matches(live?.prompts, target.id) : [];
        const conflicted = active && (liveRows.length !== 1 || (!markerToggle && liveRows[0].marker) || (markerToggle ? liveRows[0].content || '' : liveRows[0].content) !== expectedText || (config && !sameCanonicalJson(nativePromptSettings(liveRows[0], matches(live.prompt_order?.find(g => String(g.character_id) === orderId)?.order, target.id)[0]?.enabled === true), config.expected)) || draftReason(target.id, expectedText));
        // In case host settings alias this cached object, do not erase a newly edited value.
        apply(stored, config?.next);
        if (conflicted) throw new Error('The preset was saved, but the active editor changed during the write. Its draft was preserved.');
        if (active) {
            apply(live, config?.next);
            const quick = document.getElementById(target.id + '_prompt_quick_edit_textarea');
            if (quick) quick.value = nextText;
            ctx.saveSettingsDebounced?.();
        }
        const current = hostState();
        if (!isCurrent() || current.reason || current.result.profileId !== target.profileId || current.result.presetName !== target.presetName) throw new Error('The original preset was saved. The selected profile or session changed during the write.');
    } finally {
        busyPresets.delete(target.presetName);
    }
}
