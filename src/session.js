import { snapshotPlan, compactSnapshots } from './features/feature-journal-policy.js';
import {
    createLocalJournalStore,
    createIndexedDbJournalStore,
    isIndexedDbJournalAvailable,
    deleteLocalJournalKey,
    migrateLocalStorageJournalsToIdb,
    JOURNAL_KEY_PREFIX,
} from './features/feature-local-journal.js';
import { activeEditablePromptNames } from './features/feature-native-prompts.js';
import { DEFAULT_PROMPT_EDITING_INSTRUCTIONS, migratePromptEditingInstructions } from './features/feature-prompt-defaults.js';
import {
    EXT_NAME,
    EXT_DISPLAY,
    KNOWN_DEFAULT_PROMPT_HASHES,
    THEME_PRESETS,
    getQPIconId,
} from './constants.js';
import { _dbgAdd, _dbgDiffSettings } from './utils/util-debug.js';
import { _repairJSON, promptHash } from './utils/util-text.js';

const restoredUiSettings = new WeakSet();
const uiPreferencesKey = EXT_NAME + ':graph-inspector-preferences';
function restoreUiPreferences(settings) {
    if (restoredUiSettings.has(settings)) return;
    restoredUiSettings.add(settings);
    try {
        const saved = JSON.parse(globalThis.localStorage?.getItem(uiPreferencesKey) || 'null');
        if (!saved || !Number.isFinite(saved.savedAt) || saved.savedAt <= (settings.graphUiSavedAt || 0)) return;
        if (saved.options && typeof saved.options === 'object' && !Array.isArray(saved.options)) (settings.lorebookGraph ||= {}).options = saved.options;
        if (saved.analysis && typeof saved.analysis === 'object' && !Array.isArray(saved.analysis)) settings.graphAnalysis = saved.analysis;
        if (Number.isInteger(saved.pathLimit) && saved.pathLimit > 0) settings.activationPathLimit = saved.pathLimit;
        settings.graphUiSavedAt = saved.savedAt;
    } catch {   }
}

export const DEFAULT_CONTEXT_ACKNOWLEDGEMENT = 'Understood. I have reviewed the current roleplay context. How can I help?';

// ─── Settings ───────────────────────────────────────────────────────────────
const DEFAULT_SETTINGS_SCALARS = Object.freeze({
    enabled: true,
    performanceMode: false,
    windowVisible: false,
    minimized: false,
    windowX: null, windowY: null,
    iconX: null, iconY: null,
    windowW: 440, windowH: 600,
    opacity: 95,
    hotkey: 'Alt+Shift+C',
    hotkeyEnabled: true,
    searchHotkey: 'Ctrl+F',
    searchHotkeyEnabled: true,
    commandPaletteHotkey: 'Alt+Shift+P',
    commandPaletteHotkeyEnabled: true,
    requireMemoryApproval: false,
    contextDepth: 15,
    contextAcknowledgementEnabled: true,
    contextAcknowledgementText: DEFAULT_CONTEXT_ACKNOWLEDGEMENT,
    localHistoryLimit: 50,
    connectionSource: 'default',
    connectionProfileId: '',
    customUrl: 'http://localhost:5000/v1',
    customKey: '',
    customModel: '',
    maxTokens: 8048,
    includeSystemPrompt: false,
    nativePromptProposals: true,
    promptProposalGuidance: '',
    includeAuthorsNote: true,
    includeCharacterCard: true,
    includeUserPersonality: true,
    includeAlternateSwipes: false,
    systemPrompt: '',
    memoryManagePrompt: '',
    activeProfile: '',
    activeThemeProfile: '',
    lorebookEnabled: true,
    lorebookAutoKeyword: true,
    lorebookAIManageEnabled: true,
    lorebookManagePrompt: '',
    lorebookSTScanDepth: 5,
    lorebookCopilotScanDepth: 6,
    floatingIconPersistent: false,
    reasoningTrimStrings: '',
    ghostModeOpacity: 15,
    ghostModeHotkey: 'Alt+Shift+G',
    ghostModeHotkeyEnabled: true,
    quickPromptsVisible: false,
    activeQuickPromptSet: '',
    changelogAutoShow: true,
    lastSeenVersion: '',
    forceStreaming: 'auto',
    thinkingEffort: 'inherit',
    applyRegexToContext: true,
    charEditAIEnabled: true,
    charEditPrompt: '',
    completionSound: 'none',
    completionSoundVolume: 80,
    completionSoundOnlyWhenUnfocused: false,
    wobbleWindow: false,
    chatEditAIEnabled: true,
    chatEditPrompt: '',
    windowBgUrl: '',
    windowBgDim: 50,
    windowBgType: 'none',
    pickerPreviewLines: 1,
    pickerPreviewLastLines: 0,
    imageAnalysisMode: 'direct',
    memoryEnabled: true,
    memoryInject: true,
    memoryScope: 'global',
    memoryTag: 'memory-update',
    memoryNotify: true,
    toolsEnabled: true,
    toolsThinking: false,
    toolsMaxRounds: 5,
    toolsEnabled_search_chat: true,
    toolsEnabled_get_chat_messages: true,
    toolsEnabled_search_lorebook: true,
    toolsEnabled_get_lorebook_entry: true,
    toolsEnabled_get_lorebooks: true,
    toolsEnabled_ask_user: true,
    toolsEnabled_get_char_info: true,
    toolsEnabled_get_chat_stats: true,
    toolsEnabled_get_recent_messages: true,
    includeSummaryception: true,
    useAspectEvolutia: true,
    autoExpandMacros: false,
    includeHiddenMessages: false,
    stripCreatorNotesHtml: true,
    hideRoleplayMessagePins: false,
});

const DEFAULT_SETTINGS_SCALAR_ENTRIES = Object.entries(DEFAULT_SETTINGS_SCALARS);
const DEFAULT_SETTINGS_FACTORIES = [
    ['contextPins', () => []],
    ['sessionTags', () => ({})],
    ['stPromptControls', () => ({})],
    ['profiles', () => ({})],
    ['profileBindings', () => ({})],
    ['customTheme', () => ({ ...THEME_PRESETS.default })],
    ['savedThemes', () => ({})],
    ['sessions', () => ({})],
    ['lorebookSelectedBooks', () => []],
    ['lorebookEntryOverrides', () => ({})],
    ['quickPrompts', () => [
        { id: 'qp_d1', label: 'Analyze', icon: 'search', text: 'Analyze the current scene and character motivations in detail.' },
        { id: 'qp_d2', label: 'Ideas', icon: 'idea', text: 'Give me 3 creative plot twist ideas for the current scene.' },
        { id: 'qp_d3', label: 'Summary', icon: 'list', text: 'Summarize everything that has happened in the roleplay so far.' },
        { id: 'qp_d4', label: 'Feelings', icon: 'thought', text: 'What is {{char}} likely feeling right now and why?' },
        { id: 'qp_d5', label: 'Next?', icon: 'target', text: 'What are the most interesting directions the story could go next?' },
    ]],
    ['quickPromptSets', () => ({})],
    ['promptPresets', () => ({})],
    ['stats', () => ({ g: {}, c: {}, ch: {} })],
    ['starredMessages', () => ({})],
    ['charEditFields', () => ({
        tags: true, description: true, personality: true,
        scenario: true, first_mes: true, mes_example: true,
        alternate_greetings: false, authors_note: true, creator_notes: false,
        system_prompt: true, post_history_instructions: true, name: false,
    })],
    ['altGreetingIndices', () => []],
    ['lorebookExcludedBooks', () => []],
    ['attachedFiles', () => []],
    ['memories', () => ({})],
];
const _qpIconsMigrated = new WeakSet();

export function getSettings() {
    const ctx = SillyTavern.getContext();
    const { extensionSettings } = ctx;
    if (!extensionSettings[EXT_NAME]) extensionSettings[EXT_NAME] = {};
    const s = extensionSettings[EXT_NAME];
    restoreUiPreferences(s);
    if (s.charEditFields && s.charEditFields.creator_notes === undefined) s.charEditFields.creator_notes = false;
    for (let i = 0; i < DEFAULT_SETTINGS_SCALAR_ENTRIES.length; i++) {
        const [k, v] = DEFAULT_SETTINGS_SCALAR_ENTRIES[i];
        if (s[k] === undefined) s[k] = v;
    }
    for (let i = 0; i < DEFAULT_SETTINGS_FACTORIES.length; i++) {
        const [k, factory] = DEFAULT_SETTINGS_FACTORIES[i];
        if (s[k] === undefined) s[k] = factory();
    }
    let promptGuidanceChanged = false;
    if (!s.promptEditingInstructionsV3) {
        const migrate = owner => {
            if (typeof owner?.promptProposalGuidance === 'string' && owner.promptProposalGuidance.trim()) {
                owner.promptProposalGuidance = DEFAULT_PROMPT_EDITING_INSTRUCTIONS + '\n<owner_preferences>\n' + owner.promptProposalGuidance + '\n</owner_preferences>';
                promptGuidanceChanged = true;
            }
        };
        migrate(s);
        for (const profile of Object.values(s.profiles || {})) migrate(profile);
        for (const bucket of Object.values(s.sessions || {})) for (const session of bucket.sessions || []) migrate(session.overrides);
        s.promptEditingInstructionsV3 = true;
    }
    if (!s.promptEditingXmlV3) {
        const migrate = owner => {
            if (!owner) return;
            const next = migratePromptEditingInstructions(owner.promptProposalGuidance);
            if (next !== owner.promptProposalGuidance) { owner.promptProposalGuidance = next; promptGuidanceChanged = true; }
        };
        migrate(s);
        for (const profile of Object.values(s.profiles || {})) migrate(profile);
        for (const bucket of Object.values(s.sessions || {})) for (const session of bucket.sessions || []) migrate(session.overrides);
        s.promptEditingXmlV3 = true;
    }
    if (!_promptMigrationDone) { _promptMigrationDone = true; _migrateDefaultPrompts(s); }
    let iconsChanged = false;
    if (!_qpIconsMigrated.has(s)) {
        _qpIconsMigrated.add(s);
        iconsChanged = migrateQuickPromptIcons(s);
    }
    if (iconsChanged || promptGuidanceChanged) {
        try { ctx.saveSettingsDebounced?.(); } catch (_) {}
    }
    return s;
}

function migrateQuickPromptIcons(settings) {
    let changed = false;
    const update = prompts => {
        if (!Array.isArray(prompts)) return;
        for (const prompt of prompts) {
            if (!prompt || typeof prompt !== 'object') continue;
            const icon = getQPIconId(prompt.icon);
            if (icon === prompt.icon) continue;
            prompt.icon = icon;
            changed = true;
        }
    };
    update(settings.quickPrompts);
    for (const prompts of Object.values(settings.quickPromptSets || {})) update(prompts);
    return changed;
}

// An empty string means "use the built-in default". Older versions stored a full copy of the
// default text, which froze users on outdated defaults. Known default texts are reset to ''.
// Customised prompts are never touched.
let _promptMigrationDone = false;
const _PROMPT_KEYS = ['systemPrompt', 'lorebookManagePrompt', 'memoryManagePrompt', 'toolsSystemPrompt', 'charEditPrompt', 'chatEditPrompt'];

export function _migrateDefaultPrompts(settings) {
    const known = new Set(KNOWN_DEFAULT_PROMPT_HASHES);
    let changed = false;
    const fix = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        for (const k of _PROMPT_KEYS) {
            const v = obj[k];
            if (typeof v === 'string' && v.trim() && known.has(promptHash(v))) { obj[k] = ''; changed = true; }
        }
    };
    fix(settings);
    for (const p of Object.values(settings.profiles || {})) fix(p);
    if (changed) {
        _dbgAdd('PROMPT_DEFAULTS_MIGRATED', {});
        try { SillyTavern.getContext().saveSettingsDebounced?.(); } catch (_) {}
    }
    return changed;
}

export function saveSettings({ quiet = false } = {}) {
    const settings = getSettings();
    try {
        settings.graphUiSavedAt = Math.max(Date.now(), (settings.graphUiSavedAt || 0) + 1);
        globalThis.localStorage?.setItem(uiPreferencesKey, JSON.stringify({ savedAt: settings.graphUiSavedAt,
            options: settings.lorebookGraph?.options, analysis: settings.graphAnalysis, pathLimit: settings.activationPathLimit }));
    } catch {   }
    SillyTavern.getContext().saveSettingsDebounced();
    if (!quiet) {
        _dbgDiffSettings();
        document.dispatchEvent?.(new Event('scp-settings-updated'));
    }
}

// ─── ST Context Helpers ─────────────────────────────────────────────────────
export function getBindingKey() {
    const ctx = SillyTavern.getContext();
    let charId = 'global';
    if (ctx.characterId !== undefined && ctx.characterId !== null) {
        charId = String(ctx.characterId);
    } else if (typeof window.this_chid !== 'undefined' && window.this_chid !== null) {
        charId = String(window.this_chid);
    }

    let chatId = 'default';
    try {
        if (typeof window.chat_file_name === 'string' && window.chat_file_name) {
            chatId = String(window.chat_file_name);
        } else if (typeof ctx.getCurrentChatId === 'function') {
            const r = ctx.getCurrentChatId(); if (r) chatId = String(r);
        }

        if (chatId === 'default' || !chatId) {
            if (ctx.chatId) chatId = String(ctx.chatId);
            else if (typeof window.chat_id !== 'undefined' && window.chat_id !== null) chatId = String(window.chat_id);
        }
    } catch (_) {}

    return { charId, chatId };
}

// ─── Session Override System ─────────────────────────────────────────────────
export function getSessionOverrides() {
    try { return getActiveSession(false)?.overrides || {}; } catch(_) { return {}; }
}

export function getEffectiveSettings(session) {
    const global = getSettings();
    const overrides = session ? session.overrides || {} : getSessionOverrides();
    const effective = { ...global, ...overrides };
    effective.promptProposalGuidance = migratePromptEditingInstructions(effective.promptProposalGuidance);
    const globalControls = global.stPromptControls || {};
    const sessionControls = overrides.stPromptControls || {};

    // A legacy session toggle continues to control inclusion until that session selects
    // individual prompts. Text overrides may still inherit from the configuration.
    effective.stPromptControls = Object.fromEntries(
        [...new Set([...Object.keys(globalControls), ...Object.keys(sessionControls)])].map(id => {
            const inherited = { ...globalControls[id] };
            if (Object.hasOwn(overrides, 'includeSystemPrompt')) delete inherited.included;
            return [id, { ...inherited, ...sessionControls[id] }];
        }),
    );
    return effective;
}

export function updateStPromptControl(id, patch, scope = 'global') {
    const store = scope === 'session' ? getSessionOverrides() : getSettings();
    const controls = { ...store.stPromptControls };
    const entry = { ...controls[id] };
    for (const key of ['included', 'override']) {
        if (!Object.hasOwn(patch, key)) continue;
        if (patch[key] === undefined) delete entry[key];
        else entry[key] = patch[key];
    }
    if (Object.keys(entry).length) controls[id] = entry;
    else delete controls[id];
    if (scope === 'session') {
        setSessionOverride('stPromptControls', Object.keys(controls).length ? controls : undefined);
    } else {
        store.stPromptControls = controls;
        saveSettings();
    }
}

export function setSessionOverride(key, value) {
    try {
        const sess = getCurrentSession();
        if (!sess) return;
        if (!sess.overrides) sess.overrides = {};
        if (value === undefined || value === null) delete sess.overrides[key];
        else sess.overrides[key] = value;
        saveSessionsToMetadata();
        import('./ui/ui-settings.js').then(m => m.updateSessionOverrideIndicator());
    } catch(_) {}
}

export function clearAllSessionOverrides() {
    try {
        const sess = getCurrentSession();
        if (!sess) return;
        sess.overrides = {};
        saveSessionsToMetadata();
        import('./ui/ui-settings.js').then(m => m.updateSessionOverrideIndicator());
    } catch(_) {}
}

export function hasSessionOverrides() {
    try { const o = getActiveSession(false)?.overrides; return !!(o && Object.keys(o).length > 0); }
    catch(_) { return false; }
}

// ─── Storage Subsystem ─────────────────────────────

export const SESSION_FILE_RE = /^copilot_sess_.+\.json$/;
const _sessionFileUrl = fileId => `/user/files/${encodeURIComponent(fileId)}`;

let _inMemoryBucket = { activeSessionId: null, sessions: [] };
const _knownSessions = new WeakSet();
let _currentSessionFileId = null;   // null while no chat is open (sessions live in memory only)
let _bucketChatId = null;           // chat the in-memory bucket belongs to
let _loadedChatIdentity = null;
let _fileOnDisk = false;            // true once the current session file has been written / loaded
let _activationGeneration = 0;
let _activationKey = null;
let _initGeneration = 0;            // guards against overlapping (re-entrant) initChatBucket calls
const _saveQueue = new Map();
const _fileWrites = new Map();
const _proposalWrites = new Set();
const _activePromptProposalWrites = new Map();
const _promptProposalWriteKey = (fileName, proposalId) => `${fileName}\u0000${proposalId}`;
export function isPromptProposalWriteInProgress(session, proposalId) {
    const fileName = session === getActiveSession(false) ? _currentSessionFileId : null;
    return !!fileName && _activePromptProposalWrites.has(_promptProposalWriteKey(fileName, proposalId));
}
export function getPromptProposalDecisionBlockReason(session, proposalId) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return 'The active session is unavailable.';
    const fileName = _currentSessionFileId;
    if (_uncertainWrites.has(fileName) || _hasAmbiguousWrite(fileName)) return 'The session file has an uncertain save. Resolve its recovery state before applying this proposal.';
    const latest = session.promptProposalEvents?.filter(event => event?.id === proposalId).at(-1);
    if (!latest || latest.status !== 'pending') return 'This proposal already has a recorded decision.';
    if (latest.readOnly) return latest.reason || 'This proposal is read-only.';
    if (_proposalWrites.has(fileName) || _activePromptProposalWrites.has(_promptProposalWriteKey(fileName, proposalId))) return 'Another session decision is being saved. Wait for it to finish.';
    return null;
}
export function beginPromptProposalDecision(session, proposalId, decision) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId || !['applied', 'rejected'].includes(decision)) return null;
    const fileName = _currentSessionFileId;
    const writeKey = _promptProposalWriteKey(fileName, proposalId);
    const latest = session.promptProposalEvents?.filter(event => event?.id === proposalId).at(-1);
    if (!latest || latest.status !== 'pending' || latest.readOnly || _proposalWrites.has(fileName) || _activePromptProposalWrites.has(writeKey) ||
        _uncertainWrites.has(fileName) || _hasAmbiguousWrite(fileName)) return null;
    const token = {};
    _proposalWrites.add(fileName);
    _activePromptProposalWrites.set(writeKey, token);
    return { session, proposalId, decision, fileName, writeKey, token, proposal: latest };
}
export function finishPromptProposalDecision(lease) {
    if (!lease || _activePromptProposalWrites.get(lease.writeKey) !== lease.token) return false;
    _activePromptProposalWrites.delete(lease.writeKey);
    _proposalWrites.delete(lease.fileName);
    const waiting = _saveQueue.get(lease.fileName);
    if (waiting?.waiting && !_closedFiles.has(lease.fileName) && !_uncertainWrites.has(lease.fileName)) {
        clearTimeout(waiting.timer);
        _saveQueue.delete(lease.fileName);
        _queueFileWrite(lease.fileName, waiting.payload, undefined, undefined, undefined, waiting.bucketRef || waiting.payload.bucket);
    }
    return true;
}
const _uncertainWrites = new Map();
const _journalRejectWrites = new Set();
const _trustedBases = new Map();
const _recoveryRuns = new Map();
const _openServerReads = new Set();
const _pendingLinkRetries = new Map();
const _closedFiles = new Set();
const _closedDrafts = new Map();
const _ambiguousWrites = new Map();
// fetch rejection gives no response, so Retry may replay only after proving
// the server still has the exact trusted base for this file.
const _preResponseFailures = new Map();
const _loadFailures = new Map();
const _failureKey = (fileId, identity = getChatStorageIdentity()) => JSON.stringify([fileId, identity]);
const _isUnresolvedServerConflict = failure => !!failure &&
    (failure.newerServerRevision === true || failure.preserveServer === true ||
        (failure.kind === 'conflict' && failure.pendingLinkAck === true)) &&
    failure.serverConflictResolved !== true && failure.freshStarted !== true;
function _findServerConflict(fileId, owner, chatId) {
    for (const [key, failure] of _loadFailures) {
        if (JSON.parse(key)[0] === fileId && failure.chatId === chatId && _sameOwner(failure.owner, owner) && _isUnresolvedServerConflict(failure))
            return failure;
    }
    return null;
}
const _copyDestinationNeeded = id => [..._loadFailures.values()].some(failure => failure.destination === id &&
    (failure.bucket || failure.draft || failure.candidate));
const _reservations = new Map();
const _fileOwners = new Map();
const MAX_PENDING_LINK_HINTS = 64;
const MAX_RECOVERY_SLOTS = 64;
const _pendingLinks = new Map();
// Retain one same-tab reference until an exact server readback covers the ACK.
const _pendingLinkHolds = new Map();
const _recoveryArchives = new Map();
const _freshDecisions = new Map();
let _archiveRevision = 0;
const _archiveKey = (owner, chatId, fileId) => JSON.stringify([owner?.type, owner?.id, chatId, fileId]);
function _retainedRecoverySlots() {
    const slots = new Set();
    const currentContext = SillyTavern.getContext(), currentChat = _currentChatId(currentContext), currentOwner = JSON.stringify(_owner(currentContext));
    for (const item of _recoveryArchives.values()) slots.add(_archiveKey(item.owner, item.chatId, item.fileId));
    for (const item of _pendingLinkHolds.values()) slots.add(_archiveKey(item.owner, item.chatId, item.fileId));
    for (const [fileId, item] of _closedDrafts) slots.add(_archiveKey(item.owner, item.chatId, fileId));
    for (const [fileId, item] of _reservations) {
        // A healthy, confirmed reservation is only a compact link to an exact
        // on-disk file. Charge a full recovery slot while it is active, still
        // awaiting its first ACK, or has dirty/ambiguous work that can strand
        // its RAM bucket. Readback and queue checks keep newer writes charged.
        const capacityBlocked = _blockedLoad?.fileId === fileId && _blockedLoad.identity === item.identity &&
            _loadFailures.get(_failureKey(fileId, item.identity))?.kind === 'capacity';
        const activeBinding = !capacityBlocked && fileId === _currentSessionFileId && item.chatId === currentChat &&
            JSON.stringify(_fileOwners.get(fileId)) === currentOwner;
        const unresolvedBody = item.bucket && _bucketHasContent(item.bucket) && !item.onDisk;
        if (item.pendingActivation || activeBinding || unresolvedBody ||
            _saveQueue.has(fileId) || _fileWrites.has(fileId) || _uncertainWrites.has(fileId) || _hasAmbiguousWrite(fileId))
            slots.add(_archiveKey(_fileOwners.get(fileId), item.chatId, item.copyDestination && item.sourceId ? item.sourceId : fileId));
    }
    for (const [failureKey, failure] of _loadFailures) {
        const bucket = failure.draft?.bucket || failure.bucket || failure.candidate?.bucket;
        const fileId = JSON.parse(failureKey)[0];
        // Every retained full failure draft consumes a slot. Reservation,
        // pending hold and archive aliases deduplicate by exact owner/chat/file.
        if (bucket && failure.owner && failure.chatId)
            slots.add(_archiveKey(failure.owner, failure.chatId, fileId));
    }
    for (const [fileId, record] of _uncertainWrites) {
        if (record.bucket && record.owner && record.chatId)
            slots.add(_archiveKey(record.owner, record.chatId, fileId));
    }
    for (const [fileId, queued] of _saveQueue) {
        const reservation = _reservations.get(fileId), owner = _fileOwners.get(fileId);
        if (queued.bucketRef && owner && reservation?.chatId)
            slots.add(_archiveKey(owner, reservation.chatId, fileId));
    }
    return slots;
}
function _hasRecoveryCapacity(owner, chatId, fileId) {
    const key = _archiveKey(owner, chatId, fileId), slots = _retainedRecoverySlots();
    return slots.has(key) || slots.size < MAX_RECOVERY_SLOTS;
}
function _hasAttachCapacity(owner, chatId, fileId, previous, bucket) {
    const slots = _retainedRecoverySlots(), previousKey = _archiveKey(owner, chatId, previous);
    const previousReservation = _reservations.get(previous);
    if (!_bucketHasContent(bucket) && previousReservation && !_saveQueue.has(previous) && !_fileWrites.has(previous) &&
        !_uncertainWrites.has(previous) && !_hasAmbiguousWrite(previous) && !_closedFiles.has(previous)) slots.delete(previousKey);
    const key = _archiveKey(owner, chatId, fileId);
    return slots.has(key) || slots.size < MAX_RECOVERY_SLOTS;
}
function _canAdmitWrite(owner, chatId, fileId) {
    const key = _archiveKey(owner, chatId, fileId), slots = _retainedRecoverySlots();
    slots.delete(key);
    return slots.size < MAX_RECOVERY_SLOTS;
}
function _archiveRecoveryDraft(owner, chatId, fileId, bucket, identity = getChatStorageIdentity()) {
    if (!owner || !chatId || !fileId || !bucket || !_bucketHasContent(bucket)) return null;
    const key = _archiveKey(owner, chatId, fileId), old = _recoveryArchives.get(key);
    if (!old && !_hasRecoveryCapacity(owner, chatId, fileId)) return null;
    const archive = { key, owner: { ...owner }, chatId, fileId, identity, revision: ++_archiveRevision, bucket };
    _recoveryArchives.set(key, archive);
    return archive;
}
export function getSessionRecoveryArchives() {
    const parts = JSON.parse(getChatStorageIdentity()).slice(0, 3);
    const items = [..._recoveryArchives.values()].filter(item => JSON.stringify([item.owner.type, item.owner.id, item.chatId]) === JSON.stringify(parts));
    const archived = new Set(items.map(item => item.key));
    for (const hold of _pendingLinkHolds.values()) {
        const key = _archiveKey(hold.owner, hold.chatId, hold.fileId);
        if (!archived.has(key) && JSON.stringify([hold.owner?.type, hold.owner?.id, hold.chatId]) === JSON.stringify(parts))
            items.push({ key, owner: hold.owner, chatId: hold.chatId, fileId: hold.fileId, revision: hold.revision, bucket: hold.bucket, held: true });
    }
    return items.map(({ key, owner, chatId, fileId, revision, held }) => ({ key, owner: { ...owner }, chatId, fileId, revision, held: !!held }));
}
export function getSessionRecoveryArchiveDraft(key, revision) {
    const archive = _recoveryArchives.get(key), parts = JSON.parse(getChatStorageIdentity()).slice(0, 3);
    if (archive && archive.revision === revision && JSON.stringify([archive.owner.type, archive.owner.id, archive.chatId]) === JSON.stringify(parts))
        return { _version: 4, chat_id_reference: archive.chatId, bucket: _copyPayload(archive.bucket) };
    const hold = [..._pendingLinkHolds.values()].find(item => _archiveKey(item.owner, item.chatId, item.fileId) === key && item.revision === revision &&
        JSON.stringify([item.owner?.type, item.owner?.id, item.chatId]) === JSON.stringify(parts));
    return hold?.bucket ? { _version: 4, chat_id_reference: hold.chatId, bucket: _copyPayload(hold.bucket) } : null;
}
export function abandonSessionRecoveryArchive(key, revision) {
    const archive = _recoveryArchives.get(key), parts = JSON.parse(getChatStorageIdentity()).slice(0, 3);
    if (archive && archive.revision === revision && JSON.stringify([archive.owner.type, archive.owner.id, archive.chatId]) === JSON.stringify(parts)) {
        const failureKey = _failureKey(archive.fileId, archive.identity), failure = _loadFailures.get(failureKey);
        if (_fileWrites.has(archive.fileId) || _saveQueue.has(archive.fileId)) return false;
        if (failure && _isUnresolvedServerConflict(failure) && JSON.stringify(failure.owner) === JSON.stringify(archive.owner) &&
            failure.chatId === archive.chatId && (failure.draft?.bucket || failure.bucket) &&
            JSON.stringify(_snapshotBucket(failure.draft?.bucket || failure.bucket)) === JSON.stringify(_snapshotBucket(archive.bucket))) {
            const queued = _saveQueue.get(archive.fileId); if (queued?.timer) clearTimeout(queued.timer);
            _saveQueue.delete(archive.fileId);
            _uncertainWrites.delete(archive.fileId);
            _ambiguousWrites.delete(archive.fileId);
            _preResponseFailures.delete(archive.fileId);
            const reservation = _reservations.get(archive.fileId);
            if (reservation && archive.fileId !== _currentSessionFileId) _reservations.delete(archive.fileId);
            _trustedBases.delete(archive.fileId); _fileOwners.delete(archive.fileId);
            _closedFiles.delete(archive.fileId); _closedDrafts.delete(archive.fileId);
            _loadFailures.delete(failureKey);
        }
        _recoveryArchives.delete(key);
        if (failure && JSON.stringify(failure.owner) === JSON.stringify(archive.owner) && failure.chatId === archive.chatId) {
            if (failure.draft?.bucket && JSON.stringify(_snapshotBucket(failure.draft.bucket)) === JSON.stringify(_snapshotBucket(archive.bucket))) failure.draft = null;
            if (failure.bucket && JSON.stringify(_snapshotBucket(failure.bucket)) === JSON.stringify(_snapshotBucket(archive.bucket))) failure.bucket = null;
            if (!failure.draft && !failure.bucket && !failure.candidate && !failure.destination && !failure.running) _loadFailures.delete(failureKey);
        }
        return true;
    }
    const hold = [..._pendingLinkHolds.entries()].find(([, item]) => _archiveKey(item.owner, item.chatId, item.fileId) === key &&
        item.revision === revision && JSON.stringify([item.owner?.type, item.owner?.id, item.chatId]) === JSON.stringify(parts));
    if (!hold) return false;
    const [linkKey, item] = hold;
    if (_fileWrites.has(item.fileId) || _saveQueue.has(item.fileId) || _uncertainWrites.has(item.fileId) || _hasAmbiguousWrite(item.fileId)) return false;
    _pendingLinkHolds.delete(linkKey);
    const failureKey = _failureKey(item.fileId, item.identity), failure = _loadFailures.get(failureKey);
    if (failure?.draft?.bucket) failure.draft = null;
    return true;
}
const _linkKey = ctx => JSON.stringify([_owner(ctx), _currentChatId(ctx)]);
const _pendingLinkBusy = record => {
    const fileId = record.fileId;
    return _fileWrites.has(fileId) || _saveQueue.has(fileId) || _uncertainWrites.has(fileId) ||
        _hasAmbiguousWrite(fileId) || (_reservations.has(fileId) && !_reservations.get(fileId).onDisk) || _closedFiles.has(fileId) || _copyDestinationNeeded(fileId) ||
        [..._pendingLinkHolds.values()].some(hold => hold.fileId === fileId);
};
function _rememberPendingLinkByKey(key, record, metadata = null) {
    const previous = _pendingLinks.get(key);
    if (previous && previous.fileId === record.fileId && previous.chatId === record.chatId &&
        JSON.stringify(previous.owner) === JSON.stringify(record.owner)) {
        // Keep the original identity token: a transient pointerless host
        // metadata object must not erase the only same-tab recovery route.
        if (metadata && typeof WeakRef === 'function') previous.metadataRef = new WeakRef(metadata);
        previous.fileAck ||= record.fileAck === true;
        previous.offChatAck ||= record.offChatAck === true;
        return;
    }
    if (previous?.sourceId && previous.sourceId !== record.sourceId) _retireCompactCopyHint(previous);
    _pendingLinks.delete(key);
    // WeakRef lets a later host metadata object prove that the pointer was seen again
    // without keeping old chat metadata (and its possible large values) alive.
    _pendingLinks.set(key, { ...record, metadataRef: metadata && typeof WeakRef === 'function' ? new WeakRef(metadata) : null });
    for (const [olderKey, older] of _pendingLinks) {
        if (_pendingLinks.size <= MAX_PENDING_LINK_HINTS) break;
        if (olderKey !== key && !_pendingLinkBusy(older)) {
            _pendingLinks.delete(olderKey);
            _retireCompactCopyHint(older);
            const reservation = _reservations.get(older.fileId);
            if (reservation?.onDisk && !reservation.bucket && older.fileId !== _currentSessionFileId) _reservations.delete(older.fileId);
        }
    }
}
function _rememberPendingLink(ctx, record) { _rememberPendingLinkByKey(_linkKey(ctx), record, ctx.chatMetadata); }
function _releaseCoveredPendingLinkHold(key, fileId, bucket) {
    const hold = _pendingLinkHolds.get(key);
    if (!hold || hold.fileId !== fileId || !bucket ||
        JSON.stringify(_snapshotBucket(bucket)) !== JSON.stringify(_snapshotBucket(hold.bucket))) return false;
    _pendingLinkHolds.delete(key);
    return true;
}
function _archivePendingLinkHold(key, reason = 'conflict') {
    const hold = _pendingLinkHolds.get(key);
    if (!hold?.bucket || !_bucketHasContent(hold.bucket)) return false;
    const archive = _archiveRecoveryDraft(hold.owner, hold.chatId, hold.fileId, hold.bucket, hold.identity);
    if (!archive) return false;
    const failureKey = _failureKey(hold.fileId, hold.identity);
    const old = _loadFailures.get(failureKey);
    _loadFailures.set(failureKey, { ...(old?.identity === hold.identity ? old : {}), kind: reason,
        identity: hold.identity, chatId: hold.chatId, owner: _copyPayload(hold.owner),
        draft: { _version: 4, chat_id_reference: hold.chatId, bucket: hold.bucket } });
    _pendingLinkHolds.delete(key);
    return true;
}
function _retireCompactCopyHint(record) {
    if (!record?.sourceId) return;
    const key = _failureKey(record.sourceId, record.expectedIdentity);
    const failure = _loadFailures.get(key);
    if (failure?.destination === record.fileId && !failure.bucket && !failure.draft && !failure.candidate) _loadFailures.delete(key);
}
async function _retireObservedPendingLink(ctx, fileId, extraValid = () => true) {
    const key = _linkKey(ctx), record = _pendingLinks.get(key);
    const owner = _owner(ctx), chatId = _currentChatId(ctx);
    const initialIdentity = getChatStorageIdentity(ctx), initGeneration = _initGeneration, activationGeneration = _activationGeneration;
    const valid = current => _pendingLinks.get(key) === record && record.fileId === fileId && record.chatId === chatId &&
        JSON.stringify(record.owner) === JSON.stringify(owner) && JSON.stringify(_owner(current)) === JSON.stringify(owner) &&
        _currentChatId(current) === chatId && _initGeneration === initGeneration && _activationGeneration === activationGeneration &&
        (getChatStorageIdentity(current) === initialIdentity || (() => {
            const pointer = current.chatMetadata?.st_copilot;
            return pointer?.format === 'v4' && pointer.file_id === fileId && pointer.chat_id === chatId;
        })());
    if (!record || record.fileId !== fileId || record.chatId !== chatId || JSON.stringify(record.owner) !== JSON.stringify(owner) ||
        !valid(ctx) || !extraValid()) return false;
    try {
        const response = await fetch('/api/chats/recent', { method: 'POST',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ metadata: true }), cache: 'no-store' });
        if (!response.ok || response.redirected) return false;
        const chats = await response.json();
        if (!Array.isArray(chats)) return false;
        const header = chats.find(chat => String(chat.file_name ?? '').replace(/\.jsonl$/i, '') === chatId &&
            (owner.type === 'group' ? String(chat.group ?? '') === owner.id : String(chat.avatar ?? '') === owner.id));
        const pointer = header?.chat_metadata?.st_copilot;
        const current = SillyTavern.getContext();
        if (!valid(current) || !extraValid() ||
            _pendingLinks.get(key) !== record || pointer?.format !== 'v4' || pointer.file_id !== fileId || pointer.chat_id !== chatId) return false;
        _pendingLinks.delete(key);
        _retireCompactCopyHint(record);
        return true;
    } catch (_) { return false; }
}
function _currentPendingLink(ctx = SillyTavern.getContext()) {
    const key = _linkKey(ctx), record = _pendingLinks.get(key);
    if (!record) return null;
    const meta = ctx.chatMetadata?.st_copilot;
    if (getChatStorageIdentity(ctx) === record.expectedIdentity || (meta?.format === 'v4' && meta.file_id === record.fileId && meta.chat_id === record.chatId)) return record;
    // Metadata can temporarily revert while the host switches/restores chats.
    // Retain same owner/chat/file ACKs until an exact persisted pointer is seen.
    if (record.chatId === _currentChatId(ctx) && JSON.stringify(record.owner) === JSON.stringify(_owner(ctx)) &&
        (!meta || meta.format !== 'v4' || meta.chat_id === record.chatId)) return record;
    _pendingLinks.delete(key); _retireCompactCopyHint(record); return null;
}
let _blockedLoad = null;

