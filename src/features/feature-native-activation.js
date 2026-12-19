export async function evaluateNativeLorebook(options) {
    const {
        entries,
        messages,
        settings = {},
        context = {},
        metadata = {},
        globalScanData = {},
        tokenize = async (text) => Math.ceil(text.length / 3.5),
        substitute = (text) => text,
        random = Math.random,
        regexTransform = (text) => text,
    } = options;
    const {
        world_info_depth = 2,
        world_info_min_activations = 0,
        world_info_min_activations_depth_max = 0,
        world_info_budget = 25,
        world_info_recursive = false,
        world_info_case_sensitive = false,
        world_info_match_whole_words = false,
        world_info_budget_cap = 0,
        world_info_use_group_scoring = false,
        world_info_max_recursion_steps = 0,
    } = settings;
    const world_info_overflow_alert = false,
        MAX_SCAN_DEPTH = 1000,
        DEFAULT_DEPTH = 4,
        DEFAULT_WEIGHT = 100,
        KNOWN_DECORATORS = ['@@activate', '@@dont_activate'];
    const GENERATION_TYPE_TRIGGERS = ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet'];
    const world_info_logic = { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 },
        scan_state = { NONE: 0, INITIAL: 1, RECURSION: 2, MIN_ACTIVATIONS: 3 };
    const world_info_position = {
            before: 0,
            after: 1,
            ANTop: 2,
            ANBottom: 3,
            atDepth: 4,
            EMTop: 5,
            EMBottom: 6,
            outlet: 7,
        },
        wi_anchor_position = { before: 0, after: 1 };
    const extension_prompt_roles = { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
        sortFn = (a, b) => b.order - a.order;
    const defaultGlobalScanData = {
        trigger: 'normal',
        personaDescription: '',
        characterDescription: '',
        characterPersonality: '',
        characterDepthPrompt: '',
        scenario: '',
        creatorNotes: '',
    };
    const chat_metadata = structuredClone(metadata),
        this_chid = context.characterId,
        characters = context.characters || [];
    const getContext = () => ({
        ...context,
        extensionPrompts: context.extensionPrompts || {},
        tagMap: context.tagMap || {},
    });
    const getCharaFilename = () =>
        context.characterFilename || characters[this_chid]?.avatar?.replace(/\.[^.]+$/, '') || '';
    const getTagKeyForEntity = () => characters[this_chid]?.avatar;
    const getExtensionPromptByName = async (key) => context.extensionPrompts?.[key]?.value || '';
    const tokenCache = new Map();
    const cachedTokenize = async (text) => {
        const str = String(text || '');
        if (!str) return 0;
        if (tokenCache.has(str)) return tokenCache.get(str);
        const count = await tokenize(str);
        tokenCache.set(str, count);
        return count;
    };
    const substituteParams = substitute,
        getTokenCountAsync = cachedTokenize,
        getRegexedString = regexTransform,
        regex_placement = { WORLD_INFO: 5 };
    const dynamicMacroRe = /(?:roll|random|pick|setvar|addvar|incvar|decvar|setglobalvar|addglobalvar|incglobalvar|decglobalvar|time|date|weekday|isotime|isodate|idle_duration|time_UTC|::=|\+=|-=)/i;
    const macroTriggerRe = /<(?:user|bot|char|charifnotgroup)>/i;
    const keySubstituteCache = new Map();
    const safeSubstitute = (value) => {
        const str = String(value ?? '');
        if (!str || (!str.includes('{{') && !macroTriggerRe.test(str))) return str;
        if (dynamicMacroRe.test(str)) return substituteParams(str);
        if (keySubstituteCache.has(str)) return keySubstituteCache.get(str);
        const out = substituteParams(str);
        if (keySubstituteCache.size < 2000) keySubstituteCache.set(str, out);
        return out;
    };
    const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, (character) => '\\' + character);
    const shouldWIAddPrompt = false,
        NOTE_MODULE_NAME = '2_floating_prompt',
        metadata_keys = {},
        extension_settings = {};
    const trace = new Map(),
        loops = [],
        renderedContents = new Map();
    const key = (entry) => JSON.stringify([entry.world, entry.uid]);
    const record = (entry, data) => {
        const row = trace.get(key(entry));
        if (row) {
            row.events.push(data);
            if (data.reason) row.reason = data.reason;
            Object.assign(row, Object.fromEntries(Object.entries(data).filter(([name]) => name !== 'reason')));
        }
    };
    const event_types = { WORLDINFO_SCAN_DONE: 'scan' };
    const eventSource = {
        emit: async (name, args) => {
            loops.push({
                loop: args.state.loopCount,
                state: args.state.current,
                budget: args.budget.current,
                overflowed: args.budget.overflowed,
            });
            for (const entry of args.new.successful.filter((entry) =>
                args.activated.entries.has(`${entry.world}.${entry.uid}`),
            ))
                record(entry, { activated: true, loop: args.state.loopCount, scanState: args.state.current });
        },
    };
    const console = { debug() {}, log() {}, warn() {}, error() {} };
    const toastr = { warning() {} };
    let currentLoop = 0;
    const scanInfo = new WeakMap(),
        expandedContents = new Map(),
        preparedById = new Map();
    function traceMatch(entry, buffer, keyword) {
        const row = trace.get(key(entry)),
            info = scanInfo.get(entry);
        if (!row || !info) return;
        const { state, loop, depth, start } = info,
            sources = [],
            parents = [];
        messages.slice(start, depth).forEach((value, index) => {
            if (buffer._matchKeys(value, keyword, entry))
                sources.push(options.sourceLabels?.[start + index] || 'Scan message #' + (start + index));
        });
        const fields = {
            matchPersonaDescription: 'personaDescription',
            matchCharacterDescription: 'characterDescription',
            matchCharacterPersonality: 'characterPersonality',
            matchCharacterDepthPrompt: 'characterDepthPrompt',
            matchScenario: 'scenario',
            matchCreatorNotes: 'creatorNotes',
        };
        for (const [flag, name] of Object.entries(fields))
            if (entry[flag] && globalScanData[name] && buffer._matchKeys(globalScanData[name], keyword, entry))
                sources.push(name);
        for (const [name, prompt] of Object.entries(context.extensionPrompts || {}))
            if (prompt.scan && buffer._matchKeys(prompt.value || '', keyword, entry))
                sources.push('Extension prompt: ' + name);
        if (state !== 3)
            for (const [id, content] of expandedContents) {
                const previous = trace.get(id);
                if (
                    previous?.activated &&
                    previous.loop < loop &&
                    !preparedById.get(id)?.preventRecursion &&
                    buffer._matchKeys(content, keyword, entry)
                )
                    parents.push(id);
            }
        const existing = row.matches.find((match) => match.keyword === keyword && match.loop === loop);
        if (!existing) row.matches.push({ keyword, sources, parents, loop });
    }
    class WorldInfoBuffer {
        static externalActivations = new Map();

        #globalScanData = null;

        #depthBuffer = [];

        #recurseBuffer = [];

        #injectBuffer = [];

        #skew = 0;

        #startDepth = 0;

        #scanCache = new Map();

        #lowerCache = new Map();

        #regexCache = new Map();

        #wordRegexCache = new Map();

        constructor(messages, globalScanData) {
            this.#initDepthBuffer(messages);
            this.#globalScanData = globalScanData;
        }

        #initDepthBuffer(messages) {
            for (let depth = 0; depth < MAX_SCAN_DEPTH; depth++) {
                if (messages[depth]) {
                    this.#depthBuffer[depth] = messages[depth].trim();
                }
                if (depth === messages.length - 1) {
                    break;
                }
            }
        }

        #transformString(str, entry) {
            const caseSensitive = entry.caseSensitive ?? world_info_case_sensitive;
            if (caseSensitive) return str;
            if (this.#lowerCache.has(str)) return this.#lowerCache.get(str);
            const lowered = str.toLowerCase();
            if (this.#lowerCache.size < 2000) this.#lowerCache.set(str, lowered);
            return lowered;
        }

        get(entry, scanState) {
            let depth = entry.scanDepth ?? this.getDepth();
            if (depth <= this.#startDepth) {
                return '';
            }

            if (depth < 0) {
                console.error(`[WI] Invalid WI scan depth ${depth}. Must be >= 0`);
                return '';
            }

            if (depth > MAX_SCAN_DEPTH) {
                console.warn(`[WI] Invalid WI scan depth ${depth}. Truncating to ${MAX_SCAN_DEPTH}`);
                depth = MAX_SCAN_DEPTH;
            }

            scanInfo.set(entry, { state: scanState, loop: currentLoop, depth, start: this.#startDepth });

            const flagsMask =
                (entry.matchPersonaDescription ? 1 : 0) |
                (entry.matchCharacterDescription ? 2 : 0) |
                (entry.matchCharacterPersonality ? 4 : 0) |
                (entry.matchCharacterDepthPrompt ? 8 : 0) |
                (entry.matchScenario ? 16 : 0) |
                (entry.matchCreatorNotes ? 32 : 0);
            const recurseLen = scanState !== scan_state.MIN_ACTIVATIONS ? this.#recurseBuffer.length : 0;
            const cacheKey = `${depth}|${this.#startDepth}|${flagsMask}|${this.#injectBuffer.length}|${recurseLen}`;
            if (this.#scanCache.has(cacheKey)) {
                return this.#scanCache.get(cacheKey);
            }

            const MATCHER = '\x01';
            const JOINER = '\n' + MATCHER;
            let result = MATCHER + this.#depthBuffer.slice(this.#startDepth, depth).join(JOINER);

            if (entry.matchPersonaDescription && this.#globalScanData.personaDescription) {
                result += JOINER + this.#globalScanData.personaDescription;
            }
            if (entry.matchCharacterDescription && this.#globalScanData.characterDescription) {
                result += JOINER + this.#globalScanData.characterDescription;
            }
            if (entry.matchCharacterPersonality && this.#globalScanData.characterPersonality) {
                result += JOINER + this.#globalScanData.characterPersonality;
            }
            if (entry.matchCharacterDepthPrompt && this.#globalScanData.characterDepthPrompt) {
                result += JOINER + this.#globalScanData.characterDepthPrompt;
            }
            if (entry.matchScenario && this.#globalScanData.scenario) {
                result += JOINER + this.#globalScanData.scenario;
            }
            if (entry.matchCreatorNotes && this.#globalScanData.creatorNotes) {
                result += JOINER + this.#globalScanData.creatorNotes;
            }

            if (this.#injectBuffer.length > 0) {
                result += JOINER + this.#injectBuffer.join(JOINER);
            }

            if (recurseLen > 0) {
                result += JOINER + this.#recurseBuffer.join(JOINER);
            }

            if (this.#scanCache.size < 256) this.#scanCache.set(cacheKey, result);
            return result;
        }

        matchKeys(haystack, needle, entry) {
            const matched = this._matchKeys(haystack, needle, entry);
            if (matched) traceMatch(entry, this, needle);
            return matched;
        }
        _matchKeys(haystack, needle, entry) {
            let keyRegex;
            if (this.#regexCache.has(needle)) {
                keyRegex = this.#regexCache.get(needle);
            } else {
                keyRegex = parseRegexFromString(needle) || null;
                if (this.#regexCache.size < 2000) this.#regexCache.set(needle, keyRegex);
            }
            if (keyRegex) {
                if (keyRegex.global || keyRegex.sticky) keyRegex.lastIndex = 0;
                return keyRegex.test(haystack);
            }

            haystack = this.#transformString(haystack, entry);
            const transformedString = this.#transformString(needle, entry);
            const matchWholeWords = entry.matchWholeWords ?? world_info_match_whole_words;

            if (matchWholeWords) {
                const keyWords = transformedString.split(/\s+/);

                if (keyWords.length > 1) {
                    return haystack.includes(transformedString);
                } else {
                    let regex = this.#wordRegexCache.get(transformedString);
                    if (!regex) {
                        regex = new RegExp(`(?:^|\\W)(${escapeRegex(transformedString)})(?:$|\\W)`);
                        if (this.#wordRegexCache.size < 2000) this.#wordRegexCache.set(transformedString, regex);
                    }
                    if (regex.test(haystack)) {
                        return true;
                    }
                }
            } else {
                return haystack.includes(transformedString);
            }

            return false;
        }

        addRecurse(message) {
            this.#recurseBuffer.push(message);
        }

        addInject(message) {
            this.#injectBuffer.push(message);
        }

        hasRecurse() {
            return this.#recurseBuffer.length > 0;
        }

        advanceScan() {
            this.#skew++;
        }

        getDepth() {
            return world_info_depth + this.#skew;
        }

        getExternallyActivated(entry) {
            return WorldInfoBuffer.externalActivations.get(`${entry.world}.${entry.uid}`);
        }

        resetExternalEffects() {
            WorldInfoBuffer.externalActivations = new Map();
        }

        getScore(entry, scanState) {
            const bufferState = this.get(entry, scanState);
            let numberOfPrimaryKeys = 0;
            let numberOfSecondaryKeys = 0;
            let primaryScore = 0;
            let secondaryScore = 0;

            if (Array.isArray(entry.key)) {
                numberOfPrimaryKeys = entry.key.length;
                for (const key of entry.key) {
                    if (this.matchKeys(bufferState, key, entry)) {
                        primaryScore++;
                    }
                }
            }

            if (Array.isArray(entry.keysecondary)) {
                numberOfSecondaryKeys = entry.keysecondary.length;
                for (const key of entry.keysecondary) {
                    if (this.matchKeys(bufferState, key, entry)) {
                        secondaryScore++;
                    }
                }
            }

            if (!numberOfPrimaryKeys) {
                return 0;
            }

            if (numberOfSecondaryKeys > 0) {
                switch (entry.selectiveLogic) {
                    case world_info_logic.AND_ANY:
                        return primaryScore + secondaryScore;
                    case world_info_logic.AND_ALL:
                        return secondaryScore === numberOfSecondaryKeys ? primaryScore + secondaryScore : primaryScore;
                }
            }

            return primaryScore;
        }
    }

    class WorldInfoTimedEffects {
        #chat = [];

        #entries = [];

        #isDryRun = false;

        #buffer = {
            sticky: [],
            cooldown: [],
            delay: [],
        };

        #onEnded = {
            sticky: (entry) => {
                if (!entry.cooldown) {
                    return;
                }

                const key = this.#getEntryKey(entry);
                const effect = this.#getEntryTimedEffect('cooldown', entry, true);
                chat_metadata.timedWorldInfo.cooldown[key] = effect;
                console.log(
                    `[WI] Adding cooldown entry ${key} on ended sticky: start=${effect.start}, end=${effect.end}, protected=${effect.protected}`,
                );
                this.#buffer.cooldown.push(entry);
            },

            cooldown: (entry) => {
                console.debug('[WI] Cooldown ended for entry', entry.uid);
            },

            delay: () => {},
        };

        constructor(chat, entries, isDryRun = false) {
            this.#chat = chat;
            this.#entries = entries;
            this.#isDryRun = isDryRun;
            this.#ensureChatMetadata();
        }

        #ensureChatMetadata() {
            if (!chat_metadata.timedWorldInfo) {
                chat_metadata.timedWorldInfo = {};
            }

            ['sticky', 'cooldown'].forEach((type) => {
                if (!chat_metadata.timedWorldInfo[type] || typeof chat_metadata.timedWorldInfo[type] !== 'object') {
                    chat_metadata.timedWorldInfo[type] = {};
                }

                Object.entries(chat_metadata.timedWorldInfo[type]).forEach(([key, value]) => {
                    if (!value || typeof value !== 'object') {
                        delete chat_metadata.timedWorldInfo[type][key];
                    }
                });
            });
        }

        #getEntryHash(entry) {
            return entry.hash;
        }

        #getEntryKey(entry) {
            return `${entry.world}.${entry.uid}`;
        }

        #getEntryTimedEffect(type, entry, isProtected) {
            return {
                hash: this.#getEntryHash(entry),
                start: this.#chat.length,
                end: this.#chat.length + Number(entry[type]),
                protected: !!isProtected,
            };
        }

        #checkTimedEffectOfType(type, buffer, onEnded) {
            const effects = Object.entries(chat_metadata.timedWorldInfo[type]);
            for (const [key, value] of effects) {
                console.log(`[WI] Processing ${type} entry ${key}`, value);
                const entry = this.#entries.find((x) => String(this.#getEntryHash(x)) === String(value.hash));

                if (this.#chat.length <= Number(value.start) && !value.protected) {
                    console.log(`[WI] Removing ${type} entry ${key} from timedWorldInfo: chat not advanced`, value);
                    delete chat_metadata.timedWorldInfo[type][key];
                    continue;
                }

                if (!entry) {
                    if (this.#chat.length >= Number(value.end)) {
                        console.log(
                            `[WI] Removing ${type} entry from timedWorldInfo: entry not found and interval passed`,
                            entry,
                        );
                        delete chat_metadata.timedWorldInfo[type][key];
                    }
                    continue;
                }

                if (!entry[type]) {
                    console.log(`[WI] Removing ${type} entry from timedWorldInfo: entry not ${type}`, entry);
                    delete chat_metadata.timedWorldInfo[type][key];
                    continue;
                }

                if (this.#chat.length >= Number(value.end)) {
                    console.log(`[WI] Removing ${type} entry from timedWorldInfo: ${type} interval passed`, entry);
                    delete chat_metadata.timedWorldInfo[type][key];
                    if (typeof onEnded === 'function') {
                        onEnded(entry);
                    }
                    continue;
                }

                buffer.push(entry);
                console.log(`[WI] Timed effect "${type}" applied to entry`, entry);
            }
        }

        #checkDelayEffect(buffer) {
            for (const entry of this.#entries) {
                if (!entry.delay) {
                    continue;
                }

                if (this.#chat.length < entry.delay) {
                    buffer.push(entry);
                    console.log('[WI] Timed effect "delay" applied to entry', entry);
                }
            }
        }

        checkTimedEffects() {
            if (!this.#isDryRun) {
                this.#checkTimedEffectOfType('sticky', this.#buffer.sticky, this.#onEnded.sticky.bind(this));
                this.#checkTimedEffectOfType('cooldown', this.#buffer.cooldown, this.#onEnded.cooldown.bind(this));
            }
            this.#checkDelayEffect(this.#buffer.delay);
        }

        getEffectMetadata(type, entry) {
            if (!this.isValidEffectType(type)) {
                return null;
            }

            const key = this.#getEntryKey(entry);
            return chat_metadata.timedWorldInfo[type][key];
        }

        #setTimedEffectOfType(type, entry) {
            if (!entry[type]) {
                return;
            }

            const key = this.#getEntryKey(entry);

            if (!chat_metadata.timedWorldInfo[type][key]) {
                const effect = this.#getEntryTimedEffect(type, entry, false);
                chat_metadata.timedWorldInfo[type][key] = effect;

                console.log(
                    `[WI] Adding ${type} entry ${key}: start=${effect.start}, end=${effect.end}, protected=${effect.protected}`,
                );
            }
        }

        setTimedEffects(activatedEntries) {
            if (this.#isDryRun) return;
            for (const entry of activatedEntries) {
                this.#setTimedEffectOfType('sticky', entry);
                this.#setTimedEffectOfType('cooldown', entry);
            }
        }

        setTimedEffect(type, entry, newState) {
            if (!this.isValidEffectType(type)) {
                return;
            }
            if (this.#isDryRun && type !== 'delay') {
                return;
            }

            const key = this.#getEntryKey(entry);
            delete chat_metadata.timedWorldInfo[type][key];

            if (newState) {
                const effect = this.#getEntryTimedEffect(type, entry, false);
                chat_metadata.timedWorldInfo[type][key] = effect;
                console.log(
                    `[WI] Adding ${type} entry ${key}: start=${effect.start}, end=${effect.end}, protected=${effect.protected}`,
                );
            }
        }

        isValidEffectType(type) {
            return typeof type === 'string' && ['sticky', 'cooldown', 'delay'].includes(type.trim().toLowerCase());
        }

        isEffectActive(type, entry) {
            if (!this.isValidEffectType(type)) {
                return false;
            }

            return this.#buffer[type]?.some((x) => this.#getEntryHash(x) === this.#getEntryHash(entry)) ?? false;
        }

        cleanUp() {
            for (const buffer of Object.values(this.#buffer)) {
                buffer.splice(0, buffer.length);
            }
        }
    }

    function parseDecorators(content) {
        const isKnownDecorator = (data) => {
            if (data.startsWith('@@@')) {
                data = data.substring(1);
            }

            for (let i = 0; i < KNOWN_DECORATORS.length; i++) {
                if (data.startsWith(KNOWN_DECORATORS[i])) {
                    return true;
                }
            }
            return false;
        };

        if (content.startsWith('@@')) {
            let newContent = content;
            const splited = content.split('\n');
            let decorators = [];
            let fallbacked = false;

            for (let i = 0; i < splited.length; i++) {
                if (splited[i].startsWith('@@')) {
                    if (splited[i].startsWith('@@@') && !fallbacked) {
                        continue;
                    }

                    if (isKnownDecorator(splited[i])) {
                        decorators.push(splited[i].startsWith('@@@') ? splited[i].substring(1) : splited[i]);
                        fallbacked = false;
                    } else {
                        fallbacked = true;
                    }
                } else {
                    newContent = splited.slice(i).join('\n');
                    break;
                }
            }
            return [decorators, newContent];
        }

        return [[], content];
    }

    function parseRegexFromString(input) {
        let match = input.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
        if (!match) {
            return null;
        }

        let [, pattern, flags] = match;

        if (pattern.match(/(^|[^\\])\//)) {
            return null;
        }

        pattern = pattern.replace('\\/', '/');

        try {
            return new RegExp(pattern, flags);
        } catch (e) {
            return null;
        }
    }

    const newWorldInfoEntryDefinition = {
        key: { default: [], type: 'array' },
        keysecondary: { default: [], type: 'array' },
        comment: { default: '', type: 'string' },
        content: { default: '', type: 'string' },
        constant: { default: false, type: 'boolean' },
        vectorized: { default: false, type: 'boolean' },
        selective: { default: true, type: 'boolean' },
        selectiveLogic: { default: world_info_logic.AND_ANY, type: 'enum' },
        addMemo: { default: false, type: 'boolean' },
        order: { default: 100, type: 'number' },
        position: { default: 0, type: 'number' },
        disable: { default: false, type: 'boolean' },
        ignoreBudget: { default: false, type: 'boolean' },
        excludeRecursion: { default: false, type: 'boolean' },
        preventRecursion: { default: false, type: 'boolean' },
        matchPersonaDescription: { default: false, type: 'boolean' },
        matchCharacterDescription: { default: false, type: 'boolean' },
        matchCharacterPersonality: { default: false, type: 'boolean' },
        matchCharacterDepthPrompt: { default: false, type: 'boolean' },
        matchScenario: { default: false, type: 'boolean' },
        matchCreatorNotes: { default: false, type: 'boolean' },
        delayUntilRecursion: { default: 0, type: 'number' },
        probability: { default: 100, type: 'number' },
        useProbability: { default: true, type: 'boolean' },
        depth: { default: DEFAULT_DEPTH, type: 'number' },
        outletName: { default: '', type: 'string' },
        group: { default: '', type: 'string' },
        groupOverride: { default: false, type: 'boolean' },
        groupWeight: { default: DEFAULT_WEIGHT, type: 'number' },
        scanDepth: { default: null, type: 'number?' },
        caseSensitive: { default: null, type: 'boolean?' },
        matchWholeWords: { default: null, type: 'boolean?' },
        useGroupScoring: { default: null, type: 'boolean?' },
        automationId: { default: '', type: 'string' },
        role: { default: 0, type: 'enum' },
        sticky: { default: null, type: 'number?' },
        cooldown: { default: null, type: 'number?' },
        delay: { default: null, type: 'number?' },
        characterFilterNames: { default: [], type: 'array', excludeFromTemplate: true },
        characterFilterTags: { default: [], type: 'array', excludeFromTemplate: true },
        characterFilterExclude: { default: false, type: 'boolean', excludeFromTemplate: true },
        triggers: { default: [], type: 'array', arrayFilter: (value) => GENERATION_TYPE_TRIGGERS.includes(value) },
    };

    const newWorldInfoEntryTemplate = Object.fromEntries(
        Object.entries(newWorldInfoEntryDefinition)
            .filter(([_, value]) => !value.excludeFromTemplate)
            .map(([key, value]) => [key, value.default]),
    );

    async function checkWorldInfo(chat, maxContext, isDryRun, globalScanData = defaultGlobalScanData) {
        const context = getContext();
        const buffer = new WorldInfoBuffer(chat, globalScanData);

        console.debug(
            `[WI] --- START WI SCAN (on ${chat.length} messages, trigger = ${globalScanData.trigger})${isDryRun ? ' (DRY RUN)' : ''} ---`,
        );


        for (const key of Object.keys(context.extensionPrompts)) {
            if (context.extensionPrompts[key]?.scan) {
                const prompt = await getExtensionPromptByName(key);
                if (prompt) {
                    buffer.addInject(prompt);
                }
            }
        }

        let scanState = scan_state.INITIAL;
        let token_budget_overflowed = false;
        let count = 0;
        let allActivatedEntries = new Map();
        let failedProbabilityChecks = new Set();
        let allActivatedText = '';

        let budget = Math.round((world_info_budget * maxContext) / 100) || 1;

        if (world_info_budget_cap > 0 && budget > world_info_budget_cap) {
            console.debug(`[WI] Budget ${budget} exceeds cap ${world_info_budget_cap}, using cap`);
            budget = world_info_budget_cap;
        }

        console.debug(
            `[WI] Context size: ${maxContext}; WI budget: ${budget} (max% = ${world_info_budget}%, cap = ${world_info_budget_cap})`,
        );
        const sortedEntries = await getSortedEntries();
        const timedEffects = new WorldInfoTimedEffects(
            Number.isInteger(options.chatLength) ? { length: options.chatLength } : chat,
            sortedEntries,
            isDryRun,
        );

        timedEffects.checkTimedEffects();

        if (sortedEntries.length === 0) {
            return {
                worldInfoBefore: '',
                worldInfoAfter: '',
                WIDepthEntries: [],
                EMEntries: [],
                ANBeforeEntries: [],
                ANAfterEntries: [],
                outletEntries: {},
                allActivatedEntries: new Set(),
            };
        }

        const availableRecursionDelayLevels = [
            ...new Set(
                sortedEntries
                    .filter((entry) => entry.delayUntilRecursion)
                    .map((entry) => (entry.delayUntilRecursion === true ? 1 : entry.delayUntilRecursion)),
            ),
        ].sort((a, b) => a - b);
        let currentRecursionDelayLevel = availableRecursionDelayLevels.shift() ?? 0;
        if (currentRecursionDelayLevel > 0 && availableRecursionDelayLevels.length) {
            console.debug(
                '[WI] Preparing first delayed recursion level',
                currentRecursionDelayLevel,
                '. Still delayed:',
                availableRecursionDelayLevels,
            );
        }

        console.debug(`[WI] --- SEARCHING ENTRIES (on ${sortedEntries.length} entries) ---`);

        while (scanState) {
            if (world_info_max_recursion_steps && world_info_max_recursion_steps <= count) {
                console.debug('[WI] Search stopped by reaching max recursion steps', world_info_max_recursion_steps);
                break;
            }

            count++;
            currentLoop = count;

            console.debug(`[WI] --- LOOP #${count} START ---`);
            console.debug(
                '[WI] Scan state',
                Object.entries(scan_state).find((x) => x[1] === scanState),
            );

            let nextScanState = scan_state.NONE;

            let activatedNow = new Set();

            for (const entry of sortedEntries) {
                let headerLogged = false;
                function log(...args) {
                    record(entry, { loop: count, scanState, reason: args.map(String).join(' ') });
                    if (!headerLogged) {
                        console.debug(`[WI] Entry ${entry.uid}`, `from '${entry.world}' processing`, entry);
                        headerLogged = true;
                    }
                    console.debug(`[WI] Entry ${entry.uid}`, ...args);
                }

                if (failedProbabilityChecks.has(entry) || allActivatedEntries.has(`${entry.world}.${entry.uid}`)) {
                    continue;
                }

                if (entry.disable == true) {
                    log('disabled');
                    continue;
                }

                if (Array.isArray(entry.triggers) && entry.triggers.length > 0) {
                    const isTriggered = entry.triggers.includes(globalScanData.trigger);
                    if (!isTriggered) {
                        log(
                            `skipped by generation type trigger filter (${globalScanData.trigger} ∉ ${entry.triggers})`,
                        );
                        continue;
                    }
                }

                if (Array.isArray(entry.characterFilter)) {
                    if (typeof context.characterFilters?.evaluateCharacterFilter === 'function') {
                        const tagKey = getTagKeyForEntity(this_chid);
                        const characterTags = tagKey && Array.isArray(context.tagMap?.[tagKey]) ? context.tagMap[tagKey] : [];
                        const allowed = context.characterFilters.evaluateCharacterFilter(entry.characterFilter, {
                            character: characters[this_chid],
                            characterTags,
                            persona: context.persona,
                        });
                        if (!allowed) {
                            log('filtered out by character filter');
                            continue;
                        }
                    }
                } else {
                    if (entry.characterFilter && entry.characterFilter?.names?.length > 0) {
                        const nameIncluded = entry.characterFilter.names.includes(getCharaFilename());
                        const filtered = entry.characterFilter.isExclude ? nameIncluded : !nameIncluded;

                        if (filtered) {
                            log('filtered out by character');
                            continue;
                        }
                    }

                    if (entry.characterFilter && entry.characterFilter?.tags?.length > 0) {
                        const tagKey = getTagKeyForEntity(this_chid);

                        if (tagKey) {
                            const tagMapEntry = context.tagMap[tagKey];

                            if (Array.isArray(tagMapEntry)) {
                                const includesTag = tagMapEntry.some((tag) => entry.characterFilter.tags.includes(tag));
                                const filtered = entry.characterFilter.isExclude ? includesTag : !includesTag;

                                if (filtered) {
                                    log('filtered out by tag');
                                    continue;
                                }
                            }
                        }
                    }
                }

                const isSticky = timedEffects.isEffectActive('sticky', entry);
                const isCooldown = timedEffects.isEffectActive('cooldown', entry);
                const isDelay = timedEffects.isEffectActive('delay', entry);

                if (isDelay) {
                    log('suppressed by delay');
                    continue;
                }

                if (isCooldown && !isSticky) {
                    log('suppressed by cooldown');
                    continue;
                }

                if (scanState !== scan_state.RECURSION && entry.delayUntilRecursion && !isSticky) {
                    log('suppressed by delay until recursion');
                    continue;
                }

                if (
                    scanState === scan_state.RECURSION &&
                    entry.delayUntilRecursion &&
                    entry.delayUntilRecursion > currentRecursionDelayLevel &&
                    !isSticky
                ) {
                    log(
                        'suppressed by delay until recursion level',
                        entry.delayUntilRecursion,
                        '. Currently',
                        currentRecursionDelayLevel,
                    );
                    continue;
                }

                if (scanState === scan_state.RECURSION && world_info_recursive && entry.excludeRecursion && !isSticky) {
                    log('suppressed by exclude recursion');
                    continue;
                }

                if (entry.decorators.includes('@@activate')) {
                    log('activated by @@activate decorator');
                    activatedNow.add(entry);
                    continue;
                }

                if (entry.decorators.includes('@@dont_activate')) {
                    log('suppressed by @@dont_activate decorator');
                    continue;
                }

                if (buffer.getExternallyActivated(entry)) {
                    log('externally activated');
                    activatedNow.add(buffer.getExternallyActivated(entry));
                    continue;
                }

                if (entry.constant) {
                    log('activated because of constant');
                    activatedNow.add(entry);
                    continue;
                }

                if (isSticky) {
                    log('activated because active sticky');
                    activatedNow.add(entry);
                    continue;
                }

                if (!Array.isArray(entry.key) || !entry.key.length) {
                    log('has no keys defined, skipped');
                    continue;
                }
                if (options.disableKeywordMatching) {
                    log('Keyword activation is disabled by the Copilot Auto-keywords setting');
                    continue;
                }

                const textToScan = buffer.get(entry, scanState);

                let primaryKeyMatch = entry.key.find((key) => {
                    const substituted = safeSubstitute(key);
                    return substituted && buffer.matchKeys(textToScan, substituted.trim(), entry);
                });

                if (!primaryKeyMatch) {
                    log('No primary keyword matches within the effective scan depth and sources');
                    continue;
                }

                const hasSecondaryKeywords =
                    entry.selective &&
                    Array.isArray(entry.keysecondary) &&
                    entry.keysecondary.length;

                if (!hasSecondaryKeywords) {
                    log('activated by primary key match', primaryKeyMatch);
                    activatedNow.add(entry);
                    continue;
                }

                const selectiveLogic = entry.selectiveLogic ?? 0;
                log(
                    'Entry with primary key match',
                    primaryKeyMatch,
                    'has secondary keywords. Checking with logic logic',
                    Object.entries(world_info_logic).find((x) => x[1] === entry.selectiveLogic),
                );

                function matchSecondaryKeys() {
                    let hasAnyMatch = false;
                    let hasAllMatch = true;
                    for (let keysecondary of entry.keysecondary) {
                        const secondarySubstituted = safeSubstitute(keysecondary);
                        const hasSecondaryMatch =
                            secondarySubstituted && buffer.matchKeys(textToScan, secondarySubstituted.trim(), entry);

                        if (hasSecondaryMatch) hasAnyMatch = true;
                        if (!hasSecondaryMatch) hasAllMatch = false;

                        if (selectiveLogic === world_info_logic.AND_ANY && hasSecondaryMatch) {
                            log('activated. (AND ANY) Found match secondary keyword', secondarySubstituted);
                            return true;
                        }
                        if (selectiveLogic === world_info_logic.NOT_ALL && !hasSecondaryMatch) {
                            log('activated. (NOT ALL) Found not matching secondary keyword', secondarySubstituted);
                            return true;
                        }
                    }

                    if (selectiveLogic === world_info_logic.NOT_ANY && !hasAnyMatch) {
                        log('activated. (NOT ANY) No secondary keywords found', entry.keysecondary);
                        return true;
                    }

                    if (selectiveLogic === world_info_logic.AND_ALL && hasAllMatch) {
                        log('activated. (AND ALL) All secondary keywords found', entry.keysecondary);
                        return true;
                    }

                    return false;
                }

                const matched = matchSecondaryKeys();
                if (!matched) {
                    log('skipped. Secondary keywords not satisfied', entry.keysecondary);
                    continue;
                }

                activatedNow.add(entry);
                continue;
            }

            console.debug(`[WI] Search done. Found ${activatedNow.size} possible entries.`);

            let newEntries;
            if (activatedNow.size > 1) {
                const sortedEntriesIndex = new Map(sortedEntries.map((entry, index) => [entry, index]));
                newEntries = [...activatedNow].sort((a, b) => {
                    const isASticky = timedEffects.isEffectActive('sticky', a) ? 1 : 0;
                    const isBSticky = timedEffects.isEffectActive('sticky', b) ? 1 : 0;
                    return (
                        isBSticky - isASticky || (sortedEntriesIndex.get(a) ?? -1) - (sortedEntriesIndex.get(b) ?? -1)
                    );
                });
            } else {
                newEntries = [...activatedNow];
            }

            let newContent = '';
            const textToScanTokens = await getTokenCountAsync(allActivatedText);

            filterByInclusionGroups(newEntries, allActivatedEntries, buffer, scanState, timedEffects);

            console.debug('[WI] --- PROBABILITY CHECKS ---');
            !newEntries.length && console.debug('[WI] No probability checks to do');

            let ignoresBudget = newEntries.filter((e) => e.ignoreBudget).length;

            for (const entry of newEntries) {
                ignoresBudget -= entry.ignoreBudget ? 1 : 0;
                if (token_budget_overflowed && !entry.ignoreBudget) {
                    record(entry, { reason: 'Not admitted: native world info token budget was exhausted' });
                    if (ignoresBudget > 0) {
                        continue;
                    }
                    break;
                }

                function verifyProbability() {
                    if (!entry.useProbability || entry.probability === 100) {
                        console.debug(`WI entry ${entry.uid} does not use probability`);
                        return true;
                    }

                    const isSticky = timedEffects.isEffectActive('sticky', entry);
                    if (isSticky) {
                        console.debug(`WI entry ${entry.uid} is sticky, does not need to re-roll probability`);
                        return true;
                    }

                    const rollValue = random() * 100;
                    record(entry, { probabilityRoll: rollValue, probability: entry.probability });
                    if (rollValue <= entry.probability) {
                        console.debug(`WI entry ${entry.uid} passed probability check of ${entry.probability}%`);
                        return true;
                    }

                    failedProbabilityChecks.add(entry);
                    record(entry, { reason: 'Rejected by native probability roll' });
                    return false;
                }

                const success = verifyProbability();
                if (!success) {
                    console.debug(
                        `WI entry ${entry.uid} failed probability check, removing from activated entries`,
                        entry,
                    );
                    continue;
                }

                entry.content = safeSubstitute(entry.content);
                newContent += `${entry.content}\n`;

                if (!entry.ignoreBudget && textToScanTokens + (await getTokenCountAsync(newContent)) >= budget) {
                    if (!token_budget_overflowed) {
                        console.debug('[WI] --- BUDGET OVERFLOW CHECK ---');
                        if (world_info_overflow_alert) {
                            console.warn(
                                `[WI] budget of ${budget} reached, stopping after ${allActivatedEntries.size} entries`,
                            );
                            toastr.warning(
                                `World info budget reached after ${allActivatedEntries.size} entries.`,
                                'World Info',
                            );
                        } else {
                            console.debug(
                                `[WI] budget of ${budget} reached, stopping after ${allActivatedEntries.size} entries`,
                            );
                        }
                        record(entry, { reason: 'Native world info token budget reached' });
                        token_budget_overflowed = true;
                    }
                    continue;
                }

                allActivatedEntries.set(`${entry.world}.${entry.uid}`, entry);
                expandedContents.set(key(entry), entry.content);
                console.debug(`[WI] Entry ${entry.uid} activation successful, adding to prompt`, entry);
            }

            const successfulNewEntries = newEntries.filter((x) => !failedProbabilityChecks.has(x));
            const successfulNewEntriesForRecursion = successfulNewEntries.filter((x) => !x.preventRecursion);

            console.debug(`[WI] --- LOOP #${count} RESULT ---`);
            if (!newEntries.length) {
                console.debug('[WI] No new entries activated.');
            } else if (!successfulNewEntries.length) {
                console.debug('[WI] Probability checks failed for all activated entries. No new entries activated.');
            } else {
                console.debug(
                    `[WI] Successfully activated ${successfulNewEntries.length} new entries to prompt. ${allActivatedEntries.size} total entries activated.`,
                    successfulNewEntries,
                );
            }

            function logNextState(...args) {
                args.length && console.debug(args.shift(), ...args);
                console.debug(
                    '[WI] Setting scan state',
                    Object.entries(scan_state).find((x) => x[1] === scanState),
                );
            }

            if (world_info_recursive && !token_budget_overflowed && successfulNewEntriesForRecursion.length) {
                nextScanState = scan_state.RECURSION;
                logNextState('[WI] Found', successfulNewEntriesForRecursion.length, 'new entries for recursion');
            }

            if (
                world_info_recursive &&
                !token_budget_overflowed &&
                scanState === scan_state.MIN_ACTIVATIONS &&
                buffer.hasRecurse()
            ) {
                nextScanState = scan_state.RECURSION;
                logNextState('[WI] Min Activations run done, whill will always be followed by a recursive scan');
            }

            const minActivationsNotSatisfied =
                world_info_min_activations > 0 && allActivatedEntries.size < world_info_min_activations;
            if (!nextScanState && !token_budget_overflowed && minActivationsNotSatisfied) {
                console.debug('[WI] --- MIN ACTIVATIONS CHECK ---');

                let over_max =
                    (world_info_min_activations_depth_max > 0 &&
                        buffer.getDepth() > world_info_min_activations_depth_max) ||
                    buffer.getDepth() > chat.length;

                if (!over_max) {
                    nextScanState = scan_state.MIN_ACTIVATIONS;
                    logNextState(
                        `[WI] Min activations not reached (${allActivatedEntries.size}/${world_info_min_activations}), advancing depth to ${buffer.getDepth() + 1}, starting another scan`,
                    );
                    buffer.advanceScan();
                } else {
                    console.debug(
                        `[WI] Min activations not reached (${allActivatedEntries.size}/${world_info_min_activations}), but reached on of depth. Stopping`,
                    );
                }
            }

            if (nextScanState === scan_state.NONE && availableRecursionDelayLevels.length) {
                nextScanState = scan_state.RECURSION;
                currentRecursionDelayLevel = availableRecursionDelayLevels.shift();
                logNextState(
                    '[WI] Open delayed recursion levels left. Preparing next delayed recursion level',
                    currentRecursionDelayLevel,
                    '. Still delayed:',
                    availableRecursionDelayLevels,
                );
            }

            const curScanState = scanState;
            scanState = nextScanState;
            if (scanState) {
                const text = successfulNewEntriesForRecursion.map((x) => x.content).join('\n');
                if (text) {
                    buffer.addRecurse(text);
                    allActivatedText = text + '\n' + allActivatedText;
                }
            } else {
                logNextState('[WI] Scan done. No new entries to prompt. Stopping.');
            }

            const args = {
                state: {
                    current: curScanState,
                    next: scanState,
                    loopCount: count,
                },
                new: {
                    all: newEntries,
                    successful: successfulNewEntries,
                },
                activated: {
                    entries: allActivatedEntries,
                    text: allActivatedText,
                },
                sortedEntries,
                recursionDelay: {
                    availableLevels: availableRecursionDelayLevels,
                    currentLevel: currentRecursionDelayLevel,
                },
                budget: {
                    current: budget,
                    overflowed: token_budget_overflowed,
                },
                timedEffects,
            };
            await eventSource.emit(event_types.WORLDINFO_SCAN_DONE, args);

            if (args.state.next !== scanState) {
                logNextState('[WI] Scan state changed from', scanState, 'to', args.state.next);
                scanState = args.state.next;
            }
            allActivatedText = args.activated.text;
            currentRecursionDelayLevel = args.recursionDelay.currentLevel;
            budget = args.budget.current;
            token_budget_overflowed = args.budget.overflowed;
        }

        console.debug('[WI] --- BUILDING PROMPT ---');

        const WIBeforeEntries = [];
        const WIAfterEntries = [];
        const EMEntries = [];
        const ANTopEntries = [];
        const ANBottomEntries = [];
        const WIDepthEntries = [];
        const WIOutletEntries = {};

        [...allActivatedEntries.values()].sort(sortFn).forEach((entry) => {
            const regexDepth = entry.position === world_info_position.atDepth ? (entry.depth ?? DEFAULT_DEPTH) : null;
            const content = getRegexedString(entry.content, regex_placement.WORLD_INFO, {
                depth: regexDepth,
                isMarkdown: false,
                isPrompt: true,
            });
            renderedContents.set(key(entry), content);

            if (!content) {
                console.debug(`[WI] Entry ${entry.uid}`, 'skipped adding to prompt due to empty content', entry);
                return;
            }

            switch (entry.position) {
                case world_info_position.before:
                    WIBeforeEntries.unshift(content);
                    break;
                case world_info_position.after:
                    WIAfterEntries.unshift(content);
                    break;
                case world_info_position.EMTop:
                    EMEntries.unshift({ position: wi_anchor_position.before, content: content });
                    break;
                case world_info_position.EMBottom:
                    EMEntries.unshift({ position: wi_anchor_position.after, content: content });
                    break;
                case world_info_position.ANTop:
                    ANTopEntries.unshift(content);
                    break;
                case world_info_position.ANBottom:
                    ANBottomEntries.unshift(content);
                    break;
                case world_info_position.atDepth: {
                    const existingDepthIndex = WIDepthEntries.findIndex(
                        (e) =>
                            e.depth === (entry.depth ?? DEFAULT_DEPTH) &&
                            e.role === (entry.role ?? extension_prompt_roles.SYSTEM),
                    );
                    if (existingDepthIndex !== -1) {
                        WIDepthEntries[existingDepthIndex].entries.unshift(content);
                    } else {
                        WIDepthEntries.push({
                            depth: entry.depth,
                            entries: [content],
                            role: entry.role ?? extension_prompt_roles.SYSTEM,
                        });
                    }
                    break;
                }
                case world_info_position.outlet: {
                    if (!entry.outletName) {
                        console.warn(`[WI] Entry ${entry.uid} has position 'outlet' but no outlet name. Skipping.`);
                        break;
                    }
                    if (Array.isArray(WIOutletEntries[entry.outletName])) {
                        WIOutletEntries[entry.outletName].unshift(content);
                    } else {
                        WIOutletEntries[entry.outletName] = [content];
                    }
                    break;
                }
                default:
                    break;
            }
        });

        const worldInfoBefore = WIBeforeEntries.length ? WIBeforeEntries.join('\n') : '';
        const worldInfoAfter = WIAfterEntries.length ? WIAfterEntries.join('\n') : '';

        if (shouldWIAddPrompt) {
            const originalAN = context.extensionPrompts[NOTE_MODULE_NAME].value;
            const ANWithWI = `${ANTopEntries.join('\n')}\n${originalAN}\n${ANBottomEntries.join('\n')}`.replace(
                /(^\n)|(\n$)/g,
                '',
            );
            context.setExtensionPrompt(
                NOTE_MODULE_NAME,
                ANWithWI,
                chat_metadata[metadata_keys.position],
                chat_metadata[metadata_keys.depth],
                extension_settings.note.allowWIScan,
                chat_metadata[metadata_keys.role],
            );
        }

        timedEffects.setTimedEffects(Array.from(allActivatedEntries.values()));
        buffer.resetExternalEffects();
        timedEffects.cleanUp();

        console.log(
            `[WI] ${isDryRun ? 'Hypothetically adding' : 'Adding'} ${allActivatedEntries.size} entries to prompt`,
            Array.from(allActivatedEntries.values()),
        );
        console.debug(`[WI] --- DONE${isDryRun ? ' (DRY RUN)' : ''} ---`);

        return {
            worldInfoBefore,
            worldInfoAfter,
            EMEntries,
            WIDepthEntries,
            ANBeforeEntries: ANTopEntries,
            ANAfterEntries: ANBottomEntries,
            outletEntries: WIOutletEntries,
            allActivatedEntries: new Set(allActivatedEntries.values()),
        };
    }

    function filterGroupsByScoring(groups, buffer, removeEntry, scanState, hasStickyMap) {
        for (const [key, group] of Object.entries(groups)) {
            if (!world_info_use_group_scoring && !group.some((x) => x.useGroupScoring)) {
                console.debug(`[WI] Skipping group scoring for group '${key}'`);
                continue;
            }

            const hasAnySticky = hasStickyMap.get(key);
            if (hasAnySticky) {
                console.debug(`[WI] Skipping group scoring check, group '${key}' has sticky entries`);
                continue;
            }

            const scores = group.map((entry) => buffer.getScore(entry, scanState));
            const maxScore = Math.max(...scores);
            console.debug(`[WI] Group '${key}' max score:`, maxScore);

            for (let i = 0; i < group.length; i++) {
                const isScored = group[i].useGroupScoring ?? world_info_use_group_scoring;

                if (!isScored) {
                    continue;
                }

                if (scores[i] < maxScore) {
                    console.debug(
                        `[WI] Entry ${group[i].uid}`,
                        `removed as score loser from inclusion group '${key}'`,
                        group[i],
                    );
                    removeEntry(group[i], `Lower inclusion-group match score (${scores[i]} < ${maxScore})`);
                    group.splice(i, 1);
                    scores.splice(i, 1);
                    i--;
                }
            }
        }
    }

    function filterGroupsByTimedEffects(groups, timedEffects, removeEntry) {
        const hasStickyMap = new Map();

        for (const [key, group] of Object.entries(groups)) {
            hasStickyMap.set(key, false);

            const stickyEntries = group.filter((x) => timedEffects.isEffectActive('sticky', x));
            if (stickyEntries.length) {
                for (const entry of group) {
                    if (stickyEntries.includes(entry)) {
                        continue;
                    }

                    console.debug(
                        `[WI] Entry ${entry.uid}`,
                        `removed as a non-sticky loser from inclusion group '${key}'`,
                        entry,
                    );
                    removeEntry(entry, 'Lost inclusion group to an active sticky entry');
                }

                hasStickyMap.set(key, true);
            }

            const cooldownEntries = group.filter((x) => timedEffects.isEffectActive('cooldown', x));
            if (cooldownEntries.length) {
                console.debug(
                    `[WI] Inclusion group '${key}' has entries on cooldown. They will be removed.`,
                    cooldownEntries,
                );
                for (const entry of cooldownEntries) {
                    removeEntry(entry, 'Excluded by inclusion-group cooldown');
                }
            }

            const delayEntries = group.filter((x) => timedEffects.isEffectActive('delay', x));
            if (delayEntries.length) {
                console.debug(
                    `[WI] Inclusion group '${key}' has entries with delay. They will be removed.`,
                    delayEntries,
                );
                for (const entry of delayEntries) {
                    removeEntry(entry, 'Excluded by inclusion-group delay');
                }
            }
        }

        return hasStickyMap;
    }

    function filterByInclusionGroups(newEntries, allActivatedEntries, buffer, scanState, timedEffects) {
        console.debug('[WI] --- INCLUSION GROUP CHECKS ---');

        const grouped = newEntries
            .filter((x) => x.group)
            .reduce((acc, item) => {
                item.group
                    .split(/,\s*/)
                    .filter((x) => x)
                    .forEach((group) => {
                        if (!acc[group]) {
                            acc[group] = [];
                        }
                        acc[group].push(item);
                    });
                return acc;
            }, {});

        if (Object.keys(grouped).length === 0) {
            console.debug('[WI] No inclusion groups found');
            return;
        }

        const removeEntry = (entry, reason = 'Excluded by inclusion group') => {
            record(entry, { reason });
            const index = newEntries.indexOf(entry);
            if (index >= 0) newEntries.splice(index, 1);
        };
        function removeAllBut(group, chosen, logging = true, reason = 'Lost inclusion group to the selected winner') {
            for (const entry of group) {
                if (entry === chosen) {
                    continue;
                }

                if (logging)
                    console.debug(
                        `[WI] Entry ${entry.uid}`,
                        `removed as loser from inclusion group '${entry.group}'`,
                        entry,
                    );
                removeEntry(entry, reason);
            }
        }

        const hasStickyMap = filterGroupsByTimedEffects(grouped, timedEffects, removeEntry);
        filterGroupsByScoring(grouped, buffer, removeEntry, scanState, hasStickyMap);

        for (const [key, group] of Object.entries(grouped)) {
            console.debug(`[WI] Checking inclusion group '${key}' with ${group.length} entries`, group);

            const hasAnySticky = hasStickyMap.get(key);
            if (hasAnySticky) {
                console.debug(`[WI] Skipping inclusion group check, group '${key}' has sticky entries`);
                continue;
            }

            if (Array.from(allActivatedEntries.values()).some((x) => x.group === key)) {
                console.debug(`[WI] Skipping inclusion group check, group '${key}' was already activated`);
                removeAllBut(group, null, false, 'Inclusion group already has an activated entry');
                continue;
            }

            if (!Array.isArray(group) || group.length <= 1) {
                console.debug('[WI] Skipping inclusion group check, only one entry');
                continue;
            }

            const prios = group.filter((x) => x.groupOverride).sort(sortFn);
            if (prios.length) {
                console.debug(
                    `[WI] Entry ${prios[0].uid}`,
                    `activated as prio winner from inclusion group '${key}'`,
                    prios[0],
                );
                removeAllBut(
                    group,
                    prios[0],
                    true,
                    'Lost inclusion group to a higher-priority override: ' + prios[0].comment,
                );
                continue;
            }

            const totalWeight = group.reduce((acc, item) => acc + (item.groupWeight ?? DEFAULT_WEIGHT), 0);
            const rollValue = random() * totalWeight;
            for (const candidate of group) record(candidate, { groupRoll: rollValue, totalWeight });
            let currentWeight = 0;
            let winner = null;

            for (const entry of group) {
                currentWeight += entry.groupWeight ?? DEFAULT_WEIGHT;

                if (rollValue <= currentWeight) {
                    console.debug(
                        `[WI] Entry ${entry.uid}`,
                        `activated as roll winner from inclusion group '${key}'`,
                        entry,
                    );
                    winner = entry;
                    break;
                }
            }

            if (!winner) {
                console.debug(`[WI] Failed to activate inclusion group '${key}', no winner found`);
                continue;
            }

            removeAllBut(
                group,
                winner,
                true,
                'Lost weighted inclusion-group selection to ' +
                    (winner.comment || winner.uid) +
                    ' (roll ' +
                    rollValue.toFixed(3) +
                    ' / ' +
                    totalWeight +
                    ')',
            );
        }
    }

    function addMissingWorldInfoFields(data) {
        data.forEach((entry) => {
            Object.entries(newWorldInfoEntryTemplate).forEach(([key, value]) => {
                if (!Object.hasOwn(entry, key)) {
                    entry[key] = structuredClone(value);
                }
            });

            if (!Array.isArray(entry.key)) {
                console.debug('[WI] Fixing invalid "key" field for entry', entry);
                entry.key = [];
            }

            if (!Array.isArray(entry.keysecondary)) {
                console.debug('[WI] Fixing invalid "keysecondary" field for entry', entry);
                entry.keysecondary = [];
            }

            if (
                !entry.characterFilter ||
                typeof entry.characterFilter !== 'object' ||
                (Array.isArray(entry.characterFilter) && !context.characterFilters)
            ) {
                entry.characterFilter = {
                    isExclude: false,
                    names: [],
                    tags: [],
                };
            }
        });

        return data;
    }

    const prepared = structuredClone(entries)
        .map((entry) => {
            const [decorators, content] = parseDecorators(entry.content || '');
            return { ...entry, decorators, content };
        })
        .map((entry) => ({ ...entry, hash: entry.hash ?? hash(JSON.stringify(entry)) }));
    addMissingWorldInfoFields(prepared);
    function hash(str, seed = 0) {
        if (typeof str !== 'string') {
            return 0;
        }

        let h1 = 0xdeadbeef ^ seed,
            h2 = 0x41c6ce57 ^ seed;
        for (let i = 0, ch; i < str.length; i++) {
            ch = str.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }

        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

        return 4294967296 * (2097151 & h2) + (h1 >>> 0);
    }

    for (const entry of prepared) {
        const entryId = key(entry);
        preparedById.set(entryId, entry);
        trace.set(entryId, {
            world: entry.world,
            uid: entry.uid,
            name: entry.comment || String(entry.uid),
            activated: false,
            reason: 'Not reached before the native scan stopped',
            events: [],
            matches: [],
            position: entry.position,
            order: entry.order,
            constant: entry.constant,
            excludeRecursion: entry.excludeRecursion,
            preventRecursion: entry.preventRecursion,
            delayUntilRecursion: entry.delayUntilRecursion,
            tokens: Math.ceil(String(entry.content || '').length / 3.5),
        });
    }
    const getSortedEntries = async () => structuredClone(prepared);

    for (const entry of options.externalActivations || [])
        WorldInfoBuffer.externalActivations.set(`${entry.world}.${entry.uid}`, structuredClone(entry));
    const result = await checkWorldInfo(messages, options.maxContext || 8192, false, {
        ...defaultGlobalScanData,
        ...globalScanData,
    });
    const active = new Set([...result.allActivatedEntries].map(key));
    const exactTokenTasks = [];
    for (const [id, row] of trace) {
        row.activated = active.has(id);
        if (row.activated) {
            const rendered = renderedContents.get(id) ?? preparedById.get(id)?.content ?? '';
            if (tokenCache.has(rendered)) {
                row.tokens = tokenCache.get(rendered);
            } else {
                exactTokenTasks.push(
                    cachedTokenize(rendered).then((n) => {
                        row.tokens = n;
                    }),
                );
            }
        }
        if (row.activated && !row.reason.includes('activated'))
            row.reason = row.scanState === 2 ? 'Activated during recursive scan' : 'Activated by native rules';
        if (!row.activated && /^activated/i.test(row.reason))
            row.reason = 'Not admitted by native group, probability or budget checks; see decision trace';
    }
    if (exactTokenTasks.length) await Promise.all(exactTokenTasks);
    return {
        ...result,
        trace: [...trace.values()],
        loops,
        timedWorldInfo: chat_metadata.timedWorldInfo,
        renderedContents,
    };
}
