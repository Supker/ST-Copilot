import { icon, decorateAction } from '../ui/ui-icons.js';
import {
    GRAPH_DEFAULTS,
    GRAPH_PRESETS,
    graphNeighbourhood,
    graphBounds,
    stepGraphLayout,
    computeStaticGraphLayout,
} from './feature-graph-layout.js';
import {
    getSettings,
    saveSettings,
    getCurrentSession,
    getEffectiveSettings,
    getChatStorageIdentity,
} from '../session.js';
import { getActiveLorebookNames, fetchWorldInfoBook, wiEntriesToArray } from './feature-lorebook-engine.js';
import { el, action, input, field, select, toggle, modal, canonical } from '../ui/ui-expansion.js';
import { state } from '../state.js';
import { showCustomDialog } from '../utils/util-dom.js';
import { promptHash } from '../utils/util-text.js';
import { mountAnalysisSettings, resolveGraphAnalysisSettings } from './feature-analysis-settings.js';
import { decodeGraphRelations, estimateTwoStageGraph, prepareTwoStageGraph } from './feature-graph-analysis.js';
import { buildLocalGraphEngine } from './feature-lorebook-graph-local.js';

const stop = new Set(
    'the a an and or of in to for with is was are from at by as this that on his her their its not city person place people character location он она они это как для что или при был была город человек место люди персонаж также его её их где когда который'.split(
        ' ',
    ),
);
export const graphNodeId = (book, uid) => JSON.stringify([book, String(uid)]);
export const graphEdgeId = (a, b) => JSON.stringify([a, b].sort());
const nodeFingerprint = entry => promptHash(canonical([entry.content || '', entry.comment, entry.key, entry.keysecondary]));
const stem = (word) =>
    word
        .toLocaleLowerCase()
        .normalize('NFKC')
        .replace(
            /(?:ing|ness|ments?|ers?|ies|ed|es|ами|ями|ого|ому|ыми|ими|иях|ах|ов|ев|ий|ый|ая|ое|ые|ом|ам|ях)$/u,
            '',
        );