const _copyPayload = value => JSON.parse(JSON.stringify(value));
// All uploads, queued retries and proposal writes use the same persisted form.
function _snapshotBucket(bucket) {
    const snapshot = _copyPayload(bucket);
    for (const session of snapshot.sessions || []) {
        session.messages = (session.messages || []).filter(message => !message._streamPending);
    }
    return snapshot;
}
// An unavailable digest fails closed: it never makes an unknown server file trusted.
async function _payloadFingerprint(payload) {
    if (!globalThis.crypto?.subtle) return null;
    try {
        const bytes = new TextEncoder().encode(JSON.stringify(payload));
        const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch (_) { return null; }
}
async function _trustedFile(payload) { return { kind: 'file', fingerprint: await _payloadFingerprint(payload) }; }

export function getSessionRecoveryStatus(fileId = _currentSessionFileId) {
    const candidate = _uncertainWrites.get(fileId);
    const record = _recordMatches(candidate, fileId) ? candidate : null;
    const failure = _loadFailures.get(_failureKey(fileId));
    const pendingLink = _currentPendingLink();
    if (_closedFiles.has(fileId) && _recordMatches(_closedDrafts.get(fileId), fileId)) return { status: 'reset-unconfirmed', proposalId: record?.proposal?.id || null };
    if (record) return { status: record.status, proposalId: record.proposal?.id || null };
    const pointer = SillyTavern.getContext()?.chatMetadata?.st_copilot;
    if (failure?.kind === 'copy' && getChatStorageIdentity() === failure.identity && pendingLink?.sourceId &&
        pointer?.format === 'v4' && pointer.file_id === pendingLink.sourceId && pointer.chat_id !== pendingLink.chatId)
        return { status: 'load-copy', proposalId: null, knownCopy: true };
    if (pendingLink?.fileAck && !pendingLink.readbackFailed && pendingLink.fileId === fileId &&
        (!failure || failure.pendingLinkAck === true) && getChatStorageIdentity() === (failure?.identity || getChatStorageIdentity())) return { status: 'link-unconfirmed', proposalId: null };
    if (failure?.kind !== 'copy' && !(pendingLink && failure?.kind === 'ownerless') && failure &&
        getChatStorageIdentity() === failure.identity) return { status: 'load-' + failure.kind, proposalId: null, deletedConfirmed: !!failure.deletedConfirmed };
    if (pendingLink && (!failure || failure.kind === 'copy' || failure.kind === 'ownerless')) return { status: 'link-unconfirmed', proposalId: null };
    if (failure && getChatStorageIdentity() === failure.identity) return { status: 'load-' + failure.kind, proposalId: null, deletedConfirmed: !!failure.deletedConfirmed };
    return null;
}

// Storage diagnostics contain counts and digest shape only, never session contents.
export function _getSessionStorageDebugState(fileId = _currentSessionFileId) {
    return { trustedCount: _trustedBases.size, closedCount: _closedFiles.size, reservationCount: _reservations.size, failureCount: _loadFailures.size, ownerCount: _fileOwners.size, fullTrustedSnapshots: [..._trustedBases.values()].filter(value => 'payload' in value).length,
        fullReservationSnapshots: [..._reservations.values()].filter(value => !!value.bucket).length,
        fullOffChatReservationSnapshots: [..._reservations.entries()].filter(([id, value]) => id !== _currentSessionFileId && !!value.bucket).length,
        validFingerprints: [..._trustedBases.values()].every(value => value.kind === 'missing' || value.fingerprint === null || /^[a-f0-9]{64}$/.test(value.fingerprint)),
        uncertain: _uncertainWrites.has(fileId), queued: _saveQueue.has(fileId), pendingLinkCount: _pendingLinks.size,
        pendingLinkHoldCount: _pendingLinkHolds.size, fullPendingLinkHoldSnapshots: _pendingLinkHolds.size, recoverySlotCount: _retainedRecoverySlots().size,
        fullFailureSnapshots: [..._loadFailures.values()].filter(value => !!(value.bucket || value.draft || value.candidate)).length,
        ambiguousWriteCount: _ambiguousWrites.get(fileId)?.size || 0, capacityBlocked: _uncertainWrites.get(fileId)?.capacityBlocked === true,
        recoveryRunning: _recoveryRuns.has(fileId),
        activeMessageCount: _inMemoryBucket.sessions.reduce((count, session) => count + (session.messages?.length || 0), 0),
        recoveryMessageCount: (_uncertainWrites.get(fileId)?.bucket?.sessions || []).reduce((count, session) => count + (session.messages?.length || 0), 0),
        queuedMessageCount: (_saveQueue.get(fileId)?.bucketRef?.sessions || []).reduce((count, session) => count + (session.messages?.length || 0), 0) };
}

export function getCurrentSessionFileId() { return _currentSessionFileId; }

// Stable for one activation even when its reserved file pointer is published.
export function getSessionActivationToken() { return JSON.stringify([_activationGeneration, ...JSON.parse(getChatStorageIdentity()).slice(0, 3)]); }

function _owner(ctx = SillyTavern.getContext()) {
    if (!ctx) return null;
    if (ctx.groupId != null && ctx.groupId !== '') return { type: 'group', id: String(ctx.groupId) };
    const avatar = ctx.characters?.[ctx.characterId]?.avatar;
    return typeof avatar === 'string' && avatar ? { type: 'character', id: avatar } : null;
}
function _matchesOwner(payload, owner, chatId, fileId) {
    return _sameOwner(payload?.owner, owner) &&
        payload.chat_id_reference === chatId && payload.file_id === fileId;
}
function _sameOwner(a, b) {
    return !!a && !!b && !Array.isArray(a) && !Array.isArray(b) &&
        Object.keys(a).length === 2 && Object.keys(b).length === 2 &&
        ['character', 'group'].includes(a.type) && typeof a.id === 'string' && a.id.length > 0 &&
        ['character', 'group'].includes(b.type) && typeof b.id === 'string' && b.id.length > 0 && a.type === b.type && a.id === b.id;
}
function _contradictsIdentity(payload, owner, chatId, fileId) {
    if (!payload || typeof payload !== 'object') return false;
    return (Object.hasOwn(payload, 'owner') && !_sameOwner(payload.owner, owner)) ||
        (Object.hasOwn(payload, 'chat_id_reference') && payload.chat_id_reference !== chatId) ||
        (Object.hasOwn(payload, 'file_id') && payload.file_id !== fileId);
}
function _recordMatches(record, fileId, ctx = SillyTavern.getContext()) {
    if (!record || record.chatId !== _currentChatId(ctx) || JSON.stringify(record.owner) !== JSON.stringify(_owner(ctx))) return false;
    const pointer = ctx.chatMetadata?.st_copilot;
    const reservation = _reservations.get(fileId);
    return (pointer?.file_id === fileId && pointer.chat_id === record.chatId) ||
        (!!reservation && reservation.chatId === record.chatId && reservation.identity === getChatStorageIdentity(ctx));
}
function _newFileId() {
    const id = `copilot_sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.json`;
    return id;
}
function _newOperationId() { return createId(); }
function _hasAmbiguousWrite(fileId) { return (_ambiguousWrites.get(fileId)?.size || 0) > 0; }
function _sameAttemptBody(left, right) {
    if (!left || !right) return false;
    return left._version === right._version && left.file_id === right.file_id &&
        left.chat_id_reference === right.chat_id_reference && JSON.stringify(left.owner) === JSON.stringify(right.owner) &&
        JSON.stringify(_snapshotBucket(left.bucket)) === JSON.stringify(_snapshotBucket(right.bucket));
}
function _retirePreResponseAttempt(fileId, candidate) {
    const rejected = _preResponseFailures.get(fileId), writes = _ambiguousWrites.get(fileId);
    if (!rejected || !_sameAttemptBody(rejected.payload, candidate) || !writes?.has(rejected.operationId)) return false;
    writes.delete(rejected.operationId);
    if (!writes.size) _ambiguousWrites.delete(fileId);
    _preResponseFailures.delete(fileId);
    return true;
}
function _retireAmbiguousOperation(fileId, operationId) {
    const operations = _ambiguousWrites.get(fileId);
    if (!operations || !operations.has(operationId)) return false;
    operations.delete(operationId);
    if (_preResponseFailures.get(fileId)?.operationId === operationId) _preResponseFailures.delete(fileId);
    if (!operations.size) _ambiguousWrites.delete(fileId);
    return true;
}
function _sameCandidateBody(left, right) {
    return !!left && !!right && left._version === right._version && left.file_id === right.file_id &&
        left.chat_id_reference === right.chat_id_reference && _sameOwner(left.owner, right.owner) &&
        JSON.stringify(left.bucket) === JSON.stringify(right.bucket);
}
function _retireAmbiguousCandidates(fileId, payload) {
    const operations = _ambiguousWrites.get(fileId);
    if (!operations) return false;
    let retired = false;
    for (const [operationId, candidate] of operations) {
        if (_sameCandidateBody(candidate, payload)) retired = _retireAmbiguousOperation(fileId, operationId) || retired;
    }
    return retired;
}
function _confirmAmbiguousCandidate(fileId, payload) {
    const operations = _ambiguousWrites.get(fileId);
    const operationId = payload?._copilot_write_id;
    const expected = operations?.get(operationId);
    if (!expected || JSON.stringify(payload) !== JSON.stringify(expected)) return false;
    return _retireAmbiguousOperation(fileId, operationId);
}

function _requestMetadataSave(ctx) {
    // SillyTavern's helper does not acknowledge the disk write. A resolved
    // promise (or an updated metadata object) is therefore never confirmation.
    try { return Promise.resolve(ctx.saveMetadata?.()).then(() => false, () => false); } catch (_) { return Promise.resolve(false); }
}

function _publishReservation(fileId) {
    const reservation = _reservations.get(fileId);
    if (_closedFiles.has(fileId) || !reservation || getChatStorageIdentity() !== reservation.identity || _currentSessionFileId !== fileId) return false;
    const ctx = SillyTavern.getContext();
    if (!ctx.chatMetadata) return false;
    const expectedIdentity = reservation.identity;
    ctx.chatMetadata.st_copilot = { format: 'v4', file_id: fileId, chat_id: reservation.chatId };
    _rememberPendingLink(ctx, { owner: _owner(ctx), chatId: reservation.chatId, fileId, expectedIdentity,
        sourceId: reservation.sourceId || null, sourceChatId: reservation.sourceChatId || null,
        sourceKind: reservation.sourceKind || null, sourceKey: reservation.sourceKey || null, sourceSlot: reservation.sourceSlot || null,
        fileAck: true, generation: _activationGeneration });
    reservation.identity = getChatStorageIdentity(ctx);
    reservation.onDisk = true;
    reservation.activeExisting = true;
    _loadedChatIdentity = reservation.identity;
    _activationKey = _loadedChatIdentity;
    _requestMetadataSave(ctx);
    return true;
}

function _currentChatId(ctx) {
    try {
        const id = typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : null;
        if (id) return String(id);
    } catch (_) {}
    if (ctx.chatId) return String(ctx.chatId);
    return null;
}

export function getChatStorageIdentity(ctx = SillyTavern.getContext()) {
    const chatId = _currentChatId(ctx);
    const group = ctx.groupId != null && ctx.groupId !== '';
    const character = ctx.characterId != null && ctx.characterId !== '';
    const ownerKind = group ? 'group' : character ? 'character' : 'global';
    const ownerId = group ? String(ctx.groupId) : character ? (_owner(ctx)?.id || '') : '';
    if (!chatId || chatId === 'default') return JSON.stringify([ownerKind, ownerId, null, 'memory', null, null]);
    const meta = ctx.chatMetadata?.st_copilot;
    const field = value => typeof value === 'string' ? value : null;
    return JSON.stringify([
        ownerKind, ownerId, chatId, ctx.chatMetadata ? field(meta?.format) : 'missing-metadata',
        field(meta?.file_id), field(meta?.chat_id),
    ]);
}

/** True when the in-memory bucket belongs to the named chat open right now. */
export function isBucketForCurrentChat() {
    const ctx = SillyTavern.getContext();
    const id = _currentChatId(ctx);
    return !_blockedLoad && !!id && id !== 'default' && !!ctx.chatMetadata && getChatStorageIdentity(ctx) === _loadedChatIdentity;
}

export function isActiveSessionReady() {
    if (_blockedLoad) return false;
    const ctx = SillyTavern.getContext();
    const id = _currentChatId(ctx);
    if (!id || id === 'default') {
        return _bucketChatId === null && (_loadedChatIdentity === null || _loadedChatIdentity === getChatStorageIdentity(ctx));
    }
    return !!ctx.chatMetadata && getChatStorageIdentity(ctx) === _loadedChatIdentity;
}

/** Capture the exact bound chat before a user confirms a destructive operation. */
export function captureChatStorageBinding() {
    const { charId, chatId } = getBindingKey();
    return { identity: getChatStorageIdentity(), generation: _initGeneration, loadedIdentity: _loadedChatIdentity,
        fileId: _currentSessionFileId, charId, chatId, ready: isActiveSessionReady() };
}

export function isChatStorageBindingCurrent(binding) {
    if (!binding?.ready || !isActiveSessionReady()) return false;
    const current = captureChatStorageBinding();
    return current.identity === binding.identity && current.generation === binding.generation &&
        current.loadedIdentity === binding.loadedIdentity && current.fileId === binding.fileId &&
        current.charId === binding.charId && current.chatId === binding.chatId;
}

/** A bucket is worth a file on disk when it holds more than the initial empty session. */
export function _bucketHasContent(bucket) {
    const sessions = bucket?.sessions;
    if (!Array.isArray(sessions)) return false;
    if (sessions.length > 1) return true;
    return sessions.some(s => (Array.isArray(s?.messages) && s.messages.length > 0)
        || (Array.isArray(s?.promptProposalEvents) && s.promptProposalEvents.length > 0)
        || (Array.isArray(s?.changeJournal) && s.changeJournal.length > 0)
        || (s?.overrides && Object.keys(s.overrides).length > 0));
}

async function _saveSessionFileOutcome(file_id, payload, useKeepalive = false, immutable = false) {
    if (_closedFiles.has(file_id)) return false;
    const owner = _fileOwners.get(file_id);
    if (!owner) return false;
    payload.bucket = _snapshotBucket(payload.bucket);
    payload.owner = { ...owner };
    payload.file_id = file_id;
    const ctx = SillyTavern.getContext();
    const operationId = _newOperationId();
    payload._copilot_write_id = operationId;
    let requestDispatched = false;
    try {
        const jsonStr = JSON.stringify(payload);
        const b64 = btoa(unescape(encodeURIComponent(jsonStr)));
        const headers = { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' };
        const body = JSON.stringify({ name: file_id, data: b64 });
        requestDispatched = true;
        const res = await fetch('/api/files/upload', {
            method: 'POST',
            headers,
            body,
            keepalive: useKeepalive
        });
        if (!res.ok || res.redirected) return false;
        let acknowledgement;
        try { acknowledgement = await res.json(); } catch (_) {}
        const path = acknowledgement?.path;
        if (path === _sessionFileUrl(file_id) || path === _sessionFileUrl(file_id).slice(1) ||
            path === `/user/files/${file_id}` || path === `user/files/${file_id}`) return true;
        const readback = await readSessionFile(file_id);
        if (readback.kind === 'file' && JSON.stringify(readback.payload) === JSON.stringify(payload)) return true;
        if (!_ambiguousWrites.has(file_id)) _ambiguousWrites.set(file_id, new Map());
        _ambiguousWrites.get(file_id).set(operationId, immutable ? payload : _copyPayload(payload));
        return null;
    } catch (e) {
        if (!requestDispatched) {
            _dbgAdd('STORAGE_WRITE_PREPARE_FAILED', { file_id, error: e.message });
            console.error(`[${EXT_DISPLAY}] saveSessionFile preparation error:`, e);
            return false;
        }
        if (e instanceof TypeError) _preResponseFailures.set(file_id, { operationId, payload: _copyPayload(payload) });
        if (!_ambiguousWrites.has(file_id)) _ambiguousWrites.set(file_id, new Map());
        _ambiguousWrites.get(file_id).set(operationId, immutable ? payload : _copyPayload(payload));
        _dbgAdd('STORAGE_WRITE_FAILED', { file_id, error: e.message });
        console.error(`[${EXT_DISPLAY}] saveSessionFile error:`, e);
        return null;
    }
}

export async function saveSessionFile(file_id, payload, useKeepalive = false) {
    return (await _saveSessionFileOutcome(file_id, payload, useKeepalive)) === true;
}

// All writes for a file share one chain, including forced proposal commits.
function _queueFileWrite(fileId, payload, beforeWrite, afterWrite, write = _saveSessionFileOutcome, bucketRef = null) {
    const previous = _fileWrites.get(fileId) || Promise.resolve();
    const current = previous.catch(() => false).then(async () => {
        if (_closedFiles.has(fileId) || (beforeWrite && !beforeWrite())) return false;
        const resolved = typeof payload === 'function' ? payload() : payload;
        if (_isUnresolvedServerConflict(_loadFailures.get(_failureKey(fileId)))) {
            const record = _uncertainWrites.get(fileId);
            if (record) { record.status = 'conflict'; record.bucket = bucketRef || record.bucket; record.candidate = resolved; }
            return false;
        }
        if (_uncertainWrites.has(fileId)) {
            if (!_saveQueue.has(fileId)) _saveQueue.set(fileId, { timer: null, payload: resolved, bucketRef });
            return false;
        }
        const reservation = _reservations.get(fileId), fileOwner = _fileOwners.get(fileId);
        if (reservation && fileOwner && _bucketHasContent(resolved.bucket) && !_canAdmitWrite(fileOwner, reservation.chatId, fileId)) {
            const base = _trustedBases.get(fileId);
            _uncertainWrites.set(fileId, { candidate: resolved, base: base ? { ...base } : null,
                bucket: bucketRef || reservation.bucket || resolved.bucket, chatId: resolved.chat_id_reference, owner: _copyPayload(fileOwner),
                resolution: 'confirmed', status: 'unsaved', capacityBlocked: true });
            if (!_saveQueue.has(fileId)) _saveQueue.set(fileId, { timer: null, payload: resolved, bucketRef: bucketRef || reservation.bucket || resolved.bucket });
            if (_currentSessionFileId === fileId) toastr.warning('Recovery storage is full. The current RAM draft is preserved; export it or retry after freeing an archived recovery slot.', EXT_DISPLAY, { timeOut: 15000 });
            return false;
        }
        const base = _trustedBases.get(fileId);
        const success = await write(fileId, resolved);
        if (_closedFiles.has(fileId)) return false;
        if (success !== true && write === _saveSessionFileOutcome) {
            const latestBucket = bucketRef || _saveQueue.get(fileId)?.bucketRef || resolved.bucket;
            _uncertainWrites.set(fileId, { candidate: resolved, base: base ? { ...base } : null,
                bucket: latestBucket, chatId: resolved.chat_id_reference, owner: _copyPayload(_fileOwners.get(fileId)), resolution: 'confirmed', status: 'unsaved' });
            if (!_saveQueue.has(fileId)) _saveQueue.set(fileId, { timer: null, payload: resolved, bucketRef: latestBucket });
            if (_currentSessionFileId === fileId) toastr.warning('Session changes are not saved. Retry or export them in Sessions → Session files. This RAM-only draft may be lost on reload or tab close.', EXT_DISPLAY, { timeOut: 15000 });
        }
        let published = false;
        if (success === true) {
            for (const decision of _freshDecisions.values()) if (decision.freshId === fileId) decision.published = true;
            const reservation = _reservations.get(fileId);
            if (reservation) reservation.onDisk = true;
            if (_currentSessionFileId === fileId) _fileOnDisk = true;
            const trusted = await _trustedFile(resolved);
            if (_closedFiles.has(fileId)) return false;
            _trustedBases.set(fileId, trusted);
            published = reservation?.activeExisting === true || _publishReservation(fileId);
            if (reservation && !published && reservation.onDisk) {
                _rememberPendingLinkByKey(JSON.stringify([_fileOwners.get(fileId), reservation.chatId]), {
                    owner: _fileOwners.get(fileId), chatId: reservation.chatId, fileId, expectedIdentity: reservation.identity,
                    sourceId: reservation.sourceId || null, sourceChatId: reservation.sourceChatId || null,
                    sourceKind: reservation.sourceKind || null, sourceKey: reservation.sourceKey || null, sourceSlot: reservation.sourceSlot || null,
                    fileAck: true, offChatAck: true,
                });
            }
            const heldBucket = reservation?.bucket || bucketRef || (typeof payload === 'function' ? null : payload?.bucket) || resolved.bucket;
            if (reservation?.onDisk && !reservation.activeExisting && !reservation.sourceId && heldBucket) _pendingLinkHolds.set(JSON.stringify([_fileOwners.get(fileId), reservation.chatId]), {
                fileId, identity: reservation.identity, chatId: reservation.chatId, owner: _fileOwners.get(fileId), bucket: heldBucket, revision: ++_archiveRevision,
            });
            // A confirmed off-chat file can be read back by its identity. Do not
            // retain a second full transcript (including images) just for relinking.
            if (reservation && !published && reservation.onDisk && reservation.bucket) {
                const queued = _saveQueue.get(fileId);
                if (queued && JSON.stringify(_snapshotBucket(queued.payload.bucket)) === JSON.stringify(_snapshotBucket(resolved.bucket))) {
                    clearTimeout(queued.timer); _saveQueue.delete(fileId);
                }
                // afterWrite may reconcile a pending proposal into the live bucket.
                // Release the full snapshot only after that reconciliation below.
            }
        }
        if (_closedFiles.has(fileId)) return false;
        if (afterWrite) await afterWrite(success);
        const owner = _fileOwners.get(fileId), linkKey = JSON.stringify([owner, resolved.chat_id_reference]);
        const link = _pendingLinks.get(linkKey), hold = _pendingLinkHolds.get(linkKey);
        if (success === true && hold?.fileId === fileId) {
            const readback = await readSessionFile(fileId, { expectedOwner: owner, expectedChatId: resolved.chat_id_reference, requireExactIdentity: true });
            const holdSnapshot = JSON.stringify(_snapshotBucket(hold.bucket));
            const latestReservation = _reservations.get(fileId);
            const noNewerWrite = !_saveQueue.has(fileId) && !_uncertainWrites.has(fileId) && !_hasAmbiguousWrite(fileId) &&
                (!latestReservation?.bucket || JSON.stringify(_snapshotBucket(latestReservation.bucket)) === holdSnapshot);
            if (readback.kind === 'file' && JSON.stringify(_snapshotBucket(readback.payload.bucket)) === holdSnapshot && noNewerWrite) {
                _pendingLinkHolds.delete(linkKey);
            } else if (readback.kind === 'missing' || readback.kind === 'conflict' || readback.kind === 'file') {
                if (!_saveQueue.has(fileId) && link?.fileAck) {
                    _archivePendingLinkHold(linkKey);
                    link.readbackFailed = true;
                }
            }
        }
        const latestReservation = _reservations.get(fileId);
        if (success === true && latestReservation?.onDisk && latestReservation.bucket &&
            JSON.stringify(_snapshotBucket(latestReservation.bucket)) === JSON.stringify(_snapshotBucket(resolved.bucket)) &&
            !_saveQueue.has(fileId) && !_uncertainWrites.has(fileId) && !_hasAmbiguousWrite(fileId) &&
            fileId !== _currentSessionFileId) reservation.bucket = null;
        return success;
    });
    _fileWrites.set(fileId, current);
    current.finally(() => { if (_fileWrites.get(fileId) === current) _fileWrites.delete(fileId); });
    return current;
}
async function _settleFileQueue(fileId, isCurrent) {
    while (isCurrent()) {
        const inFlight = _fileWrites.get(fileId);
        if (inFlight) { await inFlight; if (!isCurrent()) return false; continue; }
        if (_uncertainWrites.has(fileId) || _hasAmbiguousWrite(fileId)) return false;
        if (_saveQueue.has(fileId)) { await _flushSaveQueue(fileId); if (!isCurrent()) return false; continue; }
        // Re-read the maps after the await boundary so a write queued while an
        // earlier write settled is included before a recovery read begins.
        if (!_fileWrites.has(fileId) && !_saveQueue.has(fileId)) return true;
    }
    return false;
}

/** Deletes a session file from user/files. 404 counts as success. */
export async function deleteSessionFile(file_id) {
    if (!file_id || !SESSION_FILE_RE.test(file_id) || /[\\/]/.test(file_id)) return false;
    const ctx = SillyTavern.getContext();
    try {
        const res = await fetch('/api/files/delete', {
            method: 'POST',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: `user/files/${file_id}` }),
        });
        if (res.redirected || (!res.ok && res.status !== 404)) return false;
        const body = typeof res.text === 'function' ? await res.text() : '';
        if (typeof body === 'string' && body.trimStart().startsWith('<')) return false;
        const check = await fetch(_sessionFileUrl(file_id), { cache: 'no-store' });
        return !check.redirected && check.status === 404;
    } catch (e) {
        _dbgAdd('STORAGE_DELETE_FAILED', { file_id, error: e.message });
        return false;
    }
}

