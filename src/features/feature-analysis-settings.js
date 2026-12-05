import { getSettings, saveSettings } from '../session.js';
import { el, field, input, select, action, toggle } from '../ui/ui-expansion.js';

import { DEFAULT_GRAPH_EXTRACTION_PROMPT, DEFAULT_GRAPH_PROMPTS } from './feature-prompt-defaults.js';
export { DEFAULT_PROMPT_EDITING_INSTRUCTIONS, DEFAULT_GRAPH_EXTRACTION_PROMPT, DEFAULT_GRAPH_PROMPTS } from './feature-prompt-defaults.js';

export function graphAnalysisConfig(mode) {
    return getSettings().graphAnalysis?.[mode] || {};
}
function intSetting(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) && number >= min ? Math.min(max, number) : fallback;
}
function resolveGenerationSettings(config, effective, stage) {
    const settings = { ...effective, forceStreaming: config.forceStreaming || 'off' };
    if (config.connectionProfileId) {
        settings.connectionSource = 'profile';
        settings.connectionProfileId = config.connectionProfileId;
    }
    if (config.maxTokens !== '' && config.maxTokens !== undefined) {
        const tokens = Number(config.maxTokens);
        if (!Number.isSafeInteger(tokens) || tokens < 1) throw new Error(`AI Analysis ${stage} Max Output Tokens must be a positive whole number.`);
        settings.maxTokens = tokens;
    }
    if (config.reasoning) settings.analysisReasoning = config.reasoning;
    return settings;
}
export function resolveGraphAnalysisSettings(mode, effective, config = graphAnalysisConfig(mode)) {
    const extractionConfig = config.extraction || {};
    const strategy = config.strategy === 'direct' ? 'direct' : 'two-stage';
    const extraction = {
        settings: strategy === 'two-stage' ? resolveGenerationSettings(extractionConfig, effective, 'Extraction') : { ...effective },
        prompt: extractionConfig.prompt?.trim() || DEFAULT_GRAPH_EXTRACTION_PROMPT,
        entriesPerBatch: intSetting(extractionConfig.entriesPerBatch, 50, 1, 500),
        inputTokens: intSetting(extractionConfig.inputTokens, 4000, 512, 100000),
        summaryChars: intSetting(extractionConfig.summaryChars, 1200, 100, 10000),
        factsPerEntry: intSetting(extractionConfig.factsPerEntry, 8, 1, 100),
        useCache: extractionConfig.useCache !== false,
    };
    return {
        settings: resolveGenerationSettings(config, effective, 'Relations'),
        entriesPerBatch: intSetting(config.entriesPerBatch, 50, 2, 500),
        prompt: config.prompt?.trim() || DEFAULT_GRAPH_PROMPTS[mode],
        strategy,
        useCache: extractionConfig.useCache !== false,
        inputTokens: intSetting(config.inputTokens, 4000, 512, 100000),
        candidatesPerEntry: intSetting(config.candidatesPerEntry, 10, 1, 100),
        discoveryScope: config.discoveryScope === 'selection' ? 'selection' : 'graph',
        minimumConfidence: config.minimumConfidence !== '' && config.minimumConfidence !== undefined && Number.isFinite(Number(config.minimumConfidence))
            ? Math.max(0, Math.min(1, Number(config.minimumConfidence)))
            : 0.5,
        extraction,
    };
}
function profiles() {
    const ctx = SillyTavern.getContext();
    try { return ctx.ConnectionManagerRequestService?.getSupportedProfiles?.() || ctx.extensionSettings?.connectionManager?.profiles || []; }
    catch { return []; }
}
const STREAMING = [['off', 'Off'], ['on', 'On'], ['auto', 'Use connection setting']];
const REASONING = [['', 'Use connection setting'], ['none', 'None'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']];

export function mountAnalysisSettings(container, surface, { onChange } = {}) {
    if (!container || document.querySelector(`[data-analysis-settings="${surface}"]`)) return;
    const root = el('details', null, 'scp-analysis-settings scp-sp-group');
    root.dataset.analysisSettings = surface;
    root.append(el('summary', 'Knowledge Graph · AI Analysis'));
    root.append(el('p', 'Choose direct analysis or two-stage extraction followed by relation review. Each stage has separate generation settings; estimates are approximate.', 'scp-x-muted'));
    const appendControl = (parent, mode, title, key, stage, control, valueLabel) => {
        control.dataset.analysisMode = mode;
        control.dataset.analysisKey = key;
        if (stage) control.dataset.analysisStage = stage;
        control.setAttribute('aria-label', `${title} · ${valueLabel}`);
        control.addEventListener(key === 'prompt' || key === 'maxTokens' || key === 'inputTokens' ? 'input' : 'change', () => {
            const modeSettings = ((getSettings().graphAnalysis ||= {})[mode] ||= {}),
                target = stage ? (modeSettings[stage] ||= {}) : modeSettings;
            target[key] = control.value;
            saveSettings(); syncAnalysisSettings(control);
            onChange?.();
            if (surface !== 'graph') document.dispatchEvent(new Event('scp-graph-analysis-settings-changed'));
        });
        parent.append(field(valueLabel, control));
        return control;
    };
    const profileControl = () => select([['', 'Use Copilot connection']], ''),
        maxTokensControl = () => {
            const control = input('', 'number'); control.min = '1'; control.step = '1'; control.placeholder = 'Use connection setting'; return control;
        },
        streamingControl = () => select(STREAMING, 'off'),
        reasoningControl = () => select(REASONING, '');
    for (const [mode, title] of [['selected', 'AI Refine Selected'], ['all', 'AI Refine All']]) {
        const modeSection = el('details', null, 'scp-analysis-mode');
        modeSection.append(el('summary', title));
        const strategy = appendControl(modeSection, mode, title, 'strategy', null,
            select([['two-stage', 'Two-stage · extract facts, then analyze relations'], ['direct', 'Direct · analyze source entries']], 'two-stage'), 'Analysis strategy');
        const discoveryScope = appendControl(modeSection, mode, title, 'discoveryScope', null,
            select([['graph', 'Whole graph'], ['selection', 'Selection and its neighbors']], 'graph'), 'Extraction scope');
        const candidates = input(10, 'number'); candidates.min = '1'; candidates.max = '100'; candidates.step = '1';
        appendControl(modeSection, mode, title, 'candidatesPerEntry', null, candidates, 'Relation candidates per entry');

        const relation = el('details', null, 'scp-analysis-mode');
        relation.append(el('summary', 'Stage 2 · Relations (also used in direct mode)'));
        const relationProfile = appendControl(relation, mode, title, 'connectionProfileId', null, profileControl(), 'Connection profile'),
            relationModel = el('small', '', 'scp-x-muted');
        relationModel.dataset.analysisModel = mode;
        appendControl(relation, mode, title, 'maxTokens', null, maxTokensControl(), 'Max output tokens');
        appendControl(relation, mode, title, 'reasoning', null, reasoningControl(), 'Reasoning effort');
        appendControl(relation, mode, title, 'forceStreaming', null, streamingControl(), 'Streaming');
        const relationEntries = input(50, 'number'); relationEntries.min = '2'; relationEntries.max = '500'; relationEntries.step = '1';
        appendControl(relation, mode, title, 'entriesPerBatch', null, relationEntries, 'Entries per request');
        const relationInputTokens = input(4000, 'number'); relationInputTokens.min = '512'; relationInputTokens.max = '100000'; relationInputTokens.step = '256';
        appendControl(relation, mode, title, 'inputTokens', null, relationInputTokens, 'Stage 2 input-token budget');
        const minConfidence = input(0.5, 'number'); minConfidence.min = '0'; minConfidence.max = '1'; minConfidence.step = '0.05';
        appendControl(relation, mode, title, 'minimumConfidence', null, minConfidence, 'Minimum relation confidence');
        const relationPrompt = el('textarea', null, 'scp-sp-textarea'); relationPrompt.rows = 8;
        appendControl(relation, mode, title, 'prompt', null, relationPrompt, 'Relation analysis prompt');
        relation.append(relationModel, action('Reset relation prompt', () => {
            ((getSettings().graphAnalysis ||= {})[mode] ||= {}).prompt = '';
            saveSettings(); syncAnalysisSettings(); onChange?.();
            if (surface !== 'graph') document.dispatchEvent(new Event('scp-graph-analysis-settings-changed'));
        }));

        const extraction = el('details', null, 'scp-analysis-mode');
        extraction.append(el('summary', 'Stage 1 · Extract facts (two-stage mode)'));
        const extractionProfile = appendControl(extraction, mode, title, 'connectionProfileId', 'extraction', profileControl(), 'Extraction connection profile'),
            extractionModel = el('small', '', 'scp-x-muted');
        extractionModel.dataset.analysisModel = mode; extractionModel.dataset.analysisStage = 'extraction';
        appendControl(extraction, mode, title, 'maxTokens', 'extraction', maxTokensControl(), 'Extraction max output tokens');
        appendControl(extraction, mode, title, 'reasoning', 'extraction', reasoningControl(), 'Extraction reasoning effort');
        appendControl(extraction, mode, title, 'forceStreaming', 'extraction', streamingControl(), 'Extraction streaming');
        const extractionEntries = input(50, 'number'); extractionEntries.min = '1'; extractionEntries.max = '500'; extractionEntries.step = '1';
        appendControl(extraction, mode, title, 'entriesPerBatch', 'extraction', extractionEntries, 'Entries per extraction batch');
        const extractionInputTokens = input(4000, 'number'); extractionInputTokens.min = '512'; extractionInputTokens.max = '100000'; extractionInputTokens.step = '256';
        appendControl(extraction, mode, title, 'inputTokens', 'extraction', extractionInputTokens, 'Extraction input-token budget');
        const summaryChars = input(1200, 'number'); summaryChars.min = '100'; summaryChars.max = '10000'; summaryChars.step = '100';
        appendControl(extraction, mode, title, 'summaryChars', 'extraction', summaryChars, 'Maximum summary characters per entry');
        const factsPerEntry = input(8, 'number'); factsPerEntry.min = '1'; factsPerEntry.max = '100'; factsPerEntry.step = '1';
        appendControl(extraction, mode, title, 'factsPerEntry', 'extraction', factsPerEntry, 'Maximum facts per entry');
        const useCache = toggle('Reuse extraction results when unchanged', true, checked => {
            (((getSettings().graphAnalysis ||= {})[mode] ||= {}).extraction ||= {}).useCache = checked;
            saveSettings();
            syncAnalysisSettings(useCache.querySelector('input'));
            onChange?.();
            if (surface !== 'graph') document.dispatchEvent(new Event('scp-graph-analysis-settings-changed'));
        });
        useCache.querySelector('input').dataset.analysisMode = mode;
        useCache.querySelector('input').dataset.analysisStage = 'extraction';
        useCache.querySelector('input').dataset.analysisKey = 'useCache';
        useCache.querySelector('input').setAttribute('aria-label', `${title} · Reuse extraction cache`);
        extraction.append(useCache);
        const extractionPrompt = el('textarea', null, 'scp-sp-textarea'); extractionPrompt.rows = 8;
        appendControl(extraction, mode, title, 'prompt', 'extraction', extractionPrompt, 'Fact extraction prompt');
        extraction.append(extractionModel, action('Reset extraction prompt', () => {
            ((((getSettings().graphAnalysis ||= {})[mode] ||= {}).extraction ||= {})).prompt = '';
            saveSettings(); syncAnalysisSettings(); onChange?.();
            if (surface !== 'graph') document.dispatchEvent(new Event('scp-graph-analysis-settings-changed'));
        }));
        modeSection.append(relation, extraction);
        const syncStrategyVisibility = () => {
            const twoStage = strategy.value === 'two-stage';
            extraction.hidden = !twoStage;
            discoveryScope.closest('.scp-x-field').hidden = !twoStage;
            candidates.closest('.scp-x-field').hidden = !twoStage;
        };
        strategy.addEventListener('change', syncStrategyVisibility);
        syncStrategyVisibility();
        root.append(modeSection);
    }
    container.after(root);
    syncAnalysisSettings();
}
export function syncAnalysisSettings(except) {
    const available = profiles();
    for (const control of document.querySelectorAll('[data-analysis-key]')) {
        if (control === except) continue;
        const mode = control.dataset.analysisMode,
            stage = control.dataset.analysisStage,
            modeConfig = graphAnalysisConfig(mode),
            config = stage ? modeConfig[stage] || {} : modeConfig,
            key = control.dataset.analysisKey;
        if (key === 'connectionProfileId') {
            control.replaceChildren();
            for (const [id, name] of [['', 'Use Copilot connection'], ...available.map(p => [p.id, p.name])]) {
                const option = el('option', name); option.value = id; control.append(option);
            }
            if (config.connectionProfileId && !available.some(p => p.id === config.connectionProfileId)) {
                const missing = el('option', 'Unavailable profile · select another'); missing.value = config.connectionProfileId; control.append(missing);
            }
        }
        const fallback = key === 'prompt'
            ? stage === 'extraction' ? DEFAULT_GRAPH_EXTRACTION_PROMPT : DEFAULT_GRAPH_PROMPTS[mode]
            : key === 'strategy' ? 'two-stage'
                : key === 'discoveryScope' ? 'graph'
                    : key === 'entriesPerBatch' ? 50
                        : key === 'inputTokens' ? 4000
                            : key === 'candidatesPerEntry' ? 10
                                : key === 'summaryChars' ? 1200
                                    : key === 'factsPerEntry' ? 8
                                        : key === 'minimumConfidence' ? 0.5
                                            : key === 'useCache' ? true
                                                : key === 'forceStreaming' ? 'off' : '';
        const value = config[key] ?? fallback;
        if (key !== 'useCache') control.value = key === 'prompt' ? value || fallback : value;
        if (key === 'useCache') control.checked = value !== false;
    }
    for (const label of document.querySelectorAll('[data-analysis-model]')) {
        const mode = label.dataset.analysisModel,
            config = label.dataset.analysisStage ? graphAnalysisConfig(mode).extraction || {} : graphAnalysisConfig(mode),
            profile = available.find(p => p.id === config.connectionProfileId);
        label.textContent = config.connectionProfileId ? (profile ? 'Model: ' + (profile.model || 'from the selected profile preset') : 'This profile is unavailable. Analysis will stop with an explanation.') : 'Uses the effective Copilot connection and its model.';
    }
}