export function graphTerms(text) {
    const words =
        String(text)
            .toLocaleLowerCase()
            .match(/[\p{L}\p{N}][\p{L}\p{N}'’-]+/gu) || [];
    return words
        .filter((word) => word.length > 2 && !stop.has(word))
        .map(stem)
        .filter((word) => word.length > 2 && !stop.has(word));
}
function category(entry) {
    const text = (entry.comment + ' ' + entry.content.slice(0, 180)).toLocaleLowerCase();
    const tests = [
        ['Locations', /\b(city|town|temple|forest|village|kingdom)\b|город|деревн|храм|королевств|локаци/u],
        ['Organizations', /\b(order|guild|organization|faction|clan)\b|орден|гильди|организац|фракци/u],
        ['Characters', /\b(character|lord|lady|born|he is|she is)\b|персонаж|родился|родилась/u],
        ['Events', /\b(battle|war|event|festival)\b|событи|война|битва/u],
        ['Items', /\b(artifact|weapon|sword|item)\b|артефакт|предмет|оружи/u],
        ['Concepts', /\b(magic|religion|concept|belief)\b|магия|религ|концепц/u],
    ];
    return tests.find(([, re]) => re.test(text))?.[0] || 'Other';
}
function mentions(text, alias) {
    const hay = text.toLocaleLowerCase(),
        needle = alias.toLocaleLowerCase().trim();
    if (needle.length < 3 || stop.has(needle)) return 0;
    let count = 0,
        index = -1;
    while ((index = hay.indexOf(needle, index + 1)) >= 0) {
        const before = hay[index - 1] || '',
            after = hay[index + needle.length] || '';
        if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) count++;
    }
    return count;
}
export async function buildLocalGraph(books, preferences = {}) {
    return buildLocalGraphEngine(books, preferences, {
        graphNodeId,
        graphEdgeId,
        legacyNodeFingerprint: nodeFingerprint,
        legacyCategory: category,
    });
}
function graphPreferences() {
    const preferences = (getSettings().lorebookGraph ||= {});
    for (const [key, value] of Object.entries({ categories: {}, manualEdges: [], aiEdges: [], dismissed: {}, options: {}, analysisCache: {}, extractionCache: {}, pending: [] }))
        preferences[key] ??= value;
    return preferences;
}
export function graphAnalysisBatches(graph, selectedIds, maxChars = 30000, entriesPerBatch = 50) {
    const chosen = selectedIds?.length ? new Set(selectedIds) : null;
    const entries = graph.nodes.filter(node => !chosen || chosen.has(node.id));
    const size = Math.max(1, Math.min(500, Math.trunc(Number(entriesPerBatch) || 50)));
    const batches = [];
    for (let offset = 0; offset < entries.length; offset += size) {
        const group = entries.slice(offset, offset + size);
        const budget = Math.max(0, Math.floor(maxChars / group.length) - 240);
        batches.push(Object.assign(group.map(node => ({ ...node,
            content: node.content.slice(0, Math.min(5000, budget)),
            contentTruncated: !!node.contentTruncated || node.content.length > Math.min(5000, budget),
        })), { stage: 'cluster' }));
    }
    return batches;
}
export function graphAnalysisMaxChars(contextLimit) {
    const limit = Number(contextLimit) || 8192;
    return Math.max(3000, Math.min(30000, (limit - 2500) * 3));
}
export function graphAnalysisInputEstimate(graph, selectedIds, maxChars, entriesPerBatch, prompt, pending = []) {
    const batches = Array.isArray(selectedIds) && selectedIds.length === 0
        ? []
        : graphAnalysisBatches(graph, selectedIds, maxChars, entriesPerBatch),
        batchTokens = batches.map(batch => Math.ceil((String(prompt || '').length + JSON.stringify(graphAnalysisPayload(batch, graph, pending, selectedIds || [])).length) / 4)),
        truncatedEntries = batches.reduce((sum, batch) => sum + batch.filter(node => node.contentTruncated).length, 0);
    return { batches, batchTokens, totalTokens: batchTokens.reduce((sum, value) => sum + value, 0), truncatedEntries };
}
export function graphAnalysisPayload(batch, graph, pending = [], selectedIds = []) {
    if (batch.analysisPayload) return batch.analysisPayload;
    const ids = new Set(batch.map(node => node.id));
    return {
        stage: batch.stage || 'cluster', selected_ids: selectedIds.filter(id => ids.has(id)),
        nodes: batch.map(node => ({ id: node.id, name: node.name, book: node.book, category: node.category, aliases: node.aliases, content: node.content.slice(0, 5000), content_truncated: !!node.contentTruncated || node.content.length > 5000 })),
        edges: graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)),
        pending: pending.filter(edge => ids.has(edge.source || edge.nodeId) && (!edge.target || ids.has(edge.target))).map(edge => Object.fromEntries(['source','target','nodeId','label','directed','confidence','remove','reason','category'].filter(key => edge[key] !== undefined).map(key => [key, edge[key]]))),
    };
}
export function graphRejectionKey(proposal, batch) {
    const ids = proposal.nodeId ? [proposal.nodeId] : [proposal.source, proposal.target];
    return promptHash(canonical([proposal.nodeId ? ['category', proposal.nodeId, proposal.category] : ['edge', graphEdgeId(proposal.source, proposal.target)], ids.map(id => [id, batch.find(node => node.id === id)?.fingerprint]).sort((a, b) => a[0].localeCompare(b[0]))]));
}
export function validateGraphAnalysis(result, batch) {
    const ids = new Set(batch.map(node => node.id));
    if (!result || !Array.isArray(result.edges) || !Array.isArray(result.categories)) throw new Error('Invalid analysis format: expected edges and categories arrays. Nothing from this batch was accepted.');
    if (result.edges.some(edge => !edge || !ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target || typeof edge.reason !== 'string' || !edge.reason.trim() || typeof edge.label !== 'string' || !edge.label.trim() || typeof edge.directed !== 'boolean' || !Number.isFinite(edge.confidence) || edge.confidence < 0 || edge.confidence > 1 || (edge.remove !== undefined && typeof edge.remove !== 'boolean')) || result.categories.some(row => !row || !ids.has(row.id) || typeof row.category !== 'string' || !row.category.trim() || typeof row.reason !== 'string')) throw new Error('Analysis contained invalid ids, evidence or values. Nothing from this batch was accepted.');
    return result;
}
async function askGraphJSON(prompt, payload, settings, isCurrent, onController) {
    if (state.generating || state.abortController) throw new Error('Another generation is running.');
    const { callGenerate } = await import('../api.js');
    const session = getCurrentSession();
    state.generating = true;
    try {
        const result = await callGenerate(
            session,
            settings,
            null,
            null,
            {
                preparedMessages: [
                    {
                        role: 'system',
                        content: prompt,
                    },
                    {
                        role: 'user',
                        content: JSON.stringify(payload),
                    },
                ],
                isCurrent,
                interceptFetch: false,
                onController,
            },
        );
        if (!result?.text || result.isMaxTokens)
            throw new Error('AI returned an empty/incomplete analysis. Completed batches are retained.');
        const text = result.text.replace(/^\s*```(?:json)?\s*/, '').replace(/```\s*$/, '');
        let parsed;
        try { parsed = JSON.parse(text); }
        catch { throw new Error('The analysis response was not valid JSON. Nothing from this batch was accepted; completed results are retained.'); }
        return parsed;
    } finally {
        state.generating = false;
    }
}
async function askGraphAI(batch, graph, config, pending, isCurrent, onController) {
    const parsed = await askGraphJSON(
        batch.analysisPrompt || config.prompt,
        graphAnalysisPayload(batch, graph, pending, config.selectedIds),
        config.settings,
        isCurrent,
        onController,
    );
    return validateGraphAnalysis(decodeGraphRelations(parsed, batch), batch);
}
export async function openLorebookGraph({ focusId } = {}) {
    const aiAnalysisVisible = false;
    let closed = false,
        frame = null,
        running = false,
        analysisController = null,
        observer = null,
        unsubscribe = null,
        removeOutside = null,
        settingsTimer = null,
        layoutTimer = null,
        filterFrame = null;
    const flushSettings = () => {
        if (settingsTimer === null) return;
        clearTimeout(settingsTimer);
        settingsTimer = null;
        saveSettings({ quiet: true });
    };
    const scheduleSettings = () => {
        clearTimeout(settingsTimer);
        settingsTimer = setTimeout(flushSettings, 400);
    };
    const identity = getChatStorageIdentity();
    const view = modal('scp-graph-modal', 'Lorebook Knowledge Graph', {
            wide: true,
            isCurrent: () => identity === getChatStorageIdentity(),
            onClose: () => {
                flushSettings();
                if (layoutTimer !== null) {
                    clearTimeout(layoutTimer);
                    layoutTimer = null;
                }
                if (filterFrame !== null) {
                    cancelAnimationFrame(filterFrame);
                    filterFrame = null;
                }
                closed = true;
                running = false;
                if (frame) cancelAnimationFrame(frame);
                analysisController?.abort();
                observer?.disconnect();
                unsubscribe?.();
                removeOutside?.();
            },
        }),
        preferences = graphPreferences(),
        options = (preferences.options ||= {});
    for (const [key, value] of Object.entries(GRAPH_DEFAULTS))
        if (options[key] === undefined) options[key] = Array.isArray(value) ? [...value] : value;
    view.dialog.classList.add('scp-graph-dialog');
    const toolbar = el('div', null, 'scp-graph-toolbar'),
        search = input('', 'search');
    search.placeholder = 'Find a world entry…';
    search.setAttribute('aria-label', 'Search graph entries');
    const makeMenu = (label, name) => {
        const details = el('details', null, 'scp-graph-menu'),
            summary = el('summary'),
            content = el('div', null, 'scp-graph-popover');
        summary.append(icon(name), el('span', label), icon('chevron'));
        details.append(summary, content);
        toolbar.append(details);
        return { details, summary, content };
    };
    const bookMenu = makeMenu('Lorebooks', 'book'),
        aiMenu = makeMenu('AI Analysis', 'ai'),
        controlMenu = makeMenu('Graph Controls', 'settings');
    aiMenu.details.classList.add('scp-tone-ai');
    if (!aiAnalysisVisible) aiMenu.details.remove();
    const settingsPanel = controlMenu.content;
    const canvas = el('canvas', null, 'scp-graph-canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
    canvas.tabIndex = 0;
    canvas.setAttribute(
        'aria-label',
        'Interactive lorebook graph. Drag to pan, pinch or scroll to zoom. Search to choose an entry.',
    );
    const stage = el('div', null, 'scp-graph-stage'),
        panel = el('div', null, 'scp-graph-panel'),
        workspace = el('div', null, 'scp-graph-workspace');
    const minimap = el('canvas', null, 'scp-graph-minimap');
    minimap.width = 180;
    minimap.height = 110;
    minimap.setAttribute('aria-label', 'Graph overview. Click to move the camera.');
    minimap.tabIndex = 0;
    const graphStats = el('div', null, 'scp-graph-stats');
    graphStats.setAttribute('role', 'status');
    stage.append(canvas, minimap, graphStats);
    workspace.append(stage, panel);
    toolbar.prepend(search);
    const viewTools = el('div', null, 'scp-graph-view-tools');
    const fitButton = decorateAction(
            action('Fit to view', () => fit()),
            'fit',
        ),
        fullscreen = decorateAction(
            action('Fullscreen', () => {
                const expanded = view.dialog.classList.toggle('scp-graph-fullscreen');
                fullscreen.setAttribute('aria-pressed', String(expanded));
                fullscreen.title = expanded ? 'Exit fullscreen' : 'Use the full screen';
                wake();
            }),
            'expand',
        );
    const detailsButton = decorateAction(
        action('Entry details', () => {
            const hidden = workspace.classList.toggle('scp-graph-hide-panel');
            detailsButton.setAttribute('aria-pressed', String(!hidden));
            wake();
        }),
        'file',
    );
    detailsButton.setAttribute('aria-pressed', 'true');
    const returnButton = decorateAction(
        action('Back to full graph', () => {
            focusOnly = false;
            localRoots.clear();
            filtered();
            renderPanel(graph.nodes.find((n) => selected.has(n.id)));
            fit();
        }),
        'graph',
    );
    returnButton.hidden = true;
    const legend = el('details', null, 'scp-graph-legend');
    const legendTitle = el('summary');
    legendTitle.append(icon('info'), el('span', 'Legend'));
    legend.append(legendTitle);
    const localDepth = select(
        [
            ['1', 'Depth 1'],
            ['2', 'Depth 2'],
            ['3', 'Depth 3'],
        ],
        String(options.localDepth || 1),
    );
    localDepth.setAttribute('aria-label', 'Local graph depth');
    localDepth.hidden = true;
    viewTools.append(fitButton, fullscreen, detailsButton, returnButton, localDepth, legend);
    const progress = el('div', null, 'scp-graph-progress'),
        progressBar = el('progress'),
        progressText = el('span');
    progress.hidden = true;
    progress.append(icon('ai'), progressText, progressBar);
    const selectedAI = action('AI Refine Selected', () => refine([...selected])),
        allAI = action('AI Refine All', async () => {
            if (
                await showCustomDialog({
                    type: 'confirm',
                    title: 'Analyze the whole graph?',
                    message:
                        'Send entry batches to your configured AI? Every result requires review.',
                })
            )
                await refine();
        }),
        stopAI = action('Stop', () => {
            running = false;
            analysisController?.abort();
            syncAI();
        }),
        reviewAI = action('Review AI proposals', reviewProposals),
        clearExtractionCache = action('Clear extracted-facts cache', async () => {
            if (running) return;
            const count = Object.keys(preferences.extractionCache || {}).length;
            if (!count) return;
            preferences.extractionCache = {};
            saveSettings({ quiet: true });
            view.status.textContent = `Cleared ${count} cached extraction batches.`;
            syncAI();
        });
    selectedAI.hidden = true;
    stopAI.hidden = true;
    const selectedAIHint = el('small', null, 'scp-x-muted'),
        analysisEstimate = el('div', null, 'scp-graph-analysis-estimate'),
        analysisEstimateSummary = el('strong', 'Approximate input: calculating…'),
        analysisEstimateDetails = el('details'),
        analysisSettingsAnchor = el('div', null, 'scp-graph-analysis-settings-anchor');
    analysisEstimateDetails.append(el('summary', 'Batch breakdown'), el('pre', 'Calculating…'));
    analysisEstimate.append(analysisEstimateSummary, analysisEstimateDetails,
        el('small', 'Approximate input tokens use characters ÷ 4 and include the current analysis prompt and batch payload. Two-stage estimates assume extraction cache misses; hits may skip requests. Lorebook filters hide entries visually; AI Refine All still includes the whole graph.', 'scp-x-muted'));
    let refreshAnalysisEstimate = () => {};
    const analysisSettingsChanged = () => refreshAnalysisEstimate();
    aiMenu.content.append(
        el(
            'p',
            'AI analysis starts only when requested. Two-stage mode sends source entries for fact extraction, then analyzes compact facts; direct mode analyzes source entries. Every relation suggestion still requires review.',
            'scp-x-muted',
        ),
        selectedAI,
        selectedAIHint,
        allAI,
        reviewAI,
        clearExtractionCache,
        analysisEstimate,
        analysisSettingsAnchor,
    );
    progress.append(stopAI);
    const syncAI = () => {
        if (!aiAnalysisVisible && !running) return;
        stopAI.hidden = !running;
        progress.hidden = !running;
        selectedAI.hidden = true;
        selectedAI.disabled = running;
        allAI.disabled = running;
        selectedAI.title = selected.size + ' selected entries';
        selectedAIHint.hidden = true;
        selectedAIHint.textContent =
            'Selected: ' +
            graph.nodes
                .filter((node) => selected.has(node.id))
                .map((node) => node.name)
                .slice(0, 6)
                .join(', ') +
            (selected.size > 6 ? ' and ' + (selected.size - 6) + ' more' : '');
        reviewAI.replaceChildren(
            icon('layers'),
            el('span', 'Review proposals'),
            el('b', String(preferences.pending.length), 'scp-count-badge'),
        );
        reviewAI.disabled = !preferences.pending.length;
        clearExtractionCache.disabled = !Object.keys(preferences.extractionCache || {}).length || running;
        aiMenu.summary.querySelector('span').textContent =
            'AI Analysis' + (preferences.pending.length ? ' · ' + preferences.pending.length : '');
        refreshAnalysisEstimate();
    };
    view.body.append(toolbar, viewTools, progress, workspace);
    view.body.inert = true;
    const popups = [bookMenu, aiMenu, controlMenu];
    const positionPopup = (menu) => {
        const rect = menu.summary.getBoundingClientRect(),
            vp = window.visualViewport,
            w = vp?.width || innerWidth,
            h = vp?.height || innerHeight,
            left = vp?.offsetLeft || 0,
            top = vp?.offsetTop || 0;
        menu.content.style.left =
            Math.max(left + 8, Math.min(rect.left, left + w - menu.content.offsetWidth - 8)) + 'px';
        menu.content.style.top =
            Math.max(top + 8, Math.min(rect.bottom + 6, top + h - menu.content.offsetHeight - 8)) + 'px';
    };
    for (const menu of popups)
        menu.details.addEventListener('toggle', () => {
            if (menu.details.open) {
                if (menu === aiMenu) refreshAnalysisEstimate();
                legend.open = false;
                for (const other of popups) if (other !== menu) other.details.open = false;
                positionPopup(menu);
            }
        });
    const outside = (event) => {
        if (legend.open && !legend.contains(event.target)) legend.open = false;
        for (const menu of popups)
            if (menu.details.open && !menu.details.contains(event.target)) menu.details.open = false;
    };
    const reposition = () => {
        for (const menu of popups) if (menu.details.open) positionPopup(menu);
        if (legend.open) positionLegend();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scp-graph-analysis-settings-changed', analysisSettingsChanged);
    window.addEventListener('resize', reposition);
    removeOutside = () => {
        document.removeEventListener('pointerdown', outside);
        document.removeEventListener('scp-graph-analysis-settings-changed', analysisSettingsChanged);
        window.removeEventListener('resize', reposition);
    };
    for (const menu of popups)
        menu.details.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                menu.details.open = false;
                menu.summary.focus();
            }
        });
    view.status.textContent = 'Building graph locally…';
    const books = {};
    for (const name of getActiveLorebookNames()) {
        const data = await fetchWorldInfoBook(name);
        if (closed) return view;
        if (data) books[name] = data;
    }
    let graph = await buildLocalGraph(books, preferences),
        nodes = [],
        edges = [],
        camera = { x: 0, y: 0, zoom: 1 },
        fitZoom = 1,
        width = 800,
        height = 550,
        stageSizeDirty = true,
        boundsDirty = true,
        minimapDirty = true,
        cachedBounds = { x: 0, y: 0, width: 100, height: 100, minX: -50, minY: -50 },
        selected = new Set(),
        hover = null,
        focusOnly = false,
        cameraMotion = null,
        highlightFrames = 0,
        labelFrames = 0;
    if (closed) return view;
    if (identity !== getChatStorageIdentity()) {
        view.close();
        return view;
    }
    const PALETTE = ['#79bce8', '#a7c67d', '#c99ae0', '#dfb57b', '#df93a9', '#78c9c8', '#a6adbb'];
    const localRoots = new Set();
    const positions = new Map(),
        hiddenBooks = new Set(options.hiddenBooks || []),
        hiddenCategories = new Set(options.hiddenCategories || []),
        allCategories = [
            ...new Set([
                'Characters',
                'Locations',
                'Organizations',
                'Events',
                'Items',
                'Concepts',
                'Other',
                ...graph.nodes.map((n) => n.category),
            ]),
        ];
    const categoryColor = new Map();
    const syncCategoryColors = () => {
        categoryColor.clear();
        for (let i = 0; i < allCategories.length; i++) categoryColor.set(allCategories[i], PALETTE[i % 7]);
    };
    syncCategoryColors();
    let nodeById = new Map();
    const indexGraph = () => {
        nodeById = new Map();
        for (let i = 0; i < graph.nodes.length; i++) {
            const node = graph.nodes[i];
            if (!categoryColor.has(node.category)) {
                allCategories.push(node.category);
                categoryColor.set(node.category, PALETTE[(allCategories.length - 1) % 7]);
            }
            node._color = categoryColor.get(node.category) || '#a6adbb';
            node._shortName = node.name.length > 42 ? node.name.slice(0, 40) + '…' : node.name;
            nodeById.set(node.id, node);
        }
        for (let i = 0; i < graph.edges.length; i++) {
            const edge = graph.edges[i];
            edge._reciprocal =
                !edge.directed &&
                edge.origin === 'local' &&
                Array.isArray(edge.reasons) &&
                edge.reasons.some((r) => /Reciprocal/i.test(r));
        }
    };
    indexGraph();
    const relayout = () => {
        computeStaticGraphLayout(nodes, edges, positions, options, { preserveExisting: false });
        boundsDirty = true;
        minimapDirty = true;
        wake();
    };
    const scheduleRelayout = () => {
        wakePhysics();
    };
    const scheduleFilter = () => {
        if (filterFrame !== null) return;
        filterFrame = requestAnimationFrame(() => {
            filterFrame = null;
            if (!closed) filtered();
        });
    };
    const filtered = ({ relayoutAll = false } = {}) => {
        const minW = options.minWeight ?? 0.25;
        const minC = options.minConfidence ?? 0;
        const qualifyingEdges = [];
        const visibleDegree = new Map();
        for (let i = 0; i < graph.edges.length; i++) {
            const edge = graph.edges[i];
            if (edge.weight < minW || (edge.confidence ?? edge.weight) < minC) continue;
            const sNode = nodeById.get(edge.source);
            const tNode = nodeById.get(edge.target);
            if (!sNode || !tNode) continue;
            if (
                hiddenBooks.has(sNode.book) ||
                hiddenBooks.has(tNode.book) ||
                hiddenCategories.has(sNode.category) ||
                hiddenCategories.has(tNode.category)
            )
                continue;
            qualifyingEdges.push(edge);
            visibleDegree.set(edge.source, (visibleDegree.get(edge.source) || 0) + 1);
            visibleDegree.set(edge.target, (visibleDegree.get(edge.target) || 0) + 1);
        }
        const neighbourhood = focusOnly
            ? graphNeighbourhood(graph.nodes, qualifyingEdges, localRoots, Number(options.localDepth || 1))
            : null;
        nodes = [];
        const ids = focusOnly ? new Set() : null;
        let hasMissingPos = false;
        for (let i = 0; i < graph.nodes.length; i++) {
            const node = graph.nodes[i];
            if (hiddenBooks.has(node.book) || hiddenCategories.has(node.category)) continue;
            if (options.hideIsolated && !visibleDegree.has(node.id)) continue;
            if (focusOnly && !neighbourhood.has(node.id)) continue;
            node.degree = visibleDegree.get(node.id) || 0;
            nodes.push(node);
            if (ids) ids.add(node.id);
            if (!positions.has(node.id)) hasMissingPos = true;
        }
        edges = focusOnly
            ? qualifyingEdges.filter((edge) => ids.has(edge.source) && ids.has(edge.target))
            : qualifyingEdges;
        if (relayoutAll || positions.size === 0) {
            computeStaticGraphLayout(nodes, edges, positions, options, { preserveExisting: false });
        } else if (hasMissingPos) {
            computeStaticGraphLayout(nodes, edges, positions, options, { preserveExisting: true });
        }
        dragActiveRootId = null;
        boundsDirty = true;
        minimapDirty = true;
        returnButton.hidden = !focusOnly;
        localDepth.hidden = !focusOnly;
        minimap.hidden = options.minimap === false;
        fitButton.disabled = nodes.length === 0;
        graphStats.textContent =
            nodes.length +
            ' entries · ' +
            edges.length +
            ' links' +
            (focusOnly ? ' · local depth ' + options.localDepth : '');
        if (aiAnalysisVisible || running) syncAI();
        wake();
    };
    const section = (title, name, open = false) => {
        const details = el('details', null, 'scp-graph-control-group'),
            summary = el('summary');
        details.open = open;
        summary.append(icon(name), el('span', title));
        details.append(summary);
        settingsPanel.append(details);
        return details;
    };
    const forces = section('Layout & forces', 'graph', true),
        dragSection = section('Drag physics', 'grip'),
        appearance = section('Appearance', 'layers'),
        filters = section('Filters', 'filter');
    const dragModeSelect = select(
        [
            ['all', 'Whole graph'],
            ['connected', 'Connected cluster only'],
            ['neighbors', 'Direct neighbors (1-hop)'],
            ['neighbors2', 'Nearby neighborhood (2-hop)'],
            ['single', 'Dragged node only (no physics)'],
        ],
        options.dragMode || 'all',
    );
    dragModeSelect.dataset.optionKey = 'dragMode';
    dragModeSelect.setAttribute('aria-label', 'Drag physics scope');
    dragModeSelect.addEventListener('change', () => {
        options.dragMode = dragModeSelect.value;
        dragActiveRootId = null;
        if (options.dragMode === 'single') {
            physicsActive = false;
            dragActiveIds = null;
            for (const p of positions.values()) {
                p.vx = 0;
                p.vy = 0;
            }
        }
        scheduleSettings();
    });
    const dragModeField = field('Drag scope', dragModeSelect);
    dragModeField.append(el('small', 'Which nodes react when you drag an entry.', 'scp-x-muted'));
    dragSection.append(dragModeField);
    const preset = select([['Custom', 'Custom'], ...Object.keys(GRAPH_PRESETS)], 'Custom');
    preset.setAttribute('aria-label', 'Layout preset');
    const syncControls = () => {
        for (const control of settingsPanel.querySelectorAll('[data-option-key]')) {
            const value = options[control.dataset.optionKey];
            if (control.type === 'checkbox') control.checked = !!value;
            else {
                control.value = value;
                control.dispatchEvent(new Event('scp-sync'));
            }
        }
    };
    const spread = (next) => {
        Object.assign(options, next);
        scheduleSettings();
        syncControls();
        relayout();
        fit();
    };
    preset.addEventListener('change', () => {
        if (GRAPH_PRESETS[preset.value]) spread(GRAPH_PRESETS[preset.value]);
    });
    forces.append(field('Layout preset', preset));
    for (const [key, label, min, max, step, help, parent] of [
        ['distance', 'Link distance', 35, 1800, 5, 'Preferred space between connected entries.', forces],
        ['repulsion', 'Repulsion', 0.1, 1000, 0.1, 'Push nodes and groups apart.', forces],
        [
            'attraction',
            'Attraction',
            0.001,
            0.05,
            0.001,
            'How firmly connections hold their preferred distance.',
            forces,
        ],
        ['dragStrength', 'Pull & force strength', 0.1, 3, 0.05, 'How strongly linked and nearby nodes react while dragging.', dragSection],
        ['dragDamping', 'Inertia / springiness', 0.45, 0.95, 0.01, 'Higher values glide longer and spring more freely; lower values feel heavier and settle faster.', dragSection],
        ['dragSpeed', 'Movement speed limit', 0.2, 3, 0.05, 'Maximum speed nodes can travel per frame when pulled.', dragSection],
        ['dragSettleThreshold', 'Stop threshold', 0.01, 0.5, 0.01, 'How tiny movement must get before physics naturally stops after release.', dragSection],
        ['nodeSize', 'Node size', 2, 20, 1, 'Size of the entry dots.', appearance],
        ['labelThreshold', 'Label visibility threshold', 0, 1, 0.01, 'Relative to Fit zoom: 0 always shows labels; 1 shows them when zoomed in to twice the Fit scale. Selected names remain visible.', appearance],
        ['lineWidth', 'Link thickness', 0.3, 5, 0.1, 'Thickness stays readable while zooming.', appearance],
        ['minWeight', 'Minimum link weight', 0, 1, 0.05, 'Hide weak local relationships.', filters],
        [
            'minConfidence',
            'Minimum confidence',
            0,
            1,
            0.05,
            'Filter uncertain relationship evidence.',
            filters,
        ],
    ]) {
        const slider = input(options[key], 'range');
        slider.min = min;
        slider.max = max;
        slider.step = step;
        slider.value = options[key];
        slider.setAttribute('aria-label', label);
        slider.dataset.optionKey = key;
        const group = field(label, slider),
            value = el('output'),
            hint = el('small', help, 'scp-x-muted');
        group.classList.add('scp-graph-slider');
        group.firstChild.append(value);
        group.append(hint);
        const update = () => {
            value.textContent = Number(slider.value).toLocaleString(undefined, { maximumFractionDigits: 3 });
            slider.style.setProperty(
                '--scp-range-fill',
                ((Number(slider.value) - min) / (max - min)) * 100 + '%',
            );
        };
        slider.addEventListener('scp-sync', update);
        update();
        slider.addEventListener('input', () => {
            const old = options.distance || 280;
            options[key] = Number(slider.value);
            if (key === 'distance') {
                const ratio = options.distance / old;
                for (const p of positions.values()) {
                    p.x *= ratio;
                    p.y *= ratio;
                    p.vx = p.vy = 0;
                }
                boundsDirty = true;
                minimapDirty = true;
                preset.value = 'Custom';
                update();
                scheduleSettings();
                wake();
            } else if (key === 'repulsion' || key === 'attraction') {
                preset.value = 'Custom';
                update();
                scheduleSettings();
                scheduleRelayout();
            } else if (key === 'minWeight' || key === 'minConfidence') {
                update();
                scheduleSettings();
                scheduleFilter();
            } else {
                update();
                scheduleSettings();
                wake();
            }
        });
        slider.addEventListener('change', flushSettings);
        parent.append(group);
    }
    for (const [key, label, parent] of [
        ['dragRepel', 'Repel nodes while dragging', dragSection],
        ['dragContinueAfterDrop', 'Continue physics after release', dragSection],
        ['arrows', 'Directional arrows', appearance],
        ['labels', 'Entry labels', appearance],
        ['minimap', 'Mini-map', appearance],
        ['hideIsolated', 'Hide isolated entries', filters],
    ]) {
        const control = toggle(label, options[key], (checked) => {
            options[key] = checked;
            scheduleSettings();
            if (key === 'hideIsolated') {
                filtered();
            } else {
                if (key === 'minimap') {
                    minimap.hidden = !checked;
                    minimapDirty = true;
                }
                wake();
            }
        });
        control.querySelector('input').dataset.optionKey = key;
        parent.append(control);
    }
    const bookSearch = input('', 'search');
    bookSearch.placeholder = 'Search lorebooks…';
    bookSearch.setAttribute('aria-label', 'Search lorebooks');
    const bookList = el('div', null, 'scp-graph-book-list'),
        bookCount = el('small', null, 'scp-x-muted');
    const syncBooks = () => {
        bookCount.textContent =
            Object.keys(books).filter((book) => !hiddenBooks.has(book)).length +
            ' of ' +
            Object.keys(books).length +
            ' selected';
        for (const control of bookList.querySelectorAll('input'))
            control.checked = !hiddenBooks.has(control.dataset.bookFilter);
    };
    const setBooks = (checked) => {
        hiddenBooks.clear();
        if (!checked) for (const book of Object.keys(books)) hiddenBooks.add(book);
        options.hiddenBooks = [...hiddenBooks];
        scheduleSettings();
        syncBooks();
        filtered();
    };
    bookMenu.content.append(
        bookSearch,
        bookCount,
        action('Select all', () => setBooks(true)),
        action('Deselect all', () => setBooks(false)),
        bookList,
    );
    for (const book of Object.keys(books)) {
        const count = graph.nodes.filter((n) => n.book === book).length;
        const control = toggle(book + ' · ' + count, !hiddenBooks.has(book), (checked) => {
            checked ? hiddenBooks.delete(book) : hiddenBooks.add(book);
            options.hiddenBooks = [...hiddenBooks];
            scheduleSettings();
            syncBooks();
            filtered();
        });
        control.querySelector('input').dataset.bookFilter = book;
        control.dataset.bookName = book.toLocaleLowerCase();
        bookList.append(control);
    }
    bookSearch.addEventListener('input', () => {
        for (const row of bookList.children)
            row.hidden = !row.dataset.bookName.includes(bookSearch.value.toLocaleLowerCase());
    });
    syncBooks();
    for (const group of allCategories) {
        const control = toggle(group, !hiddenCategories.has(group), (checked) => {
            checked ? hiddenCategories.delete(group) : hiddenCategories.add(group);
            options.hiddenCategories = [...hiddenCategories];
            scheduleSettings();
            filtered();
        });
        control.querySelector('input').dataset.categoryFilter = group;
        filters.append(control);
    }
    const reset = action('Reset settings', async () => {
        if (
            !(await showCustomDialog({
                type: 'confirm',
                title: 'Reset graph settings?',
                message:
                    'Restore layout, filters and appearance? Your manual relations and reviewed AI results will be kept.',
            }))
        )
            return;
        Object.assign(options, structuredClone(GRAPH_DEFAULTS));
        hiddenBooks.clear();
        hiddenCategories.clear();
        positions.clear();
        selected.clear();
        focusOnly = false;
        localRoots.clear();
        search.value = '';
        preset.value = 'Balanced';
        localDepth.value = String(options.localDepth);
        bookSearch.value = '';
        for (const row of bookList.children) row.hidden = false;
        syncControls();
        syncBooks();
        for (const control of filters.querySelectorAll('[data-category-filter]')) control.checked = true;
        saveSettings({ quiet: true });
        filtered({ relayoutAll: true });
        physicsActive = true;
        simAlpha = 0.55;
        renderPanel();
        requestAnimationFrame(() => fit());
    });
    settingsPanel.append(reset);
    refreshAnalysisEstimate = () => {
        if (!aiAnalysisVisible || !aiMenu.details.open) return;
        const context = SillyTavern.getContext(),
        contextLimit = context.chatCompletionSettings?.openai_max_context || context.maxContext || 8192,
            modes = [
                { label: 'Selected', ids: [...selected], mode: 'selected' },
                { label: 'All', ids: null, mode: 'all' },
            ];
        const reports = modes.map(({ label, ids, mode }) => {
            try {
                const analysis = { ...resolveGraphAnalysisSettings(mode, getEffectiveSettings(getCurrentSession())), selectedIds: ids || [] };
                if (mode === 'selected' && ids.length === 0)
                    return { label, count: 0, tokens: 0, batches: [], truncatedEntries: 0 };
                if (analysis.strategy === 'two-stage') {
                    const estimate = estimateTwoStageGraph(graph, ids, analysis, preferences.pending),
                        batches = [
                            ...estimate.extractionBatchTokens.map((tokens, index) => ({ label: `Extract ${index + 1}`, tokens })),
                            ...estimate.relationBatchTokens.map((tokens, index) => ({ label: `Relations ${index + 1}`, tokens })),
                        ];
                    return { label, count: batches.length, tokens: estimate.totalTokens, batches, truncatedEntries: estimate.truncatedEntries, planningError: estimate.relationPlanningError, preliminary: true };
                }
                const estimate = graphAnalysisInputEstimate(graph, ids, Math.min(graphAnalysisMaxChars(contextLimit), analysis.inputTokens * 4), analysis.entriesPerBatch, analysis.prompt, preferences.pending),
                    batches = estimate.batchTokens.map((tokens, index) => ({ label: `Batch ${index + 1}`, tokens }));
                return { label, count: estimate.batches.length, tokens: estimate.totalTokens, batches, truncatedEntries: estimate.truncatedEntries, preliminary: false };
            } catch (error) {
                return { label, error: error.message };
            }
        });
        analysisEstimateSummary.textContent = reports.map(report => report.error
            ? `${report.label}: estimate unavailable · check analysis settings`
            : `${report.label}: ~${report.tokens.toLocaleString()} tokens · ${report.count} ${report.count === 1 ? 'batch' : 'batches'}`).join('   |   ');
        analysisEstimateDetails.querySelector('pre').textContent = reports.map(report =>
            report.error
                ? `${report.label}: ${report.error}`
                : `${report.label} (${report.count} requests${report.preliminary ? ' · preliminary Stage 2 estimate; exact batch sizes appear after extraction' : ` · ${report.truncatedEntries} entries shortened for direct-mode batch limits`}): ${report.batches.length ? report.batches.map(batch => `${batch.label}: ~${batch.tokens.toLocaleString()} tokens`).join('\n') : 'No entries to send.'}${report.planningError ? `\nRelationship planning: ${report.planningError}` : ''}`,
        ).join('\n\n');
    };
    if (aiAnalysisVisible) mountAnalysisSettings(analysisSettingsAnchor, 'graph', { onChange: refreshAnalysisEstimate });
    localDepth.addEventListener('change', () => {
        options.localDepth = Number(localDepth.value);
        saveSettings({ quiet: true });
        filtered();
        fit();
    });
    const legendContent = el('div', null, 'scp-graph-legend-content');
    for (const [index, group] of allCategories.entries()) {
        const item = el('span'),
            dot = el('i');
        dot.style.background = ['#79bce8', '#a7c67d', '#c99ae0', '#dfb57b', '#df93a9', '#78c9c8', '#a6adbb'][
            index % 7
        ];
        item.append(dot, document.createTextNode(group));
        legendContent.append(item);
    }
    for (const [origin, color, description] of [
        ['local', '#76a7ca', 'Local: inferred from text'],
        ['manual', '#e3bc77', 'Manual: user-defined relation'],
        ['ai', '#c0a1df', 'AI: reviewed suggestion'],
    ]) {
        const item = el('span'),
            line = el('i', null, 'scp-legend-line');
        line.style.background = color;
        item.append(line, document.createTextNode(description));
        legendContent.append(item);
    }
    legendContent.append(
        el(
            'small',
            'Node size also reflects the number of links. Arrows indicate a directional relation. Suggestions are not proof of lorebook activation.',
            'scp-x-muted',
        ),
    );
    legend.append(legendContent);
    function positionLegend() {
        const rect = legendTitle.getBoundingClientRect();
        legendContent.style.position = 'fixed';
        legendContent.style.left =
            Math.max(8, Math.min(rect.left, innerWidth - legendContent.offsetWidth - 8)) + 'px';
        legendContent.style.top =
            Math.max(8, Math.min(rect.bottom + 6, innerHeight - legendContent.offsetHeight - 8)) + 'px';
    }
    legend.addEventListener('toggle', () => {
        if (legend.open) {
            for (const menu of popups) menu.details.open = false;
            positionLegend();
        }
    });
    legend.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && legend.open) {
            event.preventDefault();
            event.stopPropagation();
            legend.open = false;
            legendTitle.focus();
        }
    });
    const context = canvas.getContext('2d');
    const minimapCtx = minimap.getContext('2d');
    let dragged = null,
        physicsActive = true,
        simAlpha = 0.55,
        dragActiveIds = null,
        dragActiveRootId = null,
        dragActiveMode = null,
        panning = null,
        cachedCanvasRect = null,
        lastMinimapDraw = 0;
    const neighbourSet = new Set();
    const labelCells = new Set();
    const edgeBuckets = {
        local_dim: [],
        local_lo: [],
        local_hi: [],
        manual_dim: [],
        manual_hi: [],
        ai_dim: [],
        ai_hi: [],
    };
    const arrowBuckets = {
        local_dim: [],
        local_hi: [],
        manual_dim: [],
        manual_hi: [],
        ai_dim: [],
        ai_hi: [],
    };
    const ORIGIN_COLOR = { local: '#76a7ca', manual: '#e3bc77', ai: '#c0a1df' };
    const resolveDragActiveIds = (rootId) => {
        const mode = options.dragMode || 'all';
        if (mode === 'all' || !rootId) return null;
        if (mode === 'single') return new Set();
        if (mode === 'neighbors') return graphNeighbourhood(nodes, edges, [rootId], 1);
        if (mode === 'neighbors2') return graphNeighbourhood(nodes, edges, [rootId], 2);
        return graphNeighbourhood(nodes, edges, [rootId], nodes.length);
    };
    const wakePhysics = (rootId = null) => {
        const mode = options.dragMode || 'all';
        if (rootId) {
            if (mode === 'single') {
                physicsActive = false;
                dragActiveIds = null;
                dragActiveRootId = null;
                wake();
                return;
            }
            if (dragActiveRootId !== rootId || dragActiveMode !== mode) {
                dragActiveIds = resolveDragActiveIds(rootId);
                dragActiveRootId = rootId;
                dragActiveMode = mode;
            }
        } else {
            dragActiveIds = null;
            dragActiveRootId = null;
            dragActiveMode = null;
        }
        physicsActive = true;
        simAlpha = rootId ? 1 : 0.7;
        wake();
    };
    const pointers = new Map();
    let pinch = null;
    const worldNodeRadius = (node) => (options.nodeSize || 5) + Math.min(7, Math.sqrt(node.degree || 0));
    const nodeRadius = (node) => Math.max(2.5 / camera.zoom, worldNodeRadius(node));
    const getBounds = () => {
        if (boundsDirty) {
            cachedBounds = graphBounds(nodes, positions);
            boundsDirty = false;
        }
        return cachedBounds;
    };
    const point = (event) => {
        const rect = cachedCanvasRect || (cachedCanvasRect = canvas.getBoundingClientRect());
        return {
            x: (event.clientX - rect.left - width / 2) / camera.zoom - camera.x,
            y: (event.clientY - rect.top - height / 2) / camera.zoom - camera.y,
        };
    };
    const hit = (position) => {
        const minHit = 14 / camera.zoom;
        const baseNodeSize = options.nodeSize || 5;
        for (let i = nodes.length - 1; i >= 0; i--) {
            const node = nodes[i];
            const p = positions.get(node.id);
            if (!p) continue;
            const r = Math.max(minHit, baseNodeSize + Math.min(7, Math.sqrt(node.degree || 0)));
            const dx = p.x - position.x,
                dy = p.y - position.y;
            if (dx * dx + dy * dy < r * r) return node;
        }
        return undefined;
    };
    function wake() {
        if (!frame && !closed) frame = requestAnimationFrame(draw);
    }
    const pushArrowhead = (arr, x, y, angle, len, halfW) => {
        const cos = Math.cos(angle),
            sin = Math.sin(angle);
        const bx = x - cos * len,
            by = y - sin * len;
        const px = -sin * halfW,
            py = cos * halfW;
        arr.push(x, y, bx + px, by + py, bx - px, by - py);
    };
    function draw() {
        frame = null;
        if (closed || !view.overlay.isConnected) return;
        if (stageSizeDirty) {
            const rect = stage.getBoundingClientRect();
            width = Math.max(100, rect.width);
            height = Math.max(200, rect.height);
            cachedCanvasRect = rect;
            stageSizeDirty = false;
            minimapDirty = true;
        }
        const ratio = Math.min(devicePixelRatio || 1, 2);
        const cw = Math.round(width * ratio);
        const ch = Math.round(height * ratio);
        if (canvas.width !== cw || canvas.height !== ch) {
            canvas.width = cw;
            canvas.height = ch;
        }
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, width, height);
        const allowDragPhysics = (options.dragMode || 'all') !== 'single';
        if (((dragged && allowDragPhysics) || physicsActive) && nodes.length > 0) {
            if (dragged) simAlpha = 1;
            const maxMove = stepGraphLayout(
                nodes,
                edges,
                positions,
                options,
                dragged?.id,
                dragActiveIds,
                dragged ? 1 : simAlpha,
            );
            boundsDirty = true;
            minimapDirty = true;
            if (!dragged) {
                const damp = Math.max(0.45, Math.min(0.95, options.dragDamping ?? 0.82));
                const alphaDecay = 0.958 + (damp - 0.45) * 0.044;
                simAlpha *= alphaDecay;
                const stopThreshold = Math.max(0.005, options.dragSettleThreshold ?? 0.08);
                if (maxMove < stopThreshold || simAlpha < 0.002) {
                    physicsActive = false;
                    simAlpha = 0;
                    dragActiveIds = null;
                    dragActiveRootId = null;
                    for (const p of positions.values()) {
                        p.vx = 0;
                        p.vy = 0;
                    }
                }
            }
        }
        if (cameraMotion) {
            const t = Math.min(1, (performance.now() - cameraMotion.start) / 260),
                ease = 1 - (1 - t) ** 3;
            camera.x = cameraMotion.from.x + (cameraMotion.to.x - cameraMotion.from.x) * ease;
            camera.y = cameraMotion.from.y + (cameraMotion.to.y - cameraMotion.from.y) * ease;
            camera.zoom = cameraMotion.from.zoom + (cameraMotion.to.zoom - cameraMotion.from.zoom) * ease;
            minimapDirty = true;
            if (t === 1) cameraMotion = null;
        }
        context.translate(width / 2 + camera.x * camera.zoom, height / 2 + camera.y * camera.zoom);
        context.scale(camera.zoom, camera.zoom);

        const invZoom = 1 / camera.zoom;
        const left = -camera.x - (width * 0.5) * invZoom,
            right = -camera.x + (width * 0.5) * invZoom,
            top = -camera.y - (height * 0.5) * invZoom,
            bottom = -camera.y + (height * 0.5) * invZoom;

        const targetSpacing = 28 * invZoom,
            decade = 10 ** Math.floor(Math.log10(Math.max(1e-6, targetSpacing)));
        let spacing =
            [1, 2, 5, 10].map((value) => value * decade).find((value) => value * camera.zoom >= 22) || decade * 10;
        const estCols = (right - left) / spacing;
        const estRows = (bottom - top) / spacing;
        if (estCols * estRows > 1800) spacing *= 2;
        const dotSize = 1.8 * invZoom,
            halfDot = dotSize * 0.5;
        context.fillStyle = '#70bfff2c';
        context.beginPath();
        for (let x = Math.ceil(left / spacing) * spacing; x <= right; x += spacing)
            for (let y = Math.ceil(top / spacing) * spacing; y <= bottom; y += spacing)
                context.rect(x - halfDot, y - halfDot, dotSize, dotSize);
        context.fill();

        const hasSelection = selected.size > 0;
        if (hasSelection) {
            neighbourSet.clear();
            for (const id of selected) neighbourSet.add(id);
            for (let i = 0; i < edges.length; i++) {
                const edge = edges[i];
                if (selected.has(edge.source) || selected.has(edge.target)) {
                    neighbourSet.add(edge.source);
                    neighbourSet.add(edge.target);
                }
            }
        }

        const pad = 40 * invZoom;
        const vLeft = left - pad,
            vRight = right + pad,
            vTop = top - pad,
            vBottom = bottom + pad;
        edgeBuckets.local_dim.length = 0;
        edgeBuckets.local_lo.length = 0;
        edgeBuckets.local_hi.length = 0;
        edgeBuckets.manual_dim.length = 0;
        edgeBuckets.manual_hi.length = 0;
        edgeBuckets.ai_dim.length = 0;
        edgeBuckets.ai_hi.length = 0;
        arrowBuckets.local_dim.length = 0;
        arrowBuckets.local_hi.length = 0;
        arrowBuckets.manual_dim.length = 0;
        arrowBuckets.manual_hi.length = 0;
        arrowBuckets.ai_dim.length = 0;
        arrowBuckets.ai_hi.length = 0;
        const showArrows = !!options.arrows;
        const baseArrowLen = 7.5 + (options.lineWidth || 1) * 1.5;
        const arrowPad = 2.2;

        for (let i = 0; i < edges.length; i++) {
            const edge = edges[i];
            const p = positions.get(edge.source),
                q = positions.get(edge.target);
            if (!p || !q) continue;
            if (
                (p.x < vLeft && q.x < vLeft) ||
                (p.x > vRight && q.x > vRight) ||
                (p.y < vTop && q.y < vTop) ||
                (p.y > vBottom && q.y > vBottom)
            )
                continue;
            const origin = edge.origin === 'manual' ? 'manual' : edge.origin === 'ai' ? 'ai' : 'local';
            const dimmed = hasSelection && !neighbourSet.has(edge.source) && !neighbourSet.has(edge.target);
            const bucketKey = dimmed
                ? origin + '_dim'
                : origin === 'local'
                  ? edge.weight >= 0.6
                      ? 'local_hi'
                      : 'local_lo'
                  : origin + '_hi';
            edgeBuckets[bucketKey].push(p.x, p.y, q.x, q.y);

            if (showArrows && (edge.directed || edge._reciprocal)) {
                const dx = q.x - p.x,
                    dy = q.y - p.y,
                    dist = Math.sqrt(dx * dx + dy * dy);
                const sNode = nodeById.get(edge.source),
                    tNode = nodeById.get(edge.target);
                const rS = sNode ? worldNodeRadius(sNode) : 5,
                    rT = tNode ? worldNodeRadius(tNode) : 5;
                const clearSpan = dist - rS - rT - arrowPad * 2;
                if (clearSpan > 2) {
                    const angle = Math.atan2(dy, dx);
                    const len = Math.min(baseArrowLen, clearSpan * (edge._reciprocal ? 0.32 : 0.42));
                    const halfW = len * 0.42;
                    const ab = arrowBuckets[dimmed ? origin + '_dim' : origin + '_hi'];
                    const cos = Math.cos(angle),
                        sin = Math.sin(angle);
                    pushArrowhead(ab, q.x - cos * (rT + arrowPad), q.y - sin * (rT + arrowPad), angle, len, halfW);
                    if (edge._reciprocal) {
                        pushArrowhead(
                            ab,
                            p.x + cos * (rS + arrowPad),
                            p.y + sin * (rS + arrowPad),
                            angle + Math.PI,
                            len,
                            halfW,
                        );
                    }
                }
            }
        }

        context.lineWidth = (options.lineWidth || 1) * invZoom;
        const drawLineBucket = (coords, color, alpha) => {
            if (!coords.length) return;
            context.globalAlpha = alpha;
            context.strokeStyle = color;
            context.beginPath();
            for (let i = 0; i < coords.length; i += 4) {
                context.moveTo(coords[i], coords[i + 1]);
                context.lineTo(coords[i + 2], coords[i + 3]);
            }
            context.stroke();
        };
        drawLineBucket(edgeBuckets.local_dim, ORIGIN_COLOR.local, 0.08);
        drawLineBucket(edgeBuckets.manual_dim, ORIGIN_COLOR.manual, 0.08);
        drawLineBucket(edgeBuckets.ai_dim, ORIGIN_COLOR.ai, 0.08);
        drawLineBucket(edgeBuckets.local_lo, ORIGIN_COLOR.local, 0.34);
        drawLineBucket(edgeBuckets.local_hi, ORIGIN_COLOR.local, 0.56);
        drawLineBucket(edgeBuckets.ai_hi, ORIGIN_COLOR.ai, 0.58);
        drawLineBucket(edgeBuckets.manual_hi, ORIGIN_COLOR.manual, 0.68);

        if (showArrows) {
            const drawArrowBucket = (tris, color, alpha) => {
                if (!tris.length) return;
                context.globalAlpha = alpha;
                context.fillStyle = color;
                context.beginPath();
                for (let i = 0; i < tris.length; i += 6) {
                    context.moveTo(tris[i], tris[i + 1]);
                    context.lineTo(tris[i + 2], tris[i + 3]);
                    context.lineTo(tris[i + 4], tris[i + 5]);
                    context.closePath();
                }
                context.fill();
            };
            drawArrowBucket(arrowBuckets.local_dim, ORIGIN_COLOR.local, 0.14);
            drawArrowBucket(arrowBuckets.manual_dim, ORIGIN_COLOR.manual, 0.14);
            drawArrowBucket(arrowBuckets.ai_dim, ORIGIN_COLOR.ai, 0.14);
            drawArrowBucket(arrowBuckets.local_hi, ORIGIN_COLOR.local, 0.88);
            drawArrowBucket(arrowBuckets.ai_hi, ORIGIN_COLOR.ai, 0.9);
            drawArrowBucket(arrowBuckets.manual_hi, ORIGIN_COLOR.manual, 0.95);
        }

        const showLabels = options.labels !== false;
        const threshold = Math.max(0, Math.min(1, options.labelThreshold ?? 0.6));
        const globalLabelAlpha = !showLabels
            ? 0
            : threshold === 0
              ? 1
              : Math.max(0, Math.min(1, (camera.zoom / fitZoom - threshold * 2 + 0.2) / 0.2));
        let fontSet = false;
        const labelPadX = 4 * invZoom;
        const labelOffsetY = 4 * invZoom;
        labelCells.clear();
        const halfW = width * 0.5;
        const halfH = height * 0.5;

        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            const p = positions.get(node.id);
            if (!p) continue;
            const r = nodeRadius(node);
            if (p.x + r < vLeft || p.x - r > vRight || p.y + r < vTop || p.y - r > vBottom) continue;

            const isSel = selected.has(node.id);
            const isHov = hover === node;
            const targetAlpha = hasSelection && !neighbourSet.has(node.id) ? 0.18 : 1;
            p.alpha = (p.alpha ?? 1) + (targetAlpha - (p.alpha ?? 1)) * 0.28;
            if (Math.abs(p.alpha - targetAlpha) > 0.01) highlightFrames = Math.max(highlightFrames, 2);
            else p.alpha = targetAlpha;

            context.globalAlpha = p.alpha;
            context.fillStyle = node._color || '#a6adbb';
            context.beginPath();
            context.arc(p.x, p.y, r, 0, Math.PI * 2);
            context.fill();

            if (isSel || isHov) {
                context.shadowColor = '#78c9ff';
                context.shadowBlur = isSel ? 14 : 6;
                context.strokeStyle = '#d9efff';
                context.lineWidth = 2 * invZoom;
                context.stroke();
                context.shadowBlur = 0;
            }

            if (showLabels) {
                const labelTarget = isSel || isHov ? 1 : globalLabelAlpha;
                p.labelAlpha = (p.labelAlpha ?? labelTarget) + (labelTarget - (p.labelAlpha ?? labelTarget)) * 0.28;
                if (Math.abs(p.labelAlpha - labelTarget) > 0.01) labelFrames = Math.max(labelFrames, 2);
                else p.labelAlpha = labelTarget;
                if (p.labelAlpha > 0.01) {
                    let canDraw = isSel || isHov;
                    if (!canDraw) {
                        const sx = halfW + (p.x + camera.x) * camera.zoom;
                        const sy = halfH + (p.y + camera.y) * camera.zoom;
                        const cellKey = ((sx / 110) | 0) * 4096 + ((sy / 20) | 0);
                        if (!labelCells.has(cellKey)) {
                            labelCells.add(cellKey);
                            canDraw = true;
                        }
                    }
                    if (canDraw) {
                        if (!fontSet) {
                            context.font = (12 * invZoom).toFixed(2) + 'px sans-serif';
                            fontSet = true;
                        }
                        context.globalAlpha = p.alpha * p.labelAlpha;
                        context.fillText(node._shortName || node.name, p.x + r + labelPadX, p.y - labelOffsetY);
                    }
                }
            }
        }
        context.globalAlpha = 1;
        if (minimapDirty) {
            const now = performance.now();
            if ((!physicsActive && !dragged) || now - lastMinimapDraw >= 100) {
                lastMinimapDraw = now;
                drawMinimap();
            }
        }
        if (highlightFrames > 0) highlightFrames--;
        if (labelFrames > 0) labelFrames--;
        if ((dragged && allowDragPhysics) || physicsActive || cameraMotion || highlightFrames > 0 || labelFrames > 0)
            frame = requestAnimationFrame(draw);
    }
    const choose = (node, extend = false) => {
        if (!extend) selected.clear();
        if (node) {
            if (extend && selected.has(node.id)) selected.delete(node.id);
            else selected.add(node.id);
        }
        const activeId = node && selected.has(node.id) ? node.id : selected.values().next().value || null;
        if (focusOnly && node) {
            localRoots.clear();
            for (const id of selected) localRoots.add(id);
            filtered();
        }
        renderPanel(activeId ? nodeById.get(activeId) : null);
        if (aiAnalysisVisible || running) syncAI();
        highlightFrames = 14;
        wake();
    };
    canvas.addEventListener('pointerdown', (event) => {
        cachedCanvasRect = canvas.getBoundingClientRect();
        canvas.setPointerCapture(event.pointerId);
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointers.size === 2) {
            const values = [...pointers.values()];
            pinch = {
                distance: Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y),
                zoom: camera.zoom,
            };
            dragged = null;
            panning = null;
            return;
        }
        const node = hit(point(event));
        if (node) {
            choose(node, event.ctrlKey || event.metaKey);
            dragged = node;
            const mode = options.dragMode || 'all';
            if (mode === 'single') {
                physicsActive = false;
                dragActiveIds = null;
                dragActiveRootId = null;
                for (const p of positions.values()) {
                    p.vx = 0;
                    p.vy = 0;
                }
            } else {
                dragActiveIds = resolveDragActiveIds(node.id);
                dragActiveRootId = node.id;
                dragActiveMode = mode;
            }
        } else {
            panning = { x: event.clientX, y: event.clientY, camera: { ...camera }, moved: false };
        }
        cameraMotion = null;
        wake();
    });
    canvas.addEventListener('pointermove', (event) => {
        if (pointers.has(event.pointerId))
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pinch && pointers.size === 2) {
            const values = [...pointers.values()];
            camera.zoom = Math.max(
                0.01,
                Math.min(
                    6,
                    (pinch.zoom * Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y)) /
                        pinch.distance,
                ),
            );
            minimapDirty = true;
            wake();
            return;
        }
        if (dragged) {
            Object.assign(positions.get(dragged.id), point(event));
            boundsDirty = true;
            minimapDirty = true;
            wakePhysics(dragged.id);
        } else if (panning) {
            if (Math.hypot(event.clientX - panning.x, event.clientY - panning.y) > 6) panning.moved = true;
            camera.x = panning.camera.x + (event.clientX - panning.x) / camera.zoom;
            camera.y = panning.camera.y + (event.clientY - panning.y) / camera.zoom;
            minimapDirty = true;
            wake();
        } else {
            const nextHover = hit(point(event));
            if (nextHover !== hover) {
                hover = nextHover;
                canvas.title = hover
                    ? hover.name + ' · ' + hover.book + '\n' + hover.content.slice(0, 250)
                    : 'Drag background to pan. Scroll/pinch to zoom.';
                wake();
            }
        }
    });
    const release = (event) => {
        if (event.type === 'pointerup' && panning && !panning.moved && !pinch) choose(null);
        pointers.delete(event.pointerId);
        if (dragged && options.dragContinueAfterDrop === false) {
            physicsActive = false;
            dragActiveIds = null;
            dragActiveRootId = null;
            for (const p of positions.values()) {
                p.vx = 0;
                p.vy = 0;
            }
        }
        dragged = null;
        panning = null;
        pinch = null;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            const before = point(event);
            camera.zoom = Math.max(0.01, Math.min(6, camera.zoom * Math.exp(-event.deltaY * 0.001)));
            const after = point(event);
            camera.x += after.x - before.x;
            camera.y += after.y - before.y;
            minimapDirty = true;
            wake();
        },
        { passive: false },
    );
    function animateCamera(to) {
        cameraMotion = { from: { ...camera }, to, start: performance.now() };
        minimapDirty = true;
        wake();
    }
    function fit() {
        const bounds = getBounds();
        if (stageSizeDirty) {
            const rect = stage.getBoundingClientRect();
            width = Math.max(100, rect.width);
            height = Math.max(200, rect.height);
            stageSizeDirty = false;
        }
        const zoom = Math.max(
            0.01,
            Math.min(3, (width - 70) / (bounds.width + 60), (height - 70) / (bounds.height + 60)),
        );
        fitZoom = zoom;
        animateCamera({ x: -bounds.x, y: -bounds.y, zoom });
    }
    function drawMinimap() {
        minimapDirty = false;
        if (options.minimap === false) return;
        const b = getBounds(),
            scale = Math.min(160 / (b.width + 100), 90 / (b.height + 100));
        minimapCtx.clearRect(0, 0, 180, 110);
        minimapCtx.save();
        minimapCtx.translate(90, 55);
        minimapCtx.scale(scale, scale);
        minimapCtx.translate(-b.x, -b.y);
        minimapCtx.fillStyle = '#79bce8';
        minimapCtx.beginPath();
        const dot = 2 / scale,
            half = 1 / scale;
        for (let i = 0; i < nodes.length; i++) {
            const p = positions.get(nodes[i].id);
            if (p) minimapCtx.rect(p.x - half, p.y - half, dot, dot);
        }
        minimapCtx.fill();
        minimapCtx.strokeStyle = '#bde8ff';
        minimapCtx.lineWidth = 1 / scale;
        minimapCtx.strokeRect(
            -camera.x - width / 2 / camera.zoom,
            -camera.y - height / 2 / camera.zoom,
            width / camera.zoom,
            height / camera.zoom,
        );
        minimapCtx.restore();
        minimap._scpMap = { ...b, scale };
    }
    minimap.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const rect = minimap.getBoundingClientRect(),
            map = minimap._scpMap;
        if (!map) return;
        animateCamera({
            x: -map.x - (((event.clientX - rect.left) * 180) / rect.width - 90) / map.scale,
            y: -map.y - (((event.clientY - rect.top) * 110) / rect.height - 55) / map.scale,
            zoom: camera.zoom,
        });
    });
    minimap.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            fit();
        }
    });
    const focus = (node) => {
        hiddenBooks.delete(node.book);
        hiddenCategories.delete(node.category);
        options.hiddenBooks = [...hiddenBooks];
        options.hiddenCategories = [...hiddenCategories];
        syncBooks();
        saveSettings({ quiet: true });
        if (focusOnly && !nodes.some((n) => n.id === node.id)) {
            localRoots.clear();
            localRoots.add(node.id);
        }
        filtered();
        const p = positions.get(node.id);
        animateCamera({ x: -p.x, y: -p.y, zoom: 1.5 });
        choose(node);
        workspace.classList.remove('scp-graph-hide-panel');
    };
    search.addEventListener('input', () => {
        const query = search.value.trim().toLocaleLowerCase();
        panel.replaceChildren();
        const matches = graph.nodes
            .filter((node) =>
                (node.name + ' ' + node.aliases.join(' ') + ' ' + node.content)
                    .toLocaleLowerCase()
                    .includes(query),
            )
            .slice(0, 80);
        for (const node of matches) panel.append(action(node.name + ' · ' + node.book, () => focus(node)));
        if (!matches.length) panel.append(el('p', 'No matching entries.'));
    });
    function renderPanel(node) {
        panel.replaceChildren();
        if (!graph.nodes.length) {
            panel.append(
                el(
                    'p',
                    'No active lorebook entries. Link a lorebook to this chat in SillyTavern, then reopen the graph.',
                    'scp-x-empty',
                ),
            );
            return;
        }
        if (!node) {
            panel.append(
                el(
                    'p',
                    'Select a node, use search, or choose an entry below. Ctrl/Cmd-click selects several nodes.',
                    'scp-x-muted',
                ),
            );
            for (const item of graph.nodes.slice(0, 100))
                panel.append(action(item.name + ' · ' + item.book, () => focus(item)));
            return;
        }
        panel.append(
            el('strong', node.name),
            el('small', node.book + ' · ' + node.category),
            el('strong', 'Entry Content'),
            el('pre', node.content || '(Empty entry)', 'scp-graph-entry-content'),
        );
        const classification = input(node.category);
        panel.append(
            field('Category (custom names allowed)', classification),
            action('Save category', () => {
                preferences.categories[node.id] = classification.value.trim() || 'Other';
                node.category = preferences.categories[node.id];
                indexGraph();
                saveSettings({ quiet: true });
                filtered();
                renderPanel(node);
            }),
            action('Open in Lorebook Manager', async () => {
                if (running) throw new Error('Stop the current analysis before opening the entry. Completed proposals are saved for review.');
                const ui = await import('./feature-lorebook-ui.js');
                const current = wiEntriesToArray(await fetchWorldInfoBook(node.book)).find(entry => String(entry.uid) === String(node.uid));
                if (!current) throw new Error('This entry is no longer available.');
                view.close();
                await ui.openLorebookManager();
                await ui.viewLorebookEntries(node.book);
                ui.showEntryDetail(current, node.book);
            }),
            action(focusOnly ? 'Show whole graph' : 'Focus neighbourhood', () => {
                focusOnly = !focusOnly;
                localRoots.clear();
                if (focusOnly) {
                    for (const id of selected) localRoots.add(id);
                }
                filtered();
                fit();
                renderPanel(node);
            }),
            action('Create manual relation', () => editRelation(node)),
        );
        for (const edge of graph.edges.filter((edge) => edge.source === node.id || edge.target === node.id)) {
            const other = nodeById.get(edge.source === node.id ? edge.target : edge.source),
                row = el('div', null, 'scp-x-card');
            row.append(
                action(other?.name || 'Unavailable', () => other && focus(other)),
                el(
                    'small',
                    (edge.label || 'Related to') +
                        ' · ' +
                        edge.origin +
                        ' · ' +
                        Math.round(edge.confidence * 100) +
                        '%',
                ),
                el('small', (edge.reasons || [edge.reason]).filter(Boolean).join(' · ')),
                action('Edit relation', () => editRelation(node, edge)),
                action('Remove relation', () => {
                    preferences.manualEdges = preferences.manualEdges.filter(
                        (e) => graphEdgeId(e.source, e.target) !== edge.id,
                    );
                    preferences.aiEdges = preferences.aiEdges.filter((e) => e.id !== edge.id);
                    preferences.dismissed[edge.id] =
                        edge.signature ||
                        promptHash(
                            [
                                graph.nodes.find((node) => node.id === edge.source)?.fingerprint,
                                graph.nodes.find((node) => node.id === edge.target)?.fingerprint,
                            ]
                                .sort()
                                .join('|'),
                        );
                    graph.edges = graph.edges.filter((e) => e.id !== edge.id);
                    saveSettings({ quiet: true });
                    filtered();
                    renderPanel(node);
                }),
            );
            panel.append(row);
        }
    }
    function editRelation(node, edge) {
        const edit = modal('scp-graph-relation', edge ? 'Edit relation' : 'Create relation', { isCurrent: () => !closed && identity === getChatStorageIdentity() }),
            target = select(
                graph.nodes.filter((n) => n.id !== node.id).map((n) => [n.id, n.name + ' · ' + n.book]),
                edge
                    ? edge.source === node.id
                        ? edge.target
                        : edge.source
                    : graph.nodes.find((n) => n.id !== node.id)?.id,
            ),
            label = input(edge?.label || 'Related to'),
            description = input(edge?.reason || edge?.reasons?.join('; ') || ''),
            direction = select(
                [
                    ['both', 'Undirected'],
                    ['out', 'Selected → target'],
                    ['in', 'Target → selected'],
                ],
                edge?.directed ? (edge.source === node.id ? 'out' : 'in') : 'both',
            );
        edit.body.append(
            field('Target', target),
            field('Relation type / label', label),
            field('Description / evidence', description),
            field('Direction', direction),
            action('Save relation', () => {
                if (!target.value || !label.value.trim())
                    throw new Error('Choose a target and relation label.');
                const relation = {
                    id: graphEdgeId(node.id, target.value),
                    source: direction.value === 'in' ? target.value : node.id,
                    target: direction.value === 'in' ? node.id : target.value,
                    label: label.value.trim(),
                    reason: description.value,
                    reasons: [description.value],
                    directed: direction.value !== 'both',
                    origin: 'manual',
                    confidence: 1,
                    weight: 1,
                };
                preferences.manualEdges = preferences.manualEdges.filter(
                    (e) => graphEdgeId(e.source, e.target) !== relation.id,
                );
                preferences.manualEdges.push(relation);
                delete preferences.dismissed[relation.id];
                graph.edges = graph.edges.filter((e) => e.id !== relation.id);
                graph.edges.push(relation);
                saveSettings({ quiet: true });
                edit.close();
                filtered();
                renderPanel(node);
            }),
        );
    }
    async function refine(ids) {
        if (running) throw new Error('An analysis is already running.');
        if (ids && ids.length === 0) throw new Error('Select one or more nodes first.');
        const mode = ids?.length ? 'selected' : 'all';
        const analysis = { ...resolveGraphAnalysisSettings(mode, getEffectiveSettings(getCurrentSession())), selectedIds: ids || [] };
        const generationKey = Object.fromEntries(['connectionSource', 'connectionProfileId', 'customUrl', 'customModel', 'maxTokens', 'forceStreaming', 'thinkingEffort', 'analysisReasoning'].map(key => [key, analysis.settings[key]]));
        const ctx = SillyTavern.getContext(),
            limit = ctx.chatCompletionSettings?.openai_max_context || ctx.maxContext || 8192;
        let batches = analysis.strategy === 'direct'
            ? graphAnalysisBatches(graph, ids, Math.min(graphAnalysisMaxChars(limit), analysis.inputTokens * 4), analysis.entriesPerBatch)
            : [];
        const validIds = new Set(graph.nodes.map((node) => node.id));
        running = true;
        syncAI();
        aiMenu.details.open = false;
        let processed = 0,
            outcome = 'Completed';
        const processedIds = new Set();
        progressBar.max = Math.max(1, batches.length);
        progressBar.value = 0;
        try {
            if (analysis.strategy === 'two-stage') {
                view.status.textContent = 'Extracting compact facts from source entries…';
                batches = await prepareTwoStageGraph({
                    graph,
                    selectedIds: ids,
                    analysis,
                    cache: preferences.extractionCache,
                    pending: preferences.pending,
                    request: ({ prompt, payload, settings }) => askGraphJSON(
                        prompt,
                        payload,
                        settings,
                        () => running && !closed && identity === getChatStorageIdentity(),
                        controller => (analysisController = controller),
                    ),
                    isCurrent: () => running && !closed && identity === getChatStorageIdentity(),
                    onProgress: ({ index, total, cached }) => {
                        progressBar.max = Math.max(1, total);
                        progressBar.value = index - 1;
                        progressText.textContent = `Extracting source facts · ${index} / ${total}${cached ? ' · cache' : ''}`;
                        view.status.textContent = progressText.textContent;
                    },
                    onCache: saveSettings,
                });
                if (!running || closed || identity !== getChatStorageIdentity()) throw Object.assign(new Error('Graph analysis stopped.'), { name: 'AbortError' });
            }
            progressBar.max = Math.max(1, batches.length);
            progressBar.value = 0;
            for (let index = 0; index < batches.length; index++) {
                if (!running || closed || identity !== getChatStorageIdentity()) break;
                const batch = batches[index],
                    batchPayload = graphAnalysisPayload(batch, graph, preferences.pending, analysis.selectedIds),
                    batchPrompt = batch.analysisPrompt || analysis.prompt,
                    inputEstimate = Math.ceil((batchPrompt.length + JSON.stringify(batchPayload).length) / 4),
                    fingerprint = promptHash(
                        canonical([mode, generationKey, batchPrompt, batchPayload]),
                    ),
                    cached = preferences.analysisCache[fingerprint];
                view.status.textContent =
                    'AI analysis ' +
                    (index + 1) +
                    ' / ' +
                    batches.length +
                    ' · ~' + inputEstimate.toLocaleString() + ' input tokens' +
                    ' · ' +
                    processed +
                    ' records processed · ' +
                    preferences.pending.length +
                    ' proposals';
                progressText.textContent =
                    'Batch ' +
                    (index + 1) +
                    ' / ' +
                    batches.length +
                    ' · ~' + inputEstimate.toLocaleString() + ' input tokens' +
                    ' · ' +
                    processedIds.size +
                    ' entries · ' +
                    preferences.pending.length +
                    ' proposals';
                progressBar.value = index;
                let result = cached;
                if (!result) {
                    result = await askGraphAI(
                        batch,
                        graph,
                        analysis,
                        preferences.pending,
                        () => running && !closed && identity === getChatStorageIdentity(),
                        (controller) => (analysisController = controller),
                    );
                    preferences.analysisCache[fingerprint] = result;
                    while (Object.keys(preferences.analysisCache).length > 128) delete preferences.analysisCache[Object.keys(preferences.analysisCache)[0]];
                }
                for (const edge of result.edges || [])
                    if (
                        validIds.has(edge.source) &&
                        validIds.has(edge.target) &&
                        edge.source !== edge.target &&
                        typeof edge.reason === 'string' &&
                        edge.confidence >= analysis.minimumConfidence
                    ) {
                        const proposal = {
                            ...edge,
                            id: graphEdgeId(edge.source, edge.target),
                            origin: 'ai',
                            weight: Math.max(0, Math.min(1, edge.confidence)),
                            confidence: Math.max(0, Math.min(1, edge.confidence)),
                            batch: fingerprint,
                            sourceFingerprints: Object.fromEntries(batch.filter(node => node.id === edge.source || node.id === edge.target).map(node => [node.id, node.fingerprint])),
                        };
                        proposal.rejectionKey = graphRejectionKey(proposal, batch);
                        if (!preferences.analysisRejected?.[proposal.rejectionKey] && !preferences.pending.some((p) => p.id === proposal.id && p.batch === fingerprint))
                            preferences.pending.push(proposal);
                    }
                for (const item of result.categories || [])
                    if (
                        validIds.has(item.id) &&
                        typeof item.category === 'string' &&
                        !preferences.analysisRejected?.[graphRejectionKey({ nodeId: item.id, category: item.category }, batch)] &&
                        !preferences.pending.some((p) => p.nodeId === item.id && p.batch === fingerprint)
                    )
                        preferences.pending.push({
                            id: 'category:' + item.id,
                            nodeId: item.id,
                            category: item.category,
                            reason: item.reason,
                            batch: fingerprint,
                            sourceFingerprints: { [item.id]: batch.find(node => node.id === item.id)?.fingerprint },
                            rejectionKey: graphRejectionKey({ nodeId: item.id, category: item.category }, batch),
                        });
                for (const node of batch) processedIds.add(node.id);
                processed = processedIds.size;
                progressBar.value = index + 1;
                syncAI();
                saveSettings({ quiet: true });
            }
            if (!running || closed || identity !== getChatStorageIdentity()) outcome = 'Stopped';
        } catch (error) {
            if (error.name === 'AbortError' || !running || closed) outcome = 'Stopped';
            else {
                outcome = 'Failed';
                throw error;
            }
        } finally {
            running = false;
            analysisController = null;
            syncAI();
            view.status.textContent =
                outcome +
                ' · ' +
                processed +
                ' records processed · ' +
                preferences.pending.length +
                ' proposals retained for review.';
            if (
                !closed &&
                identity === getChatStorageIdentity() &&
                preferences.pending.length
            )
                reviewProposals();
        }
    }
    function proposalAction(label, handler) {
        const button = action(label, handler); button._proposalAction = handler; return button;
    }
    function reviewProposals() {
        const review = modal('scp-graph-review', 'Review graph proposals', { isCurrent: () => !closed && identity === getChatStorageIdentity() });
        if (!preferences.pending.length)
            review.body.append(
                el('p', 'No pending graph proposals. Run AI Refine explicitly to create them.'),
            );
        const bulk = el('div', null, 'scp-x-toolbar');
        const acceptAll = action('Accept all', async () => {
            acceptAll.disabled = declineAll.disabled = true;
            review.body.inert = true;
            try {
                for (const accept of [...review.body.querySelectorAll('[data-accept-proposal]')]) {
                    if (closed || identity !== getChatStorageIdentity()) break;
                    await accept._acceptProposal();
                }
            } finally { review.body.inert = false; acceptAll.disabled = declineAll.disabled = false; }
        });
        const declineAll = action('Decline all', () => {
            for (const reject of [...review.body.querySelectorAll('[data-decline-proposal]')]) reject.click();
        });
        bulk.append(acceptAll, declineAll); review.body.append(bulk);
        for (const proposal of [...preferences.pending]) {
            const card = el('article', null, 'scp-x-card');
            card.append(
                el(
                    'strong',
                    proposal.nodeId
                        ? 'Category: ' + proposal.category
                        : (proposal.remove ? 'Remove: ' : 'Relation: ') + (proposal.label || 'Related to'),
                ),
                el('small', proposal.reason || 'No evidence supplied'),
                el(
                    'small',
                    proposal.nodeId
                        ? graph.nodes.find((n) => n.id === proposal.nodeId)?.name
                        : [proposal.source, proposal.target]
                              .map((id) => graph.nodes.find((n) => n.id === id)?.name)
                              .join(' → '),
                ),
                proposalAction('Accept', async () => {
                    if (!preferences.pending.includes(proposal)) return;
                    const affected = proposal.nodeId ? [proposal.nodeId] : [proposal.source, proposal.target];
                    if (!proposal.sourceFingerprints) throw new Error('This older proposal has no source snapshot. Run analysis again before accepting it.');
                    for (const id of affected) {
                        const node = graph.nodes.find(node => node.id === id);
                        if (!node) throw new Error('A source entry was removed. Run analysis again.');
                        const book = await fetchWorldInfoBook(node.book, { fresh: true });
                        const entry = wiEntriesToArray(book).find(entry => String(entry.uid) === String(node.uid));
                        if (!entry || nodeFingerprint(entry) !== proposal.sourceFingerprints[id]) throw new Error('An entry changed after analysis. Run analysis again before accepting this proposal.');
                    }
                    if (closed || identity !== getChatStorageIdentity()) throw new Error('The active context changed. Reopen graph proposals.');
                    if (proposal.nodeId) {
                        preferences.categories[proposal.nodeId] = proposal.category;
                        const node = graph.nodes.find((n) => n.id === proposal.nodeId);
                        if (node) node.category = proposal.category;
                    } else if (
                        preferences.manualEdges.some(
                            (edge) => graphEdgeId(edge.source, edge.target) === proposal.id,
                        )
                    )
                        throw new Error('A manual relation has priority. Edit it manually to change it.');
                    else if (proposal.remove) {
                        const existing = graph.edges.find((edge) => edge.id === proposal.id);
                        preferences.dismissed[proposal.id] =
                            existing?.signature ||
                            promptHash(
                                [
                                    graph.nodes.find((node) => node.id === proposal.source)?.fingerprint,
                                    graph.nodes.find((node) => node.id === proposal.target)?.fingerprint,
                                ]
                                    .sort()
                                    .join('|'),
                            );
                        preferences.aiEdges = preferences.aiEdges.filter((edge) => edge.id !== proposal.id);
                        graph.edges = graph.edges.filter((edge) => edge.id !== proposal.id);
                    } else {
                        preferences.aiEdges = preferences.aiEdges.filter((edge) => edge.id !== proposal.id);
                        preferences.aiEdges.push(proposal);
                        graph.edges = graph.edges.filter((edge) => edge.id !== proposal.id);
                        graph.edges.push(proposal);
                    }
                    preferences.pending = preferences.pending.filter((p) => p !== proposal);
                    saveSettings({ quiet: true });
                    filtered();
                    renderPanel(graph.nodes.find(node => selected.has(node.id)));
                    card.remove();
                    syncAI();
                }),
                action('Reject', () => {
                    (preferences.analysisRejected ||= {})[proposal.rejectionKey || proposal.batch + '|' + proposal.id] = Date.now();
                    while (Object.keys(preferences.analysisRejected).length > 2048) delete preferences.analysisRejected[Object.keys(preferences.analysisRejected)[0]];
                    preferences.pending = preferences.pending.filter((p) => p !== proposal);
                    saveSettings({ quiet: true });
                    card.remove();
                    syncAI();
                }),
            );
            const buttons = card.querySelectorAll('button');
            const accept = buttons[0], reject = buttons[1];
            accept.dataset.acceptProposal = ''; reject.dataset.declineProposal = '';
            accept._acceptProposal = accept._proposalAction;
            review.body.append(card);
        }
    }
    view.body.inert = false;
    filtered({ relayoutAll: true });
    physicsActive = true;
    simAlpha = 0.55;
    renderPanel();
    if (!focusId) requestAnimationFrame(() => fit());
    if (focusId) {
        const node = nodeById.get(focusId);
        if (node) focus(node);
    }
    view.status.textContent =
        graph.nodes.length +
        ' entries · ' +
        graph.edges.length +
        ' inferred/manual relations · local analysis; no AI request made.';
    observer = new ResizeObserver(() => {
        stageSizeDirty = true;
        minimapDirty = true;
        wake();
    });
    observer.observe(stage);
    const ctx = SillyTavern.getContext(),
        event = ctx.event_types?.WORLDINFO_UPDATED || ctx.eventTypes?.WORLDINFO_UPDATED;
    let refreshVersion = 0;
    if (event && ctx.eventSource) {
        const refresh = async () => {
            if (closed) return;
            const version = ++refreshVersion;
            try {
                const updated = {};
                for (const name of getActiveLorebookNames()) {
                    const data = await fetchWorldInfoBook(name, { fresh: true });
                    if (data) updated[name] = data;
                }
                const next = await buildLocalGraph(updated, preferences);
                if (closed || identity !== getChatStorageIdentity() || version !== refreshVersion) return;
                graph = next;
                indexGraph();
                filtered();
                renderPanel(graph.nodes.find((node) => selected.has(node.id)));
                view.status.textContent =
                    graph.nodes.length + ' entries · ' + graph.edges.length + ' relations · updated locally';
            } catch (error) {
                if (!closed) view.status.textContent = 'Could not refresh graph: ' + error.message;
            }
        };
        ctx.eventSource.on(event, refresh);
        unsubscribe = () => ctx.eventSource.removeListener?.(event, refresh);
    }
    return view;
}