window.addEventListener('beforeunload', () => {
    for (const [fileId, item] of _saveQueue.entries()) {
        if (_closedFiles.has(fileId) || _fileWrites.has(fileId) || _proposalWrites.has(fileId) || _uncertainWrites.has(fileId)) continue;
        clearTimeout(item.timer);
        saveSessionFile(fileId, item.payload, true);
    }
});

function _decodeBase64Utf8(b64) {
    return decodeURIComponent(escape(atob(b64)));
}

function _tryParseSessionPayload(text) {
    try { return JSON.parse(text); } catch (_) {}
    try { return JSON.parse(_decodeBase64Utf8(text)); } catch (_) {}
    try { return JSON.parse(_repairJSON(text)); } catch (_) {}
    try { return JSON.parse(_repairJSON(_decodeBase64Utf8(text))); } catch (_) {}
    return undefined;
}

function _validBucket(bucket) {
    const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
    const objects = value => Array.isArray(value) && value.every(object);
    const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
    const optionalString = value => value == null || typeof value === 'string';
    const optionalNumber = value => value == null || (typeof value === 'number' && Number.isFinite(value));
    const imageDataUrl = value => {
        if (typeof value !== 'string') return false;
        const match = value.match(/^data:image\/[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/i);
        if (!match) return false;
        const body = match[1];
        if (!body || body.length % 4 !== 0 || /=[^=]|={3,}/.test(body)) return false;
        try { return btoa(atob(body)) === body; } catch (_) { return false; }
    };
    const attachment = item => object(item) && typeof item.name === 'string' && item.name.trim().length > 0 &&
        (item.id === undefined || (typeof item.id === 'string' && item.id.trim().length > 0)) &&
        ['type', 'dataUrl', 'content', 'text', 'textContent'].every(key => optionalString(item[key])) &&
        (item.isImage === undefined || typeof item.isImage === 'boolean') &&
        (item.sendAsText === undefined || typeof item.sendAsText === 'boolean') &&
        (!item.sendAsText || typeof item.textContent === 'string') &&
        (!item.isImage || imageDataUrl(item.dataUrl));
    const stringOverrides = ['thinkingEffort', 'connectionSource', 'connectionProfileId', 'customUrl', 'customKey', 'customModel', 'systemPrompt', 'memoryManagePrompt', 'lorebookManagePrompt', 'charEditPrompt', 'chatEditPrompt', 'reasoningTrimStrings'];
    const proposal = value => object(value) && ['id', 'status', 'targetId', 'targetKey', 'targetKind', 'beforeText', 'expectedRevision', 'sourceRevision'].every(key => optionalString(value[key])) &&
        (value.replacements === undefined || (objects(value.replacements) && value.replacements.every(item => typeof item.find === 'string' && typeof item.replace === 'string')));
    const journal = value => object(value) && typeof value.id === 'string' && value.id.length > 0 &&
        ['lorebook', 'character', 'chat-edit', 'native-prompt', 'memory', 'copilot-message'].includes(value.source) &&
        ['pending', 'applied', 'rejected', 'failed', 'undone'].includes(value.status) &&
        typeof value.target === 'string' && typeof value.preview === 'string' &&
        typeof value.reversible === 'boolean' && optionalString(value.reason) && optionalString(value.sourceBlockVersion) && optionalString(value.sourceItemVersion) &&
        (value.submittedChange === undefined || object(value.submittedChange)) &&
        (value.manualApplyRequested === undefined || (value.manualApplyRequested === true &&
            value.source === 'lorebook' && value.status === 'failed' && !value.reversible &&
            !value.applyPending && !value.undoPending && value.undoData === undefined &&
            typeof value.sourceItemVersion === 'string' && value.sourceItemVersion.length > 0 &&
            value.submittedChange?.proposalId === value.id && value.submittedChange.sourceItemVersion === value.sourceItemVersion)) &&
        Array.isArray(value.history) && value.history.every(item => object(item) && typeof item.id === 'string' && typeof item.status === 'string' && optionalNumber(item.timestamp)) &&
        (value.undoData === undefined || object(value.undoData));

    if (!object(bucket) || !Array.isArray(bucket.sessions) ||
        (bucket.activeSessionId != null && typeof bucket.activeSessionId !== 'string')) return false;
    if (bucket.activeSessionId != null && !bucket.sessions.some(session => session?.id === bucket.activeSessionId)) return false;
    if (new Set(bucket.sessions.map(session => session?.id)).size !== bucket.sessions.length) return false;
    return bucket.sessions.every(session => object(session) && (!Array.isArray(session.messages) || new Set(session.messages.map(message => message?.id)).size === session.messages.length) && typeof session.id === 'string' && session.id.trim().length > 0 &&
        (session.name === undefined || typeof session.name === 'string') &&
        (session.overrides === undefined || (object(session.overrides) && stringOverrides.every(key => session.overrides[key] === undefined || typeof session.overrides[key] === 'string') && (session.overrides.stPromptControls === undefined ||
            (object(session.overrides.stPromptControls) && Object.values(session.overrides.stPromptControls).every(entry => object(entry) &&
                (entry.override === undefined || (object(entry.override) && typeof entry.override.text === 'string'))))))) &&
        (session.pickedChatIndices === undefined || (Array.isArray(session.pickedChatIndices) && session.pickedChatIndices.every(Number.isInteger))) &&
        (session.promptProposalEvents === undefined || (Array.isArray(session.promptProposalEvents) && session.promptProposalEvents.every(proposal))) &&
        (session.changeJournal === undefined || (Array.isArray(session.changeJournal) && session.changeJournal.every(journal))) &&
        Array.isArray(session.messages) && session.messages.every(message => object(message) && message._streamPending !== true &&
            typeof message.id === 'string' && message.id.trim().length > 0 && optionalString(message.reasoning) && optionalNumber(message.reasoningMs) && typeof message.role === 'string' && typeof message.content === 'string' &&
            (message.appliedLines === undefined || strings(message.appliedLines)) &&
            (message.attachments === undefined || (Array.isArray(message.attachments) && message.attachments.every(attachment) &&
                new Set(message.attachments.filter(item => item.id !== undefined).map(item => item.id)).size === message.attachments.filter(item => item.id !== undefined).length)) &&
            (message.toolCalls === undefined || objects(message.toolCalls)) &&
            (message.swipes === undefined || (objects(message.swipes) && message.swipes.length > 0 && message.swipes.every(swipe => typeof swipe.content === 'string' && optionalString(swipe.reasoning) && optionalNumber(swipe.reasoningMs) && (swipe.historyLines === undefined || strings(swipe.historyLines)) && (swipe.toolCalls === undefined || objects(swipe.toolCalls))))) &&
            (message.swipeIndex === undefined || (Number.isInteger(message.swipeIndex) && message.swipeIndex >= 0 && Array.isArray(message.swipes) && message.swipeIndex < message.swipes.length))));
}

// Older versions could persist request-only tool history during a provider wait.
// Remove only rows carrying the exact marker written by that code; keep every
// ordinary message, then validate the remaining bucket strictly.
function _withoutRecordedToolHistory(payload) {
    if (!Array.isArray(payload?.bucket?.sessions)) return payload;
    let changed = false;
    const sessions = payload.bucket.sessions.map(session => {
        if (!Array.isArray(session?.messages)) return session;
        const messages = session.messages.filter(message =>
            !(message?._tcTemp === true && typeof message.id === 'string' && /^tc_hist_[0-9]+$/.test(message.id)));
        if (messages.length === session.messages.length) return session;
        changed = true;
        return { ...session, messages };
    });
    return changed ? { ...payload, bucket: { ...payload.bucket, sessions } } : payload;
}

// Distinguish an absent file from responses that must never replace an existing bucket.
export async function readSessionFile(fileId, { legacy = false, expectedOwner = null, expectedChatId = null, requireExactIdentity = false } = {}) {
    try {
        if (typeof fileId !== 'string' || !SESSION_FILE_RE.test(fileId) || /[\\/]/.test(fileId)) return { kind: 'corrupt' };
        const response = await fetch(_sessionFileUrl(fileId), { cache: 'no-store' });
        if (response.redirected) return { kind: 'unavailable' };
        if (response.status === 404) return { kind: 'missing' };
        if (!response.ok) return { kind: 'unavailable' };
        const text = (await response.text()).trim();
        if (text.startsWith('<')) return { kind: 'unavailable' };
        if (!text) return { kind: 'corrupt' };
        const parsed = legacy ? _tryParseSessionPayload(text) : (() => {
            try { return JSON.parse(text); } catch (_) {
                try { return JSON.parse(_decodeBase64Utf8(text)); } catch (_) { return undefined; }
            }
        })();
        const payload = _withoutRecordedToolHistory(parsed);
        if (!payload || typeof payload !== 'object') return { kind: 'corrupt' };
        // Explicit identity is authoritative even when the body is also malformed.
        if (expectedOwner && _contradictsIdentity(payload, expectedOwner, expectedChatId, fileId)) {
            return { kind: 'conflict', payload: _validBucket(payload.bucket) ? payload : null };
        }
        if (expectedOwner && requireExactIdentity && payload._version === 4 &&
            (!_sameOwner(payload.owner, expectedOwner) || payload.file_id !== fileId || payload.chat_id_reference !== expectedChatId)) {
            return { kind: 'conflict', payload: _validBucket(payload.bucket) ? payload : null };
        }
        if (!_validBucket(payload.bucket)) return { kind: 'corrupt' };
        if (!legacy && (payload._version !== 4 || typeof payload.chat_id_reference !== 'string')) {
            return { kind: expectedOwner && _contradictsIdentity(payload, expectedOwner, expectedChatId, fileId) ? 'conflict' : 'corrupt' };
        }
        return { kind: 'file', payload };
    } catch (_) { return { kind: 'unavailable' }; }
}

// Legacy callers can distinguish a missing file from any unsafe read.
export async function loadSessionFile(fileId) {
    const result = await readSessionFile(fileId, { legacy: true });
    return result.kind === 'file' ? result.payload : result.kind === 'missing' ? null : false;
}

/** Flush only the requested file; unrelated chats must not wait for it. */
async function _flushSaveQueue(fileId) {
    if (!fileId) return;
    while (_fileWrites.has(fileId)) await _fileWrites.get(fileId);
    if (_uncertainWrites.has(fileId)) return false;
    const item = _saveQueue.get(fileId);
    if (item) {
        clearTimeout(item.timer);
        _saveQueue.delete(fileId);
        await _queueFileWrite(fileId, item.payload, undefined, undefined, undefined, item.bucketRef);
    }
}

async function _readRecoveryFile(fileId) {
    const result = await readSessionFile(fileId);
    return result.kind === 'corrupt' ? { kind: 'unavailable' } : result;
}

function _withPendingLinkRetryLease(link, run) {
    const fileId = link?.fileId;
    if (!fileId) return Promise.resolve({ status: 'stale' });
    const existing = _pendingLinkRetries.get(fileId);
    if (existing) {
        if (existing.link === link) return existing.promise;
        return existing.promise.catch(() => null).then(() => _withPendingLinkRetryLease(link, run));
    }
    const entry = { link, promise: null };
    entry.promise = Promise.resolve().then(run).finally(() => {
        if (_pendingLinkRetries.get(fileId) === entry) _pendingLinkRetries.delete(fileId);
    });
    _pendingLinkRetries.set(fileId, entry);
    return entry.promise;
}

async function _retryAckedPendingDraft(fileId, explicitFailure = null) {
    const ctx = SillyTavern.getContext(), identity = getChatStorageIdentity(ctx), generation = _initGeneration;
    const owner = _owner(ctx), chatId = _currentChatId(ctx), linkKey = _linkKey(ctx), link = _pendingLinks.get(linkKey);
    const failure = explicitFailure || _loadFailures.get(_failureKey(fileId, identity));
    if (!owner || !chatId || !link?.fileAck || link.fileId !== fileId || link.chatId !== chatId ||
        JSON.stringify(link.owner) !== JSON.stringify(owner) || failure?.deletedConfirmed ||
        (failure && (failure.chatId !== chatId || JSON.stringify(failure.owner) !== JSON.stringify(owner)))) return { status: 'stale' };
    const reservation = _reservations.get(fileId), hold = _pendingLinkHolds.get(linkKey);
    const failureDraft = failure?.draft?.bucket || failure?.bucket || null;
    const archive = _recoveryArchives.get(_archiveKey(owner, chatId, fileId));
    const queued = _saveQueue.get(fileId);
    const bucket = reservation?.bucket || queued?.bucketRef || _uncertainWrites.get(fileId)?.bucket || hold?.bucket || failureDraft || archive?.bucket;
    if (!_bucketHasContent(bucket)) return { status: 'unavailable' };
    const blockedAtStart = _blockedLoad, currentFile = _currentSessionFileId, currentBucket = _inMemoryBucket;
    const expected = JSON.stringify(_snapshotBucket(bucket));
    const trustedBase = _trustedBases.get(fileId) || _uncertainWrites.get(fileId)?.base || failure?.base || null;
    const current = () => generation === _initGeneration && _currentChatId(SillyTavern.getContext()) === chatId &&
        JSON.stringify(_owner(SillyTavern.getContext())) === JSON.stringify(owner) &&
        _pendingLinks.get(linkKey)?.fileId === fileId && _blockedLoad === blockedAtStart &&
        (_currentSessionFileId === currentFile && _inMemoryBucket === currentBucket || _currentSessionFileId === fileId) &&
        JSON.stringify(_snapshotBucket(bucket)) === expected;
    const preserveConflict = (preserveServer = false) => {
        const failureKey = _failureKey(fileId, identity), prior = _loadFailures.get(failureKey);
        _loadFailures.set(failureKey, { ...(prior?.identity === identity ? prior : {}), kind: 'conflict', identity, chatId,
            owner: _copyPayload(owner), draft: { _version: 4, chat_id_reference: chatId, bucket }, pendingLinkAck: true,
            ...(preserveServer ? { newerServerRevision: true, preserveServer: true, base: trustedBase ? { ...trustedBase } : null } : {}) });
        _archiveRecoveryDraft(owner, chatId, fileId, bucket, identity);
        _blockedLoad = { fileId, identity };
        _currentSessionFileId = fileId; _bucketChatId = chatId; _loadedChatIdentity = identity; _fileOnDisk = false;
        return { status: 'conflict', fileId };
    };
    if (!current() || _fileWrites.has(fileId) || (_hasAmbiguousWrite(fileId) && !_preResponseFailures.has(fileId)) || _closedFiles.has(fileId)) return { status: 'stale' };
    if (!_hasRecoveryCapacity(owner, chatId, fileId)) return { status: 'capacity' };
    if (queued?.timer) clearTimeout(queued.timer);
    if (queued) _saveQueue.delete(fileId);

    const remote = await readSessionFile(fileId, { expectedOwner: owner, expectedChatId: chatId, requireExactIdentity: true });
    if (!current()) { if (queued) _saveQueue.set(fileId, queued); return { status: 'stale' }; }
    if (remote.kind !== 'file') {
        if (queued) _saveQueue.set(fileId, queued);
        return remote.kind === 'missing' ? preserveConflict() : remote.kind === 'conflict' ? preserveConflict(true) : { status: 'unavailable' };
    }
    if (remote.kind === 'file' && !_matchesOwner(remote.payload, owner, chatId, fileId)) {
        if (queued) _saveQueue.set(fileId, queued);
        return preserveConflict(true);
    }
    const latestPayload = { _version: 4, file_id: fileId, owner: _copyPayload(owner), chat_id_reference: chatId,
        updated_at: Date.now(), bucket: _snapshotBucket(bucket) };
    const remoteBucket = JSON.stringify(_snapshotBucket(remote.payload.bucket));
    if (remoteBucket === expected) _retireAmbiguousCandidates(fileId, remote.payload);
    if (remoteBucket !== expected) {
        const remoteTrusted = await _trustedFile(remote.payload);
        if (!current()) { if (queued) _saveQueue.set(fileId, queued); return { status: 'stale' }; }
        // A retry may replace only the exact body this tab last trusted. A
        // different, newer same-identity body is a conflict; a 404 is never
        // permission to recreate a pointer that has already been published.
        if (!trustedBase || trustedBase.kind !== 'file' || !trustedBase.fingerprint ||
            remoteTrusted.fingerprint !== trustedBase.fingerprint) {
            if (queued) _saveQueue.set(fileId, queued);
            return preserveConflict(true);
        }
        if (_hasAmbiguousWrite(fileId)) {
            if (!_retirePreResponseAttempt(fileId, latestPayload)) {
                if (queued) _saveQueue.set(fileId, queued);
                return preserveConflict();
            }
        }
        const base = remoteTrusted;
        const write = _saveSessionFileOutcome(fileId, latestPayload);
        const operation = Promise.resolve(write);
        _fileWrites.set(fileId, operation);
        const outcome = await operation;
        if (_fileWrites.get(fileId) === operation) _fileWrites.delete(fileId);
        if (!current()) return { status: 'stale' };
        if (outcome !== true) {
            _uncertainWrites.set(fileId, { candidate: latestPayload, base, bucket, chatId, owner, resolution: 'confirmed', status: 'unsaved' });
            _saveQueue.set(fileId, { timer: null, payload: latestPayload, bucketRef: bucket });
            return { status: 'unsaved' };
        }
    }
    const exact = await readSessionFile(fileId, { expectedOwner: owner, expectedChatId: chatId, requireExactIdentity: true });
    if (!current()) return { status: 'stale' };
    if (exact.kind !== 'file' || !_matchesOwner(exact.payload, owner, chatId, fileId) ||
        JSON.stringify(_snapshotBucket(exact.payload.bucket)) !== expected) {
        _uncertainWrites.set(fileId, { candidate: latestPayload, base: null, bucket, chatId, owner, resolution: 'confirmed', status: 'unavailable' });
        _saveQueue.set(fileId, { timer: null, payload: latestPayload, bucketRef: bucket });
        return { status: exact.kind === 'conflict' ? 'conflict' : 'unavailable' };
    }
    const trusted = await _trustedFile(exact.payload);
    if (!current()) return { status: 'stale' };
    _trustedBases.set(fileId, trusted); _fileOwners.set(fileId, owner);
    if (reservation) { reservation.onDisk = true; reservation.bucket = bucket; }
    _uncertainWrites.delete(fileId);
    const queuedNow = _saveQueue.get(fileId); if (queuedNow?.timer) clearTimeout(queuedNow.timer);
    _saveQueue.delete(fileId);
    _pendingLinkHolds.delete(linkKey);
    if (archive && archive.fileId === fileId && archive.chatId === chatId && JSON.stringify(archive.owner) === JSON.stringify(owner) &&
        JSON.stringify(_snapshotBucket(archive.bucket)) === expected)
        _recoveryArchives.delete(archive.key);
    if (failure) {
        failure.draft = null; failure.bucket = null; failure.candidate = null;
        if (!failure.destination && !failure.running) _loadFailures.delete(_failureKey(fileId, failure.identity || identity));
    }
    const currentContext = SillyTavern.getContext();
    currentContext.chatMetadata.st_copilot = { format: 'v4', file_id: fileId, chat_id: chatId };
    _activationGeneration++;
    _rememberPendingLink(currentContext, { ...link, expectedIdentity: identity, generation: _activationGeneration, fileAck: true });
    const linkedIdentity = getChatStorageIdentity(currentContext); _activationKey = linkedIdentity;
    _reservations.set(fileId, { identity: linkedIdentity, chatId, onDisk: true, bucket, activeExisting: true });
    _applyLoadedState({ fileId, bucket, onDisk: true, chatId, identity: linkedIdentity });
    const activationToken = getSessionActivationToken();
    const observed = await _retireObservedPendingLink(currentContext, fileId);
    const after = SillyTavern.getContext();
    if (getChatStorageIdentity(after) !== linkedIdentity || _currentChatId(after) !== chatId ||
        JSON.stringify(_owner(after)) !== JSON.stringify(owner) || _currentSessionFileId !== fileId || !isActiveSessionReady())
        return { status: 'stale' };
    if (observed) return { status: 'confirmed', fileId, activationToken, bodyInstalled: true };
    return { status: 'link-unconfirmed', fileId, activationToken, bodyInstalled: true };
}

function _projectRecoveredJournalRejection(record, bucket) {
    const attempt = record.journalRejection;
    if (!attempt) return null;
    const { session, entry, pending, rejected } = attempt;
    const sessionIndex = record.bucket.sessions.indexOf(session);
    const rowIndex = getChangeJournal(session).indexOf(entry);
    if (sessionIndex < 0 || rowIndex < 0 || !isChangeProposalIdUnique(session, entry.id) ||
        entry.readOnly || entry.status !== 'pending' || entry.outcomeUnconfirmed !== 'rejected' || entry.persistence !== 'unconfirmed') return null;

    // A newer version must stay pending. Only the original, unchanged row
    // may receive the saved rejection planned for that exact version.
    const result = JSON.stringify(entry) === pending ? rejected : _copyPayload(entry);
    delete result.persistence;
    delete result.outcomeUnconfirmed;
    bucket.sessions[sessionIndex].changeJournal[rowIndex] = result;
    return { entry, result };
}

/** Resolve an uncertain candidate without ever writing over an unknown server version. */
export function retryUncertainSessionSave(fileId = _currentSessionFileId) {
    const link = _currentPendingLink();
    const failure = _loadFailures.get(_failureKey(fileId));
    if (link?.fileAck && link.fileId === fileId && !failure?.pendingLinkAck)
        return _withPendingLinkRetryLease(link, () => _retryUncertainSessionSave(fileId));
    return _retryUncertainSessionSave(fileId);
}

function _retryUncertainSessionSave(fileId) {
    const failure = _loadFailures.get(_failureKey(fileId));
    if (failure?.kind === 'copy') return Promise.resolve({ status: 'explicit-copy-required' });
    const currentContext = SillyTavern.getContext();
    if (_isUnresolvedServerConflict(failure) && failure.chatId === _currentChatId(currentContext) &&
        _sameOwner(failure.owner, _owner(currentContext)) && !_uncertainWrites.has(fileId))
        return Promise.resolve({ status: 'conflict', fileId });
    if (failure?.pendingLinkAck) {
        const link = _currentPendingLink();
        if (!link || link.fileId !== fileId || link.chatId !== failure.chatId || !_sameOwner(link.owner, failure.owner))
            return Promise.resolve({ status: 'stale' });
        return _withPendingLinkRetryLease(link, () => _retryAckedPendingDraft(fileId, failure));
    }
    if (failure && _blockedLoad?.fileId === fileId && getChatStorageIdentity() === failure.identity) {
        if (failure.pendingLinkAck) {
            const link = _currentPendingLink();
            if (!link || link.fileId !== fileId) return Promise.resolve({ status: 'stale' });
            return _withPendingLinkRetryLease(link, () => _retryAckedPendingDraft(fileId, failure));
        }
        // DELETE was already acknowledged. Reinitializing can allocate a fresh
        // empty reservation and hide the only retained RAM draft.
        if (failure.deletedConfirmed) return Promise.resolve({ status: 'conflict', fileId });
        const exactFailure = failure;
        const sourceChat = JSON.stringify(JSON.parse(failure.identity).slice(0, 3));
        const retry = initChatBucket({ allowPublishedPointerRetry: true });
        const retryGeneration = _initGeneration;
        return retry.then(() => {
            if (_initGeneration !== retryGeneration) return { status: 'stale' };
            if (JSON.stringify(JSON.parse(getChatStorageIdentity()).slice(0, 3)) !== sourceChat) return { status: 'stale' };
            const currentFailure = _loadFailures.get(_failureKey(fileId, exactFailure.identity));
            if (isActiveSessionReady() && (currentFailure !== exactFailure || _currentSessionFileId !== fileId)) {
                if (currentFailure === exactFailure) _loadFailures.delete(_failureKey(fileId, exactFailure.identity));
                return { status: 'confirmed', fileId: _currentSessionFileId, activationToken: getSessionActivationToken(), bodyInstalled: true };
            }
            if (getChatStorageIdentity() !== exactFailure.identity) return { status: 'stale' };
            return { status: currentFailure === exactFailure ? 'unavailable' : 'stale', fileId: _currentSessionFileId };
        });
    }
    const record = _uncertainWrites.get(fileId);
    if (!record || !_recordMatches(record, fileId) || _closedFiles.has(fileId)) return Promise.resolve({ status: 'clear' });
    const recoveryIdentity = getChatStorageIdentity(), recoveryGeneration = _initGeneration;
    const recoveryCurrent = () => recoveryGeneration === _initGeneration && recoveryIdentity === getChatStorageIdentity() && _recordMatches(record, fileId);
    if (_recoveryRuns.has(fileId)) return _recoveryRuns.get(fileId);
    const previous = _fileWrites.get(fileId) || Promise.resolve();
    const turn = previous.catch(() => false).then(async () => {
        if (_closedFiles.has(fileId) || _uncertainWrites.get(fileId) !== record || !recoveryCurrent()) return { status: 'clear' };
        const remote = await _readRecoveryFile(fileId);
        if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
        if (remote.kind === 'unavailable') { record.status = 'unavailable'; return { status: record.status }; }
        const candidate = remote.kind === 'file' && _sameCandidateBody(remote.payload, record.candidate);
        const candidateOperation = candidate && _retireAmbiguousCandidates(fileId, remote.payload);
        const acknowledgedPredecessor = remote.kind === 'file' &&
            (_confirmAmbiguousCandidate(fileId, remote.payload) || _retireAmbiguousCandidates(fileId, remote.payload));
        const remoteFingerprint = remote.kind === 'file' ? await _payloadFingerprint(remote.payload) : null;
        if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
        const base = record.base && ((remote.kind === 'missing' && record.base.kind === 'missing') ||
            (remote.kind === 'file' && record.base.kind === 'file' && remoteFingerprint && remoteFingerprint === record.base.fingerprint));
        // A rejected fetch has no response proving whether the host received the
        // body. Exact trusted-base equality is the only condition that permits
        // replaying the same file ID in this tab.
        const rejectedAttempt = _preResponseFailures.get(fileId);
        const rejectedMatchesCandidate = rejectedAttempt && _sameAttemptBody(rejectedAttempt.payload, record.candidate);
        const successor = _saveQueue.get(fileId);
        const successorDiffers = successor && !_sameAttemptBody(successor.payload, rejectedAttempt?.payload);
        const exactPreResponseAttempt = base && rejectedMatchesCandidate && _retirePreResponseAttempt(fileId, record.candidate);
        if (exactPreResponseAttempt && successorDiffers) {
            // Replay only the exact body rejected before a response. A later
            // queued edit is held for a separate turn so it cannot replace the
            // attempt identity or be sent ahead of the rejected predecessor.
            if (successor.timer) clearTimeout(successor.timer);
            successor.timer = null;
            _saveQueue.set(fileId, successor);
            const replayPayload = rejectedAttempt.payload;
            const replayed = await _saveSessionFileOutcome(fileId, replayPayload);
            if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
            if (replayed !== true) { record.status = 'unavailable'; return { status: record.status }; }
            const trustedReplay = await _trustedFile(replayPayload);
            if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
            record.base = trustedReplay;
            record.status = 'unsaved'; record.resolution = 'confirmed'; record.candidate = replayPayload;
            _trustedBases.set(fileId, trustedReplay);
            return { status: 'unsaved' };
        }
        if (_hasAmbiguousWrite(fileId) && !exactPreResponseAttempt) { record.status = 'unavailable'; return { status: record.status }; }
        if (!candidate && !candidateOperation && !acknowledgedPredecessor && !base) {
            record.status = 'conflict';
            const identity = getChatStorageIdentity(), failureKey = _failureKey(fileId, identity);
            _loadFailures.set(failureKey, { kind: 'conflict', identity, chatId: record.chatId, owner: _copyPayload(record.owner),
                draft: { _version: 4, chat_id_reference: record.chatId, bucket: _snapshotBucket(record.bucket) }, newerServerRevision: true });
            return { status: record.status };
        }
        if (!record.resolution) {
            const pendingEvent = record.session.promptProposalEvents.find(item => item?.id === record.proposal.id && item.status === 'pending');
            if (pendingEvent) delete pendingEvent.persistence;
            if (candidate) record.reconcile();
            record.resolution = candidate || candidateOperation || acknowledgedPredecessor ? 'confirmed' : 'pending';
        }
        let trusted = remote.kind === 'file' ? { kind: 'file', fingerprint: remoteFingerprint } : { kind: 'missing' };
        let serverBucket = remote.kind === 'file' ? JSON.stringify(remote.payload.bucket) : null;
        // Keep this per-file turn until the latest live bucket is acknowledged.
        while (true) {
            if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
            const bucket = _snapshotBucket(record.bucket);
            const rejection = _projectRecoveredJournalRejection(record, bucket);
            if (serverBucket === JSON.stringify(bucket)) {
                if (rejection) {
                    delete rejection.entry.persistence;
                    delete rejection.entry.outcomeUnconfirmed;
                    Object.assign(rejection.entry, rejection.result);
                }
                break;
            }
            const latest = { _version: 4, file_id: fileId, owner: _copyPayload(record.owner), chat_id_reference: record.chatId,
                updated_at: Date.now(), bucket };
            if (!_canAdmitWrite(record.owner, record.chatId, fileId)) {
                record.status = 'unsaved'; record.capacityBlocked = true;
                const old = _saveQueue.get(fileId); if (old) clearTimeout(old.timer);
                _saveQueue.set(fileId, { timer: null, payload: latest, bucketRef: record.bucket });
                return { status: 'unsaved' };
            }
            record.base = trusted;
            record.candidate = latest;
            const success = await _saveSessionFileOutcome(fileId, latest);
            if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
            if (success !== true) {
                record.status = 'unsaved';
                const old = _saveQueue.get(fileId); if (old) clearTimeout(old.timer);
                _saveQueue.set(fileId, { timer: null, payload: latest, bucketRef: record.bucket });
                if (_currentSessionFileId === fileId) toastr.warning('The latest session changes are not saved. Retry or export this RAM-only draft before reload or tab close, when it may be lost.', EXT_DISPLAY, { timeOut: 15000 });
                return { status: 'unsaved' };
            }
            trusted = await _trustedFile(latest);
            serverBucket = JSON.stringify(latest.bucket);
        }
        if (_closedFiles.has(fileId) || !recoveryCurrent()) return { status: 'clear' };
        _trustedBases.set(fileId, trusted);
        const reservation = _reservations.get(fileId);
        if (reservation && trusted.kind === 'file') { reservation.onDisk = true; _publishReservation(fileId); }
        _uncertainWrites.delete(fileId);
        const queued = _saveQueue.get(fileId); if (queued) clearTimeout(queued.timer);
        _saveQueue.delete(fileId);
        return { status: record.resolution, fileId, activationToken: getSessionActivationToken(), bodyInstalled: true };
    });
    _fileWrites.set(fileId, turn);
    const complete = turn.finally(() => {
        if (_fileWrites.get(fileId) === turn) _fileWrites.delete(fileId);
        if (_recoveryRuns.get(fileId) === complete) _recoveryRuns.delete(fileId);
    });
    _recoveryRuns.set(fileId, complete);
    return complete;
}

/** Explicitly attach a selected existing file after strict owner/chat/file validation. */
export async function attachExistingSessionFile(fileId) {
    const ctx = SillyTavern.getContext(), identity = getChatStorageIdentity(ctx), generation = _initGeneration;
    const owner = _owner(ctx), chatId = _currentChatId(ctx), previous = _currentSessionFileId;
    if (!owner || !chatId || chatId === 'default' || !ctx.chatMetadata || !SESSION_FILE_RE.test(fileId) || /[\\/]/.test(fileId)) return { status: 'invalid' };
    const pointer = ctx.chatMetadata.st_copilot;
    if (pointer?.format === 'v4' && pointer.chat_id === chatId && pointer.file_id !== fileId) return { status: 'conflict' };
    const targetBucket = _inMemoryBucket, targetSnapshot = JSON.stringify(targetBucket);
    const targetReservation = _reservations.get(previous);
    const idleFile = id => !_fileWrites.has(id) && !_saveQueue.has(id) && !_uncertainWrites.has(id) && !_hasAmbiguousWrite(id) && !_closedFiles.has(id);
    const idle = () => idleFile(previous) && idleFile(fileId);
    const valid = () => generation === _initGeneration && identity === getChatStorageIdentity() && previous === _currentSessionFileId &&
        targetBucket === _inMemoryBucket && JSON.stringify(_inMemoryBucket) === targetSnapshot &&
        _reservations.get(previous) === targetReservation && idle();
    if (!valid() || (!_blockedLoad && _bucketHasContent(_inMemoryBucket))) return { status: 'conflict' };
    const loaded = await readSessionFile(fileId, { expectedOwner: owner, expectedChatId: chatId, requireExactIdentity: true });
    if (!valid()) return { status: 'stale' };
    if (loaded.kind === 'conflict') {
        // A rejected Data Maid candidate must not replace a validated parent
        // recovery binding in a branched chat. The parent remains read-only.
        const existing = _loadFailures.get(_failureKey(previous, identity));
        if (_blockedLoad?.fileId === previous && ['copy', 'ownerless'].includes(existing?.kind)) return { status: 'conflict' };
        _loadFailures.set(_failureKey(fileId, identity), { kind: 'conflict', identity, chatId, owner: _copyPayload(owner) });
        _blockedLoad = { fileId, identity }; _currentSessionFileId = fileId; _bucketChatId = chatId;
        _loadedChatIdentity = identity; _inMemoryBucket = _emptyBucket(); _fileOnDisk = false;
        return { status: 'conflict' };
    }
    if (loaded.kind !== 'file') return { status: 'unavailable' };
    if (!_hasAttachCapacity(owner, chatId, fileId, previous, targetBucket)) return { status: 'capacity' };
    const trusted = await _trustedFile(loaded.payload);
    if (!valid()) return { status: 'stale' };
    const current = SillyTavern.getContext();
    current.chatMetadata.st_copilot = { format: 'v4', file_id: fileId, chat_id: chatId };
    const linked = getChatStorageIdentity(current);
    _rememberPendingLink(current, { owner, chatId, fileId, expectedIdentity: identity, generation: _activationGeneration });
    _reservations.delete(previous); _trustedBases.delete(previous); _fileOwners.delete(previous);
    _fileOwners.set(fileId, owner); _trustedBases.set(fileId, trusted);
    _reservations.set(fileId, { identity: linked, chatId, onDisk: true, bucket: loaded.payload.bucket, activeExisting: true });
    _activationGeneration++; _activationKey = linked;
    _applyLoadedState({ fileId, bucket: loaded.payload.bucket, onDisk: true, chatId, identity: linked });
    _requestMetadataSave(current);
    return { status: 'link-unconfirmed', fileId };
}

/** Revalidate an ACKed file and request the same chat link again; host save has no durable ACK. */
async function _retryPendingChatLink() {
    const ctx = SillyTavern.getContext(), key = _linkKey(ctx), record = _currentPendingLink(ctx);
    if (!record || !_owner(ctx) || _currentChatId(ctx) !== record.chatId) return { status: 'stale' };
    const selectedPointer = ctx.chatMetadata?.st_copilot;
    if (record.sourceId && selectedPointer?.format === 'v4' && selectedPointer.file_id === record.sourceId &&
        selectedPointer.chat_id !== record.chatId) return { status: 'copy-choice-required' };
    const initial = getChatStorageIdentity(ctx), generation = _initGeneration, activation = _activationGeneration;
    const pointer = ctx.chatMetadata?.st_copilot;
    if (initial !== record.expectedIdentity && !(pointer?.format === 'v4' && pointer.file_id === record.fileId && pointer.chat_id === record.chatId)) return { status: 'conflict' };
    const targetFileId = _currentSessionFileId, targetBucket = _inMemoryBucket;
    const targetSnapshot = JSON.stringify(targetBucket), targetReservation = _reservations.get(targetFileId);
    const blockedAtStart = _blockedLoad, failureKey = _failureKey(record.fileId, initial), failureAtStart = _loadFailures.get(failureKey);
    if (targetFileId !== record.fileId && _bucketHasContent(targetBucket)) return { status: 'conflict' };
    const blockOnLinkConflict = (newerServerRevision = false) => {
        const failureKey = _failureKey(record.fileId, initial);
        const held = _pendingLinkHolds.get(key);
        const prior = _loadFailures.get(failureKey);
        const archived = _recoveryArchives.get(_archiveKey(record.owner, record.chatId, record.fileId));
        const currentReservation = _reservations.get(record.fileId);
        const recoveryBucket = _bucketHasContent(currentReservation?.bucket) ? currentReservation.bucket : _bucketHasContent(held?.bucket) ? held.bucket :
            _bucketHasContent(_uncertainWrites.get(record.fileId)?.bucket) ? _uncertainWrites.get(record.fileId).bucket :
                _bucketHasContent(_saveQueue.get(record.fileId)?.bucketRef) ? _saveQueue.get(record.fileId).bucketRef :
                    _bucketHasContent(targetBucket) ? targetBucket : _bucketHasContent(prior?.draft?.bucket) ? prior.draft.bucket : archived?.bucket || null;
        _loadFailures.set(failureKey, { ...(prior?.identity === initial ? prior : {}), kind: 'conflict', identity: initial,
            chatId: record.chatId, owner: _copyPayload(record.owner),
            draft: recoveryBucket ? { _version: 4, chat_id_reference: record.chatId, bucket: recoveryBucket } : prior?.draft || null,
            pendingLinkAck: record.fileAck === true,
            ...(newerServerRevision ? { newerServerRevision: true, preserveServer: true,
                base: _trustedBases.get(record.fileId) ? { ..._trustedBases.get(record.fileId) } : null } : {}) });
        if (loaded?.kind === 'missing') _loadFailures.get(failureKey).publishedPointerMissing = true;
        if (recoveryBucket) _archiveRecoveryDraft(record.owner, record.chatId, record.fileId, recoveryBucket, initial);
        _pendingLinkHolds.delete(key);
        record.readbackFailed = true;
        _blockedLoad = { fileId: record.fileId, identity: initial };
        _currentSessionFileId = record.fileId; _bucketChatId = record.chatId; _loadedChatIdentity = initial;
        _inMemoryBucket = _emptyBucket(); _fileOnDisk = false;
        return { status: 'conflict', fileId: record.fileId };
    };
    const idleFile = id => !_fileWrites.has(id) && !_saveQueue.has(id) && !_uncertainWrites.has(id) &&
        (!_hasAmbiguousWrite(id) || _preResponseFailures.has(id)) && !_closedFiles.has(id);
    const activeBinding = () => {
        const current = SillyTavern.getContext(), currentPointer = current.chatMetadata?.st_copilot;
        return _initGeneration === generation && _activationGeneration === activation &&
            _currentChatId(current) === record.chatId && JSON.stringify(_owner(current)) === JSON.stringify(record.owner) &&
            (getChatStorageIdentity(current) === initial || (currentPointer?.format === 'v4' && currentPointer.file_id === record.fileId && currentPointer.chat_id === record.chatId));
    };
    const stateValid = () => activeBinding() && _blockedLoad === blockedAtStart && _loadFailures.get(failureKey) === failureAtStart &&
        _currentSessionFileId === targetFileId && _inMemoryBucket === targetBucket && JSON.stringify(_inMemoryBucket) === targetSnapshot &&
        _reservations.get(targetFileId) === targetReservation && idleFile(record.fileId) && idleFile(targetFileId);
    const valid = () => stateValid() && _pendingLinks.get(key) === record;
    if (!valid()) return { status: 'conflict' };
    const loaded = await readSessionFile(record.fileId, { expectedOwner: record.owner, expectedChatId: record.chatId, requireExactIdentity: true });
    if (!valid()) return { status: 'stale' };
    if (loaded.kind === 'missing') return blockOnLinkConflict();
    if (loaded.kind === 'conflict') return blockOnLinkConflict();
    if (loaded.kind !== 'file') return { status: 'unavailable' };
    if (!_matchesOwner(loaded.payload, record.owner, record.chatId, record.fileId)) return blockOnLinkConflict();
    _retireAmbiguousCandidates(record.fileId, loaded.payload);
    const hold = _pendingLinkHolds.get(key), priorFailure = _loadFailures.get(failureKey);
    const archived = _recoveryArchives.get(_archiveKey(record.owner, record.chatId, record.fileId));
    const authoritativeBucket = _reservations.get(record.fileId)?.bucket || _saveQueue.get(record.fileId)?.bucketRef ||
        _uncertainWrites.get(record.fileId)?.bucket || hold?.bucket || priorFailure?.draft?.bucket || archived?.bucket;
    if (_bucketHasContent(authoritativeBucket) &&
        JSON.stringify(_snapshotBucket(loaded.payload.bucket)) !== JSON.stringify(_snapshotBucket(authoritativeBucket))) {
        if (hold?.fileId === record.fileId && hold.identity === record.expectedIdentity) _archivePendingLinkHold(key);
        blockOnLinkConflict(loaded.kind === 'file' && _matchesOwner(loaded.payload, record.owner, record.chatId, record.fileId));
        const recoveryFailure = _loadFailures.get(failureKey);
        return recoveryFailure?.pendingLinkAck ? _retryAckedPendingDraft(record.fileId, recoveryFailure) : { status: 'conflict', fileId: record.fileId };
    }
    if (hold?.fileId === record.fileId && hold.identity === record.expectedIdentity &&
        JSON.stringify(_snapshotBucket(loaded.payload.bucket)) === JSON.stringify(_snapshotBucket(hold.bucket))) _pendingLinkHolds.delete(key);
    const trusted = await _trustedFile(loaded.payload);
    if (!valid()) return { status: 'stale' };
    const observed = await _retireObservedPendingLink(ctx, record.fileId, stateValid);
    const current = SillyTavern.getContext();
    const sameAfterRecent = _initGeneration === generation && _currentChatId(current) === record.chatId &&
        JSON.stringify(_owner(current)) === JSON.stringify(record.owner) &&
        (getChatStorageIdentity(current) === initial || (current.chatMetadata?.st_copilot?.format === 'v4' &&
            current.chatMetadata.st_copilot.file_id === record.fileId && current.chatMetadata.st_copilot.chat_id === record.chatId));
    if (!sameAfterRecent || !stateValid()) return { status: 'stale' };
    if (!observed && !valid()) return { status: 'stale' };
    // Restore only this chat's in-memory pointer after the awaited host-list
    // probe. A helper resolution is not evidence that the header was saved.
    current.chatMetadata.st_copilot = { format: 'v4', file_id: record.fileId, chat_id: record.chatId };
    record.metadataRef = typeof WeakRef === 'function' ? new WeakRef(current.chatMetadata) : null;
    const linked = getChatStorageIdentity(current); _activationKey = linked;
    if (_currentSessionFileId !== record.fileId || !isActiveSessionReady()) {
        const previous = _currentSessionFileId;
        _reservations.delete(previous); _trustedBases.delete(previous); _fileOwners.delete(previous);
        _fileOwners.set(record.fileId, record.owner);
        _trustedBases.set(record.fileId, trusted);
        _applyLoadedState({ fileId: record.fileId, bucket: loaded.payload.bucket, onDisk: true, chatId: record.chatId, identity: linked });
    } else _loadedChatIdentity = linked;
    for (const [key, failure] of _loadFailures) {
        if (failure.destination === record.fileId && failure.chatId === record.chatId &&
            JSON.stringify(failure.owner) === JSON.stringify(record.owner) && !failure.draft && !failure.bucket) _loadFailures.delete(key);
    }
    return observed ? { status: 'confirmed', fileId: record.fileId, activationToken: getSessionActivationToken(), bodyInstalled: true }
        : { status: 'link-unconfirmed', fileId: record.fileId, activationToken: getSessionActivationToken(), bodyInstalled: true };
}

export function retryPendingChatLink() {
    const record = _currentPendingLink();
    if (!record) return Promise.resolve({ status: 'stale' });
    return _withPendingLinkRetryLease(record, () => _retryPendingChatLink(record));
}

/** Forget a currently linked file after a fresh direct 404 (or force-detach a blocked link), without deleting any file on disk. */
export async function forgetMissingSessionLink(fileId = _currentSessionFileId, { forceDetach = false } = {}) {
    const identity = getChatStorageIdentity(), generation = _initGeneration;
    const ctx = SillyTavern.getContext(), chatId = _currentChatId(ctx), owner = _owner(ctx);
    const failure = _loadFailures.get(_failureKey(fileId, identity));
    const pendingLink = _currentPendingLink(ctx);
    const reservation = _reservations.get(fileId);
    const pendingMissing = !!pendingLink && pendingLink.fileId === fileId && pendingLink.expectedIdentity === identity &&
        pendingLink.chatId === chatId && pendingLink.fileAck === true && JSON.stringify(pendingLink.owner) === JSON.stringify(owner) &&
        ((!reservation && !pendingLink.sourceId) || (reservation?.identity === identity && reservation.chatId === chatId && reservation.onDisk === true));
    const idle = () => !_saveQueue.has(fileId) && !_fileWrites.has(fileId) && !_uncertainWrites.has(fileId) &&
        !_hasAmbiguousWrite(fileId) && !_closedFiles.has(fileId);
    const pointerAtStart = ctx.chatMetadata?.st_copilot;
    const current = () => generation === _initGeneration && identity === getChatStorageIdentity() &&
        _blockedLoad?.fileId === fileId && _loadFailures.get(_failureKey(fileId, identity)) === failure &&
        JSON.stringify(_owner()) === JSON.stringify(owner) && _reservations.get(fileId) === reservation &&
        (ctx.chatMetadata?.st_copilot === pointerAtStart || JSON.stringify(ctx.chatMetadata?.st_copilot) === JSON.stringify(pointerAtStart)) && idle();
    const confirmedDeleted = failure?.deletedConfirmed === true;
    if (!owner || !current()) return { status: 'stale' };
    if (!forceDetach) {
        if ((!confirmedDeleted && !pendingMissing && !['conflict', 'unavailable'].includes(failure?.kind)) || (!confirmedDeleted && !pendingMissing &&
            (ctx.chatMetadata?.st_copilot?.format !== 'v4' || ctx.chatMetadata.st_copilot.chat_id !== chatId ||
                ctx.chatMetadata.st_copilot.file_id !== fileId))) return { status: 'stale' };
        if (!confirmedDeleted) {
            let response;
            try { response = await fetch(_sessionFileUrl(fileId), { cache: 'no-store' }); } catch (_) { return { status: 'unavailable' }; }
            if (!current()) return { status: 'stale' };
            if (response.redirected || response.status !== 404) return { status: 'unavailable' };
        }
    }
    if (forceDetach && failure) {
        failure.freshStarted = true;
        failure.serverConflictResolved = true;
    }
    if (pendingMissing) {
        const holdKey = _linkKey(ctx), held = _pendingLinkHolds.get(holdKey);
        const sourceBucket = reservation?.bucket || (held?.fileId === fileId && held.identity === pendingLink.expectedIdentity ? held.bucket : null);
        const draft = sourceBucket ? { _version: 4, chat_id_reference: chatId, bucket: sourceBucket } : null;
        if (sourceBucket && !_archiveRecoveryDraft(owner, chatId, fileId, sourceBucket, identity)) return { status: 'archive-full', fileId };
        const recovery = failure || { kind: 'conflict', identity, chatId, owner: _copyPayload(owner), draft };
        recovery.kind = 'conflict'; recovery.identity = identity; recovery.chatId = chatId;
        recovery.owner = _copyPayload(owner); recovery.draft ||= draft;
        recovery.deletedConfirmed = true;
        recovery.freshStarted = true;
        recovery.serverConflictResolved = true;
        _loadFailures.set(_failureKey(fileId, identity), recovery);
    } else if (confirmedDeleted && failure) { failure.freshStarted = true; failure.serverConflictResolved = true; }
    if (!pendingMissing && failure?.draft?.bucket && !_archiveRecoveryDraft(owner, chatId, fileId, failure.draft.bucket, identity))
        return { status: 'archive-full', fileId };
    const freshId = _newFileId();
    if (!_hasRecoveryCapacity(owner, chatId, freshId)) return { status: 'archive-full', fileId };
    const freshKey = JSON.stringify([owner.type, owner.id, chatId, fileId]);
    const decisionId = JSON.stringify([freshKey, freshId]);
    _freshDecisions.set(freshKey, { decisionId, owner: _copyPayload(owner), chatId, sourceId: fileId, sourceIdentity: identity,
        sourceMeta: JSON.stringify(pointerAtStart || null), freshId, appliedGeneration: _activationGeneration + 1 });
    while (_freshDecisions.size > 64) _freshDecisions.delete(_freshDecisions.keys().next().value);
    _pendingLinks.delete(_linkKey(ctx)); _pendingLinkHolds.delete(_linkKey(ctx));
    const metadata = SillyTavern.getContext();
    metadata.chatMetadata.st_copilot = { format: 'cleared' };
    const nextIdentity = getChatStorageIdentity(metadata);
    _activationGeneration++; _activationKey = nextIdentity;
    _fileOwners.set(freshId, owner);
    _trustedBases.set(freshId, { kind: 'missing' });
    _reservations.set(freshId, { identity: nextIdentity, chatId });
    // Keep the recovery snapshot available for export after the explicit
    // Start fresh action; the new bucket gets its own identity and file ID.
    _applyLoadedState({ fileId: freshId, bucket: _emptyBucket(), onDisk: false, chatId, identity: nextIdentity });
    const saved = await _requestMetadataSave(metadata);
    return { status: saved ? 'cleared' : 'cleared-unconfirmed', fileId: freshId };
}

/** Explicit adoption of an ownerless source, or retry of a verified branch copy. */
export async function copyRecoverySession(fileId = _currentSessionFileId) {
    let failure = _loadFailures.get(_failureKey(fileId));
    if (!failure) {
        const current = SillyTavern.getContext(), identity = getChatStorageIdentity(current), owner = _owner(current), chatId = _currentChatId(current);
        const destinationMatch = [..._loadFailures.entries()].find(([key, candidate]) => {
            const sourceId = JSON.parse(key)[0], link = _pendingLinks.get(JSON.stringify([owner, chatId]));
            const exactPendingChild = link?.fileId === fileId && link.sourceId === sourceId && link.expectedIdentity === candidate.identity;
            return candidate.destination === fileId && (candidate.identity === identity || exactPendingChild) &&
                candidate.chatId === chatId && JSON.stringify(candidate.owner) === JSON.stringify(owner);
        });
        if (destinationMatch) {
            fileId = JSON.parse(destinationMatch[0])[0];
            failure = destinationMatch[1];
        }
    }
    const failureBindingCurrent = () => {
        const current = SillyTavern.getContext();
        const link = _pendingLinks.get(JSON.stringify([failure?.owner, failure?.chatId]));
        const pointer = current.chatMetadata?.st_copilot;
        const sameIdentity = failure?.identity === getChatStorageIdentity(current) ||
            (link?.fileId === failure?.destination && link?.sourceId === fileId && link.expectedIdentity === failure?.identity &&
                pointer?.format === 'v4' && pointer.file_id === failure.destination && pointer.chat_id === failure.chatId);
        return !!failure && failure.chatId === _currentChatId(current) && sameIdentity &&
            JSON.stringify(failure.owner) === JSON.stringify(_owner(current));
    };
    const sourceSelected = () => failureBindingCurrent();
    const activeContext = SillyTavern.getContext();
    if (failure?.kind === 'capacity' && failure.chatId === _currentChatId(activeContext) &&
        _sameOwner(failure.owner, _owner(activeContext)) && activeContext.chatMetadata?.st_copilot?.file_id === fileId)
        return { status: 'capacity' };
    if (!(failure?.acked || failure?.bucket || failure?.draft?.bucket) || (!failure.acked && !_validBucket(failure.bucket || failure.draft.bucket)) || !failure.owner || !['ownerless', 'copy'].includes(failure.kind) ||
        !sourceSelected()) {
        return { status: 'stale' };
    }
    if (!failure.sourceBinding) {
        const pointer = SillyTavern.getContext().chatMetadata?.st_copilot;
        failure.sourceBinding = { format: pointer?.format || null, fileId: pointer?.file_id || null, chatId: pointer?.chat_id || failure.chatId };
    }
    if (failure.running) return failure.running;
    const generation = _initGeneration;
    const valid = () => generation === _initGeneration && _loadFailures.get(_failureKey(fileId, failure.identity)) === failure &&
        sourceSelected() &&
        JSON.stringify(_owner()) === JSON.stringify(failure.owner);
    if (!failure.destination) {
        const sourceBucket = failure.bucket || failure.draft?.bucket;
        if (!sourceBucket) return { status: 'unavailable' };
        const destination = _newFileId();
        // The source draft is the authoritative full reference for this copy.
        // Acquire its destination slot before dispatching any upload.
        // The source and its pending destination represent the same full draft
        // until the copy is ACKed, so admission is keyed to the retained source
        // slot that the destination reservation aliases.
        if (!_hasRecoveryCapacity(failure.owner, failure.chatId, fileId)) return { status: 'capacity' };
        failure.destination = destination;
        failure.sourceChatId = failure.draft?.chat_id_reference || null;
        failure.bucket = sourceBucket;
        failure.draft = null;
        _fileOwners.set(failure.destination, failure.owner);
        _trustedBases.set(failure.destination, { kind: 'missing' });
        _reservations.set(failure.destination, { identity: failure.identity, chatId: failure.chatId, onDisk: false,
            bucket: sourceBucket, sourceId: fileId, sourceChatId: failure.sourceChatId, copyDestination: true });
    }
    const dest = failure.destination;
    failure.running = (async () => {
        if (!valid() || _closedFiles.has(dest)) return { status: 'stale' };
        let candidate = failure.candidate;
        let success = false;
        if (failure.acked) {
            const remote = await _readRecoveryFile(dest);
            if (!valid() || _closedFiles.has(dest)) return { status: 'stale' };
            if (remote.kind !== 'file' || remote.payload.chat_id_reference !== failure.chatId ||
                !failure.ackFingerprint || await _payloadFingerprint(remote.payload) !== failure.ackFingerprint) return { status: 'conflict' };
            candidate = remote.payload;
            success = true;
        } else if (candidate) {
            const remote = await _readRecoveryFile(dest);
            if (!valid() || _closedFiles.has(dest)) return { status: 'stale' };
            if (remote.kind === 'file') {
                if (JSON.stringify(remote.payload) !== JSON.stringify(candidate)) return { status: 'conflict' };
                _confirmAmbiguousCandidate(dest, remote.payload);
                success = true;
            } else if (remote.kind !== 'missing' || _hasAmbiguousWrite(dest)) return { status: 'unavailable' };
        }
        if (!success) {
            candidate = { _version: 4, chat_id_reference: failure.chatId, updated_at: Date.now(), bucket: failure.bucket };
            failure.candidate = candidate;
            if (!valid() || _closedFiles.has(dest)) return { status: 'stale' };
            const upload = _saveSessionFileOutcome(dest, candidate, false, true);
            // _saveSessionFileOutcome snapshots candidate.bucket synchronously;
            // make every recovery index refer to that same authoritative body.
            failure.bucket = candidate.bucket;
            const destinationReservation = _reservations.get(dest);
            if (destinationReservation) destinationReservation.bucket = failure.bucket;
            success = await upload;
            if (success === null) {
                const remote = await _readRecoveryFile(dest);
                if (remote.kind === 'file' && JSON.stringify(remote.payload) === JSON.stringify(candidate)) {
                    _confirmAmbiguousCandidate(dest, remote.payload); success = true;
                }
            }
        }
        if (success !== true || _hasAmbiguousWrite(dest)) return { status: 'unavailable' };
        // Upload ACK belongs to this source operation even if the user switched chats.
        // Keep only a digest and destination for an explicit retry in the source chat.
        failure.acked = true;
        failure.bucket = null;
        failure.draft = null;
        failure.candidate = null;
        failure.ackFingerprint ||= await _payloadFingerprint(candidate);
        const pendingKey = JSON.stringify([failure.owner, failure.chatId]);
        // Another selected file may have published its own pending link while
        // this upload was in flight. Its retry must retain priority.
        const selectedLink = _pendingLinks.get(pendingKey);
        if (!_closedFiles.has(dest) && (!selectedLink || selectedLink.fileId === dest)) _rememberPendingLinkByKey(pendingKey, {
            owner: failure.owner, chatId: failure.chatId, fileId: dest, expectedIdentity: failure.identity,
            sourceId: fileId, sourceChatId: failure.sourceChatId, sourceKind: failure.sourceKind || null,
            sourceKey: failure.sourceKey || null, sourceSlot: failure.sourceSlot || null,
        });
        else if (selectedLink?.fileId !== dest) {
            // This ACK belongs to an older copy choice. Retire its compact
            // source/destination hint without disturbing the newer selected link.
            if (_loadFailures.get(_failureKey(fileId, failure.identity)) === failure) _loadFailures.delete(_failureKey(fileId, failure.identity));
            const destinationReservation = _reservations.get(dest);
            if (destinationReservation?.copyDestination && destinationReservation.sourceId === fileId) destinationReservation.onDisk = true;
            if (destinationReservation?.copyDestination && destinationReservation.sourceId === fileId &&
                !_fileWrites.has(dest) && !_saveQueue.has(dest) && !_uncertainWrites.has(dest) &&
                !_pendingLinkBusy({ fileId: dest }) && dest !== _currentSessionFileId) {
                _reservations.delete(dest);
                _trustedBases.delete(dest);
                _fileOwners.delete(dest);
            }
        }
        if (!valid() || _closedFiles.has(dest)) return { status: 'stale' };
        const trusted = await _trustedFile(candidate);
        if (!valid() || _closedFiles.has(dest)) return { status: 'stale' };
        _trustedBases.set(dest, trusted);
        const destinationIdentity = getChatStorageIdentity();
        _reservations.set(dest, { identity: destinationIdentity, chatId: failure.chatId, onDisk: true, bucket: candidate.bucket,
            sourceId: fileId, sourceChatId: failure.sourceChatId, sourceKind: failure.sourceKind, sourceKey: failure.sourceKey, sourceSlot: failure.sourceSlot,
            copyDestination: true });
        _applyLoadedState({ fileId: dest, bucket: candidate.bucket, onDisk: true, chatId: failure.chatId, identity: destinationIdentity });
        _publishReservation(dest);
        // The destination is ACKed. Keep only identity for metadata retry; the active bucket owns the transcript.
        failure.bucket = null;
        failure.draft = null;
        failure.candidate = null;
        return { status: 'confirmed', fileId: dest, activationToken: getSessionActivationToken(), bodyInstalled: true };
    })().then(result => {
        if (result?.status === 'stale' && failure.acked) {
            const reservation = _reservations.get(failure.destination);
            if (reservation?.copyDestination && !_fileWrites.has(failure.destination) && !_saveQueue.has(failure.destination) &&
                !_uncertainWrites.has(failure.destination) && !_hasAmbiguousWrite(failure.destination) &&
                failure.destination !== _currentSessionFileId) {
                reservation.onDisk = true;
                reservation.bucket = null;
            }
        }
        return result;
    }).finally(() => { failure.running = null; });
    return failure.running;
}

/** Copy a paused draft so it can be exported before opening the server version. */
export function getUncertainSessionDraft(fileId = _currentSessionFileId) {
    const candidate = _uncertainWrites.get(fileId);
    const record = _recordMatches(candidate, fileId) ? candidate : null;
    const old = _closedDrafts.get(fileId);
    const closed = _recordMatches(old, fileId) ? old : null;
    const currentParts = _loadedChatIdentity ? JSON.parse(_loadedChatIdentity).slice(0, 3) : [];
    const sameCurrentBinding = value => value?.chatId && value.owner &&
        JSON.stringify(currentParts) === JSON.stringify([value.owner.type, value.owner.id, value.chatId]);
    const failure = _loadFailures.get(_failureKey(fileId)) || [..._loadFailures.entries()].find(([key, value]) =>
        JSON.parse(key)[0] === fileId && value.deletedConfirmed && sameCurrentBinding(value))?.[1];
    if ((failure?.identity === _loadedChatIdentity || (failure?.deletedConfirmed && sameCurrentBinding(failure))) &&
        (failure.draft || failure.bucket)) return _copyPayload(failure.draft || { _version: 4, chat_id_reference: failure.chatId, bucket: failure.bucket });
    const pending = [..._pendingLinks.entries()].find(([, value]) => value.fileId === fileId && sameCurrentBinding(value));
    return record ? { _version: 4, chat_id_reference: record.chatId, bucket: _copyPayload(record.bucket) } : closed ? { _version: 4, chat_id_reference: closed.chatId, bucket: _copyPayload(closed.bucket) } :
        pending && _pendingLinkHolds.get(pending[0])?.bucket ? { _version: 4, chat_id_reference: pending[1].chatId, bucket: _copyPayload(_pendingLinkHolds.get(pending[0]).bucket) } : null;
}

/** Read an ACKed copy's source only when the user explicitly exports it. */
export async function readPendingLinkSource(fileId = _currentSessionFileId) {
    const record = _currentPendingLink();
    const identity = getChatStorageIdentity();
    if (!record?.sourceId || record.sourceId !== fileId || record.expectedIdentity !== identity ||
        JSON.stringify(record.owner) !== JSON.stringify(_owner())) return null;
    const source = record.sourceKind === 'settings'
        ? { kind: 'file', payload: { bucket: getSettings().sessions?.[record.sourceKey]?.[record.sourceSlot] } }
        : await readSessionFile(fileId, { legacy: true });
    if (_currentPendingLink() !== record || getChatStorageIdentity() !== identity || source.kind !== 'file' || !_validBucket(source.payload.bucket)) return null;
    const payload = source.payload;
    if (_contradictsIdentity(payload, record.owner, record.sourceChatId || record.chatId, fileId)) return null;
    if (record.sourceChatId && payload.chat_id_reference !== record.sourceChatId) return null;
    return _copyPayload(payload);
}

/** Explicitly open the server version after a conflict, retaining the caller's exported draft. */
export async function openUncertainServerSession(fileId = _currentSessionFileId) {
    const record = _uncertainWrites.get(fileId);
    if (!record || !_recordMatches(record, fileId) || _closedFiles.has(fileId) || _hasAmbiguousWrite(fileId) || record.status !== 'conflict' || fileId !== _currentSessionFileId || !isActiveSessionReady()) return false;
    const generation = _initGeneration;
    if (_recoveryRuns.has(fileId)) await _recoveryRuns.get(fileId);
    if (_fileWrites.has(fileId)) await _fileWrites.get(fileId);
    if (_closedFiles.has(fileId) || _initGeneration !== generation || _uncertainWrites.get(fileId) !== record) return false;
    const identity = _loadedChatIdentity;
    const activeBucket = _inMemoryBucket;
    const activeSnapshot = _snapshotBucket(activeBucket), activeLocal = JSON.stringify(activeSnapshot);
    const queued = _saveQueue.get(fileId);
    const reservation = _reservations.get(fileId);
    // The user can keep editing after a conflict is discovered. Preserve the
    // latest active draft (including a queued delete/edit) before explicitly
    // opening the remote revision; the original uncertain candidate may be
    // older than the draft the user is looking at now.
    if (!_validBucket(activeSnapshot)) return false;
    if (queued?.bucketRef && (queued.bucketRef !== activeBucket ||
        JSON.stringify(_snapshotBucket(queued.bucketRef)) !== activeLocal)) return false;
    const recoveryBucket = _bucketHasContent(activeSnapshot) ? activeSnapshot : _snapshotBucket(record.candidate?.bucket || record.bucket);
    const local = JSON.stringify(recoveryBucket);
    const holdKey = JSON.stringify([record.owner, record.chatId]), hold = _pendingLinkHolds.get(holdKey);
    if (!_archiveRecoveryDraft(record.owner, record.chatId, fileId, recoveryBucket, identity)) return false;
    record.bucket = recoveryBucket;
    if (record.candidate?.bucket) record.candidate = { ...record.candidate, bucket: recoveryBucket };
    const failureBeforeRead = _loadFailures.get(_failureKey(fileId, identity));
    if (failureBeforeRead?.identity === identity && failureBeforeRead.chatId === record.chatId &&
        _sameOwner(failureBeforeRead.owner, record.owner)) {
        failureBeforeRead.draft = { _version: 4, chat_id_reference: record.chatId, bucket: recoveryBucket };
    }
    _openServerReads.add(fileId);
    let remote, trusted;
    try {
        remote = await _readRecoveryFile(fileId);
        if (remote.kind !== 'file' || !_matchesOwner(remote.payload, _fileOwners.get(fileId), record.chatId, fileId) ||
            _closedFiles.has(fileId) || _initGeneration !== generation || _uncertainWrites.get(fileId) !== record || _currentSessionFileId !== fileId ||
            _loadedChatIdentity !== identity || !isActiveSessionReady() || _inMemoryBucket !== activeBucket ||
            JSON.stringify(_snapshotBucket(_inMemoryBucket)) !== activeLocal ||
            JSON.stringify(record.bucket) !== local) return false;
        trusted = await _trustedFile(remote.payload);
        if (_closedFiles.has(fileId) || _initGeneration !== generation || _uncertainWrites.get(fileId) !== record || _currentSessionFileId !== fileId ||
            _loadedChatIdentity !== identity || !isActiveSessionReady() || _inMemoryBucket !== activeBucket ||
            JSON.stringify(_snapshotBucket(_inMemoryBucket)) !== activeLocal ||
            JSON.stringify(record.bucket) !== local) return false;
    } finally { _openServerReads.delete(fileId); }
    if (queued) clearTimeout(queued.timer);
    _saveQueue.delete(fileId);
    _uncertainWrites.delete(fileId);
    _ambiguousWrites.delete(fileId);
    if (reservation && _reservations.get(fileId) === reservation &&
        (!reservation.bucket || JSON.stringify(_snapshotBucket(reservation.bucket)) === local)) _reservations.delete(fileId);
    if (hold?.fileId === fileId && hold.identity === identity && JSON.stringify(_snapshotBucket(hold.bucket)) === local)
        _pendingLinkHolds.delete(holdKey);
    const failure = _loadFailures.get(_failureKey(fileId, identity));
    if (failure?.identity === identity && failure.chatId === record.chatId && JSON.stringify(failure.owner) === JSON.stringify(record.owner))
        _loadFailures.delete(_failureKey(fileId, identity));
    const closed = _closedDrafts.get(fileId);
    if (closed?.chatId === record.chatId && JSON.stringify(closed.owner) === JSON.stringify(record.owner) &&
        JSON.stringify(_snapshotBucket(closed.bucket)) === local) _closedDrafts.delete(fileId);
    _trustedBases.set(fileId, trusted);
    _activationGeneration++;
    _reservations.set(fileId, { identity, chatId: record.chatId, onDisk: true, bucket: remote.payload.bucket, activeExisting: true });
    _applyLoadedState({ fileId, bucket: remote.payload.bucket, onDisk: true, chatId: record.chatId, identity });
    return true;
}

function _emptyBucket() { return { activeSessionId: null, sessions: [] }; }

function _applyLoadedState({ fileId, bucket, onDisk, chatId, identity }) {
    _blockedLoad = null;
    if (fileId && !_loadFailures.get(_failureKey(fileId))?.draft && !_loadFailures.get(_failureKey(fileId))?.bucket) _loadFailures.delete(_failureKey(fileId));
    _currentSessionFileId = fileId;
    _fileOnDisk = !!onDisk;
    _bucketChatId = chatId;
    _loadedChatIdentity = identity;
    _inMemoryBucket = bucket && typeof bucket === 'object' ? bucket : _emptyBucket();
    // Once a healthy exact body is persisted and the user leaves its chat,
    // keep only the compact reservation needed to reopen the file. Any queued,
    // in-flight or ambiguous revision keeps the authoritative bucket reference.
    for (const [id, reservation] of _reservations) {
        if (id === fileId || !reservation.onDisk || !reservation.bucket || _proposalWrites.has(id) ||
            _saveQueue.has(id) || _fileWrites.has(id) || _uncertainWrites.has(id) || _hasAmbiguousWrite(id)) continue;
        reservation.bucket = null;
    }
    for (const [id, reservation] of _reservations) {
        if (id !== fileId && !reservation.onDisk && !_bucketHasContent(reservation.bucket) && !_saveQueue.has(id) && !_fileWrites.has(id) && !_uncertainWrites.has(id) && !_hasAmbiguousWrite(id) && !_copyDestinationNeeded(id)) {
            _reservations.delete(id); _trustedBases.delete(id); _fileOwners.delete(id);
        }
    }
    for (const id of _trustedBases.keys()) {
        if (_trustedBases.size <= MAX_RECOVERY_SLOTS && _reservations.size <= MAX_RECOVERY_SLOTS && _fileOwners.size <= MAX_RECOVERY_SLOTS) break;
        if (id !== fileId && !_reservations.has(id) && !_fileWrites.has(id) && !_saveQueue.has(id) &&
            !_uncertainWrites.has(id) && !_hasAmbiguousWrite(id) && !_closedFiles.has(id) && !_copyDestinationNeeded(id)) {
            _trustedBases.delete(id); _fileOwners.delete(id);
        }
    }
    for (const [id, reservation] of _reservations) {
        if (_reservations.size <= MAX_RECOVERY_SLOTS) break;
        if (id !== fileId && reservation.onDisk && !reservation.bucket && !_fileWrites.has(id) && !_saveQueue.has(id) &&
            !_uncertainWrites.has(id) && !_hasAmbiguousWrite(id) && !_closedFiles.has(id) && !_copyDestinationNeeded(id)) {
            _reservations.delete(id); _trustedBases.delete(id); _fileOwners.delete(id);
        }
    }
    for (const id of _trustedBases.keys()) {
        if (id !== fileId && !_reservations.has(id) && !_saveQueue.has(id) && !_fileWrites.has(id) && !_uncertainWrites.has(id) && !_hasAmbiguousWrite(id) && !_closedFiles.has(id) && !_copyDestinationNeeded(id)) { _trustedBases.delete(id); _fileOwners.delete(id); }
    }
    for (const [key, failure] of _loadFailures) if (!failure.destination && !failure.running && !failure.deletedConfirmed &&
        !_isUnresolvedServerConflict(failure) && failure.identity !== identity) _loadFailures.delete(key);
    if (!Array.isArray(_inMemoryBucket.sessions)) _inMemoryBucket.sessions = [];
    for (const session of _inMemoryBucket.sessions) if (session && typeof session === 'object') _knownSessions.add(session);
    if (_inMemoryBucket.activeSessionId === undefined) _inMemoryBucket.activeSessionId = null;
}

// Older v4 writers omitted the file owner. Only a direct persisted chat link
// and matching legacy chat reference qualify for automatic copy-on-upgrade.
async function checkDirectLegacyLink(ctx, owner, chatId, fileId) {
    try {
        const response = await fetch('/api/chats/recent', { method: 'POST', cache: 'no-store',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ metadata: true }) });
        if (!response.ok || response.redirected) return 'unavailable';
        const chats = await response.json();
        if (!Array.isArray(chats)) return 'unavailable';
        const links = chats.filter(chat => chat?.chat_metadata?.st_copilot?.file_id === fileId);
        if (links.length === 0) return 'unavailable';
        if (links.length > 1) return 'ambiguous';
        const [link] = links;
        const pointer = link.chat_metadata.st_copilot;
        return pointer.format === 'v4' && pointer.chat_id === chatId &&
            link.file_name === chatId + '.jsonl' &&
            (owner.type === 'group' ? String(link.group ?? '') === owner.id : link.avatar === owner.id)
            ? 'verified' : 'ambiguous';
    } catch { return 'unavailable'; }
}

async function hasDirectLegacyLink(ctx, owner, chatId, fileId) {
    return (await checkDirectLegacyLink(ctx, owner, chatId, fileId)) === 'verified';
}

export async function initChatBucket({ forceReset = false, expectedStorage = null, allowPublishedPointerRetry = false } = {}) {
    if (expectedStorage && !isChatStorageBindingCurrent(expectedStorage)) return { status: 'stale' };
    const gen = ++_initGeneration;
    const ctx = SillyTavern.getContext();
    const chatId = _currentChatId(ctx);
    const { charId } = getBindingKey();
    const identity = getChatStorageIdentity(ctx);
    for (const [key, failure] of _loadFailures) if (failure.identity !== identity && !failure.destination && !failure.running &&
        !failure.deletedConfirmed && !_isUnresolvedServerConflict(failure)) _loadFailures.delete(key);
    if (forceReset || identity !== _activationKey) { _activationGeneration++; _activationKey = identity; }
    const meta = ctx.chatMetadata?.st_copilot;
    const noChat = !chatId || chatId === 'default' || !ctx.chatMetadata;
    const currentContext = (expected = identity) => {
        const current = SillyTavern.getContext();
        return gen === _initGeneration && getChatStorageIdentity(current) === expected ? current : null;
    };
    const superseded = () => !currentContext();
    const blockLoad = (fileId, kind, draft = null, source = null, notify = true, reason = '') => {
        const capacityDenied = !!draft?.bucket && !_hasRecoveryCapacity(_owner(ctx), chatId, fileId);
        if (capacityDenied) {
            // The source remains linked on the host, so do not retain a 65th
            // duplicate RAM snapshot. Leave this chat blocked with a retryable
            // capacity notice until an existing recovery slot is freed.
            kind = 'capacity'; draft = null;
        }
        const previous = _loadFailures.get(_failureKey(fileId));
        _loadFailures.set(_failureKey(fileId, identity), previous?.identity === identity && (previous.kind === kind || previous.destination) ? previous : { kind, identity, chatId, owner: _owner(ctx), draft: draft || (!capacityDenied && previous?.identity === identity ? previous.draft || null : null),
            sourceKind: source?.kind || null, sourceKey: source?.key || null, sourceSlot: source?.slot || null,
            deletedConfirmed: previous?.identity === identity && previous.deletedConfirmed === true });
        _blockedLoad = { fileId, identity };
        _currentSessionFileId = fileId; _bucketChatId = chatId; _loadedChatIdentity = identity;
        _inMemoryBucket = _emptyBucket(); _fileOnDisk = false;
        _dbgAdd('STORAGE_LOAD_BLOCKED', {
            fileId, kind, reason: reason || kind, chatId,
            metaFormat: meta?.format || null, metaFileId: meta?.file_id || null, metaChatId: meta?.chat_id || null,
            owner: _owner(ctx),
        });
        if (notify || capacityDenied) toastr.warning(kind === 'ownerless'
            ? 'Session storage from an older or different Copilot build was found; ownership cannot be verified. Open Sessions → Session files and use Copy into this chat to open it here. The original is kept.'
            : kind === 'copy'
                ? 'This branch still points to its parent session file. Open Sessions → Session files to retry copying it into this branch.'
                : 'Session storage could not be loaded. The original file remains linked. Open Sessions → Session files to retry.', EXT_DISPLAY, { timeOut: 15000 });
    };
    const autoForkPayload = async (sourceFileId, sourcePayload, source = null, reason = 'auto-fork') => {
        blockLoad(sourceFileId, 'copy', sourcePayload, source, false, reason);
        if (getSessionRecoveryStatus()?.status === 'load-copy') {
            const result = await copyRecoverySession(sourceFileId);
            if (!result?.bodyInstalled && !superseded()) {
                toastr.warning('Could not automatically copy sessions into this chat. Open Sessions → Session files to retry.', EXT_DISPLAY, { timeOut: 15000 });
            }
            return result;
        }
        return null;
    };
    const startFreshOnMissing = (missingFileId, reason) => {
        const freshId = _newFileId();
        if (!_hasRecoveryCapacity(_owner(ctx), chatId, freshId)) {
            blockLoad(missingFileId, 'capacity', null, null, true, reason);
            return { status: 'capacity' };
        }
        const current = currentContext();
        if (!current?.chatMetadata) return;
        current.chatMetadata.st_copilot = { format: 'cleared' };
        const nextIdentity = getChatStorageIdentity(current);
        _activationGeneration++;
        _activationKey = nextIdentity;
        _fileOwners.set(freshId, _owner(current));
        _trustedBases.set(freshId, { kind: 'missing' });
        _reservations.set(freshId, { identity: nextIdentity, chatId, onDisk: false, bucket: _emptyBucket() });
        _applyLoadedState({ fileId: freshId, bucket: _emptyBucket(), onDisk: false, chatId, identity: nextIdentity });
        _requestMetadataSave(current);
        _dbgAdd('STORAGE_MISSING_AUTO_FRESH', { missingFileId, freshId, chatId, reason });
        return { status: 'cleared', fileId: freshId };
    };

    // Reinitialization cannot turn a published-pointer 404 into a writable
    // cached reservation. Only the explicit Start fresh path may detach it.
    if (!forceReset && !allowPublishedPointerRetry && meta?.format === 'v4' && meta.chat_id === chatId &&
        ((_blockedLoad?.identity === identity && _blockedLoad.fileId === meta.file_id &&
            _loadFailures.get(_failureKey(meta.file_id, identity))?.publishedPointerMissing === true &&
            !_loadFailures.get(_failureKey(meta.file_id, identity))?.freshStarted) ||
            _isUnresolvedServerConflict(_findServerConflict(meta.file_id, _owner(ctx), chatId)) ||
            _loadFailures.get(_failureKey(meta.file_id, identity))?.newerServerRevision === true)) return { status: 'conflict', fileId: meta.file_id };


    // ── Clear All Sessions ────────────────────────────────────────────────
    if (forceReset) {
        const copying = _blockedLoad?.identity === identity && _loadFailures.get(_failureKey(_blockedLoad.fileId, identity));
        if (copying?.destination) {
            _closedFiles.add(copying.destination);
            if (copying.running) await copying.running;
            if (superseded()) return { status: 'unconfirmed' };
            _closedFiles.delete(copying.destination);
            const failedDestination = copying.destination;
            _reservations.delete(failedDestination);
            _fileOwners.delete(copying.destination);
            _trustedBases.delete(copying.destination);
            _ambiguousWrites.delete(copying.destination);
            _preResponseFailures.delete(copying.destination);
            const queuedCopy = _saveQueue.get(copying.destination); if (queuedCopy?.timer) clearTimeout(queuedCopy.timer);
            _saveQueue.delete(copying.destination);
            _loadFailures.delete(_failureKey(_blockedLoad.fileId, identity));
        }
        let oldFileId = !noChat && isActiveSessionReady() && identity === _loadedChatIdentity && meta?.format === 'v4' && meta.chat_id === chatId && _bucketChatId === chatId && JSON.stringify(_fileOwners.get(meta.file_id)) === JSON.stringify(_owner(ctx)) ? meta.file_id
            : !noChat && identity === _loadedChatIdentity && _reservations.has(_currentSessionFileId) ? _currentSessionFileId : null;
        // A known newer server body survives Start fresh. Detach it even when
        // Open server version is reading it or the metadata identity changed
        // during A-to-B-to-A navigation; neither path authorizes DELETE.
        const protectedConflictId = !noChat && meta?.format === 'v4' && meta.chat_id === chatId &&
            _findServerConflict(meta.file_id, _owner(ctx), chatId) ? meta.file_id :
            !noChat && _findServerConflict(_currentSessionFileId, _owner(ctx), chatId) ? _currentSessionFileId : null;
        if (protectedConflictId) {
            const conflict = _findServerConflict(protectedConflictId, _owner(ctx), chatId);
            const queuedConflict = _saveQueue.get(protectedConflictId), uncertainConflict = _uncertainWrites.get(protectedConflictId);
            const holdConflict = _pendingLinkHolds.get(_linkKey(ctx));
            const retainedBucket = conflict?.draft?.bucket || conflict?.bucket || uncertainConflict?.bucket ||
                queuedConflict?.bucketRef || holdConflict?.bucket || _reservations.get(protectedConflictId)?.bucket || null;
            if (retainedBucket && !_archiveRecoveryDraft(_owner(ctx), chatId, protectedConflictId, _snapshotBucket(retainedBucket), conflict?.identity || identity)) {
                toastr.warning('Recovery storage is full. Start fresh was stopped; export or abandon an archived recovery draft first.', EXT_DISPLAY, { timeOut: 15000 });
                return { status: 'capacity' };
            }
            if (retainedBucket && conflict) conflict.draft = { _version: 4, chat_id_reference: chatId, bucket: _snapshotBucket(retainedBucket) };
            _closedFiles.add(protectedConflictId);
            if (queuedConflict?.timer) clearTimeout(queuedConflict.timer);
            _saveQueue.delete(protectedConflictId);
            oldFileId = null;
        }
        if (oldFileId && _openServerReads.has(oldFileId)) return { status: 'busy' };
        const deletingReservation = oldFileId ? _reservations.get(oldFileId) : null;
        const deletingOwner = oldFileId ? JSON.stringify(_fileOwners.get(oldFileId)) : null;
        const deletingPointer = JSON.stringify(meta);
        const deletingDraft = oldFileId ? _closedDrafts.get(oldFileId) ||
            (_currentSessionFileId === oldFileId ? { chatId, owner: _owner(ctx), bucket: _inMemoryBucket } : null) : null;
        const deletingLink = _pendingLinks.get(_linkKey(ctx));
        const deletingHoldKey = _linkKey(ctx);
        const deletingHold = _pendingLinkHolds.get(deletingHoldKey);
        const deletingLegacySource = meta?.format === 'v3' && meta.chat_id === chatId &&
            deletingReservation?.sourceId === meta.file_id && deletingReservation?.sourceChatId === chatId;
        let replacementFileId = null, replacementReservation = null;
        const releaseReplacement = () => {
            if (!replacementFileId || _reservations.get(replacementFileId) !== replacementReservation) return;
            _reservations.delete(replacementFileId); _trustedBases.delete(replacementFileId); _fileOwners.delete(replacementFileId);
        };
        if (!noChat) {
            replacementFileId = _newFileId();
            if (!_hasRecoveryCapacity(_owner(ctx), chatId, replacementFileId)) {
                toastr.warning('Recovery storage is full. Clear All was stopped; export or abandon an archived draft first.', EXT_DISPLAY, { timeOut: 15000 });
                return { status: 'capacity' };
            }
            replacementReservation = { identity, chatId, onDisk: false, bucket: _emptyBucket(), pendingActivation: true };
            _fileOwners.set(replacementFileId, _owner(ctx));
            _trustedBases.set(replacementFileId, { kind: 'missing' });
            _reservations.set(replacementFileId, replacementReservation);
        }
        if (oldFileId) {
            if (_currentSessionFileId === oldFileId && !_closedDrafts.has(oldFileId)) _closedDrafts.set(oldFileId, { chatId, owner: _owner(ctx), bucket: _inMemoryBucket });
            _closedFiles.add(oldFileId);
        }
        const pending = oldFileId ? _saveQueue.get(oldFileId) : null;
        if (pending) { clearTimeout(pending.timer); _saveQueue.delete(oldFileId); }
        while (oldFileId && _fileWrites.has(oldFileId)) await _fileWrites.get(oldFileId);
        if (superseded()) { releaseReplacement(); return { status: 'unconfirmed' }; }
        if (oldFileId) {
            // Only the exact uniquely identified candidate proves an ambiguous upload reached disk.
            if (_hasAmbiguousWrite(oldFileId)) {
                const remote = await _readRecoveryFile(oldFileId);
                if (remote.kind === 'file') _confirmAmbiguousCandidate(oldFileId, remote.payload);
                if (superseded()) { releaseReplacement(); return { status: 'unconfirmed' }; }
            }
            if (deletingHold?.fileId === oldFileId) {
                // A hold is only redundant after an exact readback released it.
                // Otherwise the server delete could remove the only recoverable copy.
                if (!_bucketHasContent(deletingHold.bucket)) _pendingLinkHolds.delete(deletingHoldKey);
                else if (!_archivePendingLinkHold(deletingHoldKey) && _pendingLinkHolds.has(deletingHoldKey)) {
                    toastr.warning('The RAM recovery draft could not be archived safely. Clear All was stopped; export it before retrying.', EXT_DISPLAY, { timeOut: 15000 });
                    releaseReplacement();
                    return { status: 'unconfirmed' };
                }
            }
            const deleted = !_hasAmbiguousWrite(oldFileId) && await deleteSessionFile(oldFileId);
            if (!deleted) {
                _dbgAdd('SESSION_FILE_DELETE_FAILED', { oldFileId });
                toastr.warning('Could not confirm deletion of the old session file. The existing session is preserved and saving is paused.', EXT_DISPLAY, { timeOut: 15000 });
                if (pending) _saveQueue.set(oldFileId, { ...pending, timer: null });
                releaseReplacement();
                return { status: 'unconfirmed' };
            }
            const deletingBindingStillCurrent = _reservations.get(oldFileId) === deletingReservation &&
                JSON.stringify(_fileOwners.get(oldFileId)) === deletingOwner;
            // DELETE was confirmed for this exact file. Release its records even
            // when the user switched chats while the request was in flight.
            _uncertainWrites.delete(oldFileId);
            _closedDrafts.delete(oldFileId);
            _trustedBases.delete(oldFileId);
            _fileOwners.delete(oldFileId);
            const remaining = _saveQueue.get(oldFileId); if (remaining) clearTimeout(remaining.timer);
            _saveQueue.delete(oldFileId);
            _ambiguousWrites.delete(oldFileId);
            if (_loadFailures.get(_failureKey(oldFileId, identity))?.newerServerRevision === true)
                _loadFailures.delete(_failureKey(oldFileId, identity));
            _reservations.delete(oldFileId);
            for (const [key, record] of _pendingLinks) if (record.fileId === oldFileId) _pendingLinks.delete(key);
            for (const [key, record] of _loadFailures) if (record.destination === oldFileId && !record.draft && !record.bucket) _loadFailures.delete(key);
            _closedFiles.delete(oldFileId);
            if (superseded()) {
                releaseReplacement();
            if (deletingDraft?.bucket && _bucketHasContent(deletingDraft.bucket)) {
                    const key = _failureKey(oldFileId, identity);
                    const prior = _loadFailures.get(key);
                    _loadFailures.set(key, { ...(prior?.identity === identity ? prior : {}), kind: 'conflict', identity,
                        chatId, owner: deletingDraft.owner || _owner(ctx),
                        draft: { _version: 4, chat_id_reference: chatId, bucket: _snapshotBucket(deletingDraft.bucket) },
                        sourceBinding: { format: meta?.format || null, fileId: meta?.file_id || null, chatId: meta?.chat_id || null },
                        sourceId: deletingReservation?.sourceId || deletingLink?.sourceId || null,
                        sourceChatId: deletingReservation?.sourceChatId || deletingLink?.sourceChatId || null,
                        deletedConfirmed: true });
                }
                const now = SillyTavern.getContext();
                if (deletingBindingStillCurrent && _currentSessionFileId === oldFileId && _loadedChatIdentity === getChatStorageIdentity(now) &&
                    _currentChatId(now) === chatId &&
                    (now.chatMetadata?.st_copilot?.file_id === oldFileId ||
                        (deletingReservation?.identity === _loadedChatIdentity && JSON.stringify(now.chatMetadata?.st_copilot) === deletingPointer &&
                            (!meta?.file_id || deletingLegacySource))) &&
                    JSON.stringify(_owner(now)) === deletingOwner) {
                    blockLoad(oldFileId, 'conflict', { _version: 4, chat_id_reference: chatId, bucket: _inMemoryBucket });
                    _loadFailures.get(_failureKey(oldFileId, identity)).deletedConfirmed = true;
                }
                return { status: 'unconfirmed' };
            }
        }

        _pendingLinks.delete(_linkKey(ctx));
        if (!noChat) for (const [key, decision] of _freshDecisions) {
            if (decision.chatId === chatId && JSON.stringify(decision.owner) === JSON.stringify(_owner(ctx))) _freshDecisions.delete(key);
        }
            _pendingLinkHolds.delete(deletingHoldKey);
        if (_blockedLoad?.identity === identity) _loadFailures.delete(_failureKey(_blockedLoad.fileId, identity));
        let freshId = null;
        let metadataSaved = Promise.resolve(true);
        let loadedIdentity = identity;
        if (!noChat) {
            freshId = replacementFileId;
            const current = currentContext();
            if (!current?.chatMetadata) { releaseReplacement(); return { status: 'unconfirmed' }; }
            current.chatMetadata.st_copilot = { format: 'cleared' };
            loadedIdentity = getChatStorageIdentity(current);
            _activationKey = loadedIdentity;
            replacementReservation.identity = loadedIdentity;
            replacementReservation.pendingActivation = false;
            metadataSaved = _requestMetadataSave(current);
        }
        _applyLoadedState({ fileId: freshId, bucket: _emptyBucket(), onDisk: false, chatId: noChat ? null : chatId, identity: loadedIdentity });
        _closedFiles.delete(oldFileId);
        _dbgAdd('SESSION_FORCE_RESET', { charId, chatId, prevFileId: oldFileId, newFileId: freshId });
        return { status: await metadataSaved ? 'cleared' : 'cleared-unconfirmed' };
    }

    // ── Same chat, same file: nothing to reload ───────────────────────────
    if (!_blockedLoad && identity === _loadedChatIdentity && meta?.format === 'v4' && meta.file_id === _currentSessionFileId) {
        while (_fileWrites.has(meta.file_id)) await _fileWrites.get(meta.file_id);
        if (superseded()) return;
        if (_saveQueue.has(meta.file_id)) await _flushSaveQueue(meta.file_id);
        if (superseded()) return;
        if (_uncertainWrites.has(meta.file_id)) await retryUncertainSessionSave(meta.file_id);
        return;
    }

    const activeReservation = _reservations.get(_currentSessionFileId);
    const reservationBindingCurrent = activeReservation?.identity === identity && activeReservation.chatId === chatId &&
        JSON.stringify(_fileOwners.get(_currentSessionFileId)) === JSON.stringify(_owner(ctx));
    const reservationMetadataAligned = meta?.format === 'cleared' ||
        (meta?.format === 'v4' && meta.file_id === _currentSessionFileId && meta.chat_id === chatId) ||
        (!meta?.file_id && !activeReservation?.copyDestination);
    if (!_blockedLoad && identity === _loadedChatIdentity && reservationBindingCurrent && reservationMetadataAligned) return;

    // Flush the previous file in the background; another chat must not wait for a stalled upload.
    const previousFileId = _currentSessionFileId;
    const flushPrevious = _flushSaveQueue(previousFileId);
    const prunePrevious = () => {
        if (previousFileId !== _currentSessionFileId && !_saveQueue.has(previousFileId) && !_fileWrites.has(previousFileId) &&
            !_uncertainWrites.has(previousFileId) && !_hasAmbiguousWrite(previousFileId) && !_closedFiles.has(previousFileId) && !_reservations.has(previousFileId)) {
            _trustedBases.delete(previousFileId); _fileOwners.delete(previousFileId);
        }
    };
    flushPrevious.then(prunePrevious, prunePrevious);
    if (meta?.file_id && meta.file_id === previousFileId) await flushPrevious;
    else flushPrevious.catch(error => _dbgAdd('STORAGE_WRITE_FAILED', { fileName: previousFileId, error: error.message }));
    if (superseded()) return;

    // ── No chat open: keep sessions in memory only ────────────────────────
    if (noChat) {
        _applyLoadedState({ fileId: null, bucket: _emptyBucket(), onDisk: false, chatId: null, identity });
        _dbgAdd('STORAGE_NO_CHAT_MEMORY_ONLY', {});
        return;
    }

    // A same-tab Start fresh choice wins over an old metadata object restored
    // by the host after A to B to A navigation.
    const metaSignature = JSON.stringify(meta || null);
    const freshDecision = [..._freshDecisions.values()].reverse().find(item => item.chatId === chatId &&
        JSON.stringify(item.owner) === JSON.stringify(_owner(ctx)) && (item.sourceIdentity === identity || item.sourceMeta === metaSignature ||
            (meta?.format === 'v4' && meta.file_id === item.sourceId && meta.chat_id === chatId) ||
            (meta?.format === 'cleared' && (item.appliedGeneration !== null || _reservations.get(item.freshId)?.identity === identity))));
    if (freshDecision && freshDecision.chatId === chatId && JSON.stringify(freshDecision.owner) === JSON.stringify(_owner(ctx))) {
        const needsMarkerSave = meta?.format !== 'cleared';
        let freshReservation = _reservations.get(freshDecision.freshId);
        if ((!freshReservation && freshDecision.published === true) || freshReservation?.onDisk === true || _bucketHasContent(freshReservation?.bucket)) {
            // The compact decision may outlive its reservation. Its old ID is
            // no longer proof that the file is missing; never mark it trusted
            // missing or write to it again.
            freshDecision.freshId = _newFileId();
            freshReservation = null;
        }
        if (!_hasRecoveryCapacity(freshDecision.owner, chatId, freshDecision.freshId)) {
            blockLoad(freshDecision.sourceId, 'capacity');
            return { status: 'capacity', fileId: freshDecision.sourceId };
        }
        if (needsMarkerSave) ctx.chatMetadata.st_copilot = { format: 'cleared' };
        const freshIdentity = getChatStorageIdentity(ctx);
        if (!freshReservation) {
            _fileOwners.set(freshDecision.freshId, _owner(ctx));
            _trustedBases.set(freshDecision.freshId, { kind: 'missing' });
            _reservations.set(freshDecision.freshId, { identity: freshIdentity, chatId });
        } else if (freshReservation.identity !== freshIdentity) {
            freshReservation.identity = freshIdentity;
        }
        freshDecision.appliedGeneration = _activationGeneration;
        if (needsMarkerSave) _requestMetadataSave(ctx);
        if (needsMarkerSave) return await initChatBucket();
    }

    // Metadata save may be a no-op. Recover the exact first-write ACK before
    // reservation reuse or legacy discovery can create a blank replacement.
    const ackedLink = _currentPendingLink(ctx);
    if (ackedLink?.sourceId && ackedLink.fileAck && meta?.format === 'v4' &&
        meta.file_id === ackedLink.sourceId && meta.chat_id !== chatId) {
        const copyFailure = _loadFailures.get(_failureKey(ackedLink.sourceId, identity));
        if (copyFailure?.destination === ackedLink.fileId && copyFailure.kind === 'copy') {
            if (copyFailure.running) await copyFailure.running;
            if (superseded()) return;
            blockLoad(ackedLink.sourceId, 'copy', copyFailure.draft || null, null, false);
            const restored = await copyRecoverySession(ackedLink.sourceId);
            if (!restored?.bodyInstalled && !superseded()) {
                toastr.warning('Could not automatically finish copying parent sessions into this branch. Open Sessions → Session files to retry.', EXT_DISPLAY, { timeOut: 15000 });
            }
            return restored;
        }
    }
    if ((!freshDecision || ackedLink?.fileId !== freshDecision.sourceId) && ackedLink?.fileAck && !ackedLink.sourceId && ackedLink.expectedIdentity === identity && ackedLink.chatId === chatId &&
        JSON.stringify(ackedLink.owner) === JSON.stringify(_owner(ctx)) &&
        !(meta?.format === 'v4' && meta.file_id === ackedLink.fileId && meta.chat_id === chatId)) {
        const linkKey = _linkKey(ctx), reservation = _reservations.get(ackedLink.fileId), pendingAckHold = _pendingLinkHolds.get(linkKey);
        const recoveryBindingCurrent = () => !superseded() && _pendingLinks.get(linkKey) === ackedLink &&
            JSON.stringify(_owner(currentContext() || {})) === JSON.stringify(ackedLink.owner) && _currentChatId(currentContext() || {}) === chatId &&
            _reservations.get(ackedLink.fileId) === reservation;
        const latestBucket = () => _currentSessionFileId === ackedLink.fileId ? _inMemoryBucket : reservation?.bucket || pendingAckHold?.bucket ||
            _uncertainWrites.get(ackedLink.fileId)?.bucket || _saveQueue.get(ackedLink.fileId)?.bucketRef || null;
        if (!_hasRecoveryCapacity(ackedLink.owner, chatId, ackedLink.fileId)) {
            const retained = latestBucket();
            if (retained) {
                blockLoad(ackedLink.fileId, 'capacity');
                const failure = _loadFailures.get(_failureKey(ackedLink.fileId, identity));
                if (failure) failure.pendingLinkAck = true;
            }
            return { status: 'capacity', fileId: ackedLink.fileId };
        }
        const preserveQueuedDraft = () => {
            if (!recoveryBindingCurrent()) return;
            const bucket = latestBucket();
            blockLoad(ackedLink.fileId, 'conflict', bucket ? { _version: 4, chat_id_reference: chatId, bucket: _snapshotBucket(bucket) } : null);
            const failure = _loadFailures.get(_failureKey(ackedLink.fileId, identity));
            if (failure) failure.pendingLinkAck = true;
        };
        let exact, expectedSnapshot;
        while (recoveryBindingCurrent()) {
            expectedSnapshot = latestBucket() ? JSON.stringify(_snapshotBucket(latestBucket())) : null;
            if (!await _settleFileQueue(ackedLink.fileId, recoveryBindingCurrent)) { preserveQueuedDraft(); return; }
            const afterQueue = latestBucket() ? JSON.stringify(_snapshotBucket(latestBucket())) : null;
            if (afterQueue !== expectedSnapshot) continue;
            exact = await readSessionFile(ackedLink.fileId, { expectedOwner: ackedLink.owner, expectedChatId: chatId, requireExactIdentity: true });
            if (!recoveryBindingCurrent()) return;
            const afterRead = latestBucket() ? JSON.stringify(_snapshotBucket(latestBucket())) : null;
            if (afterRead !== expectedSnapshot || _fileWrites.has(ackedLink.fileId) || _saveQueue.has(ackedLink.fileId)) continue;
            break;
        }
        if (!exact || !recoveryBindingCurrent()) return;
        if (exact.kind === 'file' && _matchesOwner(exact.payload, ackedLink.owner, chatId, ackedLink.fileId)) {
            if (expectedSnapshot && JSON.stringify(_snapshotBucket(exact.payload.bucket)) !== expectedSnapshot) {
                const draftBucket = latestBucket();
                blockLoad(ackedLink.fileId, 'conflict', draftBucket ? { _version: 4, chat_id_reference: chatId, bucket: _snapshotBucket(draftBucket) } : null);
                return;
            }
            const trusted = await _trustedFile(exact.payload);
            if (!recoveryBindingCurrent() || (latestBucket() && JSON.stringify(_snapshotBucket(latestBucket())) !== expectedSnapshot)) return;
            const current = currentContext(); if (!current?.chatMetadata) return;
            current.chatMetadata.st_copilot = { format: 'v4', file_id: ackedLink.fileId, chat_id: chatId };
            _activationGeneration++;
            _rememberPendingLink(current, ackedLink);
            _fileOwners.set(ackedLink.fileId, ackedLink.owner); _trustedBases.set(ackedLink.fileId, trusted);
            _releaseCoveredPendingLinkHold(linkKey, ackedLink.fileId, exact.payload.bucket);
            const oldReservation = _reservations.get(ackedLink.fileId);
            if (oldReservation?.identity === identity) _reservations.delete(ackedLink.fileId);
            const linkedIdentity = getChatStorageIdentity(current); _activationKey = linkedIdentity;
            _applyLoadedState({ fileId: ackedLink.fileId, bucket: exact.payload.bucket, onDisk: true, chatId, identity: linkedIdentity });
            return;
        }
        const hold = _pendingLinkHolds.get(_linkKey(ctx));
        const draft = hold?.bucket ? { _version: 4, chat_id_reference: chatId, bucket: hold.bucket } : null;
        blockLoad(ackedLink.fileId, exact.kind === 'missing' || exact.kind === 'conflict' ? 'conflict' : exact.kind, draft);
        const ackFailure = _loadFailures.get(_failureKey(ackedLink.fileId, identity));
        if (ackFailure) ackFailure.pendingLinkAck = true;
        if (exact.kind === 'missing' || exact.kind === 'conflict') ackedLink.readbackFailed = true;
        return;
    }

    // A confirmed temporary-file DELETE may outlive its activation. Recover by
    // exact owner/chat and source metadata binding before treating cleared or
    // legacy-v3 metadata as permission to allocate or migrate over the draft.
    const deletedRecovery = [..._loadFailures.entries()].find(([, failure]) => {
        if (!failure.deletedConfirmed || failure.freshStarted || failure.chatId !== chatId || !_sameOwner(failure.owner, _owner(ctx)) || !(failure.draft || failure.bucket)) return false;
        const source = failure.sourceBinding || {};
        if (meta?.format === 'v4') return false;
        if (meta?.format === 'v3') return meta.chat_id === chatId &&
            ((source.format === 'v3' && meta.file_id === source.fileId) || (failure.sourceChatId === chatId && failure.sourceId === meta.file_id) ||
                (!failure.sourceId && meta.file_id === `copilot_sess_${chatId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`));
        return !meta || meta.format === 'cleared';
    });
    if (deletedRecovery) {
        const [oldKey, failure] = deletedRecovery;
        const fileId = JSON.parse(oldKey)[0];
        const deletedDraft = failure.draft || (failure.bucket ? { _version: 4, chat_id_reference: chatId, bucket: failure.bucket } : null);
        if (deletedDraft?.bucket) _archiveRecoveryDraft(failure.owner || _owner(ctx), chatId, fileId, deletedDraft.bucket, failure.identity);
        _loadFailures.delete(oldKey);
        blockLoad(fileId, 'conflict', deletedDraft);
        const currentFailure = _loadFailures.get(_failureKey(fileId, identity));
        if (currentFailure) {
            currentFailure.deletedConfirmed = true;
            currentFailure.sourceBinding = failure.sourceBinding || null;
            currentFailure.sourceId = failure.sourceId || null;
            currentFailure.sourceChatId = failure.sourceChatId || null;
        }
        return { status: 'conflict' };
    }

    const retainedCopyChoices = [..._loadFailures.entries()].filter(([key, failure]) => {
        if (!failure.destination || !['ownerless', 'copy'].includes(failure.kind) || failure.chatId !== chatId || !_sameOwner(failure.owner, _owner(ctx))) return false;
        const sourceId = JSON.parse(key)[0], source = failure.sourceBinding || {};
        if (meta?.format === 'v4' || meta?.format === 'v3') return meta.file_id === sourceId && meta.chat_id === chatId;
        if (!meta?.file_id) return true;
        return source.fileId && meta.file_id === source.fileId && (!source.chatId || source.chatId === chatId) && meta?.format === source.format;
    });
    if (retainedCopyChoices.length === 1) {
        const [oldKey, failure] = retainedCopyChoices[0], sourceId = JSON.parse(oldKey)[0], currentKey = _failureKey(sourceId, identity);
        if (oldKey !== currentKey) {
            const occupied = _loadFailures.get(currentKey);
            if (occupied && occupied !== failure) { blockLoad(sourceId, 'conflict'); return { status: 'conflict' }; }
            _loadFailures.delete(oldKey); failure.identity = identity; _loadFailures.set(currentKey, failure);
        }
        const destinationReservation = _reservations.get(failure.destination);
        if (destinationReservation?.chatId === chatId && destinationReservation.copyDestination) destinationReservation.identity = identity;
        if (failure.automaticSourceHash && meta?.format === 'v4' && meta.file_id === sourceId && meta.chat_id === chatId) {
            // Two host selection events can overlap a copy. Join the old
            // upload first, then reuse its one destination in this activation.
            if (failure.running) await failure.running;
            if (superseded()) return;
            const exact = await readSessionFile(sourceId, { expectedOwner: _owner(ctx), expectedChatId: chatId });
            const unchanged = exact.kind === 'file' && await _payloadFingerprint(exact.payload) === failure.automaticSourceHash;
            const direct = unchanged && await hasDirectLegacyLink(ctx, _owner(ctx), chatId, sourceId);
            if (superseded()) return;
            if (direct) {
                blockLoad(sourceId, failure.kind, null, null, false);
                const restored = await copyRecoverySession(sourceId);
                if (restored.bodyInstalled || superseded()) return restored;
            }
        }
        blockLoad(sourceId, failure.kind, failure.draft || (failure.bucket ? { _version: 4, chat_id_reference: chatId, bucket: failure.bucket } : null));
        return { status: 'conflict', fileId: sourceId };
    }

    const unconfirmedChildCopy = [..._reservations.entries()].find(([id, value]) => value.identity === identity && value.copyDestination &&
        meta?.format === 'v4' && meta.file_id === value.sourceId && meta.chat_id !== chatId &&
        _loadFailures.get(_failureKey(value.sourceId, identity))?.destination === id);
    if (unconfirmedChildCopy) {
        const [, reservation] = unconfirmedChildCopy;
        const failure = _loadFailures.get(_failureKey(reservation.sourceId, identity));
        if (failure?.running) await failure.running;
        if (superseded()) return;
        blockLoad(reservation.sourceId, 'copy', failure?.draft || null, null, false);
        if (failure?.acked) {
            const restored = await copyRecoverySession(reservation.sourceId);
            if (!restored?.bodyInstalled && !superseded()) {
                toastr.warning('Could not automatically finish copying parent sessions into this branch. Open Sessions → Session files to retry.', EXT_DISPLAY, { timeOut: 15000 });
            }
            return restored;
        }
        return;
    }
    const failedSourceCopy = meta?.format === 'v4' && meta.chat_id === chatId &&
        _loadFailures.get(_failureKey(meta.file_id, identity));
    if (failedSourceCopy?.destination && ['ownerless', 'copy'].includes(failedSourceCopy.kind)) {
        blockLoad(meta.file_id, failedSourceCopy.kind, failedSourceCopy.draft || null);
        return;
    }
    const existingReservation = [..._reservations.entries()].find(([, value]) => value.identity === identity);
    if (existingReservation) {
        const [fileId, reservation] = existingReservation;
        if (!_hasRecoveryCapacity(_owner(ctx), chatId, fileId)) {
            blockLoad(fileId, 'capacity');
            return { status: 'capacity', fileId };
        }
        while (_fileWrites.has(fileId)) await _fileWrites.get(fileId);
        if (superseded()) return;
        let bucket = reservation.bucket;
        if (!bucket && reservation.onDisk) {
            const loaded = await readSessionFile(fileId);
            if (superseded()) return;
            if (loaded.kind !== 'file' || !_matchesOwner(loaded.payload, _owner(ctx), chatId, fileId)) {
                blockLoad(fileId, loaded.kind === 'file' || (reservation.onDisk && loaded.kind === 'missing') ? 'conflict' : loaded.kind);
                return;
            }
            bucket = loaded.payload.bucket;
            const trusted = await _trustedFile(loaded.payload);
            if (superseded()) return;
            if (_reservations.get(fileId) !== reservation) return;
            _trustedBases.set(fileId, trusted);
        }
        if (!_hasRecoveryCapacity(_owner(ctx), chatId, fileId)) {
            blockLoad(fileId, 'capacity');
            return { status: 'capacity', fileId };
        }
        _applyLoadedState({ fileId, bucket: bucket || _emptyBucket(), onDisk: !!reservation.onDisk, chatId, identity });
        if (reservation.onDisk) {
            const pointerMatches = meta?.format === 'v4' && meta.file_id === fileId && meta.chat_id === chatId;
            if (!pointerMatches) _publishReservation(fileId);
        }
        return;
    }

    if (!_owner(ctx)) { blockLoad(meta?.file_id || 'unavailable-owner', 'owner'); return; }

    // The destination was ACKed but metadata did not confirm its pointer.
    // Keep explicit Retry available without consulting a now-missing parent.
    const pendingLink = _currentPendingLink(ctx);
    if (pendingLink && (pendingLink.sourceId || pendingLink.offChatAck) && pendingLink.expectedIdentity === identity && pendingLink.chatId === chatId) {
        const sourceId = pendingLink.sourceId || pendingLink.fileId;
        const prior = _loadFailures.get(_failureKey(sourceId, identity));
        if (prior?.kind === 'copy' && prior.acked && prior.destination === pendingLink.fileId) {
            blockLoad(sourceId, 'copy', prior.draft || null, null, false);
            const restored = await copyRecoverySession(sourceId);
            if (!restored?.bodyInstalled && !superseded()) {
                toastr.warning('Could not automatically finish copying parent sessions into this branch. Open Sessions → Session files to retry.', EXT_DISPLAY, { timeOut: 15000 });
            }
            return restored;
        }
        blockLoad(sourceId, prior?.kind || 'copy', prior?.draft);
        return;
    }

    let targetFileId = null;
    let payload = null;
    let onDisk = false;
    let newMeta = null;
    let migrated = false;
    let legacySourceId = null;
    let settingsSource = null;

    if (meta && meta.file_id && meta.format === 'v4') {
        const priorCopy = _loadFailures.get(_failureKey(meta.file_id, identity));
        if ((priorCopy?.kind === 'copy' && (priorCopy.draft || priorCopy.destination)) || (priorCopy?.destination && priorCopy.kind === 'ownerless')) {
            if (priorCopy.running && (priorCopy.kind === 'copy' || priorCopy.kind === 'ownerless')) {
                await priorCopy.running;
                if (superseded()) return;
                if (priorCopy.kind === 'ownerless') return;
            }
            if (superseded()) return;
            blockLoad(meta.file_id, priorCopy.kind, priorCopy.draft, null, priorCopy.kind !== 'copy');
            if (priorCopy.kind === 'copy' && priorCopy.acked) {
                const restored = await copyRecoverySession(meta.file_id);
                if (!restored?.bodyInstalled && !superseded()) {
                    toastr.warning('Could not automatically finish copying parent sessions into this branch. Open Sessions → Session files to retry.', EXT_DISPLAY, { timeOut: 15000 });
                }
                return restored;
            }
            return;
        }
        const closedDraft = _closedDrafts.get(meta.file_id);
        if (_closedFiles.has(meta.file_id) && _recordMatches(closedDraft, meta.file_id, ctx)) {
            _applyLoadedState({ fileId: meta.file_id, bucket: closedDraft.bucket, onDisk: true, chatId, identity });
            toastr.warning('Session deletion was not confirmed. Saving is paused; export the draft or retry Clear All.', EXT_DISPLAY, { timeOut: 15000 });
            return;
        }
        // Never attach or flush another owner or chat's unresolved draft.
        const existingRecord = _uncertainWrites.get(meta.file_id);
        const existingClosed = _closedDrafts.get(meta.file_id);
        if ((existingRecord && !_recordMatches(existingRecord, meta.file_id, ctx)) || (existingClosed && !_recordMatches(existingClosed, meta.file_id, ctx))) { blockLoad(meta.file_id, 'conflict'); return; }
        // A write can become uncertain while this chat is away. Join it before checking.
        while (_fileWrites.has(meta.file_id)) await _fileWrites.get(meta.file_id);
        if (superseded()) return;
        const arrivedRecord = _uncertainWrites.get(meta.file_id);
        if (arrivedRecord && !_recordMatches(arrivedRecord, meta.file_id, ctx)) { blockLoad(meta.file_id, 'conflict'); return; }
        if (meta.file_id !== previousFileId) await _flushSaveQueue(meta.file_id);
        if (superseded()) return;
        const recoveryRecord = _uncertainWrites.get(meta.file_id);
        if (recoveryRecord && !_recordMatches(recoveryRecord, meta.file_id, ctx)) { blockLoad(meta.file_id, 'conflict'); return; }
        if (recoveryRecord && meta.chat_id === chatId && JSON.stringify(_fileOwners.get(meta.file_id)) !== JSON.stringify(_owner(ctx))) { blockLoad(meta.file_id, 'conflict'); return; }
        if (recoveryRecord && _recordMatches(recoveryRecord, meta.file_id, ctx)) {
            const recovery = await retryUncertainSessionSave(meta.file_id);
            if (superseded()) return;
            _applyLoadedState({ fileId: meta.file_id, bucket: recoveryRecord.bucket, onDisk: recovery.status === 'confirmed' || recoveryRecord.base?.kind === 'file', chatId, identity });
            if (_uncertainWrites.has(meta.file_id)) toastr.warning('Session changes are not yet saved. Open the proposal to retry the save check.', EXT_DISPLAY, { timeOut: 15000 });
            return;
        }
        const canSafeAutoForkV4 = (p, fileId) => {
            if (!p || p.chat_id_reference !== chatId) return false;
            if (p.file_id && p.file_id !== fileId) return false;
            const currentOwner = _owner(ctx);
            const isOwnerless = !p.owner || !p.file_id;
            if (isOwnerless) return !_contradictsIdentity(p, currentOwner, chatId, fileId);
            return p.owner?.type === 'character' && currentOwner?.type === 'character';
        };
        if (meta.chat_id === chatId) {
            targetFileId = meta.file_id;
            const loaded = await readSessionFile(targetFileId, { expectedOwner: _owner(ctx), expectedChatId: chatId });
            if (superseded()) return;
            if (loaded.kind === 'missing') {
                const priorFailure = _loadFailures.get(_failureKey(targetFileId, identity));
                if (priorFailure?.deletedConfirmed === true || priorFailure?.publishedPointerMissing === true || priorFailure?.draft) {
                    blockLoad(targetFileId, priorFailure.kind || 'missing', priorFailure.draft || null, null, true, 'v4-missing');
                    return;
                }
                startFreshOnMissing(targetFileId, 'v4-missing');
                return;
            }
            if (loaded.kind === 'conflict' && loaded.payload) {
                if (canSafeAutoForkV4(loaded.payload, targetFileId)) {
                    await autoForkPayload(targetFileId, loaded.payload, null, 'v4-identity-mismatch');
                } else {
                    blockLoad(targetFileId, 'conflict', null, null, true, 'v4-conflict');
                }
                return;
            }
            if (loaded.kind !== 'file') {
                blockLoad(targetFileId, loaded.kind, null, null, true, 'v4-' + loaded.kind);
                return;
            }
            payload = loaded.payload;
            if (payload.chat_id_reference !== chatId || _contradictsIdentity(payload, _owner(ctx), chatId, targetFileId) || !payload.owner || !payload.file_id || !_matchesOwner(payload, _owner(ctx), chatId, targetFileId)) {
                if (!payload.owner || !payload.file_id) {
                    if (!canSafeAutoForkV4(payload, targetFileId)) {
                        blockLoad(targetFileId, 'conflict', null, null, true, 'v4-conflict');
                        return;
                    }
                    const linkState = payload._version === 4 ? await checkDirectLegacyLink(ctx, _owner(ctx), chatId, targetFileId) : 'unavailable';
                    if (superseded()) return;
                    if (linkState === 'ambiguous') {
                        blockLoad(targetFileId, 'ownerless', payload, null, true);
                        return;
                    }
                    const hash = await _payloadFingerprint(payload);
                    if (superseded()) return;
                    blockLoad(targetFileId, 'ownerless', payload, null, false, 'v4-ownerless-upgrade');
                    const migration = _loadFailures.get(_failureKey(targetFileId, identity));
                    if (migration && getSessionRecoveryStatus()?.status === 'load-ownerless') {
                        migration.draft = payload;
                        migration.bucket = payload.bucket;
                        migration.automaticSourceHash = hash;
                        const result = await copyRecoverySession(targetFileId);
                        if (!result?.bodyInstalled && !superseded()) {
                            toastr.warning('Could not finish upgrading session storage. Open Sessions → Session files to retry. Your original file is preserved.', EXT_DISPLAY);
                        }
                    }
                    return;
                }
                if (canSafeAutoForkV4(payload, targetFileId)) {
                    await autoForkPayload(targetFileId, payload, null, 'v4-identity-mismatch');
                } else {
                    blockLoad(targetFileId, 'conflict', null, null, true, 'v4-conflict');
                }
                return;
            }
            if (payload) {
                const reservation = _reservations.get(targetFileId);
                const trusted = await _trustedFile(payload);
                const current = currentContext();
                if (!current || JSON.stringify(_owner(current)) !== JSON.stringify(_owner(ctx)) || _currentChatId(current) !== chatId ||
                    current.chatMetadata?.st_copilot?.file_id !== targetFileId || current.chatMetadata?.st_copilot?.chat_id !== chatId ||
                    _reservations.get(targetFileId) !== reservation) return;
                _fileOwners.set(targetFileId, _owner(ctx));
                _trustedBases.set(targetFileId, trusted);
                const pendingKey = _linkKey(current);
                const hold = _pendingLinkHolds.get(pendingKey);
                if (hold?.fileId === targetFileId && hold.chatId === chatId &&
                    JSON.stringify(_snapshotBucket(hold.bucket)) === JSON.stringify(_snapshotBucket(payload.bucket))) _pendingLinkHolds.delete(pendingKey);
            }
            onDisk = !!payload;
        } else {
            // An inherited parent pointer automatically forks an independent copy for this branch.
            const parent = await readSessionFile(meta.file_id, { expectedOwner: _owner(ctx), expectedChatId: meta.chat_id });
            if (superseded()) return;
            if (parent.kind === 'missing') {
                startFreshOnMissing(meta.file_id, 'branch-parent-missing');
                return;
            }
            if (parent.kind === 'file' && parent.payload) {
                await autoForkPayload(meta.file_id, parent.payload, null, 'branch-auto-fork');
                return;
            }
            blockLoad(meta.file_id, parent.kind, null, null, true, 'branch-' + parent.kind);
            return;
        }
    } else {
        // No v4 metadata yet: look for legacy storage, otherwise start fresh.
        targetFileId = _newFileId();
        _dbgAdd('STORAGE_MIGRATION_V4_INIT', { targetFileId });

        const safeChatId = chatId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const legacyId = `copilot_sess_${safeChatId}.json`;
        legacySourceId = meta?.file_id && meta.format !== 'cleared' ? meta.file_id : legacyId;
        const priorCopy = _loadFailures.get(_failureKey(legacySourceId, identity));
        if (priorCopy?.destination && priorCopy.kind === 'ownerless') {
            _trustedBases.delete(targetFileId);
            blockLoad(legacySourceId, 'ownerless', priorCopy.draft);
            return;
        }
        if (meta?.file_id && meta.format !== 'v4' && meta.format !== 'cleared') {
            legacySourceId = meta.file_id;
            const explicit = await readSessionFile(meta.file_id, { legacy: true });
            if (superseded()) return;
            if (explicit.kind === 'missing') {
                _trustedBases.delete(targetFileId);
                startFreshOnMissing(meta.file_id, 'legacy-v3-missing');
                return;
            }
            if (explicit.kind !== 'file') {
                _trustedBases.delete(targetFileId);
                blockLoad(meta.file_id, explicit.kind, null, null, true, 'legacy-v3-' + explicit.kind);
                return;
            }
            if (_contradictsIdentity(explicit.payload, _owner(ctx), chatId, meta.file_id)) {
                _trustedBases.delete(targetFileId);
                blockLoad(meta.file_id, 'conflict');
                return;
            }
            _trustedBases.delete(targetFileId);
            await autoForkPayload(meta.file_id, explicit.payload, null, 'legacy-v3-auto-fork');
            return;
        } else {
            payload = meta?.format === 'cleared' ? null : await loadSessionFile(legacyId);
            if (superseded()) return;
            if (payload === false) { _trustedBases.delete(targetFileId); blockLoad(legacyId, 'unavailable', null, null, true, 'legacy-unavailable'); return; }
        }

        if (!payload && meta?.format !== 'cleared') {
            const s = getSettings();
            if (s.sessions && s.sessions[charId]) {
                if (s.sessions[charId][chatId] && s.sessions[charId][chatId].sessions?.length > 0) {
                    payload = { bucket: _copyPayload(s.sessions[charId][chatId]) };
                    settingsSource = { kind: 'settings', key: charId, slot: chatId };
                    // Retain legacy source: host metadata save has no durable acknowledgement.
                } else if (s.sessions[charId]['unified'] && s.sessions[charId]['unified'].sessions?.length > 0) {
                    payload = { bucket: _copyPayload(s.sessions[charId]['unified']) };
                    settingsSource = { kind: 'settings', key: charId, slot: 'unified' };
                    // The shared legacy source can belong to other chats.
                }
            }
        }
        migrated = !!(payload && payload !== false);
        if (migrated && _contradictsIdentity(payload, _owner(ctx), chatId, legacySourceId)) {
            _trustedBases.delete(targetFileId); blockLoad(legacySourceId, 'conflict'); return;
        }
        if (migrated && (!settingsSource || settingsSource.slot !== 'unified')) {
            _trustedBases.delete(targetFileId);
            await autoForkPayload(legacySourceId, payload, settingsSource, 'legacy-auto-fork');
            return;
        }
        if (migrated && !_matchesOwner(payload, _owner(ctx), chatId, legacySourceId)) {
            _trustedBases.delete(targetFileId); blockLoad(legacySourceId, 'ownerless', payload, settingsSource); return;
        }
        newMeta = { format: 'v4', file_id: targetFileId, chat_id: chatId };
    }

    // ── Everything below is synchronous: no more awaits before state is applied ──
    if (payload === false) { blockLoad(targetFileId, 'unavailable'); return; }

    // A newly allocated file remains unbound until a confirmed upload.
    const loadedIdentity = currentContext() ? identity : null;
    if (!loadedIdentity) return;
    if (newMeta && !_hasRecoveryCapacity(_owner(ctx), chatId, targetFileId)) {
        _trustedBases.delete(targetFileId); blockLoad(targetFileId, 'capacity'); return { status: 'capacity' };
    }
    if (!newMeta && meta?.format === 'v4' && meta.chat_id === chatId && meta.file_id === targetFileId &&
        !_hasRecoveryCapacity(_owner(ctx), chatId, targetFileId)) {
        blockLoad(targetFileId, 'capacity'); return { status: 'capacity' };
    }
    if (newMeta) _trustedBases.set(targetFileId, { kind: 'missing' });
    if (newMeta) _fileOwners.set(targetFileId, _owner(ctx));
    if (newMeta) _reservations.set(targetFileId, { identity, chatId, onDisk, bucket: payload?.bucket,
        sourceId: migrated && payload?.owner && payload?.file_id ? legacySourceId : null,
        sourceChatId: migrated && payload?.chat_id_reference ? payload.chat_id_reference : null });
    if (!newMeta && meta?.format === 'v4' && meta.chat_id === chatId && meta.file_id === targetFileId) {
        _fileOwners.set(targetFileId, _owner(ctx));
        _reservations.set(targetFileId, { identity, chatId, onDisk: true, bucket: payload?.bucket, activeExisting: true });
    }

    const bucket = payload && payload.bucket ? payload.bucket : _emptyBucket();
    _applyLoadedState({ fileId: targetFileId, bucket, onDisk, chatId, identity: loadedIdentity });
    if (_reservations.has(targetFileId)) {
        _reservations.get(targetFileId).bucket = _inMemoryBucket;
        if (onDisk && ! _reservations.get(targetFileId).activeExisting) _publishReservation(targetFileId);
    }
    _dbgAdd(payload && payload.bucket ? 'STORAGE_BUCKET_LOADED' : 'STORAGE_BUCKET_EMPTY_INIT',
        { charId, chatId, fileId: targetFileId, sessionCount: _inMemoryBucket.sessions.length, hadPayload: !!payload });

    // Migrated content (legacy file / settings) must reach the new file; the lazy commit skips empty buckets.
    if (migrated) await commitBucketChanges(true);
}

export async function commitBucketChanges(force = false) {
    const fileName = _currentSessionFileId;
    if (!fileName || _closedFiles.has(fileName)) return;

    const bucketRef = _inMemoryBucket;
    const snapshot = _snapshotBucket(_inMemoryBucket);
    // Lazy creation: never write a file for an untouched, empty bucket.
    if (!_fileOnDisk && !_bucketHasContent(snapshot)) return;
    const reservation = _reservations.get(fileName);
    if (reservation) reservation.bucket = bucketRef;

    const payloadToSave = {
        _version: 4,
        chat_id_reference: _bucketChatId,
        updated_at: Date.now(),
        bucket: snapshot
    };

    if (_uncertainWrites.has(fileName)) {
        const old = _saveQueue.get(fileName);
        if (old) clearTimeout(old.timer);
        _saveQueue.set(fileName, { timer: null, payload: payloadToSave, bucketRef });
        await retryUncertainSessionSave(fileName);
        return false;
    }

    if (force) {
        const existing = _saveQueue.get(fileName);
        if (existing) clearTimeout(existing.timer);
        _saveQueue.delete(fileName);

        const queuedDuringProposal = _proposalWrites.has(fileName);
        const success = await _queueFileWrite(fileName, queuedDuringProposal
            ? () => ({ ...payloadToSave, bucket: _snapshotBucket(bucketRef) }) : payloadToSave, undefined, undefined, undefined, bucketRef);
        if (!success) _dbgAdd('STORAGE_WRITE_FAILED', { fileName });
        return success;
    } else {
        const existing = _saveQueue.get(fileName);
        if (existing) clearTimeout(existing.timer);

        const timer = setTimeout(() => {
            if (_proposalWrites.has(fileName)) { const item = _saveQueue.get(fileName); if (item) item.waiting = true; return; }
            _saveQueue.delete(fileName);
            _queueFileWrite(fileName, payloadToSave, undefined, undefined, undefined, bucketRef);
        }, 1000);

        _saveQueue.set(fileName, { timer, payload: payloadToSave, bucketRef });
    }
}

export function saveSessionsToMetadata() {
    document.dispatchEvent?.(new Event('scp-session-updated'));
    commitBucketChanges();
}

export function getChatBucket() {
    return isActiveSessionReady() ? _inMemoryBucket : _emptyBucket();
}

// Identifies the previous bucket without exposing it to a newly selected chat.
export function isStoredSession(session) { return !!session && _knownSessions.has(session); }

// ─── Session Helpers ─────────────────────────────────────────────────────────

export function genId(prefix) { return `${prefix}_${createId()}`; }

const _liveJournalOperations = new WeakMap();
const _journalAcknowledged = new WeakMap();
const _provisionalPromptEvents = new WeakSet();
export const getAcknowledgedPromptProposalEvents = session => (session?.promptProposalEvents || []).filter(event => !_provisionalPromptEvents.has(event)).map(event => event.scope === 'session' && event.status === 'applied' && !isValidPromptUndoEvent(event) ? { ...event, readOnly: true, reason: 'Unsupported prompt undo data. This history is read-only.' } : event);
export function isChangeProposalIdUnique(session, id) { return getChangeJournal(session).filter(entry => entry.id === id).length === 1; }
export function getAcknowledgedChangeJournal(session) {
    return getChangeJournal(session).map(entry => {
        const acknowledged = _journalAcknowledged.get(entry) || entry;
        if (!isChangeProposalIdUnique(session, entry.id)) {
            return { ...acknowledged, readOnly: true, reversible: false, reason: 'Duplicate proposal ID. This imported history is read-only.' };
        }
        if (entry.source === 'native-prompt' && acknowledged.reversible && !isValidNativePromptUndoData(acknowledged.undoData)) {
            return { ...acknowledged, readOnly: true, reversible: false, reason: 'The stored preset target is invalid. Undo is unavailable.' };
        }
        return acknowledged;
    });
}
export const isChangeProposalOperationLive = entry => _liveJournalOperations.has(entry) || _journalAcknowledged.has(entry);
export const isChangeProposalOperationClaimed = entry => _liveJournalOperations.has(entry);
export const LOREBOOK_JOURNAL_UNAVAILABLE_REASON = 'Lorebook journal apply is unavailable: SillyTavern reads cache-backed data and its save is debounced without reliable acknowledgement. No lorebook write was attempted.';
export const MANUAL_LOREBOOK_STATUS = 'Manual apply requested \u00b7 save unconfirmed';

export function canRequestManualLorebookApply(entry) {
    return entry?.source === 'lorebook' && !entry.readOnly && !entry.manualApplyRequested &&
        !entry.applyPending && !entry.undoPending && !entry.persistence && !entry.outcomeUnconfirmed &&
        (entry.status === 'pending' || (entry.status === 'failed' && entry.reason === LOREBOOK_JOURNAL_UNAVAILABLE_REASON));
}

export function claimChangeProposalOperations(session, operations, { manualLorebook = false } = {}) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !Array.isArray(operations) || !operations.length) return false;
    const ids = new Set();
    const entries = [];
    for (const operation of operations) {
        const { proposalId, owner } = operation || {};
        if (typeof proposalId !== 'string' || !proposalId || !owner || ids.has(proposalId) || !isChangeProposalIdUnique(session, proposalId)) return false;
        ids.add(proposalId);
        const entry = getChangeJournal(session).find(item => item.id === proposalId);
        if (!entry || isChangeProposalOperationLive(entry)) return false;
        if (manualLorebook ? !canRequestManualLorebookApply(entry) : entry.status !== 'pending' || entry.applyPending || entry.persistence) return false;
        entries.push({ entry, owner });
    }
    for (const { entry, owner } of entries) _liveJournalOperations.set(entry, owner);
    return true;
}
export function releaseChangeProposalOperation(session, proposalId, owner) {
    const entry = getChangeJournal(session).find(entry => entry.id === proposalId);
    if (entry && _liveJournalOperations.get(entry) === owner) _liveJournalOperations.delete(entry);
}
export function getProposalSwipeIdentity(session, sourceMessageId) {
    const message = session?.messages?.find(item => item.id === sourceMessageId);
    const swipe = message?.swipes?.[message.swipeIndex || 0];
    if (!swipe) return 'original';
    if (!swipe.journalId) { swipe.journalId = (message.swipeIndex || 0) === 0 ? 'original' : genId('journal_swipe'); saveSessionsToMetadata(); }
    return swipe.journalId;
}
export function isValidPromptUndoEvent(event) {
    if (!event || event.readOnly || event.scope !== 'session' || typeof event.afterText !== 'string') return false;
    const before = event.beforeOverride;
    if (!before || typeof before !== 'object' || Array.isArray(before) || typeof before.present !== 'boolean') return false;
    const keys = { systemPrompt: 'copilot.system', lorebookManagePrompt: 'copilot.lorebook', charEditPrompt: 'copilot.character-edit', chatEditPrompt: 'copilot.chat-edit' };
    if (event.targetKind === 'copilot') return Object.hasOwn(keys, event.targetKey) && event.targetId === keys[event.targetKey] && (!before.present || typeof before.value === 'string');
    if (event.targetKind !== 'host' || typeof event.targetKey !== 'string' || event.targetId !== 'st:' + event.targetKey || typeof event.sourceRevision !== 'string') return false;
    let key;
    try { key = JSON.parse(event.targetKey); } catch (_) { return false; }
    if (!Array.isArray(key) || key.length !== 3 || !['openai', 'text'].includes(key[0]) || !key.every(item => typeof item === 'string' && item.length > 0)) return false;
    return !before.present || (!!before.value && typeof before.value === 'object' && !Array.isArray(before.value) && typeof before.value.text === 'string' && typeof before.value.sourceRevision === 'string');
}

export function isValidNativePromptUndoData(data) {
    if(data?.kind==='order')return ['profileId','presetName'].every(key=>typeof data[key]==='string'&&data[key].trim())&&['beforeOrder','afterOrder'].every(key=>Array.isArray(data[key])&&data[key].every(id=>typeof id==='string'&&id)&&new Set(data[key]).size===data[key].length)&&JSON.stringify(data.beforeOrder)===data.before&&JSON.stringify(data.afterOrder)===data.after;
    return !!data && ['profileId', 'presetName', 'id'].every(key => typeof data[key] === 'string' && data[key].trim().length > 0) &&
        typeof data.before === 'string' && typeof data.after === 'string' && (data.before !== data.after || (data.beforeSettings && data.afterSettings && JSON.stringify(data.beforeSettings) !== JSON.stringify(data.afterSettings)));
}

export function isValidCharacterUndoData(data) {
    if (!data || typeof data !== 'object' || typeof data.avatar !== 'string' || !data.avatar.trim()) return false;
    if (data.field === 'name') return data.nameMode === 'display' && [data.before, data.after].every(name => typeof name === 'string' && name.trim() && name === name.trim() && name !== '.');
    const fields = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions'];
    if (data.field === 'alternate_greetings') return [data.before, data.after].every(value => Array.isArray(value) && value.every(item => typeof item === 'string'));
    return fields.includes(data.field) && typeof data.before === 'string' && typeof data.after === 'string';
}

export function ensureChangeProposalId(session, change, source, sourceMessageId, sourceSwipeIndex = 0, sourceSwipeId = '', reservedIds = null, sourceItemVersion = '') {
    const journal = getChangeJournal(session);
    const baseId = typeof change.proposalId === 'string' ? change.proposalId.trim() : '';
    const sameOrigin = entry => entry.source === source && entry.sourceMessageId === sourceMessageId &&
        (entry.sourceSwipeId ? entry.sourceSwipeId === sourceSwipeId : Number(entry.sourceSwipeIndex || 0) === Number(sourceSwipeIndex || 0));
    if (sourceItemVersion) {
        const knownOwnerRows = journal.filter(entry => sameOrigin(entry) && entry.sourceItemVersion === sourceItemVersion);
        if (knownOwnerRows.length === 1 && knownOwnerRows[0].id === baseId) {
            change.proposalId = baseId;
            return change.proposalId;
        }
        if (knownOwnerRows.length > 1 && knownOwnerRows.some(entry => entry.id === baseId)) return baseId;
    }
    const existing = baseId ? journal.filter(entry => entry.id === baseId) : [];
    const hasSameOwner = existing.some(entry => entry.source === source && entry.sourceMessageId === sourceMessageId &&
        (entry.sourceSwipeId ? entry.sourceSwipeId === sourceSwipeId : Number(entry.sourceSwipeIndex || 0) === Number(sourceSwipeIndex || 0)));
    if (!baseId || (existing.length && !hasSameOwner)) {
        const fields = Object.fromEntries(Object.entries(change).filter(([key]) => ![
            'proposalId', 'sourceItemVersion', 'sourceBlockVersion', 'sourceAvatarId',
            'previewTargets', 'previewSnapshot',
            'previewInvalid', 'sourceIdentityAmbiguous', 'sourceIdentityAmbiguousVersion',
            'sourceIdentityBusy', 'sourceIdentityBusyVersion',
            'sourceOriginalProposalId', 'sourceBlockIndex', 'sourceItemIndex', 'sourceTagName',
            'sourceTagStart', 'sourceTagEnd', 'sourceContentStart', 'sourceContentEnd',
            'sourceSlotIndex', 'sourceTagIndex', 'sourceRanges',
        ].includes(key)).sort(([a], [b]) => a.localeCompare(b)));
        const identity = JSON.stringify([source, sourceMessageId, sourceSwipeId || Number(sourceSwipeIndex || 0), baseId, fields]);
        let first = 2166136261, second = 5381;
        for (let i = 0; i < identity.length; i++) {
            const code = identity.charCodeAt(i);
            first = Math.imul(first ^ code, 16777619);
            second = Math.imul(second, 33) ^ code;
        }
        const stem = `owner_${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
        let candidate = stem, suffix = 0, resolved = false;
        for (; suffix < 1000; suffix++) {
            const matches = journal.filter(entry => entry.id === candidate);
            const uniqueSameOwner = matches.length === 1 && matches[0].source === source && matches[0].sourceMessageId === sourceMessageId &&
                (matches[0].sourceSwipeId ? matches[0].sourceSwipeId === sourceSwipeId : Number(matches[0].sourceSwipeIndex || 0) === Number(sourceSwipeIndex || 0));
            if ((!matches.length || uniqueSameOwner) && (!reservedIds?.has(candidate) || candidate === baseId)) { resolved = true; break; }
            candidate = `${stem}_${suffix + 1}`;
        }
        change.proposalId = resolved ? candidate : (baseId || stem);
    }
    return change.proposalId;
}
export function captureChangeTargetGuard() {
    const session = getCurrentSession(), token = getSessionActivationToken();
    const chat = SillyTavern.getContext().chat;
    return () => getCurrentSession() === session && getSessionActivationToken() === token && SillyTavern.getContext().chat === chat;
}

const _journalEvent = (status, timestamp = Date.now()) => ({ id: genId('journal_event'), status, timestamp });

const _localJournalStores = new WeakMap();
export function getChangeJournal(session = getActiveSession(false)) {
    if (!session) return [];
    if (!_localJournalStores.has(session) && getActiveSession(false) === session && isActiveSessionReady()) {
        try {
            // File pointers may change during session recovery; owner/chat/session identity does not.
            const identity = JSON.parse(getChatStorageIdentity()).slice(0, 3);
            const key = JOURNAL_KEY_PREFIX + JSON.stringify([...identity, session.id]);
            const storage = globalThis.localStorage;
            if (isIndexedDbJournalAvailable()) {
                void migrateLocalStorageJournalsToIdb();
                const store = createIndexedDbJournalStore(key, storage || null);
                const saved = store.read();
                if (saved) {
                    const entries = session.changeJournal ||= [];
                    for (const entry of saved) {
                        if (!entry || typeof entry.id !== 'string' || !['lorebook', 'character', 'chat-edit', 'native-prompt', 'memory', 'copilot-message'].includes(entry.source)) continue;
                        const index = entries.findIndex(row => row.id === entry.id);
                        if (index < 0) entries.push(entry);
                        else if (!entries[index].readOnly && entry.updatedAt >= entries[index].updatedAt) entries[index] = entry;
                    }
                }
                _localJournalStores.set(session, store);
            } else if (storage) {
                const store = createLocalJournalStore(storage, key);
                const saved = store.read();
                if (saved) {
                    const entries = session.changeJournal ||= [];
                    for (const entry of saved) {
                        if (!entry || typeof entry.id !== 'string' || !['lorebook', 'character', 'chat-edit', 'native-prompt', 'memory', 'copilot-message'].includes(entry.source)) continue;
                        const index = entries.findIndex(row => row.id === entry.id);
                        if (index < 0) entries.push(entry);
                        else if (!entries[index].readOnly && entry.updatedAt >= entries[index].updatedAt) entries[index] = entry;
                    }
                }
                _localJournalStores.set(session, store);
            }
        } catch (error) { _localJournalStores.set(session, { write() { throw error; } }); }
    }
    return Array.isArray(session.changeJournal) ? session.changeJournal : [];
}

function enforceJournalPolicy(session) {
    const policy = getSettings().journalPolicy;
    if (!policy?.mb && !policy?.days) return () => {};
    const plan = snapshotPlan(session.changeJournal || [], policy, Date.now(), isChangeProposalOperationLive);
    return compactSnapshots(plan.expired);
}

export async function persistChangeJournal(session) {
    getChangeJournal(session);
    const restore = enforceJournalPolicy(session);
    let ok = false;
    try {
        ok = await saveJournalRecords(session);
        return ok;
    } finally {
        if (!ok) restore();
    }
}

async function saveJournalRecords(session) {
    getChangeJournal(session);
    const store = _localJournalStores.get(session);
    if (!store) return commitBucketChanges(true); // Compatibility for hosts without browser storage.
    try {
        if (store.isIndexedDb && typeof store.writeAsync === 'function') {
            await store.writeAsync(session.changeJournal || []);
            saveSessionsToMetadata();
            return true;
        }
        store.write(session.changeJournal || []);
        saveSessionsToMetadata(); // Retain the existing portable session-file copy as well.
        return true;
    } catch (error) {
        _dbgAdd('JOURNAL_SAVE_FAILED', { name: error?.name || 'Error', message: error?.message || String(error) });
        // A full localStorage must not prevent edits when the portable
        // session file can confirm the same undo record. Never bypass a
        // concurrent-tab conflict, malformed history or an unconfirmed save.
        if (['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'].includes(error?.name)) {
            return await commitBucketChanges(true) === true;
        }
        console.warn('[ST-Copilot] Local journal save failed:', error);
        return false;
    }
}

export function persistLocalJournalNow(session) {
    getChangeJournal(session);
    const store = _localJournalStores.get(session);
    const restore = enforceJournalPolicy(session);
    try {
        if (store) {
            if (store.isIndexedDb) {
                // Updates mirror synchronously and persists asynchronously to IndexedDB.
                const writePromise = store.write(session.changeJournal || []);
                if (writePromise?.catch) {
                    writePromise.catch(err => {
                        _dbgAdd('JOURNAL_SAVE_FAILED', { name: err?.name || 'Error', message: err?.message || String(err) });
                        console.warn('[ST-Copilot] IndexedDB journal save failed:', err);
                    });
                }
            } else {
                store.write(session.changeJournal || []);
            }
        }
    } catch (error) {
        _dbgAdd('JOURNAL_SAVE_FAILED', { name: error?.name || 'Error', message: error?.message || String(error) });
        restore();
        throw error;
    }
    saveSessionsToMetadata();
}

/** Record a proposal in the active Copilot session payload, outside capped messages. */
export function recordChangeProposalEvent(session, proposal) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session) throw new Error('The active session changed.');
    if (!proposal || typeof proposal.id !== 'string' || !proposal.id || !['lorebook', 'character', 'chat-edit', 'native-prompt', 'memory', 'copilot-message'].includes(proposal.source)) throw new Error('Invalid proposal journal entry.');
    getChangeJournal(session); // Hydrate this session's local history before admitting another proposal.
    session.changeJournal ||= [];
    if (session.changeJournal.filter(item => item.id === proposal.id).length > 1) throw new Error('Ambiguous proposal ID collision.');
    const existing = session.changeJournal.find(item => item.id === proposal.id);
    if (existing) {
        if (existing.source !== proposal.source || existing.sourceMessageId !== (proposal.sourceMessageId || '') || (existing.sourceSwipeId ? existing.sourceSwipeId !== (proposal.sourceSwipeId || '') : (existing.sourceSwipeIndex || 0) !== (proposal.sourceSwipeIndex || 0))) throw new Error('Proposal ID collision.');
        return existing;
    }
    const entry = {
        id: proposal.id,
        source: proposal.source,
        sourceMessageId: typeof proposal.sourceMessageId === 'string' ? proposal.sourceMessageId : '',
        sourceSwipeIndex: proposal.sourceSwipeIndex || 0,
        sourceSwipeId: proposal.sourceSwipeId || '',
        ...(typeof proposal.sourceItemVersion === 'string' ? { sourceItemVersion: proposal.sourceItemVersion.slice(0, 64) } : {}),
        target: String(proposal.target || 'Unknown target').slice(0, 240),
        preview: String(proposal.preview || '').slice(0, 1200),
        ...(typeof proposal.sourceBlockVersion === 'string' ? { sourceBlockVersion: proposal.sourceBlockVersion.slice(0, 64) } : {}),
        status: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        reversible: !!proposal.reversible,
        ...(proposal.diffData ? { diffData: structuredClone(proposal.diffData) } : {}),
        ...(proposal.reason ? { reason: String(proposal.reason).slice(0, 500) } : {}),
        history: [_journalEvent('pending')],
    };
    session.changeJournal.push(entry);
    if (_localJournalStores.has(session)) void persistChangeJournal(session);
    saveSessionsToMetadata();
    return entry;
}

/** Save the exact pending proposal and its undo facts before touching the host target. */
export async function prepareChangeProposalEvent(session, proposalId, patch = {}) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return false;
    if (!isChangeProposalIdUnique(session, proposalId)) return false;
    const entry = getChangeJournal(session).find(item => item.id === proposalId);
    if (!entry || entry.readOnly || entry.status !== 'pending' || (patch.applyPending === true && entry.applyPending && _liveJournalOperations.get(entry) !== patch.operationOwner)) return false;
    if (patch.applyPending === true && entry.persistence) return false;
    const current = captureChangeTargetGuard();
    const before = _copyPayload(entry);
    if (patch.applyPending === true) {
        const owner = _liveJournalOperations.get(entry);
        if (owner && owner !== patch.operationOwner) return false;
        _liveJournalOperations.set(entry, patch.operationOwner || Symbol());
    }
    else if (Object.hasOwn(patch, 'applyPending') && _liveJournalOperations.has(entry) && _liveJournalOperations.get(entry) !== patch.operationOwner) return false;
    for (const key of ['target', 'preview', 'reversible', 'reason', 'undoData', 'applyPending', 'sourceItemVersion', 'sourceBlockVersion', 'submittedChange']) {
        if (Object.hasOwn(patch, key)) {
            if (patch[key] === undefined) delete entry[key];
            else entry[key] = patch[key];
        }
    }
    entry.updatedAt = Date.now();
    const saved = await persistChangeJournal(session);
    if (!saved) { for (const key of Object.keys(entry)) delete entry[key]; Object.assign(entry, before); if (!patch.operationOwner) _liveJournalOperations.delete(entry); }
    if (!current() || (saved && Object.hasOwn(patch, 'applyPending') && patch.applyPending === undefined)) { if (!patch.operationOwner) _liveJournalOperations.delete(entry); }
    return saved === true && current();
}

export async function recordManualLorebookApplyRequest(session, source, operations, owner) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId || !operations.length) return false;
    const message = session.messages.find(item => item.id === source.messageId);
    if (!message || message.role !== 'assistant' || message._streamPending || (message.swipeIndex || 0) !== source.swipeIndex ||
        (message.swipes?.[source.swipeIndex]?.journalId || 'original') !== source.swipeId) return false;
    const current = captureChangeTargetGuard();
    const entries = new Map();
    for (const { change, target } of operations) {
        if (!change.sourceItemVersion || entries.has(change.proposalId) || !isChangeProposalIdUnique(session, change.proposalId)) return false;
        const entry = getChangeJournal(session).find(item => item.id === change.proposalId);
        if (!canRequestManualLorebookApply(entry) || _liveJournalOperations.get(entry) !== owner ||
            entry.sourceMessageId !== source.messageId || entry.sourceItemVersion !== change.sourceItemVersion ||
            (entry.sourceSwipeId ? entry.sourceSwipeId !== source.swipeId : Number(entry.sourceSwipeIndex || 0) !== source.swipeIndex)) return false;
        entries.set(entry.id, { entry, change: _copyPayload(change), target });
    }
    for (const { entry, change, target } of entries.values()) {
        const timestamp = Date.now();
        Object.assign(entry, {
            status: 'failed', manualApplyRequested: true, updatedAt: timestamp, submittedChange: change,
            target: String(target).slice(0, 240),
            preview: `${change.action}: ${String(change.content || change.patches?.map(patch => `${patch.search} -> ${patch.replace}`).join('\n') || change.action).slice(0, 1000)}`,
            reason: 'Check this lorebook in SillyTavern. The request may be interrupted before dispatch, and SillyTavern does not confirm the save.',
        });
        entry.history.push(_journalEvent('manual apply requested', timestamp));
    }
    const saved = await persistChangeJournal(session);
    return saved === true && current() && [...entries.values()].every(({ entry }) =>
        getChangeJournal(session).includes(entry) && isChangeProposalIdUnique(session, entry.id) && _liveJournalOperations.get(entry) === owner);
}

/** Persist an outcome before the UI may report it as complete. */
export async function transitionChangeProposalEvent(session, proposalId, status, patch = {}) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return false;
    const current = captureChangeTargetGuard();
    if (!isChangeProposalIdUnique(session, proposalId)) return false;
    const entry = getChangeJournal(session).find(item => item.id === proposalId);
    if (entry?.readOnly || entry?.manualApplyRequested) return false;
    const liveOwner = entry && _liveJournalOperations.get(entry);
    if (liveOwner && liveOwner !== patch.operationOwner) return false;
    if (patch.operationOwner && liveOwner !== patch.operationOwner) return false;
    if (entry?.status === status && !entry.persistence) return !_journalAcknowledged.has(entry);
    if (entry?.status === status && entry.persistence === 'unconfirmed') {
        const retry = await persistChangeJournal(session);
        if (retry) { delete entry.persistence; delete entry.outcomeUnconfirmed; }
        return retry === true && current();
    }
    if (!entry || !(['applied', 'rejected', 'failed'].includes(status) && entry.status === 'pending') && !(status === 'undone' && entry.status === 'applied')) return false;
    const fileId = _currentSessionFileId;
    const bucket = _inMemoryBucket;
    if (status === 'rejected') {
        if (entry.applyPending || _journalRejectWrites.has(fileId)) return false;
        const recovery = _uncertainWrites.get(fileId);
        if (recovery?.journalRejection?.entry === entry) {
            await retryUncertainSessionSave(fileId);
            return current() && entry.status === 'rejected' && !entry.persistence;
        }
        if (entry.persistence || recovery || _hasAmbiguousWrite(fileId)) return false;
        _journalRejectWrites.add(fileId);
    }
    const before = _copyPayload(entry);
    _journalAcknowledged.set(entry, before);
    entry.status = status;
    if (before.status === 'pending') delete entry.applyPending;
    entry.updatedAt = Date.now();
    for (const key of ['reason', 'undoData', 'reversible', 'undoPending', 'sourceItemVersion', 'sourceBlockVersion']) {
        if (Object.hasOwn(patch, key)) {
            if (patch[key] === undefined) delete entry[key];
            else entry[key] = patch[key];
        }
    }
    if (status === 'applied' && before.status === 'pending' && entry.undoData) {
        if (entry.source === 'chat-edit') {
            entry.undoData = _copyPayload(entry.undoData);
        } else {
            const data = entry.undoData;
            const historicalBefore = entry.source === 'lorebook' ? data.beforeEntry : data.beforeSettings ?? data.before;
            const historicalAfter = entry.source === 'lorebook' ? data.afterEntry : data.afterSettings ?? data.after;
            if (historicalBefore !== undefined && historicalAfter !== undefined) {
                entry.historical = { before: structuredClone(historicalBefore), after: structuredClone(historicalAfter) };
            }
        }
    }
    entry.history ||= [];
    entry.history.push(_journalEvent(status));
    if (status === 'applied' && before.status === 'pending' && getSettings().journalPolicy?.undo === false) {
        compactSnapshots([entry], 'Undo was off when this change was applied.');
    }
    const rejected = status === 'rejected' ? _copyPayload(entry) : null;
    const saved = await persistChangeJournal(session).finally(() => {
        if (rejected) _journalRejectWrites.delete(fileId);
    });
    _liveJournalOperations.delete(entry);
    _journalAcknowledged.delete(entry);
    if (!saved) {
        for (const key of Object.keys(entry)) delete entry[key];
        Object.assign(entry, before);
        const recovery = rejected && _uncertainWrites.get(fileId);
        if (rejected && recovery?.bucket !== bucket) return false;
        entry.persistence = 'unconfirmed';
        entry.outcomeUnconfirmed = status;
        if (recovery) recovery.journalRejection = { session, entry, pending: JSON.stringify(entry), rejected };
        return false;
    }
    delete entry.persistence;
    delete entry.outcomeUnconfirmed;
    return current();
}

/** Confirm the undo intent on disk before an adapter restores its target. */
export async function beginChangeProposalUndo(session, proposalId, operationOwner = Symbol()) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return false;
    if (!isChangeProposalIdUnique(session, proposalId)) return false;
    const entry = getChangeJournal(session).find(item => item.id === proposalId);
    if (!entry || entry.readOnly || entry.status !== 'applied' || !entry.reversible || !entry.undoData || (entry.source === 'character' && !isValidCharacterUndoData(entry.undoData)) ||
        (entry.source === 'native-prompt' && !isValidNativePromptUndoData(entry.undoData))) return false;
    if (entry.undoPending) {
        if (entry.persistence !== 'unconfirmed') return false;
        const retry = await persistChangeJournal(session);
        if (retry) delete entry.persistence;
        return retry === true;
    }
    const current = captureChangeTargetGuard();
    _liveJournalOperations.set(entry, operationOwner);
    entry.undoPending = true;
    entry.updatedAt = Date.now();
    entry.history.push(_journalEvent('undo-pending'));
    const saved = await persistChangeJournal(session);
    if (!saved || !current()) { _liveJournalOperations.delete(entry); entry.persistence = 'unconfirmed'; return false; }
    delete entry.persistence;
    return true;
}

/** Record a confirmed undo or a safe conflict/failure result for an in-flight undo. */
export async function finishChangeProposalUndo(session, proposalId, outcome, patch = {}) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return false;
    if (!['undone', 'undo-conflict', 'undo-failed'].includes(outcome)) return false;
    if (!isChangeProposalIdUnique(session, proposalId)) return false;
    const entry = getChangeJournal(session).find(item => item.id === proposalId);
    if (!entry || entry.readOnly || entry.status !== 'applied' || !entry.undoPending) return false;
    const before = _copyPayload(entry);
    _journalAcknowledged.set(entry, before);
    if (outcome === 'undone') {
        entry.status = 'undone';
        entry.reversible = false;
        // Keep snapshots for historical Diff after Undo.
    }
    delete entry.undoPending;
    if (Object.hasOwn(patch, 'reason')) entry.reason = String(patch.reason || '').slice(0, 500);
    entry.updatedAt = Date.now();
    entry.history.push(_journalEvent(outcome));
    const saved = await persistChangeJournal(session);
    _journalAcknowledged.delete(entry);
    _liveJournalOperations.delete(entry);
    if (!saved) {
        Object.assign(entry, before);
        entry.persistence = 'unconfirmed';
        entry.outcomeUnconfirmed = outcome;
        return false;
    }
    delete entry.persistence;
    delete entry.outcomeUnconfirmed;
    return true;
}

export async function rejectPromptProposalFromJournal(session, proposalId) {
    const lease = beginPromptProposalDecision(session, proposalId, 'rejected');
    if (!lease) return false;
    const current = captureChangeTargetGuard();
    const events = session?.promptProposalEvents;
    try {
        if (!Array.isArray(events)) return false;
        const latest = events.filter(item => item?.id === proposalId).at(-1);
        if (latest !== lease.proposal || latest.status !== 'pending' || latest.readOnly) return false;
        const rejected = { ...latest, status: 'rejected', timestamp: Date.now() };
        _provisionalPromptEvents.add(rejected);
        events.push(rejected);
        const saved = await commitBucketChanges(true);
        _provisionalPromptEvents.delete(rejected);
        if (!saved) { const index = events.indexOf(rejected); if (index >= 0) events.splice(index, 1); }
        return saved === true && current();
    } finally {
        finishPromptProposalDecision(lease);
    }
}

/** Undo a session-scoped prompt override only while its exact written value remains current. */
export async function undoSessionPromptProposal(session, proposalId, isTargetCurrent = () => true) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return { status: 'stale' };
    const events = session?.promptProposalEvents;
    const proposal = Array.isArray(events) ? events.filter(item => item?.id === proposalId).at(-1) : null;
    if (!isValidPromptUndoEvent(proposal) || proposal.status !== 'applied') return { status: 'non-revertible' };
    const current = proposal.targetKind === 'host'
        ? session.overrides?.stPromptControls?.[proposal.targetKey]?.override
        : session.overrides?.[proposal.targetKey];
    const expected = proposal.targetKind === 'host'
        ? { text: proposal.afterText, sourceRevision: proposal.sourceRevision }
        : proposal.afterText;
    if (JSON.stringify(current) !== JSON.stringify(expected) || !isTargetCurrent(proposal)) return { status: 'conflict' };

    const fileName = _currentSessionFileId;
    if (_proposalWrites.has(fileName)) return { status: 'busy' };
    _proposalWrites.add(fileName);
    const originalBucket = _inMemoryBucket;
    const activation = getSessionActivationToken();
    let displacedSave = null, publishedEvent = null;
    try {
        const originalOverrides = JSON.stringify(session.overrides || {});
        const originalEvents = JSON.stringify(events);
        const candidate = _snapshotBucket(originalBucket);
        const candidateSession = candidate.sessions.find(item => item.id === session.id);
        if (!candidateSession) return { status: 'stale' };
        candidateSession.overrides ||= {};
        const before = proposal.beforeOverride;
        if (proposal.targetKind === 'host') {
            candidateSession.overrides.stPromptControls ||= {};
            const controls = candidateSession.overrides.stPromptControls;
            const control = { ...controls[proposal.targetKey] };
            if (before.present) control.override = _copyPayload(before.value);
            else delete control.override;
            if (Object.keys(control).length) controls[proposal.targetKey] = control;
            else delete controls[proposal.targetKey];
            if (!Object.keys(controls).length) delete candidateSession.overrides.stPromptControls;
        } else if (before.present) candidateSession.overrides[proposal.targetKey] = _copyPayload(before.value);
        else delete candidateSession.overrides[proposal.targetKey];
        candidateSession.promptProposalEvents.push({ ...proposal, status: 'undone', timestamp: Date.now() });
        const pending = _saveQueue.get(fileName);
        displacedSave = pending;
        if (pending) { clearTimeout(pending.timer); _saveQueue.delete(fileName); }
        const payload = { _version: 4, chat_id_reference: _bucketChatId, updated_at: Date.now(), bucket: candidate };
        const saved = await _queueFileWrite(fileName, payload, () =>
            _currentSessionFileId === fileName && isActiveSessionReady() && getActiveSession(false) === session &&
            getSessionActivationToken() === activation && session.promptProposalEvents === events && events.filter(item => item?.id === proposalId).at(-1) === proposal &&
            JSON.stringify(session.overrides || {}) === originalOverrides && JSON.stringify(events) === originalEvents &&
            JSON.stringify(proposal.targetKind === 'host' ? session.overrides?.stPromptControls?.[proposal.targetKey]?.override : session.overrides?.[proposal.targetKey]) === JSON.stringify(expected) &&
            isTargetCurrent(proposal),
        success => {
            if (success && getSessionActivationToken() === activation && getActiveSession(false) === session && session.promptProposalEvents === events && events.filter(item => item?.id === proposalId).at(-1) === proposal && JSON.stringify(session.overrides || {}) === originalOverrides && JSON.stringify(events) === originalEvents && isTargetCurrent(proposal)) {
                session.overrides = candidateSession.overrides;
                publishedEvent = candidateSession.promptProposalEvents.at(-1);
                session.promptProposalEvents.push(publishedEvent);
            }
        }, undefined, originalBucket);
        if (!saved) return { status: 'failed' };
        if (!publishedEvent || session.promptProposalEvents.filter(item => item?.id === proposalId).at(-1) !== publishedEvent || JSON.stringify(session.overrides) !== JSON.stringify(candidateSession.overrides)) {
            if (getActiveSession(false) === session) saveSessionsToMetadata();
            else displacedSave ||= { payload, bucketRef: originalBucket };
            return { status: 'conflict' };
        }
        return { status: 'undone' };
    } finally {
        _proposalWrites.delete(fileName);
        const waiting = _saveQueue.get(fileName);
        if (waiting?.waiting && !_closedFiles.has(fileName) && !_uncertainWrites.has(fileName)) {
            _saveQueue.delete(fileName);
            _queueFileWrite(fileName, () => ({ ...waiting.payload, bucket: _snapshotBucket(waiting.bucketRef || originalBucket) }), undefined, undefined, undefined, waiting.bucketRef || originalBucket);
        } else if (!waiting && displacedSave && !_closedFiles.has(fileName)) {
            // A stale undo guard must not consume the transcript's earlier debounce save.
            _queueFileWrite(fileName, () => ({ ...displacedSave.payload, bucket: _snapshotBucket(displacedSave.bucketRef || originalBucket) }), undefined, undefined, undefined, displacedSave.bucketRef || originalBucket);
        }
    }
}

/** Persist proposal history outside conversation messages and model context. */
export function recordPromptProposalEvent(session, proposal, status) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session) throw new Error('The active session changed.');
    if (!['pending', 'applied', 'rejected'].includes(status)) throw new Error('Invalid proposal status.');
    if (!Array.isArray(session.promptProposalEvents)) session.promptProposalEvents = [];
    const previous = session.promptProposalEvents.filter(event => event && typeof event === 'object' && event.id === proposal.id).at(-1);
    if ((status === 'pending' && previous) || (status !== 'pending' && previous?.status !== 'pending')) throw new Error('Invalid proposal transition.');
    const event = { ...proposal, status, timestamp: Date.now() };
    session.promptProposalEvents.push(event);
    saveSessionsToMetadata();
    return event;
}

/** Save a proposal and its override as one file snapshot before publishing it in memory. */
export async function commitSessionPromptProposal(session, proposal, target, replacements, afterText, afterRevision, isCurrent = () => true) {
    if (!isActiveSessionReady() || getActiveSession(false) !== session || !_currentSessionFileId) return false;
    if (!target || proposal.targetId !== target.id || proposal.targetKey !== target.key || proposal.targetKind !== target.kind) return false;
    const lease = beginPromptProposalDecision(session, proposal.id, 'applied');
    if (!lease) return false;
    const fileName = lease.fileName;
    try {
    const originalBucket = _inMemoryBucket;
    const originalOverrides = JSON.stringify(session.overrides || {});
    const originalEvents = JSON.stringify(session.promptProposalEvents || []);
    const candidate = _snapshotBucket(_inMemoryBucket);
    const candidateSession = candidate.sessions.find(item => item.id === session.id);
    if (!candidateSession) return false;
    candidateSession.overrides ||= {};
    if (target.kind === 'host') {
        const controls = candidateSession.overrides.stPromptControls ||= {};
        controls[target.key] = { ...controls[target.key], override: { text: afterText, sourceRevision: proposal.sourceRevision } };
    } else candidateSession.overrides[target.key] = afterText;
    const event = { ...proposal, replacements, afterText, afterRevision, status: 'applied', persistence: 'confirmed', timestamp: Date.now() };
    candidateSession.promptProposalEvents.push(event);
    const pending = _saveQueue.get(fileName);
    if (pending) { clearTimeout(pending.timer); _saveQueue.delete(fileName); }
    const payload = { _version: 4, chat_id_reference: _bucketChatId, updated_at: Date.now(), bucket: candidate };
    // Reconcile against the live captured bucket, never the currently selected chat.
    const reconcile = () => {
        session.overrides ||= {};
        const original = JSON.parse(originalOverrides);
        if (target.kind === 'host') {
            const controls = session.overrides.stPromptControls ||= {};
            const oldEntry = original.stPromptControls?.[target.key];
            if (JSON.stringify(controls[target.key]?.override) === JSON.stringify(oldEntry?.override)) {
                controls[target.key] = { ...controls[target.key], override: { text: afterText, sourceRevision: proposal.sourceRevision } };
            }
        } else if (session.overrides[target.key] === original[target.key]) session.overrides[target.key] = afterText;
        if (!session.promptProposalEvents.some(item => item?.id === proposal.id && item.status === 'applied')) session.promptProposalEvents.push(event);
        if (_currentSessionFileId === fileName) _fileOnDisk = true;
        const later = _saveQueue.get(fileName);
        if (later) later.payload.bucket = _snapshotBucket(originalBucket);
    };
    const success = await _queueFileWrite(fileName, payload, () =>
        _currentSessionFileId === fileName && isActiveSessionReady() && getActiveSession(false) === session && isCurrent() &&
        JSON.stringify(session.overrides || {}) === originalOverrides && JSON.stringify(session.promptProposalEvents || []) === originalEvents &&
        session.promptProposalEvents.filter(event => event?.id === proposal.id).at(-1)?.status === 'pending', success => {
        if (success) reconcile();
    }, async (id, value) => {
        const base = _trustedBases.get(id);
        const outcome = await _saveSessionFileOutcome(id, value);
        if (_closedFiles.has(id)) return outcome;
        if (outcome !== null) return outcome;
        const readback = await _readRecoveryFile(id);
        if (readback.kind === 'file' && JSON.stringify(readback.payload) === JSON.stringify(value)) {
            _confirmAmbiguousCandidate(id, readback.payload);
            return true;
        }
        const pendingEvent = session.promptProposalEvents.find(item => item?.id === proposal.id && item.status === 'pending');
        if (pendingEvent) pendingEvent.persistence = 'unknown';
        _uncertainWrites.set(id, {
            candidate: _copyPayload(value), base: base ? { ...base } : null,
            bucket: originalBucket, session, proposal, reconcile, chatId: value.chat_id_reference, owner: _copyPayload(_fileOwners.get(id)),
            status: readback.kind === 'unavailable' ? 'unavailable' : 'conflict',
        });
        // Keep the removed pending snapshot even if no further edit occurs.
        if (!_saveQueue.has(id)) _saveQueue.set(id, { timer: null, payload: pending?.payload || {
            _version: 4, chat_id_reference: value.chat_id_reference, updated_at: Date.now(), bucket: _snapshotBucket(originalBucket),
        } });
        if (_currentSessionFileId === id) toastr.warning('Session save could not be confirmed. Writes are paused; retry from the proposal editor.', EXT_DISPLAY, { timeOut: 15000 });
        return null;
    });
    if (success === null) return null;
    if (_closedFiles.has(fileName)) return false;
    if (!success) {
        if (_currentSessionFileId === fileName) commitBucketChanges();
        else if (pending && !_saveQueue.has(fileName)) {
            pending.payload.bucket = _snapshotBucket(originalBucket);
            pending.timer = setTimeout(() => {
                if (_proposalWrites.has(fileName)) return;
                _saveQueue.delete(fileName);
                _queueFileWrite(fileName, pending.payload, undefined, undefined, undefined, originalBucket);
            }, 1000);
            _saveQueue.set(fileName, pending);
        }
        return false;
    }
    return true;
    } finally {
        finishPromptProposalDecision(lease);
    }
}

export function createSession(name, isTemporary = false, recordStats = true) {
    if (!isActiveSessionReady()) {
        const ctx = SillyTavern.getContext();
        const id = _currentChatId(ctx);
        if (id && id !== 'default') return null;
        _applyLoadedState({ fileId: null, bucket: _emptyBucket(), onDisk: false, chatId: null, identity: getChatStorageIdentity(ctx) });
    }
    const bucket = getChatBucket();
    const id = genId('sess');
    const sess = { id, name: name || `Session ${bucket.sessions.length + 1}`, created: Date.now(), messages: [], isTemporary };

    if (recordStats) {
        const prev = bucket.sessions.find(s => s.id === bucket.activeSessionId);
        if (prev && prev.isTemporary) {
            bucket.sessions = bucket.sessions.filter(s => s.id !== prev.id);
        }
    }

    bucket.sessions.push(sess);
    _knownSessions.add(sess);
    bucket.activeSessionId = id;
    _activationGeneration++;

    if (recordStats) {
        import('./features/feature-stats.js').then(m => m.recordStat(m.SM.sess));
    }
    saveSessionsToMetadata();
    _dbgAdd('SESSION_CREATED', { id: sess.id, name: sess.name, isTemporary });
    return sess;
}

export function branchSessionAtMessage(source, messageId) {
    if (!isActiveSessionReady() || !_inMemoryBucket.sessions.includes(source)) throw new Error('The source session is unavailable.');
    const index = source.messages.findIndex(message => message.id === messageId);
    if (index < 0 || source.messages.slice(0, index + 1).some(message => message._streamPending)) throw new Error('Wait for the message to finish before branching.');
    const messages = structuredClone(source.messages.slice(0, index + 1));
    for (const message of messages) {
        message.id = genId('msg'); message._branchHistorical = true;
        for(const swipe of message.swipes||[])swipe._branchHistorical=true;
        delete message._tcTemp; delete message._streamPending;
        for (const call of message.toolCalls || []) {call.historical = true;if(call.status==='running'){call.status='warning';call.result??='Historical call; no operation was resumed in this branch.';}}
    }
    const branch = createSession(`${source.name || 'Session'} — branch`, false, false);
    if (!branch) throw new Error('Session storage is not ready.');
    Object.assign(branch, { messages, overrides: structuredClone(source.overrides || {}),
        pickedChatIndices: structuredClone(source.pickedChatIndices || []), tags: [...(source.tags || [])],
        branchedFrom: { sessionId: source.id, name: source.name, messageId, timestamp: Date.now() } });
    saveSessionsToMetadata();
    return branch;
}

export function getActiveSession(autoCreate = true) {
    if (!isActiveSessionReady()) {
        const ctx = SillyTavern.getContext();
        const id = _currentChatId(ctx);
        if (id && id !== 'default') return null;
        _applyLoadedState({ fileId: null, bucket: _emptyBucket(), onDisk: false, chatId: null, identity: getChatStorageIdentity(ctx) });
    }
    const bucket = getChatBucket();
    if (!bucket.sessions.length || !bucket.activeSessionId) {
        return autoCreate ? createSession(undefined, false, false) : null;
    }
    const sess = bucket.sessions.find(s => s.id === bucket.activeSessionId);
    if (sess) return sess;
    return autoCreate ? createSession(undefined, false, false) : null;
}

export function setActiveSession(sessionId) {
    const bucket = getChatBucket();
    if (!bucket.sessions.find(s => s.id === sessionId)) return;
    if (bucket.activeSessionId === sessionId) return;
    const prev = bucket.sessions.find(s => s.id === bucket.activeSessionId);
    if (prev && prev.isTemporary && prev.id !== sessionId) {
        bucket.sessions = bucket.sessions.filter(s => s.id !== prev.id);
    }
    bucket.activeSessionId = sessionId;
    _activationGeneration++;
    saveSessionsToMetadata();
    _dbgAdd('SESSION_SWITCHED', { id: sessionId });
}

export function deleteCurrentSession() {
    const bucket = getChatBucket();
    if (!bucket.sessions.length) return createSession();
    const deletedId = bucket.activeSessionId;
    const deletedSession = bucket.sessions.find(s => s.id === deletedId);
    bucket.sessions = bucket.sessions.filter(s => s.id !== bucket.activeSessionId);
    bucket.activeSessionId = bucket.sessions.length ? bucket.sessions[bucket.sessions.length - 1].id : null;
    if (deletedId) {
        try {
            const identity = JSON.parse(getChatStorageIdentity()).slice(0, 3);
            deleteLocalJournalKey(JOURNAL_KEY_PREFIX + JSON.stringify([...identity, deletedId]));
        } catch (_) {}
        if (deletedSession) _localJournalStores.delete(deletedSession);
    }
    _activationGeneration++;
    saveSessionsToMetadata();
    _dbgAdd('SESSION_DELETED', { id: deletedId });
    return getActiveSession(true);
}

export async function confirmDeleteCurrentSession(confirm) {
    const binding = captureChatStorageBinding();
    const session = getActiveSession(false);
    if (!binding.ready || !session) return { status: 'stale' };
    if (!await confirm()) return { status: 'cancelled' };
    if (!isChatStorageBindingCurrent(binding) || getActiveSession(false) !== session) return { status: 'stale' };
    return { status: 'deleted', session: deleteCurrentSession() };
}

export function getCurrentSession() {
    return getActiveSession(true);
}

export function addMessage(session, role, content, extra = {}) {
    const chatId = _currentChatId(SillyTavern.getContext());
    if (!session || ((chatId && chatId !== 'default') && (!isActiveSessionReady() || !_inMemoryBucket.sessions.includes(session)))) return null;
    const msg = { id: genId('msg'), role, content, timestamp: Date.now(), ...extra };
    session.messages.push(msg);
    if (session.messages.length > 400) session.messages = session.messages.slice(-400);
    saveSessionsToMetadata();
    return msg;
}

export function insertMessageAfter(session, afterMsgId, role, content, extra = {}) {
    const msg = { id: genId('msg'), role, content, timestamp: Date.now(), ...extra };
    const idx = afterMsgId ? session.messages.findIndex(m => m.id === afterMsgId) : -1;
    if (idx !== -1) session.messages.splice(idx + 1, 0, msg);
    else session.messages.push(msg);
    if (session.messages.length > 400) session.messages = session.messages.slice(-400);
    saveSessionsToMetadata();
    return msg;
}

export function updateMessage(session, msgId, newContent) {
    const msg = session.messages.find(m => m.id === msgId);
    if (msg) { msg.content = newContent; saveSessionsToMetadata(); }
}

export function pruneOrphanedJournalEntries(session, { deletedMessageIds = null } = {}) {
    if (!session || !Array.isArray(session.changeJournal) || !session.changeJournal.length) return 0;
    const msgSet = Array.isArray(deletedMessageIds) ? new Set(deletedMessageIds.filter(Boolean)) : null;
    const reconcileAll = !msgSet;

    let liveMsgIds = null;
    if (reconcileAll) {
        if (!Array.isArray(session.messages)) return 0;
        liveMsgIds = new Set(session.messages.map(m => m?.id).filter(Boolean));
    }

    const before = session.changeJournal.length;
    session.changeJournal = session.changeJournal.filter(entry => {
        if (!entry || !entry.sourceMessageId) return true;
        if (entry.applyPending || entry.replayPending || isChangeProposalOperationLive(entry)) return true;
        if (msgSet && msgSet.has(entry.sourceMessageId)) return false;
        if (reconcileAll && !liveMsgIds.has(entry.sourceMessageId)) return false;
        return true;
    });

    const removed = before - session.changeJournal.length;
    if (removed > 0) {
        try { persistLocalJournalNow(session); } catch (_) {}
    }
    return removed;
}

export function truncateAfter(session, msgId) {
    const idx = session.messages.findIndex(m => m.id === msgId);
    if (idx !== -1) {
        const removed = session.messages.splice(idx + 1);
        pruneOrphanedJournalEntries(session, { deletedMessageIds: removed.map(m => m.id) });
        saveSessionsToMetadata();
    }
}

export function deleteMsg(session, msgId) {
    if (typeof msgId !== 'string' || !msgId) return;
    const idx = session.messages.findIndex(m => m.id === msgId);
    if (idx !== -1) {
        session.messages.splice(idx, 1);
        pruneOrphanedJournalEntries(session, { deletedMessageIds: [msgId] });
        saveSessionsToMetadata();
    }
}

export function truncateFrom(session, msgId) {
    const idx = session.messages.findIndex(m => m.id === msgId);
    if (idx !== -1) {
        const removed = session.messages.splice(idx);
        pruneOrphanedJournalEntries(session, { deletedMessageIds: removed.map(m => m.id) });
        saveSessionsToMetadata();
    }
}

// ─── Macro Expansion Helper ────────────────────────────────────────────────

export function expandMacros(text) {
    if (!text) return text;
    text = text.replace(/\{\{active_prompts_names\}\}/gi, () => activeEditablePromptNames(getEffectiveSettings(getCurrentSession())));
    try {
        const ctx = SillyTavern.getContext();
        if (typeof ctx.substituteParams === 'function') {
            return ctx.substituteParams(text);
        }
        if (typeof window.substituteParams === 'function') {
            return window.substituteParams(text, ctx.name1, ctx.name2);
        }
    } catch (e) {
        console.warn(`[${EXT_DISPLAY}] Macro expansion error:`, e);
    }
    try {
        const ctx = SillyTavern.getContext();
        const char = ctx.characters?.[ctx.characterId];
        const d = char?.data || {};
        const now = new Date();
        return text
            .replace(/\{\{user\}\}/gi, ctx.name1 || 'User')
            .replace(/\{\{char\}\}/gi, char?.name || ctx.name2 || 'Character')
            .replace(/\{\{time\}\}/gi, now.toLocaleTimeString())
            .replace(/\{\{date\}\}/gi, now.toLocaleDateString())
            .replace(/\{\{isodate\}\}/gi, now.toISOString().split('T')[0])
            .replace(/\{\{isotime\}\}/gi, now.toTimeString().slice(0, 5))
            .replace(/\{\{lastMessage\}\}/gi, () => {
                const msgs = ctx.chat;
                return msgs?.[msgs.length - 1]?.mes || '';
            })
            .replace(/\{\{lastUserMessage\}\}/gi, () => {
                const msgs = ctx.chat;
                if (!msgs) return '';
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (msgs[i].is_user) return msgs[i].mes || '';
                }
                return '';
            })
            .replace(/\{\{lastCharMessage\}\}/gi, () => {
                const msgs = ctx.chat;
                if (!msgs) return '';
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (!msgs[i].is_user) return msgs[i].mes || '';
                }
                return '';
            })
            .replace(/\{\{description\}\}/gi, d.description || char?.description || '')
            .replace(/\{\{personality\}\}/gi, d.personality || char?.personality || '')
            .replace(/\{\{scenario\}\}/gi, d.scenario || char?.scenario || '');
    } catch (_) {
        return text;
    }
}

const READONLY_PROMPT_PREVIEW_MACROS = new Set(['user', 'char', 'active_prompts_names']);

function _isProtectedPromptMacro(inner) {
    const trimmed = String(inner || '').trim();
    if (!trimmed) return false;
    if (/^outlet(?:\s*::|\s*:|\s|$)/i.test(trimmed)) return true;
    if (/^(?:active_lorebooks|lorebook_output|char_edit_fields|char_edit_format|char_create_format|chat_edit_format|active_chat_ids|current_memories|memory_format|tools_list|tool_call_format)$/i.test(trimmed)) return true;
    if (/^(?:set|add|inc|dec|delete|flush)(?:local|global)?var(?:key)?(?:\s*::|\s*:|\s|$)/i.test(trimmed)) return true;
    if (/^(?:roll|random|pick)(?:\s*::|\s*:|\s|$)/i.test(trimmed)) return true;
    if (/^[.$][^\s}=+-]+(?:\s*(?:\+=|-=|=|\+\+|--))/.test(trimmed)) return true;
    return false;
}

function _maskProtectedPromptMacros(text, keepNames) {
    const protectedTokens = [];
    let out = '';
    let i = 0;
    while (i < text.length) {
        if (text[i] === '{' && text[i + 1] === '{') {
            let depth = 1;
            let j = i + 2;
            while (j < text.length && depth > 0) {
                if (text[j] === '{' && text[j + 1] === '{') { depth++; j += 2; continue; }
                if (text[j] === '}' && text[j + 1] === '}') { depth--; j += 2; continue; }
                j++;
            }
            if (depth === 0) {
                const rawToken = text.slice(i, j);
                const inner = text.slice(i + 2, j - 2);
                if (_isProtectedPromptMacro(inner) || (keepNames && /^(user|char)$/i.test(inner.trim()))) {
                    const sentinel = `\uE000SCP_PM_${protectedTokens.length}\uE001`;
                    protectedTokens.push({ sentinel, rawToken });
                    out += sentinel;
                } else {
                    out += rawToken;
                }
                i = j;
                continue;
            }
        }
        out += text[i];
        i++;
    }
    return { masked: out, protectedTokens };
}

export function expandReadOnlyPromptMacros(text, { settings = null, previewState = null, keepNames = false } = {}) {
    if (!text || typeof text !== 'string' || !text.includes('{{')) return text;
    if (!settings?.autoExpandMacros) return text;

    const { masked, protectedTokens } = _maskProtectedPromptMacros(text, keepNames);
    if (!masked.includes('{{')) return text;

    const restore = str => {
        let res = str;
        for (const { sentinel, rawToken } of protectedTokens) {
            res = res.replace(sentinel, () => rawToken);
        }
        return res;
    };

    if (previewState) {
        const hasOtherMacros = masked.replace(/\{\{(\w+)\}\}/g, (macro, name) =>
            READONLY_PROMPT_PREVIEW_MACROS.has(name.toLowerCase()) ? '' : macro).includes('{{');
        if (hasOtherMacros) {
            previewState.deferredMacros = true;
            return text;
        }
        const ctx = SillyTavern.getContext();
        const names = { user: ctx.name1 || 'User', char: ctx.name2 || ctx.characters?.[ctx.characterId]?.name || 'Character' };
        const expandedPreview = masked.replace(/\{\{(user|char|active_prompts_names)\}\}/gi, (_, name) =>
            name.toLowerCase() === 'active_prompts_names'
                ? activeEditablePromptNames(settings)
                : names[name.toLowerCase()]);
        return restore(expandedPreview);
    }

    return restore(expandMacros(masked));
}

import { showCustomDialog, escHtml } from './utils/util-dom.js';

export function exportCurrentSession() {
    try {
        const sess = getCurrentSession();
        const { charId, chatId } = getBindingKey();
        const ctx = SillyTavern.getContext();
        const charName = ctx.characters?.[ctx.characterId]?.name || 'unknown';
        const exportData = {
            version: 1,
            exported: new Date().toISOString(),
            charName,
            session: JSON.parse(JSON.stringify({ ...sess, changeJournal: getAcknowledgedChangeJournal(sess), promptProposalEvents: getAcknowledgedPromptProposalEvents(sess) })),
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const safeName = sess.name.replace(/[^a-z0-9]/gi, '_').slice(0, 40) || 'session';
        a.download = `st-copilot-session-${safeName}.json`;
        a.click();
        URL.revokeObjectURL(url);
        toastr.success('Session exported.', EXT_DISPLAY);
    } catch (e) {
        toastr.error(`Export failed: ${e.message}`, EXT_DISPLAY);
    }
}

export function importSession(onSuccessCallback) {
    const binding = captureChatStorageBinding();
    if (!binding.ready) return;
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json';
    inp.onchange = async () => {
        const file = inp.files?.[0]; if (!file) return;
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            const hasTransientRows = (data.session?.messages || []).some(message => message && typeof message === 'object' && !!message._streamPending);
            const invalidAttachmentIds = (data.session?.messages || []).some(message => {
                if (!Array.isArray(message?.attachments)) return false;
                const ids = message.attachments.map(item => item?.id);
                return ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length;
            });
            if (!data.session || hasTransientRows || invalidAttachmentIds || !_validBucket({ activeSessionId: data.session.id, sessions: [data.session] })) {
                toastr.error('Invalid session file.', EXT_DISPLAY); return;
            }
            const ok = await showCustomDialog({
                type: 'confirm',
                title: 'Import Session',
                message: `Import session "${data.session.name || 'unnamed'}"${data.charName ? ` (from ${data.charName})` : ''}? It will be added to the current chat metadata.`,
            });
            if (!ok || !isChatStorageBindingCurrent(binding)) return;
            const bucket = getChatBucket();
            const imported = { ...data.session, id: genId('sess'), name: `${data.session.name || 'Imported'} (imported)` };
            imported.isTemporary = false;
            for (const event of imported.promptProposalEvents || []) {
                if (event.status === 'applied' && !isValidPromptUndoEvent(event)) { event.readOnly = true; event.reason = 'Unsupported imported prompt undo data. This history is read-only.'; }
            }
            for (const entry of imported.changeJournal || []) {
                if (!isChangeProposalIdUnique(imported, entry.id)) { entry.readOnly = true; entry.reversible = false; entry.reason = 'Duplicate proposal ID. This imported history is read-only.'; }
                if (entry.source === 'native-prompt') {
                    entry.readOnly = true;
                    entry.reversible = false;
                    entry.reason = 'Imported preset history is read-only.';
                }
                if (entry.source === 'character' && entry.undoData && !isValidCharacterUndoData(entry.undoData)) {
                    entry.reversible = false; delete entry.undoData;
                    entry.reason = 'Imported character undo data is unsupported. No character write is allowed.';
                }
            }
            if (!_validBucket({ ...bucket, activeSessionId: imported.id, sessions: [...bucket.sessions, imported] })) { toastr.error('Invalid session file.', EXT_DISPLAY); return; }
            bucket.sessions.push(imported);
            _knownSessions.add(imported);
            bucket.activeSessionId = imported.id;
            _activationGeneration++;
            saveSessionsToMetadata();
            toastr.success(`Session "${escHtml(imported.name)}" imported.`, EXT_DISPLAY);
            if (onSuccessCallback) onSuccessCallback();
        } catch (e) {
            toastr.error(`Import failed: ${e.message}`, EXT_DISPLAY);
        }
    };
    inp.click();
}

export function showSessionDialog({ defaultName = '' } = {}) {
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'scp-dialog-overlay';
        overlay.innerHTML = `
            <div class="scp-dialog-box">
                <div class="scp-dialog-title">New Session</div>
                <div class="scp-dialog-msg">Session name:</div>
                <input type="text" class="scp-dialog-input" value="${escHtml(defaultName)}" placeholder="${escHtml(defaultName)}">
                <label class="scp-sess-tmp-label">
                    <div class="scp-lb-toggle" id="scp-sess-tmp-toggle"><div class="scp-lb-toggle-knob"></div></div>
                    <span>Temporary — auto-delete when switching</span>
                </label>
                <div class="scp-dialog-btns">
                    <button class="scp-dialog-btn scp-dialog-cancel">Cancel</button>
                    <button class="scp-dialog-btn scp-dialog-ok">Create</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        let isTemporary = false;
        const toggle = overlay.querySelector('#scp-sess-tmp-toggle');
        toggle.addEventListener('click', () => {
            isTemporary = !isTemporary;
            toggle.classList.toggle('active', isTemporary);
        });
        const input = overlay.querySelector('.scp-dialog-input');
        const okBtn = overlay.querySelector('.scp-dialog-ok');
        const cancelBtn = overlay.querySelector('.scp-dialog-cancel');
        const close = val => { overlay.classList.remove('visible'); setTimeout(() => overlay.remove(), 150); resolve(val); };
        input.focus(); input.select();
        okBtn.addEventListener('click', () => close({ name: input.value, isTemporary }));
        cancelBtn.addEventListener('click', () => close(null));
        let _mdTarget = null;
        overlay.addEventListener('mousedown', e => { _mdTarget = e.target; });
        overlay.addEventListener('click', e => { if (e.target === overlay && _mdTarget === overlay) close(null); });
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); close({ name: input.value, isTemporary }); }
            if (e.key === 'Escape') close(null);
        });
        requestAnimationFrame(() => overlay.classList.add('visible'));
    });
}

export function getSessionFavKey() {
    const { charId, chatId } = getBindingKey();
    return `${charId} ${chatId}`;
}

export function getStarredMessages() {
    const s = getSettings();
    const key = getSessionFavKey();
    if (!s.starredMessages[key]) s.starredMessages[key] = [];
    return s.starredMessages[key];
}

export function isMessageStarred(msgId) {
    return getStarredMessages().includes(msgId);
}

export function toggleStarMessage(msgId) {
    const s = getSettings();
    const key = getSessionFavKey();
    if (!s.starredMessages[key]) s.starredMessages[key] = [];
    const arr = s.starredMessages[key];
    const idx = arr.indexOf(msgId);
    if (idx >= 0) arr.splice(idx, 1);
    else arr.push(msgId);
    saveSettings();
    return idx < 0; // true = now starred
}
import { createId } from './utils/util-id.js';
