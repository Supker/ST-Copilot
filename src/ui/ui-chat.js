import { journalSettings } from './ui-journal-settings.js';
import { icon } from './ui-icons.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { branchFromMessage } from '../features/feature-session-organizer.js';
import { copilotContextPin, pinCopilotMessage, toggleRoleplayPin, roleplayContextPin, syncPinButton, removeCopilotMessagePin } from '../features/feature-context-pins.js';
import { journalText, journalObjectId } from '../features/feature-local-journal.js';
import { recordChangeProposalEvent, persistLocalJournalNow, genId } from '../session.js';
import { readNativePromptProfile } from '../features/feature-native-prompts.js';
import { captureNativePromptRequest, bindNativePromptReply, stripNativePromptBlocks, renderNativePromptCards, undoNativePrompt } from '../features/feature-prompt-cards.js';
import { I, EXT_DISPLAY, THEME_PRESETS, WIN_ID, DEFAULT_SYSTEM_PROMPT } from '../constants.js';
import { state } from '../state.js';
import { getSettings, saveSettings, getCurrentSession, saveSessionsToMetadata, addMessage, deleteMsg, truncateAfter, truncateFrom, expandMacros, getEffectiveSettings, getBindingKey, initChatBucket, isMessageStarred, toggleStarMessage, isBucketForCurrentChat, getSessionActivationToken, getChangeJournal, prepareChangeProposalEvent, transitionChangeProposalEvent, rejectPromptProposalFromJournal, isPromptProposalWriteInProgress, releaseChangeProposalOperation, beginChangeProposalUndo, finishChangeProposalUndo, isChangeProposalOperationLive, isChangeProposalOperationClaimed, captureChangeTargetGuard, getAcknowledgedChangeJournal, getAcknowledgedPromptProposalEvents, isValidCharacterUndoData, isValidNativePromptUndoData, isValidPromptUndoEvent } from '../session.js';
import { _dbgAdd, dbgDownload } from '../utils/util-debug.js';
import { escHtml, autoResize, showCustomDialog, copyText } from '../utils/util-dom.js';
import { getCharInfo } from '../utils/util-st.js';
import { applyRegexIfEnabled } from '../integrations/integ-regex.js';

import { parseLBChangesFromText, stripLBChangesBlock } from '../features/feature-lorebook-engine.js';
import { reconstructLBChangesBlock, renderProposalCard, appendLBHistoryEl, undoLorebookProposal, inspectLorebookProposal, readLorebookJournalValue } from '../features/feature-lorebook-ui.js';
import { parseCharChangesFromText, stripCharChangesBlock, parseCharCreationFromText, stripCharCreationBlock } from '../features/feature-character-engine.js';
import { reconstructCharChangesBlock, renderCharProposalCard, renderCharCreationCard, undoCharacterProposal, inspectCharacterProposal, readCharacterJournalValue } from '../features/feature-character-ui.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import { reconstructChatChangesBlock, parseChatChangesFromText, stripChatChangesBlock, readChatJournalValue, previewChatUndo, inspectChatProposal, undoChatProposal } from '../features/feature-chatedit-engine.js';
import { renderChatProposalCard } from '../features/feature-chatedit-ui.js';
import { processMemoryUpdates, stripMemoryBlock, renderProposedMemoryChanges, parseMemoryBlockFromText } from '../features/feature-memory.js';
import { parseToolCallsFromText, parseDSMLToolCalls, DSML_BLOCK_RE, getEnabledTools, isReadmeDerived } from '../features/feature-tools-engine.js';
import { postProcessToolCalls } from '../features/feature-tools-ui.js';
import { recordStat, SM } from '../features/feature-stats.js';
import { _processAttachmentsBeforeSend, _mergeContent, _renderAttachmentPreviews, _openImageLightbox, _openTextLightbox } from '../features/feature-attachments.js';

let apiMod = null;
import('../api.js').then(m => apiMod = m);
let uiWinMod = null;
import('./ui-window.js').then(m => uiWinMod = m);
let uiWdgMod = null;
import('./ui-widgets.js').then(m => uiWdgMod = m);
let uiSetMod = null;
import('./ui-settings.js').then(m => uiSetMod = m);
let featCharUiMod = null;
import('../features/feature-character-ui.js').then(m => featCharUiMod = m);

// ─── Text Render and Markdown ────────────────────────────────────────────────

// Safety net: entries are normally deleted when postProcessHTMLBlocks consumes them.
const HTML_BLOCK_REGISTRY_CAP = 200;
function _pruneHtmlBlockRegistry() {
    const reg = state.htmlBlockRegistry;
    if (reg.size <= HTML_BLOCK_REGISTRY_CAP) return;
    for (const key of reg.keys()) {          // Map keeps insertion order: oldest first
        reg.delete(key);
        if (reg.size <= HTML_BLOCK_REGISTRY_CAP) break;
    }
}

export function renderMarkdown(text) {
    const codeBlocks = [];
    let out = text.replace(/```([\w+#.-]*)[\t ]*\r?\n([\s\S]*?)```|```([\s\S]*?)```/g, (_, lang = '', fencedCode, compactCode) => {
        const code = fencedCode ?? compactCode;
        if (lang && lang.toLowerCase() === 'html') {
            const id = `scp-hb-${state.htmlBlockCounter++}`;
            state.htmlBlockRegistry.set(id, code.trim());
            _pruneHtmlBlockRegistry();
            return `\x00H${id}\x00`;
        }
        const i = codeBlocks.length;
        const escaped = code.replace(/\r?\n$/, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        codeBlocks.push(`<div class="scp-code-snippet"><div class="scp-code-toolbar"><span>${lang || 'text'}</span><button type="button" class="scp-code-copy" aria-label="Copy code" title="Copy code"><i class="fa-regular fa-copy" aria-hidden="true"></i><span>Copy</span></button></div><pre class="scp-code-block${lang ? ` lang-${lang}` : ''}"><code>${escaped}</code></pre></div>`);
        return `\x00B${i}\x00`;
    });

    out = out.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    out = out.replace(/`([^`\n]+)`/g, '<code class="scp-inline-code">$1</code>');

    const applyInline = (s) => {
        let res = s;
        res = res.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
        res = res.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
        res = res.replace(/~~(.+?)~~/g, '<del>$1</del>');
        res = res.replace(/\*([^<>\*\n]+)\*/g, '<em>$1</em>');
        return res;
    };

    const lines = out.split('\n');

    const getULIndent = (l) => { const m = l.match(/^(\s*)[*\-+]\s+\S/); return m ? m[1].length : -1; };
    const getOLIndent = (l) => { const m = l.match(/^(\s*)\d+\.\s+\S/); return m ? m[1].length : -1; };
    const isListLine = (l) => getULIndent(l) >= 0 || getOLIndent(l) >= 0;

    const buildNestedList = (listLines) => {
        const stack = [];
        let r = '';
        const closeUntil = (targetIndent, targetType) => {
            while (stack.length) {
                const top = stack[stack.length - 1];
                if (top.indent > targetIndent || (top.indent === targetIndent && top.type !== targetType)) {
                    r += `</li></${top.type}>`;
                    stack.pop();
                } else {
                    break;
                }
            }
        };
        for (let line of listLines) {
            if (!line.trim()) continue;
            if (!isListLine(line)) {
                r += `<br>${applyInline(line.trim())}`;
                continue;
            }
            const ulI = getULIndent(line);
            const olI = getOLIndent(line);
            const indent = ulI >= 0 ? ulI : olI;
            const type = ulI >= 0 ? 'ul' : 'ol';
            const cls = `scp-list${type === 'ol' ? ' scp-list-ol' : ''}`;

            let content = type === 'ul'
                ? line.replace(/^\s*[*\-+]\s+/, '')
                : line.replace(/^\s*\d+\.\s+/, '');

            content = applyInline(content);
            closeUntil(indent, type);

            if (stack.length && stack[stack.length - 1].indent === indent && stack[stack.length - 1].type === type) {
                r += `</li><li>${content}`;
            } else {
                r += `<${type} class="${cls}"><li>${content}`;
                stack.push({ indent, type });
            }
        }
        while (stack.length) r += `</li></${stack.pop().type}>`;
        return r;
    };

    const segs = [];
    const pushBlock = (h) => segs.push({ t: 'block', h });
    const pushInline = (h) => segs.push({ t: 'inline', h });

    let listBuf = [];
    let tableRows = [];
    let bqLines = [];

    const flushList = () => {
        if (!listBuf.length) return;
        pushBlock(buildNestedList(listBuf));
        listBuf = [];
    };
    const flushTable = () => {
        if (!tableRows.length) return;
        pushBlock(`<div class="scp-table-wrap"><table class="scp-table"><tbody>${tableRows.join('')}</tbody></table></div>`);
        tableRows = [];
    };
    const flushBq = () => {
        if (!bqLines.length) return;
        pushBlock(`<blockquote class="scp-blockquote">${bqLines.join('<br>')}</blockquote>`);
        bqLines = [];
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimLine = line.trim();

        if (/^(---+|\*\*\*+|___+)$/.test(trimLine)) {
            flushList(); flushTable(); flushBq();
            pushBlock('<hr class="scp-hr">');
            continue;
        }

        const hm = line.match(/^(#{1,6})\s+(.+)/);
        if (hm) {
            flushList(); flushTable(); flushBq();
            pushBlock(`<span class="scp-h${hm[1].length}">${applyInline(hm[2])}</span>`);
            continue;
        }

        const bq = line.match(/^&gt;\s*(.*)/);
        if (bq) { flushList(); flushTable(); bqLines.push(applyInline(bq[1])); continue; }

        const tm = trimLine.match(/^\|(.*)\|$/);
        if (tm) {
            flushList(); flushBq();
            if (/^[|\s\-:]+$/.test(trimLine)) continue;
            const cells = tm[1].split('|').map(c => applyInline(c.trim()));
            const tag = tableRows.length === 0 ? 'th' : 'td';
            tableRows.push(`<tr>${cells.map(c => `<${tag}>${c}</${tag}>`).join('')}</tr>`);
            continue;
        }

        if (isListLine(line)) {
            flushTable(); flushBq();
            listBuf.push(line);
            continue;
        }

        if (listBuf.length > 0 && trimLine && /^\s+/.test(line)) {
            listBuf.push(line);
            continue;
        }

        if (!trimLine) {
            let nextNonEmpty = '';
            for (let j = i + 1; j < lines.length; j++) {
                if (lines[j].trim()) { nextNonEmpty = lines[j]; break; }
            }
            if (nextNonEmpty && isListLine(nextNonEmpty)) {
                listBuf.push('');
            } else {
                flushList(); flushTable(); flushBq();
                pushInline('');
            }
            continue;
        }

        flushList(); flushTable(); flushBq();
        pushInline(applyInline(line));
    }
    flushList(); flushTable(); flushBq();

    let result = '';
    for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        if (seg.t === 'inline' && i > 0 && segs[i - 1].t === 'inline') result += '<br>';
        result += seg.h;
    }
    out = result;

    out = out.replace(/\x00H(scp-hb-\d+)\x00/g, (_, id) => `<div class="scp-html-block-ph" data-hbid="${id}"></div>`);
    out = out.replace(/\x00B(\d+)\x00/g, (_, i) => codeBlocks[+i]);
    out = out.replace(/\x00TC_(\d+)\x00/g, (_, i) => `<div class="scp-tool-call-ph" data-tcid="${i}"></div>`);
    out = out.replace(/(<div class="scp-tool-call-ph"[^>]*><\/div>)(?:<br>|\s)*/g, '$1');

    return out;
}

export function prepareHtmlForIframe(code) {
    const cs = `<script>(function(){
function isTransparent(c){return !c||c==='transparent'||c==='rgba(0, 0, 0, 0)'||c==='rgba(0,0,0,0)';}
function hasVisualBg(el){
if(!el) return false;
var cs=window.getComputedStyle(el);
if(!isTransparent(cs.backgroundColor)) return true;
if(cs.backgroundImage&&cs.backgroundImage!=='none') return true;
return false;
}
function applyFallbackTheme(){
var b=document.body,d=document.documentElement;
var hasBg=false;
if(hasVisualBg(d)||hasVisualBg(b)) hasBg=true;
if(!hasBg){
    var styled=document.querySelectorAll('[style]');
    for(var i=0;i<styled.length;i++){if(hasVisualBg(styled[i])){hasBg=true;break;}}
}
if(!hasBg){
    var styleText='';
    var styleEls=document.querySelectorAll('style');
    for(var j=0;j<styleEls.length;j++) styleText+=styleEls[j].textContent;
    if(/(?:body|html|:root)\s*\{[^}]*background/i.test(styleText)) hasBg=true;
}
if(!hasBg){
    b.style.backgroundColor='#ffffff';
    b.style.color='#1a1a1a';
    window.parent.postMessage({type:'scp-iframe-bg',hasBg:false},'*');
} else {
    window.parent.postMessage({type:'scp-iframe-bg',hasBg:true},'*');
}
}
function sh(){var b=document.body,d=document.documentElement;var h=Math.max(b?b.scrollHeight:0,b?b.offsetHeight:0,d.scrollHeight,d.offsetHeight);window.parent.postMessage({type:'scp-iframe-h',h:h},'*');}
window.addEventListener('load',function(){
applyFallbackTheme();
sh();setTimeout(sh,150);setTimeout(sh,500);
if(window.ResizeObserver&&document.body){new ResizeObserver(sh).observe(document.body);}
else{var t;try{new MutationObserver(function(){clearTimeout(t);t=setTimeout(sh,80);}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});}catch(e){}}
});
window.onerror=function(m){window.parent.postMessage({type:'scp-iframe-err',msg:String(m)},'*');return true;};
})();<\/script>`;
    const hasHtml = /<html[\s>]/i.test(code);
    if (hasHtml) {
        return /<\/body>/i.test(code) ? code.replace(/<\/body>/i, cs + '</body>') : code + cs;
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;padding:8px;font-family:system-ui,sans-serif;background:transparent}</style></head><body>${code}${cs}</body></html>`;
}

export function createHTMLBlockEl(code) {
    const wrap = document.createElement('div');
    wrap.className = 'scp-html-block';

    const toolbar = document.createElement('div');
    toolbar.className = 'scp-html-block-toolbar';
    const label = document.createElement('span');
    label.className = 'scp-html-block-label';
    label.textContent = 'HTML';
    const previewBtn = document.createElement('button');
    previewBtn.className = 'scp-html-block-btn active';
    previewBtn.textContent = 'Preview';
    const codeBtn = document.createElement('button');
    codeBtn.className = 'scp-html-block-btn';
    codeBtn.textContent = 'Code';
    const copyBtn = document.createElement('button');
    copyBtn.className = 'scp-html-block-btn';
    copyBtn.innerHTML = '<i class="fa-regular fa-copy" aria-hidden="true"></i><span>Copy</span>';
    copyBtn.addEventListener('click', e => { e.stopPropagation(); copyText(code); });
    toolbar.append(label, previewBtn, codeBtn, copyBtn);

    const errorEl = document.createElement('div');
    errorEl.className = 'scp-html-block-error';
    errorEl.style.display = 'none';

    const iframe = document.createElement('iframe');
    iframe.className = 'scp-html-block-iframe';
    iframe.setAttribute('sandbox', 'allow-scripts allow-modals allow-forms allow-popups allow-pointer-lock allow-downloads');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.srcdoc = prepareHtmlForIframe(code);

    const codePre = document.createElement('pre');
    codePre.className = 'scp-code-block scp-html-block-code';
    codePre.style.display = 'none';
    codePre.textContent = code;

    previewBtn.addEventListener('click', () => {
        iframe.style.display = '';
        codePre.style.display = 'none';
        previewBtn.classList.add('active');
        codeBtn.classList.remove('active');
    });
    codeBtn.addEventListener('click', () => {
        iframe.style.display = 'none';
        codePre.style.display = '';
        codeBtn.classList.add('active');
        previewBtn.classList.remove('active');
    });

    wrap.append(toolbar, errorEl, iframe, codePre);
    return wrap;
}

/** Code-only HTML block for streaming and README-derived text. */
function createInertHTMLBlockEl(code) {
    const wrap = document.createElement('div');
    wrap.className = 'scp-html-block';
    const toolbar = document.createElement('div');
    toolbar.className = 'scp-html-block-toolbar';
    const label = document.createElement('span');
    label.className = 'scp-html-block-label';
    label.textContent = 'HTML';
    toolbar.appendChild(label);
    const pre = document.createElement('pre');
    pre.className = 'scp-code-block scp-html-block-code';
    pre.textContent = code;
    wrap.append(toolbar, pre);
    return wrap;
}

export function postProcessHTMLBlocks(el, inertHTML = false) {
    for (const button of el.querySelectorAll('.scp-code-copy')) {
        if (button.dataset.bound) continue;
        button.dataset.bound = '1';
        button.addEventListener('click', async event => {
            event.stopPropagation();
            const code = button.closest('.scp-code-snippet')?.querySelector('pre code');
            if (!code) return;
            try {
                if (!await copyText(code.textContent)) return;
                button.querySelector('span').textContent = 'Copied';
                button.querySelector('i').className = 'fa-solid fa-check';
                setTimeout(() => {
                    button.querySelector('span').textContent = 'Copy';
                    button.querySelector('i').className = 'fa-regular fa-copy';
                }, 1600);
            } catch (_) { globalThis.toastr?.error('Could not copy code.'); }
        });
    }
    el.querySelectorAll('.scp-html-block-ph').forEach(ph => {
        const id = ph.dataset.hbid;
        const code = state.htmlBlockRegistry.get(id);
        if (code !== undefined) {
            ph.replaceWith(inertHTML ? createInertHTMLBlockEl(code) : createHTMLBlockEl(code));
            state.htmlBlockRegistry.delete(id);
        }
    });
}

// ─── Stream render scheduler ─────────────────────────────────────────────────
// Streaming callbacks fire per chunk; rendering the whole message that often freezes the page.
// Only the newest job survives and it runs at most once per animation frame.

let _streamJob = null;
let _streamRafId = null;
let _streamTimerId = null;
let _streamOwner = null;
const _raf = fn => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));
const _caf = id => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));

function _runStreamJob() {
    const job = _streamJob;
    _streamJob = null;
    _streamOwner = null;
    if (!job) return;
    try { job(); }
    catch (e) {
        console.error(`[${EXT_DISPLAY}] stream render failed:`, e);
        _dbgAdd('STREAM_RENDER_ERROR', { error: e?.message || String(e), stack: String(e?.stack || '').slice(0, 600) });
    }
}

export function scheduleStreamRender(job, owner = null) {
    if (owner && state.generationOwner && state.generationOwner !== owner) return;
    _streamJob = job;
    _streamOwner = owner;
    if (_streamRafId !== null || _streamTimerId !== null) return;
    if (getSettings()?.performanceMode) {
        _streamTimerId = setTimeout(() => { _streamTimerId = null; _runStreamJob(); }, 120);
        return;
    }
    _streamRafId = _raf(() => { _streamRafId = null; _runStreamJob(); });
}

/** Runs the queued job right now (if any). */
export function flushStreamRender() {
    if (_streamRafId !== null) { _caf(_streamRafId); _streamRafId = null; }
    if (_streamTimerId !== null) { clearTimeout(_streamTimerId); _streamTimerId = null; }
    _runStreamJob();
}

/** Drops the queued job so a late frame cannot overwrite a final render. */
export function cancelStreamRender(owner = null) {
    if (owner && _streamOwner !== owner) return;
    _streamJob = null;
    _streamOwner = null;
    if (_streamRafId !== null) { _caf(_streamRafId); _streamRafId = null; }
    if (_streamTimerId !== null) { clearTimeout(_streamTimerId); _streamTimerId = null; }
}

// ─── Live reasoning block ────────────────────────────────────────────────────

export function reasoningSummaryText(ms, done) {
    const secs = (typeof ms === 'number' && isFinite(ms)) ? (ms / 1000).toFixed(1) : null;
    if (done) return secs ? `Thought for ${secs}s` : 'Reasoning';
    return secs ? `Thinking for ${secs}s…` : 'Thinking…';
}

export function renderStreamingReasoning(msgEl, reasoningText, ms, done, readmeContext = false) {
    const body = msgEl?.querySelector?.('.scp-msg-body');
    if (!body) return null;
    let block = body.querySelector('details.scp-reasoning-block');
    if (!reasoningText && !block) return null;
    if (!block) {
        block = document.createElement('details');
        block.className = 'scp-reasoning-block';
        block.innerHTML = `<summary class="scp-reasoning-summary"></summary><div class="scp-reasoning-content"></div>`;
        const contentEl = body.querySelector('.scp-msg-content');
        if (contentEl) body.insertBefore(block, contentEl);
        else body.insertBefore(block, body.firstChild);
    }
    block.style.display = '';
    const summary = block.querySelector('.scp-reasoning-summary');
    if (summary) summary.textContent = reasoningSummaryText(ms, done);
    if (reasoningText && (block._renderedText !== reasoningText || block._readmeContext !== readmeContext)) {
        const content = block.querySelector('.scp-reasoning-content');
        if (content) {
            content.innerHTML = renderMarkdown(reasoningText);
            postProcessHTMLBlocks(content, !done || readmeContext);
        }
        block._renderedText = reasoningText;
        block._readmeContext = readmeContext;
    }
    return block;
}

export function getDisplayContent(rawText, settings) {
    let text = rawText;
    const trimLines = (settings.reasoningTrimStrings || '').split('\n').map(s => s.trim()).filter(Boolean);
    for (const ts of trimLines) text = text.split(ts).join('');

    const pats = [/<think>([\s\S]*?)<\/think>/i, /<thinking>([\s\S]*?)<\/thinking>/i];
    let reasoning = null;
    for (const p of pats) {
        const m = text.match(p);
        if (m) { reasoning = m[1].trim() || null; text = text.replace(m[0], '').trim(); break; }
    }
    return { reasoning, content: text };
}

function _hasSubstantiveReplacement(result, settings) {
    if (result?.interrupted && (result.text?.trim() || result.reasoning?.trim())) return true;
    if(settings.requireMemoryApproval&&parseMemoryBlockFromText(result?.text||'')?.length)return true;
    let visible = stripMemoryBlock(result?.text || '');
    const lb = parseLBChangesFromText(visible), char = parseCharChangesFromText(visible);
    const creation = parseCharCreationFromText(visible), chat = parseChatChangesFromText(visible);
    if (lb?.length) visible = stripLBChangesBlock(visible);
    if (char?.length) visible = stripCharChangesBlock(visible);
    if (creation) visible = stripCharCreationBlock(visible);
    if (chat?.length) visible = stripChatChangesBlock(visible);
    visible = extractToolCallPlaceholders(visible).text.replace(/\x00TC_\d+\x00/g, '');
    return !!(lb?.length || char?.length || creation || chat?.length || getDisplayContent(visible, settings).content.trim());
}

export function extractToolCallPlaceholders(text, startIndex = 0) {
    let tcIndex = startIndex;
    let result = text;

    result = result.replace(/```tool_call\n?([\s\S]*?)```/gi, (match, inner) => {
        const blockTcs = parseToolCallsFromText(`\`\`\`tool_call\n${inner}\n\`\`\``);
        let phs = '';
        const count = Math.max(1, blockTcs.length);
        for (let i = 0; i < count; i++) {
            phs += `\x00TC_${tcIndex++}\x00`;
        }
        return phs;
    });

    result = result.replace(/```tool_call\n?([\s\S]*)$/gi, (match, inner) => {
        const blockTcs = parseToolCallsFromText(`\`\`\`tool_call\n${inner}\n\`\`\``);
        let phs = '';
        const count = Math.max(1, blockTcs.length);
        for (let i = 0; i < count; i++) {
            phs += `\x00TC_${tcIndex++}\x00`;
        }
        return phs;
    });

    result = result.replace(new RegExp(DSML_BLOCK_RE.source, 'gi'), (match) => {
        const blockTcs = parseDSMLToolCalls(match);
        if (!blockTcs.length) return match;
        let phs = '';
        for (let i = 0; i < blockTcs.length; i++) phs += `\x00TC_${tcIndex++}\x00`;
        return phs;
    });

    return { text: result, nextIndex: tcIndex };
}

// ─── Rendering messages ──────────────────────────────────────────────────────

export function _renderMsgBodyContent(msgEl, msg) {
    const settings = getSettings();
    const inertHTML = isReadmeDerived(msg);
    msgEl.querySelectorAll('.scp-tool-call-item').forEach(c => c.remove());

    // Parse exactly the same source as the cards, before trimming, memory
    // filtering or placeholder extraction can change Markdown fence boundaries.
    const showCards = msg.role === 'assistant' && !inertHTML && !msg._branchHistorical;
    let displayText = stripMemoryBlock(showCards ? stripNativePromptBlocks(msg.content) : msg.content);
    let reasoning = msg.reasoning !== undefined ? (msg.reasoning || null) : null;

    let tcIndex = 0;
    if (reasoning) {
        const resR = extractToolCallPlaceholders(reasoning, tcIndex);
        reasoning = resR.text;
        tcIndex = resR.nextIndex;
    }

    const resC = extractToolCallPlaceholders(displayText, tcIndex);
    displayText = resC.text;
    tcIndex = resC.nextIndex;

    if (msg.reasoning === undefined || msg.reasoning === null) {
        const d = getDisplayContent(displayText, settings);
        reasoning = d.reasoning;
        displayText = d.content;
        if (msg.reasoning === undefined) msg.reasoning = reasoning;
    }

    const body = msgEl.querySelector('.scp-msg-body');
    if (!body) return;

    msgEl.querySelectorAll('.scp-lb-proposal-card').forEach(c => c.remove());
    msgEl.querySelectorAll('.scp-char-proposal-card').forEach(c => c.remove());
    msgEl.querySelectorAll('.scp-char-creation-card').forEach(c => c.remove());
    msgEl.querySelectorAll('.scp-chat-proposal-card').forEach(c => c.remove());
    msgEl.querySelectorAll('.scp-msg-hist-wrap').forEach(c => c.remove());

    let rBlock = msgEl.querySelector('.scp-reasoning-block');
    if (reasoning) {
        if (!rBlock) {
            rBlock = document.createElement('details');
            rBlock.className = 'scp-reasoning-block';
            rBlock.innerHTML = `<summary class="scp-reasoning-summary">Reasoning</summary><div class="scp-reasoning-content"></div>`;
            body.insertBefore(rBlock, body.firstChild);
        }
        rBlock.style.display = '';
        const rSummary = rBlock.querySelector('.scp-reasoning-summary');
        if (rSummary) rSummary.textContent = reasoningSummaryText(msg.reasoningMs, true);
        rBlock.querySelector('.scp-reasoning-content').innerHTML = renderMarkdown(reasoning);
        postProcessHTMLBlocks(rBlock.querySelector('.scp-reasoning-content'), inertHTML);
        rBlock._renderedText = reasoning;
        rBlock._readmeContext = inertHTML;
    } else if (rBlock) {
        rBlock.remove();
    }

    const contentEl = msgEl.querySelector('.scp-msg-content');

    msgEl.querySelectorAll('.scp-msg-attachments').forEach(c => c.remove());
    if (msg.attachments && msg.attachments.length > 0) {
        const attWrap = document.createElement('div');
        attWrap.className = 'scp-msg-attachments';
        msg.attachments.forEach(att => {
            const badge = document.createElement('div');
            badge.className = 'scp-msg-att-badge';
            if (att.isImage) {
                badge.innerHTML = `<img src="${escHtml(att.dataUrl || '')}"> <span>${escHtml(att.name)}</span>`;
                badge.onclick = () => _openImageLightbox(att);
            } else {
                badge.innerHTML = `<i class="fa-solid fa-file"></i> <span>${escHtml(att.name)}</span>`;
                badge.onclick = () => _openTextLightbox(att);
            }
            // Remove the attachment from this message (it is re-sent with every later request otherwise).
            const rm = document.createElement('button');
            rm.className = 'scp-msg-att-remove';
            rm.type = 'button';
            rm.title = 'Remove attachment';
            rm.textContent = '✕';
            rm.addEventListener('click', e => {
                e.stopPropagation();
                if (state.generating) return;
                const sess = getCurrentSession();
                if (!sess) return;
                const target = sess.messages.find(m => m.id === msg.id) || msg;
                target.attachments = (target.attachments || []).filter(a => a !== att && !(a.id && a.id === att.id));
                if (target !== msg) msg.attachments = target.attachments;
                saveSessionsToMetadata();
                _renderMsgBodyContent(msgEl, target);
                updateMsgCount(sess);
            });
            badge.appendChild(rm);
            attWrap.appendChild(badge);
        });
        body.insertBefore(attWrap, body.firstChild);
    }

    if (contentEl) {
        const isAssistantReply = msg.role === 'assistant';
        // Cards bind their source version to the active swipe. Legacy assistant
        // messages may not have swipe metadata until the swipe bar is refreshed,
        // so create the equivalent baseline before any card captures it.
        if (isAssistantReply && (!Array.isArray(msg.swipes) || !msg.swipes.length)) {
            const hasProposal = parseLBChangesFromText(msg.content)?.length
                || parseCharChangesFromText(msg.content)?.length
                || parseCharCreationFromText(msg.content)
                || parseChatChangesFromText(msg.content)?.length;
            if (hasProposal) { msg.swipes = [{ content: msg.content, reasoning: msg.reasoning || null }]; msg.swipeIndex = 0; }
        }
        const lbChanges = isAssistantReply ? parseLBChangesFromText(msg.content) : null;
        const charChanges = isAssistantReply ? parseCharChangesFromText(msg.content) : null;
        const charCreation = isAssistantReply ? parseCharCreationFromText(msg.content) : null;
        const chatChanges = isAssistantReply ? parseChatChangesFromText(msg.content) : null;
        const needsStrip = lbChanges?.length || charChanges?.length || charCreation || chatChanges?.length;

        if (needsStrip) {
            let stripped = displayText;
            if (lbChanges?.length) stripped = stripLBChangesBlock(stripped);
            if (charChanges?.length) stripped = stripCharChangesBlock(stripped);
            if (charCreation) stripped = stripCharCreationBlock(stripped);
            if (chatChanges?.length) stripped = stripChatChangesBlock(stripped);

            contentEl.innerHTML = renderMarkdown(getDisplayContent(stripped, settings).content);
            postProcessHTMLBlocks(contentEl, inertHTML);

            if (!msg._branchHistorical) {
                if (lbChanges?.length) renderProposalCard(lbChanges, msgEl);
                if (charChanges?.length) renderCharProposalCard(charChanges, msgEl);
                if (charCreation) renderCharCreationCard(charCreation, msgEl);
                if (chatChanges?.length) renderChatProposalCard(chatChanges, msgEl);
            } else contentEl.appendChild(Object.assign(document.createElement('small'), { textContent: 'Historical proposal copied from the source conversation. World changes are not replayed.', className: 'scp-x-muted' }));
            // Rendering can add stable proposal IDs to the source. Rebase these
            // synchronous render-time normalizations before the detached node is
            // appended, while sibling callbacks still require their own block
            // to match exactly.
            msgEl.querySelectorAll?.(`[data-for="${msg.id}"]`).forEach(card => card._acceptOwnRenderedSourceVersion?.());
        } else {
            contentEl.innerHTML = renderMarkdown(getDisplayContent(displayText, settings).content);
            postProcessHTMLBlocks(contentEl, inertHTML);
        }
    }

    if (!msg._branchHistorical && msg.role === 'assistant') renderNativePromptCards(msg, msgEl);
    const currentSwipe = msg.swipes?.[msg.swipeIndex || 0];
    if(!msg._branchHistorical&&msg.role==='assistant')renderProposedMemoryChanges(msgEl.querySelector('.scp-msg-body')||msgEl,msg.id);
    if (currentSwipe?.historyLines?.length) {
        const hw = document.createElement('div');
        hw.className = 'scp-msg-hist-wrap';

        const cEl = document.createElement('div');
        cEl.className = 'scp-msg-content scp-lb-history-content';
        cEl.style.cssText = 'margin-top:10px; padding:8px 12px; background:var(--scp-accent-bg); border:1px solid var(--scp-accent-dim); border-radius:6px;';

        import('../features/feature-lorebook-ui.js').then(m => m.renderLBHistoryContent({ appliedLines: currentSwipe.historyLines }, cEl));

        hw.appendChild(cEl);

        const swipeBar = body.querySelector('.scp-swipe-bar');
        if (swipeBar) body.insertBefore(hw, swipeBar);
        else body.appendChild(hw);
    }

    _updateMsgTokenCount(msgEl, msg.content, true);

    let liveTCs = msg.toolCalls || [];
    if (!liveTCs.length && tcIndex > 0) {
        liveTCs = parseToolCallsFromText((msg.reasoning || '') + '\n' + msg.content).map((tc, i) => ({
            id: `past_${i}`, name: tc.name, input: tc.input, status: 'done', result: 'Result hidden/expired'
        }));
    }
    if (liveTCs.length) {
        postProcessToolCalls(msgEl, liveTCs);
    }
}

export function _updateMsgTokenCount(msgEl, content, forceRecalc = false) {
    const el = msgEl.querySelector ? msgEl.querySelector('.scp-msg-token-count') : null;
    if (!el) return;
    if (!forceRecalc) {
        const cached = state.tokenCountCache.get(content);
        if (cached !== undefined) { el.textContent = `${cached}t`; return; }
    } else {
        el.textContent = '\u2026';
    }
    if (apiMod) {
        apiMod.estimateTokens(content).then(n => {
            state.tokenCountCache.set(content, n);
            if (el.isConnected) el.textContent = `${n}t`;
        });
    }
}

export function createMsgEl(msg, onCopy, onEdit, onDelete, onRegen) {
    const isUser = msg.role === 'user';
    const wrap = document.createElement('div');
    wrap.className = `scp-msg ${isUser ? 'scp-msg-user' : 'scp-msg-assistant'}`;
    wrap.dataset.id = msg.id;

    const avatarWrap = document.createElement('div');
    avatarWrap.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:2px;flex-shrink:0';

    const avatar = document.createElement('div');
    avatar.className = 'scp-msg-avatar';
    avatar.innerHTML = isUser ? I.user : I.bot;

    const tokenCountEl = document.createElement('div');
    tokenCountEl.className = 'scp-msg-token-count';
    tokenCountEl.textContent = '…';
    _updateMsgTokenCount({ querySelector: () => tokenCountEl, isConnected: true }, msg.content);

    avatarWrap.appendChild(avatar);
    avatarWrap.appendChild(tokenCountEl);

    const body = document.createElement('div');
    body.className = 'scp-msg-body';

    const content = document.createElement('div');
    content.className = 'scp-msg-content';
    body.appendChild(content);

    const meta = document.createElement('div');
    meta.className = 'scp-msg-meta';
    meta.textContent = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const actions = document.createElement('div');
    actions.className = 'scp-msg-actions';

    const makeBtn = (icon, label, cls, cb) => {
        const b = document.createElement('button');
        b.className = `scp-msg-btn${cls ? ' ' + cls : ''}`;
        b.innerHTML = icon; b.title = label;
        b.addEventListener('click', cb);
        return b;
    };

    actions.appendChild(makeBtn(I.copy, 'Copy', '', () => onCopy(msg)));
    const pin = makeBtn('', 'Pin to Copilot context', 'scp-x-message-action', () => { const pinned = pinCopilotMessage(msg); syncPin(); globalThis.toastr?.success(pinned ? 'Message pinned to Copilot context.' : 'Message unpinned.'); });
    const syncPin = () => syncPinButton(pin, !!copilotContextPin(msg));
    pin.classList.add('scp-copilot-pin'); pin.dataset.messageId = msg.id;
    syncPin(); actions.appendChild(pin);
    actions.appendChild(makeBtn('<i class="fa-solid fa-code-branch"></i>', 'Branch conversation here', 'scp-x-message-action', () => branchFromMessage(msg.id).catch(error => toastr.error(error.message))));
    actions.appendChild(makeBtn(I.edit, 'Edit', '', () => onEdit(wrap, msg)));
    actions.appendChild(makeBtn(I.refresh, 'Regen', '', () => onRegen(wrap, msg)));
    actions.appendChild(makeBtn(I.trash, 'Delete', 'scp-msg-btn-danger', () => onDelete(wrap, msg)));
    if (!isUser) {
        const deleteSwipe = makeBtn(I.deleteSwipe, 'Delete current swipe', 'scp-msg-btn-danger scp-delete-swipe', () => handleDeleteSwipe(wrap, msg));
        deleteSwipe.hidden = (msg.swipes?.length || 1) < 2;
        actions.appendChild(deleteSwipe);
    }

    const isStarred = isMessageStarred(msg.id);
    const starBtn = makeBtn(isStarred ? I.starFill : I.star, isStarred ? 'Unstar' : 'Star message', `scp-msg-btn-star${isStarred ? ' starred' : ''}`, () => {
        const nowStarred = toggleStarMessage(msg.id);
        starBtn.innerHTML = nowStarred ? I.starFill : I.star;
        starBtn.title = nowStarred ? 'Unstar' : 'Star message';
        starBtn.classList.toggle('starred', nowStarred);
        wrap.classList.toggle('scp-msg-starred', nowStarred);
        if (document.getElementById('scp-fav-panel')?.style.display !== 'none' && uiWdgMod) {
            uiWdgMod.renderFavoritesPanel();
        }
    });
    actions.appendChild(starBtn);
    if (isStarred) wrap.classList.add('scp-msg-starred');

    if (!isUser) {
        const continueBtn = makeBtn(I.continueArrow, 'Continue response', 'scp-msg-btn-continue', () => {
            if (apiMod) apiMod.runContinue(getCurrentSession(), msg.id);
        });
        actions.appendChild(continueBtn);
    }

    body.appendChild(actions); body.appendChild(meta);

    if (!isUser) {
        const swipeBar = document.createElement('div');
        swipeBar.className = 'scp-swipe-bar';
        swipeBar.style.display = 'none';

        const prevBtn = document.createElement('button');
        prevBtn.className = 'scp-swipe-btn scp-swipe-prev';
        prevBtn.innerHTML = I.chevronLeft;
        prevBtn.title = 'Previous swipe';
        prevBtn.disabled = true;

        const counter = document.createElement('span');
        counter.className = 'scp-swipe-counter';

        const nextBtn = document.createElement('button');
        nextBtn.className = 'scp-swipe-btn scp-swipe-next';
        nextBtn.innerHTML = I.chevronRight;
        nextBtn.title = 'New swipe (regenerate)';

        prevBtn.addEventListener('click', async () => {
            if (prevBtn.disabled || state.generating) return;
            const session = getCurrentSession();
            if (!getSwipesForMsg(session, msg.id)) return;

            const bdy = wrap.querySelector('.scp-msg-body');
            if (bdy) {
                bdy.classList.remove('scp-swipe-anim-right', 'scp-swipe-anim-left');
                bdy.classList.add('scp-swipe-anim-out-right');
                await new Promise(r => setTimeout(r, 150));
            }

            if (navigateSwipe(session, msg.id, -1)) {
                if (bdy) {
                    bdy.classList.remove('scp-swipe-anim-out-right');
                    void bdy.offsetWidth;
                    bdy.classList.add('scp-swipe-anim-left');
                }
                _renderMsgBodyContent(wrap, session.messages.find(m => m.id === msg.id));
                updateSwipeBar(wrap, session, msg.id);
            }
        });

        nextBtn.addEventListener('click', async () => {
            if (nextBtn.disabled || state.generating) return;
            const session = getCurrentSession();
            if (!session) return;
            const msgData = session.messages.find(m => m.id === msg.id);
            if (!msgData) return;

            if (msgData.swipeIndex !== undefined && msgData.swipeIndex < (msgData.swipes?.length || 1) - 1) {
                const bdy = wrap.querySelector('.scp-msg-body');
                if (bdy) {
                    bdy.classList.remove('scp-swipe-anim-right', 'scp-swipe-anim-left');
                    bdy.classList.add('scp-swipe-anim-out-left');
                    await new Promise(r => setTimeout(r, 150));
                }

                if (navigateSwipe(session, msg.id, 1)) {
                    if (bdy) {
                        bdy.classList.remove('scp-swipe-anim-out-left');
                        void bdy.offsetWidth;
                        bdy.classList.add('scp-swipe-anim-right');
                    }
                    _renderMsgBodyContent(wrap, session.messages.find(m => m.id === msg.id));
                    updateSwipeBar(wrap, session, msg.id);
                }
            } else {
                _dbgAdd('SWIPE_REGEN_TRIGGERED', { msgId: msg.id });
                _runSwipeRegen(session, msg.id, wrap);
            }
        });

        swipeBar.appendChild(prevBtn);
        swipeBar.appendChild(counter);
        swipeBar.appendChild(nextBtn);
        body.appendChild(swipeBar);
    }

    wrap.appendChild(avatarWrap); wrap.appendChild(body);
    _renderMsgBodyContent(wrap, msg);

    return wrap;
}

// ─── Swipes and Generation ──────────────────────────────────────────────────────

export function getLastAssistantMsgId(session) {
    if (!session) return null;
    for (let i = session.messages.length - 1; i >= 0; i--) {
        const m = session.messages[i];
        if (m.role === 'user') return null;
        if (m.role === 'assistant' && !m.isLBHistory && !m.isCharEditHistory && !m.isChatEditHistory) {
            return m.id;
        }
    }
    return null;
}

function ensureMessageSwipes(msg) {
    if (!msg.swipes?.length) {
        msg.swipes = [{
            content: msg.content, reasoning: msg.reasoning || null, reasoningMs: msg.reasoningMs,
            toolCalls: msg.toolCalls, readmeContext: msg.readmeContext,
            ...(msg._branchHistorical?{_branchHistorical:true}:{}),
        }];
        msg.swipeIndex = 0;
    } else if (msg.swipes.length === 1 && msg.swipes[0].content === msg.content) {
        // Older records may have copied a partial reply into its first swipe without metadata.
        msg.swipes[0].readmeContext ??= msg.readmeContext;
        msg.swipes[0].toolCalls ??= msg.toolCalls;
    }
    if (msg.swipeIndex === undefined) msg.swipeIndex = 0;
}

export function getSwipesForMsg(session, msgId) {
    if (!session) return null;
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return null;
    ensureMessageSwipes(msg);
    return msg;
}

export function addSwipe(session, msgId, content, reasoning = null) {
    const msg = getSwipesForMsg(session, msgId);
    if (!msg) return;
    msg.swipes.push({ content, reasoning: reasoning || null });
    msg.swipeIndex = msg.swipes.length - 1;
    msg.content = content;
    delete msg._branchHistorical;
    msg.reasoning = reasoning || null;
    msg.toolCalls = undefined;
    msg.readmeContext = undefined;
    saveSessionsToMetadata();
}

export function navigateSwipe(session, msgId, dir) {
    const msg = getSwipesForMsg(session, msgId);
    if (!msg || msg.swipes.length < 2) return false;
    const newIdx = msg.swipeIndex + dir;
    if (newIdx < 0 || newIdx >= msg.swipes.length) return false;

    _dbgAdd('SWIPE_NAVIGATE', { msgId, dir, newIdx });

    msg.swipeIndex = newIdx;
    msg.content = msg.swipes[newIdx].content;
    msg.reasoning = msg.swipes[newIdx].reasoning || null;
    msg.reasoningMs = msg.swipes[newIdx].reasoningMs ?? null;
    msg.toolCalls = msg.swipes[newIdx].toolCalls;     // cards must follow the swipe, not leak between swipes
    msg.readmeContext = msg.swipes[newIdx].readmeContext;
    if(msg.swipes[newIdx]._branchHistorical===true)msg._branchHistorical=true;else delete msg._branchHistorical;
    saveSessionsToMetadata();
    updateMsgCount(session);
    return true;
}

export function deleteCurrentSwipe(session, msgId) {
    const msg = getSwipesForMsg(session, msgId);
    if (!msg || msg.role !== 'assistant' || msg.swipes.length < 2 || state.generating) return false;
    // Surviving variants keep their identity even when the original is removed.
    for (const [index, swipe] of msg.swipes.entries()) swipe.journalId ||= index === 0 ? 'original' : genId('journal_swipe');
    removeCopilotMessagePin(session, msg);
    msg.swipes.splice(msg.swipeIndex || 0, 1);
    msg.swipeIndex = Math.min(msg.swipeIndex || 0, msg.swipes.length - 1);
    const swipe = msg.swipes[msg.swipeIndex];
    msg.content = swipe.content;
    msg.reasoning = swipe.reasoning || null;
    msg.reasoningMs = swipe.reasoningMs ?? null;
    msg.toolCalls = swipe.toolCalls;
    msg.readmeContext = swipe.readmeContext;
    if (swipe._branchHistorical === true) msg._branchHistorical = true; else delete msg._branchHistorical;
    saveSessionsToMetadata();
    updateMsgCount(session);
    return true;
}

export async function handleDeleteSwipe(wrap, msg) {
    const session = getCurrentSession(), activation = getSessionActivationToken();
    if (!session?.messages.includes(msg) || state.generating || (msg.swipes?.length || 1) < 2) return;
    const swipe = msg.swipes[msg.swipeIndex || 0];
    const confirmed = await showCustomDialog({ type: 'confirm', title: 'Delete current swipe',
        message: `Delete swipe ${(msg.swipeIndex || 0) + 1} of ${msg.swipes.length}? Other swipes will be kept.` });
    if (!confirmed || getCurrentSession() !== session || getSessionActivationToken() !== activation ||
        msg.swipes[msg.swipeIndex || 0] !== swipe || !deleteCurrentSwipe(session, msg.id)) return;
    _renderMsgBodyContent(wrap, msg);
    updateSwipeBar(wrap, session, msg.id);
    toastr.success('Current swipe deleted.');
}

export function updateSwipeBar(msgEl, session, msgId) {
    const bar = msgEl.querySelector('.scp-swipe-bar');
    if (!bar) return;
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return;
    ensureMessageSwipes(msg);
    const total = msg.swipes.length;
    const deleteSwipe = msgEl.querySelector('.scp-delete-swipe');
    if (deleteSwipe) { deleteSwipe.hidden = total < 2; deleteSwipe.disabled = state.generating; }
    const cur = (msg.swipeIndex ?? 0) + 1;
    const prevBtn = bar.querySelector('.scp-swipe-prev');
    const nextBtn = bar.querySelector('.scp-swipe-next');
    const counter = bar.querySelector('.scp-swipe-counter');
    if (prevBtn) prevBtn.disabled = cur <= 1 || state.generating;
    if (nextBtn) nextBtn.disabled = state.generating;
    if (counter) counter.innerHTML = `<span>${cur}</span>/${total}`;
    bar.style.display = '';
}

export async function _runSwipeRegen(session, msgId, wrapEl, { truncateAfterSuccess = false } = {}) {
    if (state.generating || !session || getCurrentSession() !== session) return;
    const activation = getSessionActivationToken();
    const operation = new AbortController();
    state.abortController = operation;
    state.generationOwner = operation;
    const isCurrent = () => !operation.signal.aborted && getSessionActivationToken() === activation && getCurrentSession() === session;
    let providerController = null;
    const onController = controller => {
        providerController = controller;
        controller.signal.addEventListener('abort', () => operation.abort(), { once: true });
        if (operation.signal.aborted) controller.abort();
        else operation.signal.addEventListener('abort', () => controller.abort(), { once: true });
    };
    const msgData = session.messages.find(m => m.id === msgId);
    if (!msgData) { if (state.abortController === operation) state.abortController = null; return; }


    state.generating = true;
    state.activeToolCalls = [];
    const settings = getEffectiveSettings();
    setGeneratingState(true);

    const body = wrapEl.querySelector('.scp-msg-body');
    if (body) {
        body.classList.remove('scp-swipe-anim-right', 'scp-swipe-anim-left');
        body.classList.add('scp-swipe-anim-out-left');
        await new Promise(r => setTimeout(r, 150));
    }

    if (!isCurrent()) {
        body?.classList.remove('scp-swipe-anim-out-left');
        if (state.generationOwner === operation) { state.abortController = null; state.generating = false; state.generationOwner = null; setGeneratingState(false); }
        return;
    }
    const originalMessage = JSON.stringify(msgData);

    let streamContentEl = wrapEl.querySelector('.scp-msg-content');
    if (streamContentEl) streamContentEl.innerHTML = '';
    // The previous swipe's reasoning and tool cards must not stay visible; the stream rebuilds them.
    wrapEl.querySelector('.scp-reasoning-block')?.remove();
    wrapEl.querySelectorAll('.scp-tool-call-item').forEach(c => c.remove());
    wrapEl.querySelectorAll('.scp-lb-proposal-card').forEach(c => c.remove());
    wrapEl.querySelectorAll('.scp-msg-hist-wrap').forEach(c => c.remove());

    if (body) {
        body.classList.remove('scp-swipe-anim-out-left');
        void body.offsetWidth;
        body.classList.add('scp-swipe-anim-right');
    }

    let cursorEl = null;
    const cleanupCursor = () => { if (cursorEl?.parentNode) cursorEl.remove(); cursorEl = null; };
    let lastReasoningMs = null;
    let readmeContext;
    const markReadmeContext = () => { readmeContext = true; };

    // The window may be re-rendered while we stream (CHAT_CHANGED for the same chat): follow the live element.
    const reattachMsgEl = () => {
        if (wrapEl && wrapEl.isConnected !== false) return;
        const el = document.querySelector(`.scp-msg[data-id="${msgId}"]`);
        if (el) { wrapEl = el; streamContentEl = el.querySelector('.scp-msg-content'); }
    };

    const onChunk = (text, reasoning, reasoningMs, reasoningDone) => {
        if (!isCurrent()) return;
        if (!cursorEl) {
            cursorEl = document.createElement('span');
            cursorEl.className = 'scp-stream-cursor';
            const bar = document.getElementById('scp-thinking-bar');
            if (bar) bar.style.display = 'flex';
        }
        if (reasoningMs != null) lastReasoningMs = reasoningMs;

        if (!streamContentEl) return;
        scheduleStreamRender(() => {
            if (!isCurrent()) return;
            reattachMsgEl();
            if (!streamContentEl) return;
            let procReasoning = reasoning || '';
            let procText = stripMemoryBlock(readmeContext ? text : stripNativePromptBlocks(text));
            let tcIndex = 0;
            if (procReasoning) {
                const resR = extractToolCallPlaceholders(procReasoning, tcIndex);
                procReasoning = resR.text;
                tcIndex = resR.nextIndex;
            }
            const resC = extractToolCallPlaceholders(procText, tcIndex);
            procText = resC.text;

            if (procReasoning) renderStreamingReasoning(wrapEl, procReasoning, reasoningMs, reasoningDone, readmeContext);
            const { content: disp } = getDisplayContent(procText, settings);
            streamContentEl.innerHTML = renderMarkdown(disp);
            if (procText) streamContentEl.appendChild(cursorEl);
            postProcessHTMLBlocks(streamContentEl, true);

            if (tcIndex > 0) {
                const liveTCs = parseToolCallsFromText((reasoning || '') + '\n' + text);
                const displayed = liveTCs.map((tc, i) => ({
                    id: `live_${i}`, name: tc.name, input: tc.input, status: 'done', result: undefined
                }));
                postProcessToolCalls(wrapEl, displayed);
            }
            smartScrollToBottom();
        }, operation);
    };

    const restorePreviousSwipe = () => {
        reattachMsgEl();
        _renderMsgBodyContent(wrapEl, msgData);
        updateSwipeBar(wrapEl, session, msgId);
    };

    try {
        const targetIndex = session.messages.findIndex(m => m.id === msgId);
        const tempSession = { ...session, messages: session.messages.slice(0, targetIndex).filter(m => !m._tcTemp) };
        if (!apiMod) throw new Error("API module not loaded");

        const nativeRequest = captureNativePromptRequest(tempSession, settings);
        let preparedReadmeContext = false;
        const builtMessages = await apiMod.assembleMessages(tempSession, settings, null, null, { nativeRequest, checkCurrent: apiMod.captureAssemblyCheck(isCurrent), onReadmeContext() { preparedReadmeContext = true; } });
        if (!isCurrent()) return;
        const fullPromptText = builtMessages.map(m => m.content).join('\n');
        const tokensIn = await apiMod.estimateTokens(fullPromptText);

        if (!isCurrent()) return;
        let result = await apiMod.callGenerate(tempSession, settings, null, onChunk, { preparedMessages: builtMessages, preparedReadmeContext, isCurrent, onController, onReadmeContext: markReadmeContext });
        if (!isCurrent()) return;
        // The provider clears its controller after responding. Keep Stop bound to
        // this whole swipe while tools and later provider rounds are pending.
        if (!state.abortController || state.abortController === providerController) state.abortController = operation;
        cancelStreamRender(operation);
        cleanupCursor();
        reattachMsgEl();

        if (result !== null && settings.toolsEnabled && getEnabledTools().length > 0) {
            result = await apiMod.runToolRounds({
                session: tempSession, settings, result, msgEl: wrapEl, contentEl: streamContentEl,
                excludeMsgId: msgId, getReasoningMs: () => lastReasoningMs, isCurrent, onController, operationController: operation,
                onReadmeContext: markReadmeContext,
            });
        }

        if (!isCurrent() || JSON.stringify(msgData) !== originalMessage) return;
        if (result === null) {
            restorePreviousSwipe();
            return;
        }
        if (!_hasSubstantiveReplacement(result, settings)) { restorePreviousSwipe(); return; }

        const { text: rawFullText, reasoning: fullReasoning } = result;
        const finalMs = result.reasoningMs ?? lastReasoningMs ?? null;
        const toolCalls = state.activeToolCalls.length ? JSON.parse(JSON.stringify(state.activeToolCalls)) : undefined;
        if (!result.interrupted && !readmeContext) processMemoryUpdates(rawFullText || '', msgId);
        const fullText = stripMemoryBlock(rawFullText || '');

        ensureMessageSwipes(msgData);
        if (truncateAfterSuccess) {
            truncateAfter(session, msgId);
            removeMsgElAfter(msgId);
        }
        msgData.swipes = [...msgData.swipes, { content: fullText, reasoning: fullReasoning || null, reasoningMs: finalMs, toolCalls, readmeContext }];
        msgData.swipeIndex = msgData.swipes.length - 1;
        msgData.content = fullText;
        delete msgData._branchHistorical;
        msgData.reasoning = fullReasoning || null;
        msgData.reasoningMs = finalMs;
        msgData.toolCalls = toolCalls;
        msgData.readmeContext = msgData.swipes[msgData.swipeIndex].readmeContext;
        bindNativePromptReply(session, msgData, nativeRequest);
        saveSessionsToMetadata();

        reattachMsgEl();
        _renderMsgBodyContent(wrapEl, msgData);
        updateSwipeBar(wrapEl, session, msgId);

        if (tokensIn > 0) recordStat(SM.tokIn, tokensIn);
        const tokensOut = await apiMod.estimateTokens(fullText);
        if (!isCurrent()) return;
        if (tokensOut > 0) recordStat(SM.tokOut, tokensOut);
        recordStat(SM.regen);
        updateMsgCount(session);
        if (uiWdgMod) uiWdgMod.playCompletionSound();

    } catch(err) {
        cancelStreamRender(operation);
        cleanupCursor();
        if (isCurrent()) restorePreviousSwipe();

        if (state.abortController?.signal?.aborted || err?.message === 'userStopped') {}
        else if (isCurrent()) { showGenerationError(err); }
    } finally {
        body?.classList.remove('scp-swipe-anim-out-left');
        if (streamContentEl && operation.signal.aborted && getSessionActivationToken() === activation && getCurrentSession() === session && JSON.stringify(msgData) === originalMessage) {
            try { cancelStreamRender(operation); cleanupCursor(); restorePreviousSwipe(); } catch (_) {}
        }
        if (state.generationOwner === operation) {
            if (state.abortController === operation || state.abortController === providerController) state.abortController = null;
            state.generating = false;
            state.generationOwner = null;
            setGeneratingState(false);
        }
    }
}

export function regenerateLastResponse(session) {
    if (state.generating || !session || getCurrentSession() !== session) return;
    const lastUser = session.messages.findLastIndex(message => message.role === 'user');
    if (lastUser < 0) return;
    const target = session.messages.slice(lastUser + 1).findLast(message => message.role === 'assistant');
    if (!target) return apiMod.runGenerate(session, null, false);
    const wrap = document.querySelector(`.scp-msg[data-id="${target.id}"]`);
    if (!wrap) { renderSession(session); return; }
    return _runSwipeRegen(session, target.id, wrap);
}

export function _refreshSwipeBars(session) {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.querySelectorAll('.scp-swipe-bar').forEach(bar => { bar.style.display = 'none'; });
    if (state.generating) return;
    const lastId = getLastAssistantMsgId(session);
    if (!lastId) return;
    const lastEl = c.querySelector(`.scp-msg[data-id="${lastId}"]`);
    if (!lastEl) return;
    const swipeBar = lastEl.querySelector('.scp-swipe-bar');
    if (!swipeBar) return;
    updateSwipeBar(lastEl, session, lastId);
    swipeBar.style.display = '';
}

export function _refreshContinueBtns() {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.querySelectorAll('.scp-msg-last-assistant').forEach(el => el.classList.remove('scp-msg-last-assistant'));
    if (state.generating) return;
    const all = [...c.querySelectorAll('.scp-msg-assistant')];
    if (all.length) all[all.length - 1].classList.add('scp-msg-last-assistant');
}

// ─── Scroll ──────────────────────────────────────────────────────────────────

export function scrollToBottom() {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    state.userScrolledUp = false;

    // Делаем несколько попыток скролла, если окно еще не отрендерилось (например, при загрузке страницы)
    const tryScroll = (attempts = 0) => {
        if (c.offsetHeight > 0) {
            c.scrollTop = c.scrollHeight;
        } else if (attempts < 5) {
            setTimeout(() => tryScroll(attempts + 1), 50);
        }
    };
    tryScroll();
}

export function saveScrollPosition() {
    const c = document.getElementById('scp-messages');
    // Save scroll position ONLY while the window is visible and laid out.
    if (c && c.offsetHeight > 0) {
        state.savedScrollTop = c.scrollTop;
        state.savedAtBottom = c.scrollHeight - c.scrollTop - c.clientHeight <= 80;
    }
}

export function restoreScrollPosition() {
    const c = document.getElementById('scp-messages');
    if (!c) return;

    const apply = () => {
        if ((state.savedAtBottom === false || state.userScrolledUp) && state.savedScrollTop !== undefined) {
            c.scrollTop = state.savedScrollTop;
        } else {
            c.scrollTop = c.scrollHeight;
        }
    };

    const tryRestore = (attempts = 0) => {
        if (c.offsetHeight > 0) {
            apply();
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => {
                    if (c.offsetHeight > 0) apply();
                });
            }
        } else if (attempts < 5) {
            setTimeout(() => tryRestore(attempts + 1), 50);
        }
    };
    tryRestore();
}

export function smartScrollToBottom() {
    if (state.userScrolledUp) return;
    const c = document.getElementById('scp-messages');
    if (c) c.scrollTop = c.scrollHeight;
}

export function setupMessagesScrollTracking() {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.addEventListener('scroll', () => {
        // Ignore transient scroll=0 events while hidden or detached.
        if (c.offsetHeight === 0 || c.clientHeight === 0) return;
        state.userScrolledUp = c.scrollHeight - c.scrollTop - c.clientHeight > 80;
    }, { passive: true });
}

// ─── Message List and Handlers ──────────────────────────────────────────

export function addHistoryToSwipe(msgId, newLines, charName = null) {
    if (!msgId) return false;
    const session = getCurrentSession();
    if (!session) return false;
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return false;
    ensureMessageSwipes(msg);
    const currentSwipe = msg.swipes[msg.swipeIndex || 0];
    if (!currentSwipe.historyLines) currentSwipe.historyLines = [];
    currentSwipe.historyLines.push(...newLines);
    if (charName && !currentSwipe._charName) currentSwipe._charName = charName;
    saveSessionsToMetadata();

    const msgEl = document.querySelector(`.scp-msg[data-id="${msgId}"]`);
    if (msgEl) {
        let body = msgEl.querySelector('.scp-msg-body');
        if (body) {
            let histWrap = body.querySelector('.scp-msg-hist-wrap');
            if (!histWrap) {
                histWrap = document.createElement('div');
                histWrap.className = 'scp-msg-hist-wrap';
                body.appendChild(histWrap);
            }
            const dummyMsg = { appliedLines: currentSwipe.historyLines };
            const contentEl = document.createElement('div');
            contentEl.className = 'scp-msg-content scp-lb-history-content';
            contentEl.style.marginTop = '10px';
            contentEl.style.padding = '8px 12px';
            contentEl.style.background = 'var(--scp-accent-bg)';
            contentEl.style.border = '1px solid var(--scp-accent-dim)';
            contentEl.style.borderRadius = '6px';

            import('../features/feature-lorebook-ui.js').then(m => {
                m.renderLBHistoryContent(dummyMsg, contentEl);
                histWrap.innerHTML = '';
                histWrap.appendChild(contentEl);
            });

            const swipeBar = body.querySelector('.scp-swipe-bar');
            if (swipeBar) body.insertBefore(histWrap, swipeBar);
            else body.appendChild(histWrap);
        }
    }
    return true;
}

export function handleCopy(msg) { copyText(msg.content); }

export function handleEdit(wrapEl, msg) {
    if (wrapEl.classList.contains('is-editing')) return;
    wrapEl.classList.add('is-editing');
    const { charId, chatId } = getBindingKey();
    const session = getCurrentSession();
    if (!session) { wrapEl.classList.remove('is-editing'); return; }
    const activation = getSessionActivationToken();
    const contentEl = wrapEl.querySelector('.scp-msg-content');
    const original = msg.content;

    const ta = document.createElement('textarea');
    ta.className = 'scp-edit-ta';
    ta.value = original;

    const row = document.createElement('div');
    row.className = 'scp-edit-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'scp-edit-btn scp-edit-save';
    saveBtn.innerHTML = msg.role === 'user'
        ? `${I.check}<span>Save & Resend</span>`
        : `${I.check}<span>Save</span>`;

    const saveOnlyBtn = msg.role === 'user' ? document.createElement('button') : null;
    if (saveOnlyBtn) {
        saveOnlyBtn.className = 'scp-edit-btn scp-edit-cancel';
        saveOnlyBtn.innerHTML = `${I.check}<span>Save</span>`;
    }

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'scp-edit-btn scp-edit-cancel';
    cancelBtn.innerHTML = `${I.x}<span>Cancel</span>`;

    row.appendChild(saveBtn);
    if (saveOnlyBtn) row.appendChild(saveOnlyBtn);
    row.appendChild(cancelBtn);
    contentEl.replaceWith(ta);
    wrapEl.querySelector('.scp-msg-actions').after(row);
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    autoResize(ta); ta.addEventListener('input', () => autoResize(ta));

    const restoreMessageDOM = (textToRender) => {
        const nc = document.createElement('div');
        nc.className = 'scp-msg-content';

        const isAssistantReply = msg.role === 'assistant';
        const lbChanges = isAssistantReply ? parseLBChangesFromText(textToRender) : null;
        const charChanges = isAssistantReply ? parseCharChangesFromText(textToRender) : null;
        const charCreation = isAssistantReply ? parseCharCreationFromText(textToRender) : null;
        const chatChanges = isAssistantReply ? parseChatChangesFromText(textToRender) : null;
        if (isAssistantReply && (!Array.isArray(msg.swipes) || !msg.swipes.length) && (lbChanges?.length || charChanges?.length || charCreation || chatChanges?.length)) {
            msg.swipes = [{ content: msg.content, reasoning: msg.reasoning || null }]; msg.swipeIndex = 0;
        }
        let stripped = isAssistantReply && !isReadmeDerived(msg) ? stripNativePromptBlocks(textToRender) : textToRender;

        if (lbChanges?.length) {
            stripped = stripLBChangesBlock(stripped);
            if(!msg._branchHistorical)renderProposalCard(lbChanges, wrapEl);
        } else document.querySelector(`.scp-lb-proposal-card:not(.scp-native-prompt-card)[data-for="${msg.id}"]`)?.remove();

        if (charChanges?.length) {
            stripped = stripCharChangesBlock(stripped);
            if(!msg._branchHistorical)renderCharProposalCard(charChanges, wrapEl);
        } else document.querySelectorAll(`.scp-char-proposal-card[data-for="${msg.id}"]`).forEach(c => c.remove());

        if (charCreation) {
            stripped = stripCharCreationBlock(stripped);
            if(!msg._branchHistorical)renderCharCreationCard(charCreation, wrapEl);
        } else document.querySelector(`.scp-char-creation-card[data-for="${msg.id}"]`)?.remove();

        if (chatChanges?.length) {
            stripped = stripChatChangesBlock(stripped);
            if(!msg._branchHistorical)renderChatProposalCard(chatChanges, wrapEl);
        } else document.querySelector(`.scp-chat-proposal-card[data-for="${msg.id}"]`)?.remove();

        wrapEl.querySelectorAll?.(`[data-for="${msg.id}"]`).forEach(card => card._acceptOwnRenderedSourceVersion?.());

        let tcIndex = 0;
        const resR = extractToolCallPlaceholders(stripped, tcIndex);
        const displayString = getDisplayContent(resR.text, getSettings()).content;

        nc.innerHTML = renderMarkdown(displayString);
        postProcessHTMLBlocks(nc, isReadmeDerived(msg));
        ta.replaceWith(nc);
        row.remove();
        wrapEl.classList.remove('is-editing');
        if (!msg._branchHistorical && msg.role === 'assistant') renderNativePromptCards(msg, wrapEl, session);
        if (msg.toolCalls?.length) postProcessToolCalls(wrapEl, msg.toolCalls);
    };

    // One commit path for both save buttons: keep every other swipe field (history, tool calls, timing…).
    const commitEdit = (newText, resend = false) => {
        if (getSessionActivationToken() !== activation || getCurrentSession() !== session) return false;
        const sessionObj = session.messages.find(m => m.id === msg.id);
        if (!sessionObj || sessionObj.content !== original) { toastr.warning('The message changed while editing. Reopen the editor.'); return false; }
        let receipt;
        if (newText !== original) {
            receipt = recordChangeProposalEvent(session, { id: genId('manual_message'), source: 'copilot-message', sourceMessageId: msg.id,
                target: 'Copilot message / ' + msg.id, preview: 'Manual message edit', reversible: !resend });
            if(resend)receipt.reason='Save & Resend also replaces later conversation messages. This snapshot records the text edit only; automatic text-only Undo is disabled. Use Save without Resend for a reversible text edit.';
            receipt.actor = 'user'; receipt.sessionName = session.name; receipt.objectId = JSON.stringify(['copilot-message', session.id, msg.id]);
            receipt.undoData = { sessionId: session.id, messageId: msg.id, swipeIndex: msg.swipeIndex || 0,
                swipeId: msg.swipes?.[msg.swipeIndex || 0]?.journalId || 'original', before: original, after: newText };
            receipt.applyPending = true;
            try { persistLocalJournalNow(session); } catch (error) { toastr.error(error.message); return false; }
        }
        for (const obj of new Set([sessionObj, msg])) {
            if (!obj) continue;
            obj.content = newText;
            if (Array.isArray(obj.swipes)) {
                const idx = obj.swipeIndex ?? 0;
                if (obj.swipes[idx]) obj.swipes[idx] = { ...obj.swipes[idx], content: newText };
            }
        }
        if (receipt) {
            delete receipt.applyPending; receipt.status = 'applied'; receipt.updatedAt = Date.now();
            receipt.historical = { before: original, after: newText };
            receipt.history.push({ id: genId('history'), status: 'applied', timestamp: receipt.updatedAt });
            persistLocalJournalNow(session);
        }
        saveSessionsToMetadata();
        return true;
    };

    cancelBtn.addEventListener('click', () => {
        restoreMessageDOM(original);
    });

    if (saveOnlyBtn) {
        saveOnlyBtn.addEventListener('click', () => {
            const rawText = ta.value.trim();
            if (!rawText) return;
            const newText = msg.role === 'user' && getEffectiveSettings(session).autoExpandMacros ? expandMacros(rawText) : rawText;
            if (!commitEdit(newText)) return;
            recordStat(SM.edit);
            restoreMessageDOM(newText);
            _updateMsgTokenCount(wrapEl, newText, true);
        });
    }

    saveBtn.addEventListener('click', async () => {
        const rawText = ta.value.trim();
        if (!rawText) return;
        const newText = msg.role === 'user' && getEffectiveSettings(session).autoExpandMacros ? expandMacros(rawText) : rawText;
        if (!commitEdit(newText, msg.role === 'user')) return;
        recordStat(SM.edit);
        restoreMessageDOM(newText);
        _updateMsgTokenCount(wrapEl, newText, true);

        // Only "Save & Resend" on a user message drops later messages and regenerates.
        if (msg.role === 'user') {
            truncateAfter(session, msg.id);
            removeMsgElAfter(msg.id);
            if (apiMod) await apiMod.runGenerate(session, newText, false);
        }
    });
}

async function _runUserMessageRegen(session, msgId, wrapEl) {
    if (!apiMod || state.generating || getCurrentSession() !== session) return;
    const activation = getSessionActivationToken(), operation = new AbortController();
    const isCurrent = () => !operation.signal.aborted && getSessionActivationToken() === activation && getCurrentSession() === session && state.generationOwner === operation;
    const index = session.messages.findIndex(message => message.id === msgId);
    if (index < 0) return;
    const original = JSON.stringify(session.messages);
    const tempSession = { ...session, messages: session.messages.slice(0, index + 1) };
    const settings = getEffectiveSettings(session);
    state.generating = true;
    state.generationOwner = operation;
    state.abortController = operation;
    state.activeToolCalls = [];
    setGeneratingState(true);
    const onController = controller => {
        controller.signal.addEventListener('abort', () => operation.abort(), { once: true });
        operation.signal.addEventListener('abort', () => controller.abort(), { once: true });
    };
    let readmeContext;
    const markReadmeContext = () => { readmeContext = true; };
    try {
        let preparedReadmeContext = false;
        const nativeRequest = captureNativePromptRequest(tempSession, getSettings());
        const built = await apiMod.assembleMessages(tempSession, settings, null, null, {
            nativeRequest, checkCurrent: apiMod.captureAssemblyCheck(isCurrent),
            onReadmeContext() { preparedReadmeContext = true; },
        });
        if (!isCurrent()) return;
        await apiMod.estimateTokens(built.map(message => message.content).join('\n'));
        if (!isCurrent()) return;
        let result = await apiMod.callGenerate(tempSession, settings, null, null, {
            preparedMessages: built, preparedReadmeContext, isCurrent, onController, onReadmeContext: markReadmeContext,
        });
        if (!isCurrent() || result === null) return;
        if (settings.toolsEnabled && getEnabledTools().length) {
            state.abortController = operation;
            result = await apiMod.runToolRounds({ session: tempSession, settings, result, msgEl: wrapEl, contentEl: null,
                isCurrent, onController, operationController: operation, onReadmeContext: markReadmeContext });
        }
        if (!isCurrent() || result === null || JSON.stringify(session.messages) !== original || !_hasSubstantiveReplacement(result, settings)) return;
        truncateAfter(session, msgId);
        removeMsgElAfter(msgId);
        const text = stripMemoryBlock(result.text || ''), toolCalls = state.activeToolCalls.length ? JSON.parse(JSON.stringify(state.activeToolCalls)) : undefined;
        const replyMetadata = { reasoning: result.reasoning || null, reasoningMs: result.reasoningMs ?? null, toolCalls, readmeContext };
        const answer = addMessage(session, 'assistant', text, replyMetadata);
        if (answer) {
            if (!result.interrupted && !readmeContext) processMemoryUpdates(result.text || '', answer.id);
            answer.swipes = [{ content: text, ...replyMetadata }];
            answer.swipeIndex = 0;
            bindNativePromptReply(session, answer, nativeRequest);
            appendMsgEl(answer);
        }
        updateMsgCount(session);
        recordStat(SM.regen);
    } catch (error) {
        if (isCurrent()) showGenerationError(error);
    } finally {
        if (state.generationOwner === operation) {
            state.abortController = null;
            state.generating = false;
            state.generationOwner = null;
            setGeneratingState(false);
        }
    }
}

export async function handleMessageRegen(wrapEl, msg) {
    if (state.generating) return;
    const session = getCurrentSession();
    if (!session) return;
    const activation = getSessionActivationToken();
    const idx = session.messages.findIndex(m => m.id === msg.id);
    if (idx === -1) return;

    const isUser = msg.role === 'user';
    const actualMsgsAfter = session.messages.slice(idx + 1).filter(m => !m.isLBHistory && !m.isCharEditHistory && !m.isChatEditHistory);
    const msgsAfterCount = actualMsgsAfter.length;

    let needsConfirm = false;
    if (isUser) {
        if (msgsAfterCount > 1 || (msgsAfterCount === 1 && actualMsgsAfter[0].role !== 'assistant')) {
            needsConfirm = true;
        }
    } else {
        if (msgsAfterCount > 0) {
            needsConfirm = true;
        }
    }

    if (needsConfirm) {
        const ok = await showCustomDialog({
            type: 'confirm',
            title: 'Regenerate Message',
            message: 'Regenerating will delete all subsequent messages. Continue?'
        });
        if (!ok) return;
    }

    if (getSessionActivationToken() !== activation || getCurrentSession() !== session) return;
    if (isUser) {
        const nextAssistant = session.messages[idx + 1]?.role === 'assistant' ? session.messages[idx + 1] : null;
        if (nextAssistant) {
            const nextEl = document.querySelector(`.scp-msg[data-id="${nextAssistant.id}"]`);
            if (nextEl) return _runSwipeRegen(session, nextAssistant.id, nextEl, { truncateAfterSuccess: true });
        }
        return _runUserMessageRegen(session, msg.id, wrapEl);
    } else {
        return _runSwipeRegen(session, msg.id, wrapEl, { truncateAfterSuccess: msgsAfterCount > 0 });
    }
}

export async function handleDelete(wrapEl, msg) {
    const session = getCurrentSession();
    if (!session) return;
    const activation = getSessionActivationToken();
    const isUser = msg.role === 'user';
    const confirmed = await showCustomDialog({
        type: 'confirm',
        title: 'Delete Message',
        message: isUser
            ? 'Delete this message and all subsequent messages?'
            : 'Delete this assistant message?',
    });
    if (!confirmed || getSessionActivationToken() !== activation || getCurrentSession() !== session) return;
    if (isUser) {
        truncateFrom(session, msg.id);
        removeMsgElAndBelow(msg.id);
    } else {
        deleteMsg(session, msg.id);
        removeMsgEl(msg.id);
    }
    updateMsgCount(session);
    if (!session.messages.length) renderSession(session);
}

export function renderSession(session) {
    if (_journalOwner && (_journalOwner.session !== session || _journalOwner.token !== getSessionActivationToken())) closeChangeJournal();
    clearSearchHighlights();
    state.searchMatches = [];
    state.searchIdx = -1;
    updateSearchCount();
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.innerHTML = '';
    if (!session) { updateMsgCount(null); return; }
    if (!session.messages.length) {
        c.innerHTML = `
            <div class="scp-empty-state">
                <div class="scp-empty-icon">
                    <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7" /><ellipse cx="12" cy="12" rx="11" ry="3" transform="rotate(-25 12 12)" /><circle cx="21.5" cy="7.5" r="1.5" fill="currentColor" stroke="none" /></svg>
                </div>
                <div class="scp-empty-title">New Session</div>
                <div class="scp-empty-sub">Ask anything about your roleplay — continuity checks, character analysis, writing feedback, worldbuilding, and more.</div>
            </div>`;
        updateMsgCount(session);
        return;
    }
    for (const msg of session.messages) {
        if (msg.isLBHistory || msg.isCharEditHistory || msg.isChatEditHistory) {
            appendLBHistoryEl(msg);
        } else {
            const el = createMsgEl(msg, handleCopy, handleEdit, handleDelete, handleMessageRegen);
            c.appendChild(el);
        }
    }
    updateMsgCount(session);
    _refreshContinueBtns();
    _refreshSwipeBars(session);
    requestAnimationFrame(() => scrollToBottom());
}

export function appendMsgEl(msg, isStreamInit = false) {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.querySelector('.scp-empty-state')?.remove();

    const el = createMsgEl(msg, handleCopy, handleEdit, handleDelete, handleMessageRegen);
    c.appendChild(el);

    if (!isStreamInit) {
        const session = getCurrentSession();
        updateMsgCount(session);
        _refreshContinueBtns();
        _refreshSwipeBars(session);
        requestAnimationFrame(() => scrollToBottom());

        if (state.searchOpen && state.searchQuery.trim()) {
            const newMarks = _applyHighlightsInRoot(el);
            if (newMarks.length) {
                state.searchMatches.push(...newMarks);
                updateSearchCount();
            }
        }
    }
}

export function removeMsgEl(msgId) {
    const el = document.querySelector(`.scp-msg[data-id="${msgId}"]`);
    if (!el) return;
    document.querySelector(`.scp-lb-proposal-card:not(.scp-native-prompt-card)[data-for="${msgId}"]`)?.remove();
    document.querySelectorAll(`.scp-char-proposal-card[data-for="${msgId}"]`).forEach(c => c.remove());
    document.querySelector(`.scp-char-creation-card[data-for="${msgId}"]`)?.remove();
    document.querySelector(`.scp-chat-proposal-card[data-for="${msgId}"]`)?.remove();
    el.remove();
    _refreshContinueBtns();
    _refreshSwipeBars(getCurrentSession());
}

export function removeMsgElAndBelow(msgId) {
    const c = document.getElementById('scp-messages'); if (!c) return;
    let found = false;
    for (const el of [...c.querySelectorAll('.scp-msg')]) {
        if (el.dataset.id === msgId) found = true;
        if (found) {
            document.querySelector(`.scp-lb-proposal-card:not(.scp-native-prompt-card)[data-for="${el.dataset.id}"]`)?.remove();
            document.querySelectorAll(`.scp-char-proposal-card[data-for="${el.dataset.id}"]`).forEach(c => c.remove());
            document.querySelector(`.scp-char-creation-card[data-for="${el.dataset.id}"]`)?.remove();
            document.querySelector(`.scp-chat-proposal-card[data-for="${el.dataset.id}"]`)?.remove();
            el.remove();
        }
    }
    c.querySelectorAll('.scp-lb-proposal-card').forEach(card => { if (!card.previousElementSibling) card.remove(); });
    c.querySelectorAll('.scp-char-proposal-card').forEach(card => { if (!card.previousElementSibling) card.remove(); });
    c.querySelectorAll('.scp-char-creation-card').forEach(card => { if (!card.previousElementSibling) card.remove(); });
    c.querySelectorAll('.scp-chat-proposal-card').forEach(card => { if (!card.previousElementSibling) card.remove(); });
    _refreshContinueBtns();
    _refreshSwipeBars(getCurrentSession());
}

export function removeMsgElAfter(msgId) {
    const c = document.getElementById('scp-messages'); if (!c) return;
    let found = false;
    for (const el of [...c.querySelectorAll('.scp-msg')]) {
        if (found) {
            document.querySelector(`.scp-lb-proposal-card:not(.scp-native-prompt-card)[data-for="${el.dataset.id}"]`)?.remove();
            document.querySelectorAll(`.scp-char-proposal-card[data-for="${el.dataset.id}"]`).forEach(card => card.remove());
            document.querySelector(`.scp-char-creation-card[data-for="${el.dataset.id}"]`)?.remove();
            document.querySelector(`.scp-chat-proposal-card[data-for="${el.dataset.id}"]`)?.remove();
            el.remove();
        }
        if (el.dataset.id === msgId) found = true;
    }
    _refreshContinueBtns();
    _refreshSwipeBars(getCurrentSession());
}

let _tokenCalcTid = null;
let _tokenCalcRevision = 0;
let _isTokenCalculating = false;
let _pendingTokenCalc = false;

const _journalReconciliation = new WeakSet();
const _journalUnavailable = new WeakMap();
const lorebookJournalUnavailable = 'The lorebook target is unavailable. Reopen it in SillyTavern before Undo.';
let _journalGeneration = 0;
let _journalOwner = null;
let filterJournal = null;
export function closeChangeJournal() {
    _journalGeneration++;
    _journalOwner = null;
    filterJournal = null;
    const modal = document.getElementById('scp-journal-modal');
    if (modal) {
        const hadFocus = modal.contains?.(document.activeElement);
        modal.style.display = 'none';
        if (hadFocus) document.getElementById('scp-menu-trigger')?.focus();
    }
    document.getElementById('scp-journal-list')?.replaceChildren();
}

async function _reconcileJournalTargetOutcomes(session, generation) {
    let changed = false;
    for (const snapshot of getAcknowledgedChangeJournal(session)) {
        const entry = getChangeJournal(session).find(entry => entry.id === snapshot.id);
        if (snapshot !== entry) continue; // A final outcome is still awaiting persistence.
        if (entry?.readOnly || entry?.manualApplyRequested) continue;
        if (getCurrentSession() !== session || generation !== _journalGeneration) return;
        if (isChangeProposalOperationLive(entry)) continue;
        // The native preset API can acknowledge a write, but a later cached
        // read cannot prove an interrupted operation reached durable storage.
        if (entry.source === 'native-prompt') continue;
        const inspect = entry.source === 'lorebook' ? inspectLorebookProposal : entry.source === 'character' ? inspectCharacterProposal : entry.source === 'chat-edit' ? inspectChatProposal : null;
        if ((!inspect || !entry.reversible || !entry.undoData) && entry.applyPending) {
            changed = await transitionChangeProposalEvent(session, entry.id, 'failed', { reason: 'Outcome uncertain: an interrupted host operation cannot be verified. Inspect the target before proposing another change.', reversible: false }) || changed;
            continue;
        }
        if (!inspect || !entry.reversible || !entry.undoData) continue;
        if (entry.status === 'pending' && entry.applyPending) {
            const target = await inspect(entry.undoData);
            if (getCurrentSession() !== session || generation !== _journalGeneration) return;
            if (isChangeProposalOperationLive(entry)) continue;
            if (target === 'unavailable') {
                changed = await transitionChangeProposalEvent(session, entry.id, 'failed', { reason: entry.source === 'lorebook' ? lorebookJournalUnavailable : 'Target inspection is unavailable. The interrupted outcome cannot be confirmed; no target write was attempted.', reversible: false }) || changed;
                continue;
            }
            if (target === 'after') {
                changed = await transitionChangeProposalEvent(session, entry.id, 'applied') || changed;
            } else if (target === 'conflict') {
                changed = await transitionChangeProposalEvent(session, entry.id, 'failed', { reason: 'Recovery found a target that matches neither the captured prior nor proposed value; it was left untouched.' }) || changed;
            } else if (target === 'before' && entry.applyPending) {
                changed = await prepareChangeProposalEvent(session, entry.id, { applyPending: undefined, reason: 'The previous apply did not reach the host target; this proposal remains pending.' }) || changed;
            }
        } else if (entry.status === 'applied' && entry.undoPending) {
            const target = await inspect(entry.undoData);
            if (getCurrentSession() !== session || generation !== _journalGeneration) return;
            if (isChangeProposalOperationLive(entry)) continue;
            if (target === 'unavailable') {
                changed = await finishChangeProposalUndo(session, entry.id, 'undo-failed', { reason: entry.source === 'lorebook' ? lorebookJournalUnavailable : 'Target inspection is unavailable. No further undo write was attempted.' }) || changed;
                continue;
            }
            if (target === 'before') {
                changed = await finishChangeProposalUndo(session, entry.id, 'undone') || changed;
            } else if (target === 'after') {
                changed = await finishChangeProposalUndo(session, entry.id, 'undo-failed', { reason: 'Recovery found the proposed value still present; undo can be retried.' }) || changed;
            } else if (target === 'conflict') {
                changed = await finishChangeProposalUndo(session, entry.id, 'undo-conflict', { reason: 'Recovery found a target that matches neither captured value; it was left untouched.' }) || changed;
            }
        } else if (entry.status === 'applied') {
            const target = await inspect(entry.undoData);
            if (getCurrentSession() !== session || generation !== _journalGeneration) return;
            if (target === 'unavailable' && !_journalUnavailable.has(entry)) { _journalUnavailable.set(entry, 'Target inspection is unavailable. Undo is disabled.'); changed = true; }
        }
    }
    if (changed && getCurrentSession() === session && generation === _journalGeneration && document.getElementById('scp-journal-modal')?.style.display !== 'none') openChangeJournal();
}

function canRetryChange(entry, session) {
    return entry.status === 'failed' && !entry.readOnly && !entry.applyPending && !entry.undoPending && !entry.persistence &&
        !entry.manualApplyRequested && !isChangeProposalOperationLive(entry) && entry.submittedChange?.action &&
        ['chat-edit', 'lorebook', 'character'].includes(entry.source) &&
        (entry.source !== 'character' || entry.submittedChange.field) &&
        session.changeJournal.filter(e => e.id === entry.id).length === 1 &&
        !session.messages.some(message => message.retryOf?.includes(entry.id));
}

function reviewFailedChanges(session, ids) {
    const groups = new Map(), accepted = [];
    for (const entry of getChangeJournal(session)) {
        if (!ids.has(entry.id) || !canRetryChange(entry, session)) continue;
        const change = structuredClone(entry.submittedChange);
        change.proposalId = genId('retry');
        delete change.sourceItemVersion;
        delete change.sourceBlockVersion;
        const data = entry.undoData;
        if (entry.source === 'character') {
            if (data && inspectCharacterProposal(data) !== 'before') continue;
            const avatar = data?.avatar || change.sourceAvatarId;
            if (avatar) change.sourceAvatarId = avatar;
            if (!avatar && !change.char) continue;
        }
        if (entry.source === 'chat-edit' && data?.before?.indices?.length && inspectChatProposal(data) === 'conflict') continue;
        if (entry.source === 'lorebook' && data?.bookName) change.worldName = data.bookName;
        const group = groups.get(entry.source) || [];
        group.push(change);
        groups.set(entry.source, group);
        accepted.push(entry.id);
    }
    const blocks = [];
    for (const [source, changes] of groups) {
        const encode = source === 'character' ? reconstructCharChangesBlock : source === 'chat-edit' ? reconstructChatChangesBlock : reconstructLBChangesBlock;
        const block = encode(changes);
        if (source === 'character' && ((block.match(/```/g) || []).length !== 2 || parseCharChangesFromText(block)?.length !== changes.length)) {
            toastr.warning('The original character edit cannot be reconstructed safely. Request a new edit.', EXT_DISPLAY);
            return;
        }
        blocks.push(block);
    }
    if (!blocks.length) {
        toastr.warning('The original targets changed. Request fresh proposals.', EXT_DISPLAY);
        return;
    }
    const content = 'Retry failed changes · Check the current target before applying.' + '\n\n' + blocks.join('\n\n');
    const message = addMessage(session, 'assistant', content, { retryOf: accepted, swipes: [{ content }], swipeIndex: 0 });
    if (!message) return;
    closeChangeJournal();
    renderSession(session);
    if (accepted.length < ids.size) toastr.warning('Skipped changes with unavailable or changed targets.', EXT_DISPLAY);
}

export function openChangeJournal() {
    const generation = _journalGeneration;
    const modal = document.getElementById('scp-journal-modal');
    const list = document.getElementById('scp-journal-list');
    if (!modal || !list) return;
    const close = closeChangeJournal;
    if (!modal.dataset.bound) {
        modal.dataset.bound = 'true';
        document.getElementById('scp-journal-close')?.addEventListener('click', close);
        const prefs = document.getElementById('scp-journal-prefs');
        const settingsToggle = document.getElementById('scp-journal-settings-toggle');
        const syncSettingsToggle = () => settingsToggle?.setAttribute('aria-expanded', String(Boolean(prefs?.open)));
        settingsToggle?.addEventListener('click', () => {
            if (!prefs) return;
            prefs.open = !prefs.open;
            syncSettingsToggle();
            if (prefs.open) prefs.querySelector('select, input, button')?.focus();
        });
        prefs?.addEventListener('toggle', syncSettingsToggle);
        syncSettingsToggle();
        modal.addEventListener('click', event => { if (event.target === modal) close(); });
        modal.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
        for (const [id, type] of [['scp-journal-search', 'input'], ['scp-journal-source', 'change'], ['scp-journal-state', 'change']]) {
            document.getElementById(id)?.addEventListener(type, () => filterJournal?.());
        }
    }
    const session = getCurrentSession();
    const firstOpen = !_journalOwner || _journalOwner.session !== session;
    const search = document.getElementById('scp-journal-search');
    const source = document.getElementById('scp-journal-source');
    const stateFilter = document.getElementById('scp-journal-state');
    if (firstOpen) {
        if (search) search.value = '';
        if (source) source.value = 'all';
        if (stateFilter) stateFilter.value = 'all';
    }
    _journalOwner = { session, token: getSessionActivationToken() };
    const activationToken = _journalOwner.token;
    const currentJournal = () => getCurrentSession() === session && getSessionActivationToken() === activationToken;
    journalSettings(session, currentJournal, openChangeJournal);
    if (session && !_journalReconciliation.has(session)) {
        _journalReconciliation.add(session);
        _reconcileJournalTargetOutcomes(session, _journalGeneration).catch(error => console.warn('[ST-Copilot] Journal recovery check failed:', error))
            .finally(() => _journalReconciliation.delete(session));
    }
    const promptLatest = new Map();
    for (const event of getAcknowledgedPromptProposalEvents(session)) if (event?.id) promptLatest.set(event.id, event);
    const promptRows = [...promptLatest.values()].map(event => {
        const first = getAcknowledgedPromptProposalEvents(session).find(item => item?.id === event.id) || event;
        return {
            event, kind: 'prompt', id: event.id, status: event.status, timestamp: first.timestamp || event.timestamp || 0,
            target: apiMod?.COPILOT_PROMPT_DEFINITIONS?.find(prompt => prompt.id === event.targetId)?.label || event.targetId || 'Prompt edit', scope: event.scope || 'session',
            preview: (event.replacements || []).map(change => `− ${change.find}\n+ ${change.replace}`).join('\n\n'),
            persistence: event.persistence,
            reason: event.readOnly ? (event.reason || 'Unsupported prompt history is read-only.') : event.scope === 'session' ? '' : 'Global prompt settings do not provide a durable save acknowledgement.',
            canReject: !event.readOnly && event.status === 'pending' && !['unknown', 'unconfirmed'].includes(event.persistence) && !isPromptProposalWriteInProgress(session, event.id),
            canUndo: isValidPromptUndoEvent(event) && event.status === 'applied' && event.persistence !== 'unknown' && event.persistence !== 'unconfirmed' && !!event.beforeOverride,
            history: [...new Set(getAcknowledgedPromptProposalEvents(session).filter(item => item?.id === event.id).map(item => item.status))],
        };
    });
    const changeRows = getAcknowledgedChangeJournal(session).map(event => {
        const entry = getChangeJournal(session).find(entry => entry.id === event.id);
        const live = isChangeProposalOperationLive(entry);
        const claimed = isChangeProposalOperationClaimed(entry);
        return ({
        event, kind: 'change', source: event.source, id: event.id, status: event.status, timestamp: event.createdAt || 0,
        target: event.target, sourceMessageId: event.sourceMessageId, sourceSwipeId: event.sourceSwipeId, preview: event.preview,
        manualApplyRequested: event.manualApplyRequested,
        persistence: event.persistence, reason: event.manualApplyRequested ? '' : claimed ? 'This proposal is being saved. Wait for the operation result.' : live ? 'A journal decision is being saved.' : ['lorebook', 'native-prompt'].includes(event.source) && event.status === 'pending' && !event.readOnly ? 'Open the source proposal to review and apply this change.' : _journalUnavailable.get(entry) || event.reason || (event.reversible ? '' : 'Non-revertible proposal.'),
        live,
        claimed,
        rawApplyPending: entry?.applyPending,
        nativeUncertain: event.source === 'native-prompt' && !live && (entry?.applyPending || entry?.undoPending),
        canReject: !event.readOnly && !live && event.status === 'pending' && !event.applyPending && !event.persistence && !event.undoPending,
        canUndo: !event.readOnly && !live && event.status === 'applied' && (event.source !== 'character' || isValidCharacterUndoData(event.undoData)) && (event.source !== 'native-prompt' || isValidNativePromptUndoData(event.undoData)) && !_journalUnavailable.has(getChangeJournal(session).find(entry => entry.id === event.id)) && event.reversible && !!event.undoData && !event.undoPending && !event.persistence,
        history: (event.history || []).map(item => item.status),
        });
    });
    const retry = document.getElementById('scp-retry-failed');
    if (retry) retry.onclick = () => {
        if (!currentJournal()) return;
        const ids = new Set(cards.filter(({ row, card }) => !card.hidden && row.kind === 'change' && canRetryChange(row.event, session)).map(({row}) => row.id));
        reviewFailedChanges(session, ids);
    };
    const rows = [...promptRows, ...changeRows].sort((a, b) => b.timestamp - a.timestamp);
    list.replaceChildren();
    const cards = [];
    const objectGroups = new Map();
    const groupKey = row => row.kind === 'prompt'
        ? JSON.stringify(['copilot-prompt', row.event.scope, row.event.targetId])
        : journalObjectId(row.event);
    const groupCounts = new Map();
    for (const row of rows) {
        const key = groupKey(row);
        groupCounts.set(key, (groupCounts.get(key) || 0) + 1);
    }
    const messages = new Map(Array.from(document.getElementById('scp-messages')?.querySelectorAll('.scp-msg') || [], el => [el.dataset.id, el]));
    if (!rows.length) {
        const empty = document.createElement('div'); empty.className = 'scp-journal-empty';
        empty.textContent = 'No proposed changes in this Copilot session.'; list.appendChild(empty);
    }
    for (const row of rows) {
        const card = document.createElement('article'); card.className = 'scp-journal-entry';
        card.dataset.status = row.manualApplyRequested ? 'requested' : row.status;
        const head = document.createElement('div'); head.className = 'scp-journal-entry-head';
        const title = document.createElement('div'); title.className = 'scp-journal-entry-title'; title.textContent = row.target;
        const status = document.createElement('div'); status.className = 'scp-journal-entry-status';
        status.textContent = row.nativeUncertain ? 'Interrupted preset operation' : row.manualApplyRequested ? 'Legacy apply request'
            : row.kind === 'prompt' && isPromptProposalWriteInProgress(session, row.id)
            ? `${row.status} · decision in progress`
            : row.kind === 'change' && (row.claimed || row.rawApplyPending)
            ? `${row.status} · apply in progress`
            : row.persistence === 'unconfirmed' || row.persistence === 'unknown'
            ? `${row.status} · save unconfirmed`
            : row.status === 'applied' && row.history.at(-1) === 'undo-pending' ? 'applied · undo unconfirmed' : row.status;
        head.append(title, status); card.appendChild(head);
        const preview = document.createElement('pre'); preview.className = 'scp-journal-entry-preview'; preview.textContent = row.preview || 'No preview captured.'; card.appendChild(preview);
        const meta = document.createElement('div'); meta.className = 'scp-sp-hint';
        meta.textContent = [row.source || row.kind, row.scope, row.timestamp ? new Date(row.timestamp).toLocaleString() : '', row.manualApplyRequested ? '' : row.history.join(' → ')].filter(Boolean).join(' · '); card.appendChild(meta);
        if (row.reason) { const reason = document.createElement('div'); reason.className = 'scp-journal-entry-reason'; reason.textContent = row.reason; card.appendChild(reason); }
        const actions = document.createElement('div'); actions.className = 'scp-journal-entry-actions';
        const diff = document.createElement('button'); diff.type = 'button'; diff.textContent = 'Diff';
        diff.addEventListener('click', async () => {
            const event = row.event;
            const data = event.undoData || event.diffData;
            diff.disabled = true;
            try {
                let before, after;
                if (row.kind === 'prompt') {
                    const settings = getEffectiveSettings(session);
                    const definition = apiMod?.COPILOT_PROMPT_DEFINITIONS?.find(item => item.id === event.targetId);
                    before = event.beforeText ?? (event.beforeOverride?.present ? event.beforeOverride.value?.text ?? event.beforeOverride.value : definition?.defaultText ?? '');
                    after = event.afterText ?? event.previewText ?? row.preview;
                } else if (data) {
                    before = row.source === 'lorebook' ? data.beforeEntry : data.beforeSettings ?? data.before;
                    after = row.source === 'lorebook' ? data.afterEntry : data.afterSettings ?? data.after;
                } else if (row.status === 'pending') { before = ''; after = row.preview; }
                else throw new Error('Historical Before/After snapshots were not captured for this legacy entry.');
                if(event.historical){before=event.historical.before;after=event.historical.after;}
                if (getCurrentSession() !== session || getSessionActivationToken() !== activationToken) return;
                openTextDiffModal('Historical change: ' + row.target, journalText(before) ?? '', journalText(after) ?? '');
            } catch (error) { diff.title = error.message; toastr.warning(error.message, EXT_DISPLAY); }
            finally { diff.disabled = false; }
        });
        diff.disabled = !!row.event.snapshotExpired;
        actions.appendChild(diff);
        if (row.kind === 'change' && canRetryChange(row.event, session)) {
            const again = document.createElement('button');
            again.type = 'button'; again.textContent = 'Retry';
            again.title = 'Reopen this failed edit for review';
            again.onclick = () => { if (currentJournal()) reviewFailedChanges(session, new Set([row.id])); };
            actions.appendChild(again);
        }
        if (row.sourceMessageId) {
            const message = messages.get(row.sourceMessageId);
            if (message) {
                const jump = document.createElement('button'); jump.type = 'button'; jump.textContent = 'View in chat';
                jump.addEventListener('click', () => {
                    if (getSessionActivationToken() !== activationToken || getCurrentSession() !== session) return;
                    if (row.source === 'native-prompt') {
                        const source = session.messages.find(m => m.id === row.sourceMessageId);
                        const index = source?.swipes?.findIndex((swipe, i) => (swipe.journalId || (i === 0 ? 'original' : null)) === row.sourceSwipeId);
                        if (!(index >= 0)) return;
                        if (index !== (source.swipeIndex || 0)) {
                            navigateSwipe(session, source.id, index - (source.swipeIndex || 0));
                            _renderMsgBodyContent(message, source);
                            updateSwipeBar(message, session, source.id);
                        }
                    }
                    closeChangeJournal(); message.scrollIntoView({ block: 'center' });
                });
                actions.appendChild(jump);
            }
        }
        if (row.canReject) {
            const reject = document.createElement('button'); reject.type = 'button'; reject.textContent = 'Reject';
            reject.addEventListener('click', async () => {
                if (row.kind === 'change' && isChangeProposalOperationLive(getChangeJournal(session).find(event => event.id === row.id))) {
                    reject.disabled = true;
                    reject.title = 'An operation for this proposal is being saved. Wait for its result.';
                    return;
                }
                reject.disabled = true;
                const saved = row.kind === 'prompt' ? await rejectPromptProposalFromJournal(session, row.id) : await transitionChangeProposalEvent(session, row.id, 'rejected');
                if (getCurrentSession() !== session || generation !== _journalGeneration) return;
                if (!saved) { reject.disabled = false; reject.title = 'The session file did not confirm this rejection.'; return; }
                renderSession(session); openChangeJournal();
            });
            actions.appendChild(reject);
        }
        if (row.canUndo) {
            const undo = document.createElement('button'); undo.type = 'button'; undo.textContent = 'Undo';
            undo.addEventListener('click', async () => {
                const approved = await showCustomDialog({ type: 'confirm', title: 'Undo proposed change', message: `Restore the captured prior value for ${row.target}? The value is restored only if the current target still matches the proposal.` });
                if (!approved || getCurrentSession() !== session || getSessionActivationToken() !== activationToken || generation !== _journalGeneration) return;
                const current = captureChangeTargetGuard();
                undo.disabled = true;
                let result;
                if (row.kind === 'prompt') {
                    const promptManager = await import('./ui-prompt-manager.js');
                    result = await promptManager.undoPromptProposalFromJournal(session, row.id);
                }
                else {
                    const operationOwner = {};
                    try {
                        if (!await beginChangeProposalUndo(session, row.id, operationOwner)) result = { status: 'failed', reason: 'The undo intent could not be confirmed in the session file.' };
                        else {
                            const journalEvent = getChangeJournal(session).find(event => event.id === row.id);
                            const adapter = row.source === 'native-prompt' ? data => undoNativePrompt(data, current) : row.source === 'lorebook' ? undoLorebookProposal : row.source === 'character' ? undoCharacterProposal : row.source === 'chat-edit' ? undoChatProposal : null;
                            result = !current() ? { status: 'conflict', reason: 'The active session changed.' } : adapter ? await adapter(journalEvent?.undoData) : { status: 'non-revertible' };
                            const outcome = result.status === 'undone' ? 'undone' : result.status === 'conflict' ? 'undo-conflict' : 'undo-failed';
                            const reason = result.status === 'conflict'
                                ? 'Conflict: the target changed since this proposal was applied. It was left untouched.'
                                : result.status === 'undone' ? '' : result.reason || (result.status === 'unconfirmed' ? 'The target restore may have completed, but its result could not be confirmed.' : 'The target restore failed.');
                            if (!(row.source === 'native-prompt' && result.status === 'unconfirmed') && !await finishChangeProposalUndo(session, row.id, outcome, { reason })) result = { status: 'unconfirmed', reason: 'The target was checked, but the journal could not confirm the undo result.' };
                        }
                    } finally {
                        releaseChangeProposalOperation(session, row.id, operationOwner);
                    }
                }
                if (getCurrentSession() !== session || generation !== _journalGeneration) return;
                if (result.status !== 'undone') {
                    undo.disabled = false;
                    const reason = card.querySelector('.scp-journal-entry-reason') || document.createElement('div');
                    reason.className = 'scp-journal-entry-reason';
                    reason.textContent = result.status === 'conflict' ? 'Conflict: the target changed since this proposal was applied. It was left untouched.' : result.reason || 'Undo could not be confirmed in the session file.';
                    if (!reason.parentNode) card.appendChild(reason);
                    if (row.kind === 'change' && ['conflict', 'failed'].includes(result.status)) { renderSession(session); openChangeJournal(); }
                    return;
                }
                renderSession(session); openChangeJournal();
            });
            actions.appendChild(undo);
        }
        if (actions.childElementCount) card.appendChild(actions);
        const key = groupKey(row);
        if (groupCounts.get(key) > 1) {
            let group = objectGroups.get(key);
            if (!group) {
                const element = document.createElement('details'); element.className = 'scp-journal-group'; element.open = true;
                const summary = document.createElement('summary');
                summary.textContent = `${row.target} · ${groupCounts.get(key)} changes`;
                element.appendChild(summary); list.appendChild(element);
                group = { element, summary, title: row.target, cards: [] }; objectGroups.set(key, group);
            }
            group.element.appendChild(card); group.cards.push(card);
        } else list.appendChild(card);
        cards.push({ row, card });
    }
    const feedback = document.getElementById('scp-journal-status');
    const noMatches = document.createElement('div'); noMatches.className = 'scp-journal-empty'; noMatches.textContent = 'No changes match these filters.';
    filterJournal = () => {
        const q = search?.value.trim().toLowerCase() || '';
        let visible = 0;
        for (const { row, card } of cards) {
            const match = (!source?.value || source.value === 'all' || source.value === (row.source === 'native-prompt' ? 'prompt' : row.source || row.kind)) &&
                (!stateFilter?.value || stateFilter.value === 'all' || stateFilter.value === card.dataset.status) &&
                (!q || [row.target, row.preview, row.source || row.kind].join(' ').toLowerCase().includes(q));
            card.hidden = !match;
            if (match) visible++;
        }
        for (const group of objectGroups.values()) {
            const count = group.cards.filter(card => !card.hidden).length;
            group.element.hidden = !count;
            group.summary.textContent = `${group.title} · ${count} of ${group.cards.length} changes`;
            if (q && count) group.element.open = true;
        }
        if (retry) {
            const count = cards.filter(({row,card}) => !card.hidden && row.kind === 'change' && canRetryChange(row.event, session)).length;
            retry.hidden = !count;
            retry.textContent = 'Retry failed (' + count + ')';
        }
        if (feedback) feedback.textContent = `${session?.name || 'Current session'} · ${visible} of ${rows.length} changes`;
        if (!visible && rows.length && !noMatches.parentNode) list.appendChild(noMatches);
        else if (visible && noMatches.parentNode) noMatches.remove();
    };
    filterJournal();
    modal.style.display = 'flex';
    if (uiWinMod) uiWinMod.bringWindowToFront(modal);
    if (firstOpen) search?.focus();
}

export function updateMsgCount(session) {
    const revision = ++_tokenCalcRevision;
    const el = document.getElementById('scp-msg-count');
    if (el) el.textContent = session ? `${session.messages.length} msgs` : '';
    if (!session) { const token = document.getElementById('scp-token-count'); if (token) token.textContent = ''; }

    const tel = document.getElementById('scp-token-count');
    if (!tel || !session) return;

    clearTimeout(_tokenCalcTid);
    _tokenCalcTid = setTimeout(() => {
        if (_isTokenCalculating) { _pendingTokenCalc = true; return; }

        const runCalc = async () => {
            _isTokenCalculating = true;
            try {
                const settings = getEffectiveSettings();
                const currentInput = document.getElementById('scp-input')?.value || '';

                if (apiMod && apiMod.assembleMessages && apiMod.estimateTokens) {
                    try {
                        const tempSess = { ...session, messages: [...session.messages] };
                        if (currentInput.trim() || state.pendingAttachments?.length) {
                            tempSess.messages.push({
                                id: 'tmp',
                                role: 'user',
                                content: currentInput,
                                timestamp: Date.now(),
                                attachments: state.pendingAttachments || []
                            });
                        }
                        const builtMsgs = await apiMod.assembleMessages(tempSess, settings, null, null, { previewState: {} });
                        const fullText = builtMsgs.map(m => Array.isArray(m.content) ? m.content.filter(p => p?.type === 'text').map(p => p.text || '').join('\n') : (m.content || '')).join('\n');
                        const tokens = await apiMod.estimateTokens(fullText, { localOnly: true });
                        const node = document.getElementById('scp-token-count');
                        if (node && revision === _tokenCalcRevision && getCurrentSession()?.id === session.id) node.textContent = `~${tokens} tkns`;
                        return;
                    } catch (e) {
                        console.warn('ST-Copilot: Exact token calculation failed, falling back', e);
                    }
                }

                const ctx = SillyTavern.getContext();
                const incHidden = !!settings.includeHiddenMessages;

                let totalChars = (settings.systemPrompt || DEFAULT_SYSTEM_PROMPT).length;

                const depth = Math.max(0, parseInt(settings.contextDepth) || 0);
                const chat = ctx.chat || [];
                let chatSlice = [];
                try {
                    const sess = getCurrentSession();
                    const picked = sess?.pickedChatIndices;
                    if (picked && picked.length > 0) {
                        chatSlice = picked.filter(i => i >= 0 && i < chat.length).map(i => chat[i]);
                    } else if (depth > 0) {
                        chatSlice = chat.slice(-depth);
                    }
                } catch(_) {
                    if (depth > 0) chatSlice = chat.slice(-depth);
                }

                for (const m of chatSlice) {
                    if (!incHidden && (m.is_system || m.is_hidden || m.extra?.is_hidden || m.extra?.sc_ghosted)) continue;
                    totalChars += (m.mes || '').length;
                }

                const limit = Math.max(1, parseInt(settings.localHistoryLimit) || 50);
                for (const m of session.messages.slice(-limit)) {
                    totalChars += (m.content || '').length;
                }

                totalChars += currentInput.length;
                const count = Math.ceil(totalChars / 3.5);
                const node = document.getElementById('scp-token-count');
                if (node && revision === _tokenCalcRevision && getCurrentSession()?.id === session.id) node.textContent = `~${count} tkns`;
            } finally {
                _isTokenCalculating = false;
                if (_pendingTokenCalc) { _pendingTokenCalc = false; updateMsgCount(getCurrentSession()); }
            }
        };
        runCalc();
    }, 400);
}

export function updateDepthSlidersMax() {
    const ctx = SillyTavern.getContext();
    const chat = ctx.chat || window.chat ||[];
    const maxVal = Math.max(1, chat.length);

    if (state.lastChatLen === -1) {
        state.lastChatLen = maxVal;
    }

    const s = getSettings();
    const sess = getCurrentSession();
    let settingsChanged = false;
    let sessionChanged = false;

    const globalDepth = parseInt(s.contextDepth) || 0;
    if (globalDepth >= state.lastChatLen && maxVal > state.lastChatLen) {
        s.contextDepth = maxVal;
        settingsChanged = true;
    }

    if (sess && sess.overrides && sess.overrides.contextDepth !== undefined) {
        const ovDepth = parseInt(sess.overrides.contextDepth) || 0;
        if (ovDepth >= state.lastChatLen && maxVal > state.lastChatLen) {
            sess.overrides.contextDepth = maxVal;
            sessionChanged = true;
        }
    }

    if (settingsChanged) {
        saveSettings();
    }
    if (sessionChanged) {
        saveSessionsToMetadata();
    }

    state.lastChatLen = maxVal;
    const eff = getEffectiveSettings();

    const sliders =[
        { id: 'scp-depth-slider', valId: 'scp-depth-val', setting: s.contextDepth },
        { id: 'scp-sp-depth-slider', valId: 'scp-sp-depth-val', setting: s.contextDepth },
        { id: 'scp-sp-ov-depth-slider', valId: 'scp-sp-ov-depth-val', setting: eff.contextDepth }
    ];

    sliders.forEach(item => {
        const el = document.getElementById(item.id);
        if (el) {
            if (parseInt(el.max) !== maxVal) el.max = maxVal;
            const renderVal = Math.min(maxVal, parseInt(item.setting ?? 15));
            el.value = renderVal;
            const valEl = document.getElementById(item.valId);
            if (valEl) valEl.textContent = renderVal;
        }
    });
}

// ─── Chat search ───────────────────────────────────────────────────────────

export function openSearch() {
    _dbgAdd('SEARCH_TOGGLE', { state: 'open' });
    state.searchOpen = true;
    const bar = document.getElementById('scp-search-bar');
    if (bar) {
        bar.classList.add('scp-search-open');
        requestAnimationFrame(() => {
            const inp = document.getElementById('scp-search-input');
            if (inp) { inp.focus(); inp.select(); }
        });
    }
    document.getElementById('scp-search-btn')?.classList.add('active');
}

export function closeSearch() {
    _dbgAdd('SEARCH_TOGGLE', { state: 'close' });
    state.searchOpen = false;
    state.searchWholeWord = false;
    document.getElementById('scp-search-bar')?.classList.remove('scp-search-open');
    document.getElementById('scp-search-btn')?.classList.remove('active');
    document.getElementById('scp-search-word')?.classList.remove('active');
    clearSearchHighlights();
    state.searchMatches = [];
    state.searchIdx = -1;
    const inp = document.getElementById('scp-search-input');
    if (inp) inp.value = '';
    state.searchQuery = '';
    updateSearchCount();
}

export function clearSearchHighlights() {
    const marks = document.querySelectorAll('#scp-messages mark.scp-search-hl');
    if (!marks.length) return;
    const parents = new Set();
    marks.forEach(m => {
        const p = m.parentNode;
        if (!p) return;
        p.replaceChild(document.createTextNode(m.textContent), m);
        parents.add(p);
    });
    parents.forEach(p => p.normalize());
}

export function updateSearchCount() {
    const el = document.getElementById('scp-search-count');
    if (!el) return;
    el.textContent = (state.searchMatches.length && state.searchQuery)
        ? `${state.searchIdx + 1}/${state.searchMatches.length}`
        : '';
}

export function _applyHighlightsInRoot(root) {
    const lq = state.searchQuery.toLowerCase();
    let regex = null;
    if (state.searchWholeWord) {
        try { regex = new RegExp(`\\b${lq.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'); } catch(_) {}
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const p = node.parentElement;
            if (!p) return NodeFilter.FILTER_REJECT;
            if (p.closest('.scp-msg-actions,.scp-msg-meta,.scp-msg-avatar,.scp-reasoning-summary,.scp-search-hl'))
                return NodeFilter.FILTER_REJECT;
            if (!p.closest('.scp-msg-body')) return NodeFilter.FILTER_REJECT;
            if (regex) {
                regex.lastIndex = 0;
                const hit = regex.test(node.nodeValue);
                regex.lastIndex = 0;
                return hit ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
            return node.nodeValue.toLowerCase().includes(lq)
                ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
    });
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);

    const newMarks = [];

    try {
        for (const node of textNodes) {
            const text = node.nodeValue;
            const frag = document.createDocumentFragment();
            let lastIndex = 0;

            if (regex) {
                regex.lastIndex = 0;
                let match;
                while ((match = regex.exec(text)) !== null) {
                    if (match.index > lastIndex) frag.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
                    const mark = document.createElement('mark');
                    mark.className = 'scp-search-hl';
                    mark.textContent = match[0];
                    frag.appendChild(mark);
                    newMarks.push(mark);
                    lastIndex = match.index + match[0].length;
                }
            } else {
                const lower = text.toLowerCase();
                let idx = lower.indexOf(lq, 0);
                if (idx === -1) continue;
                while (idx !== -1) {
                    if (idx > lastIndex) frag.appendChild(document.createTextNode(text.slice(lastIndex, idx)));
                    const mark = document.createElement('mark');
                    mark.className = 'scp-search-hl';
                    mark.textContent = text.slice(idx, idx + state.searchQuery.length);
                    frag.appendChild(mark);
                    newMarks.push(mark);
                    lastIndex = idx + state.searchQuery.length;
                    idx = lower.indexOf(lq, lastIndex);
                }
            }

            if (lastIndex === 0) continue;
            if (lastIndex < text.length) frag.appendChild(document.createTextNode(text.slice(lastIndex)));
            node.parentNode.replaceChild(frag, node);
        }
    } catch (e) {
        _dbgAdd('SEARCH_HIGHLIGHT_DOM_CORRUPTION', { error: e.message });
    }

    return newMarks;
}

export function performSearch() {
    clearSearchHighlights();
    state.searchMatches = [];
    state.searchIdx = -1;
    const q = state.searchQuery.trim();
    if (!q) { updateSearchCount(); return; }
    const container = document.getElementById('scp-messages');
    if (!container) return;
    state.searchMatches = _applyHighlightsInRoot(container);

    _dbgAdd('SEARCH_QUERY_EXECUTE', { query: state.searchQuery, wholeWord: state.searchWholeWord, matches: state.searchMatches.length });

    if (state.searchMatches.length) {
        state.searchIdx = 0;
        state.searchMatches[0].classList.add('scp-search-current');
        state.searchMatches[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    updateSearchCount();
}

export function navigateSearch(dir) {
    if (!state.searchMatches.length) return;
    state.searchMatches[state.searchIdx]?.classList.remove('scp-search-current');
    state.searchIdx = (state.searchIdx + dir + state.searchMatches.length) % state.searchMatches.length;
    const cur = state.searchMatches[state.searchIdx];
    cur.classList.add('scp-search-current');
    cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
    updateSearchCount();
}

// ─── Chat Picker ───────────────────────────────────────────────

export function getPickedChatIndices() {
    try { return getCurrentSession().pickedChatIndices || []; } catch(_) { return []; }
}

export function setPickedChatIndices(indices) {
    try {
        const sess = getCurrentSession();
        sess.pickedChatIndices = [...indices].sort((a, b) => a - b);
        saveSessionsToMetadata();
        updatePickBtnState();
        updateMsgCount(sess);
    } catch(_) {}
}

export function updatePickBtnState() {
    const picked = getPickedChatIndices();
    const btn = document.getElementById('scp-pick-btn');
    const badge = document.getElementById('scp-pick-badge');
    const isActive = picked.length > 0;
    btn?.classList.toggle('active', isActive);
    if (badge) { badge.style.display = isActive ? '' : 'none'; badge.textContent = picked.length; }
    const depthSlider = document.getElementById('scp-depth-slider');
    const depthVal = document.getElementById('scp-depth-val');
    depthSlider?.classList.toggle('scp-slider-overridden', isActive);
    depthVal?.classList.toggle('scp-depth-val-overridden', isActive);
}

let _pickerLastIdx = -1;

export function openChatPicker() {
    const overlay = document.getElementById('scp-picker-overlay');
    if (!overlay) return;
    _dbgAdd('PICKER_OPEN');
    if (uiWinMod) uiWinMod.applyCustomTheme(getSettings().customTheme || THEME_PRESETS.default);
    _pickerLastIdx = -1;
    renderPickerMessages();
    overlay.style.display = 'flex';
    if (uiWinMod) uiWinMod.bringWindowToFront(overlay);
}

export function closeChatPicker() {
    _dbgAdd('PICKER_CLOSE');
    const overlay = document.getElementById('scp-picker-overlay');
    if (overlay) overlay.style.display = 'none';
}

export function renderPickerMessages() {
    const body = document.getElementById('scp-picker-body');
    if (!body) return;
    const ctx = SillyTavern.getContext();
    const msgs = ctx.chat || [];
    const pickedSet = new Set(getPickedChatIndices());
    const charInfo = getCharInfo();

    body.innerHTML = '';
    if (!msgs.length) {
        body.innerHTML = '<div style="padding:24px;text-align:center;color:var(--scp-text-muted)">No messages in current chat</div>';
        _updatePickerCountEl(0);
        return;
    }

    const frag = document.createDocumentFragment();
    msgs.forEach((msg, idx) => {
        const isUser = msg.is_user;
        const name = isUser ? (ctx.name1 || 'User') : (msg.name || charInfo?.name || 'Character');
        const isSelected = pickedSet.has(idx);
        const row = document.createElement('div');
        row.className = `scp-picker-row${isSelected ? ' selected' : ''}${isUser ? ' user' : ''}`;
        row.dataset.idx = idx;

        const cb = document.createElement('div');
        cb.className = `scp-picker-cb${isSelected ? ' checked' : ''}`;

        const meta = document.createElement('div');
        meta.className = 'scp-picker-meta';

        const idxEl = document.createElement('span');
        idxEl.className = 'scp-picker-idx';
        idxEl.textContent = `#${idx}`;

        const nameEl = document.createElement('span');
        nameEl.className = 'scp-picker-name';
        nameEl.textContent = name;

        meta.appendChild(idxEl);
        meta.appendChild(nameEl);

        const textEl = document.createElement('div');
        textEl.className = 'scp-picker-text';
        const raw = (msg.mes || '').replace(/<[^>]+>/g, '').trim();
        const s2 = getSettings();
        const firstLines = Math.max(1, parseInt(s2.pickerPreviewLines) || 1);
        const lastLines = Math.max(0, parseInt(s2.pickerPreviewLastLines) || 0);
        let preview = '';
        if (lastLines > 0) {
            const allLines = raw.split('\n');
            const head = allLines.slice(0, firstLines).join('\n');
            const tail = allLines.length > firstLines
                ? allLines.slice(-lastLines).join('\n')
                : '';
            preview = tail && tail !== head ? head + '\n…\n' + tail : head;
        } else {
            preview = raw.split('\n').slice(0, firstLines).join('\n');
            if (preview.length < raw.length) preview += ' …';
        }
        textEl.textContent = preview;

        const infoCol = document.createElement('div');
        infoCol.className = 'scp-picker-info-col';
        infoCol.appendChild(meta);
        infoCol.appendChild(textEl);

        row.appendChild(cb);
        row.appendChild(infoCol);
        const pin=document.createElement('button');
        pin.type='button'; pin.className='scp-action-btn scp-picker-pin'; pin.dataset.index=String(idx);
        syncPinButton(pin, !!roleplayContextPin(msg));
        pin.addEventListener('click',event=>{
            event.stopPropagation();
            const pinned=toggleRoleplayPin(idx);
            syncPinButton(pin, !!pinned);
            toastr.success(pinned ? 'Message pinned to Copilot context.' : 'Message unpinned.');
        });
        row.appendChild(pin);

        row.addEventListener('click', e => {
            const curIdx = parseInt(row.dataset.idx);
            const curMsg = msgs[curIdx];

            if (e.ctrlKey || e.metaKey) {
                _dbgAdd('PICKER_SHORTCUT_TRIGGERED', { type: 'ctrl' });
                const targetState = !row.classList.contains('selected');
                body.querySelectorAll('.scp-picker-row').forEach(r => {
                    const ri = parseInt(r.dataset.idx);
                    const rm = msgs[ri];
                    if (rm && rm.is_user === curMsg.is_user && rm.name === curMsg.name) {
                        r.classList.toggle('selected', targetState);
                        r.querySelector('.scp-picker-cb')?.classList.toggle('checked', targetState);
                    }
                });
            } else if (e.altKey) {
                 _dbgAdd('PICKER_SHORTCUT_TRIGGERED', { type: 'alt' });
                const targetState = !row.classList.contains('selected');
                body.querySelectorAll('.scp-picker-row').forEach(r => {
                    const ri = parseInt(r.dataset.idx);
                    const rm = msgs[ri];
                    if (rm && !(rm.is_user === curMsg.is_user && rm.name === curMsg.name)) {
                        r.classList.toggle('selected', targetState);
                        r.querySelector('.scp-picker-cb')?.classList.toggle('checked', targetState);
                    }
                });
            } else if (e.shiftKey && _pickerLastIdx >= 0) {
                _dbgAdd('PICKER_SHORTCUT_TRIGGERED', { type: 'shift' });
                const lo = Math.min(_pickerLastIdx, curIdx);
                const hi = Math.max(_pickerLastIdx, curIdx);
                const targetState = !row.classList.contains('selected');
                body.querySelectorAll('.scp-picker-row').forEach(r => {
                    const ri = parseInt(r.dataset.idx);
                    if (ri >= lo && ri <= hi) {
                        r.classList.toggle('selected', targetState);
                        r.querySelector('.scp-picker-cb')?.classList.toggle('checked', targetState);
                    }
                });
            } else {
                const sel = row.classList.toggle('selected');
                _dbgAdd('PICKER_TOGGLE_SINGLE', { idx: curIdx, state: sel });
                cb.classList.toggle('checked', sel);
                _pickerLastIdx = curIdx;
            }
            _updatePickerCountEl();
        });

        frag.appendChild(row);
    });
    body.appendChild(frag);
    _updatePickerCountEl(pickedSet.size);
    const firstSel = body.querySelector('.scp-picker-row.selected');
    if (firstSel) setTimeout(() => firstSel.scrollIntoView({ block: 'center' }), 50);
}

export function _updatePickerCountEl(count) {
    const el = document.getElementById('scp-picker-count');
    if (!el) return;
    const n = count !== undefined ? count : document.querySelectorAll('#scp-picker-body .scp-picker-row.selected').length;
    el.textContent = `${n} selected`;
}

export function setupChatPickerListeners() {
    const overlay = document.getElementById('scp-picker-overlay');
    if (!overlay) return;

    let _mouseDownTarget = null;
    overlay.addEventListener('mousedown', e => { _mouseDownTarget = e.target; });
    overlay.addEventListener('click', e => { if (e.target === overlay && _mouseDownTarget === overlay) closeChatPicker(); });

    document.getElementById('scp-picker-close')?.addEventListener('click', closeChatPicker);

    document.getElementById('scp-picker-all')?.addEventListener('click', () => {
        document.querySelectorAll('#scp-picker-body .scp-picker-row').forEach(r => {
            r.classList.add('selected');
            r.querySelector('.scp-picker-cb')?.classList.add('checked');
        });
        _updatePickerCountEl();
    });

    document.getElementById('scp-picker-invert')?.addEventListener('click', () => {
        document.querySelectorAll('#scp-picker-body .scp-picker-row').forEach(r => {
            const s = r.classList.toggle('selected');
            r.querySelector('.scp-picker-cb')?.classList.toggle('checked', s);
        });
        _updatePickerCountEl();
    });

    document.getElementById('scp-picker-clear')?.addEventListener('click', () => {
        document.querySelectorAll('#scp-picker-body .scp-picker-row').forEach(r => {
            r.classList.remove('selected');
            r.querySelector('.scp-picker-cb')?.classList.remove('checked');
        });
        _updatePickerCountEl();
    });

    document.getElementById('scp-picker-apply')?.addEventListener('click', () => {
        const rows = document.querySelectorAll('#scp-picker-body .scp-picker-row');
        const indices = [];
        rows.forEach(r => { if (r.classList.contains('selected')) indices.push(parseInt(r.dataset.idx)); });
        _dbgAdd('PICKER_APPLY', { count: indices.length });
        setPickedChatIndices(indices);
        closeChatPicker();
    });
}

// ─── Generation state ─────────────────────────────────────────────────────

export function setGeneratingState(on) {
    const bar = document.getElementById('scp-thinking-bar'), sendBtn = document.getElementById('scp-send-btn'),
          input = document.getElementById('scp-input'), regenBtn = document.getElementById('scp-regen-btn');
    if (bar) {
        bar.style.display = on ? 'flex' : 'none';
        if (on) {
            const t = document.getElementById('scp-thinking-text');
            if (t) t.textContent = 'Thinking…';
        }
    }
    if (sendBtn) sendBtn.disabled = on;
    if (input) input.disabled = on;
    if (regenBtn) regenBtn.disabled = on;
    if (!on) {
        _refreshContinueBtns();
        _refreshSwipeBars(getCurrentSession());
    }
}

export function formatGenerationErrorText(err) {
    let errorSummary = err?.message || String(err);
    const formatErrorPart = (e) => {
        if (e instanceof Error) {
            const header = `${e.name || 'Error'}: ${e.message || String(e)}`;
            const stack = typeof e.stack === 'string' ? e.stack.trim() : '';
            if (!stack) return header;
            const firstLine = stack.split('\n')[0];
            return stack.startsWith(header) || (e.message && firstLine.includes(e.message))
                ? stack
                : `${header}\n${stack}`;
        }
        if (typeof e === 'object' && e !== null) {
            try { return JSON.stringify(e, null, 2); } catch (_) { return String(e); }
        }
        return String(e);
    };

    let fullError = '';
    if (err instanceof Error) {
        fullError = formatErrorPart(err);
        let cause = err.cause;
        let depth = 0;
        while (cause && depth < 5) {
            fullError += '\n\n--- CAUSE ---\n' + formatErrorPart(cause);
            cause = cause instanceof Error ? cause.cause : null;
            depth++;
        }
    } else if (typeof err === 'object' && err !== null) {
        errorSummary = err.message || err.error?.message || 'API or Network Error';
        fullError = `${errorSummary}\n${formatErrorPart(err)}`;
    } else {
        fullError = String(err);
    }

    if (typeof window !== 'undefined' && window.last_api_error && !errorSummary.includes('userStopped')) {
        fullError += '\n\n--- ST LAST API ERROR ---\n' + (typeof window.last_api_error === 'object' ? JSON.stringify(window.last_api_error, null, 2) : String(window.last_api_error));
    }

    return { errorSummary, fullError };
}

export function showGenerationError(err) {
    const { errorSummary, fullError } = formatGenerationErrorText(err);
    const copySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
    const checkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    const dlSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;

    showCustomDialog({
        type: 'alert',
        title: 'Generation Error',
        htmlMessage: `
            <div class="scp-gen-err-summary">${escHtml(errorSummary)}</div>
            <div class="scp-gen-err-hint">
                Copy the technical details below and download the Debug Log to report the issue:
            </div>
            <textarea class="scp-gen-err-text" readonly onclick="this.select()">${escHtml(fullError)}</textarea>
            <div class="scp-gen-err-actions">
                <button type="button" class="scp-gen-err-btn scp-gen-err-copy">${copySvg}<span>Copy Error</span></button>
                <button type="button" class="scp-gen-err-btn scp-gen-err-dbg">${dlSvg}<span>Download Debug Log</span></button>
            </div>
        `,
        onRender(overlay) {
            const copyBtn = overlay.querySelector('.scp-gen-err-copy');
            const dbgBtn = overlay.querySelector('.scp-gen-err-dbg');
            let copyTimer = null;
            copyBtn?.addEventListener('click', () => {
                copyText(fullError);
                copyBtn.classList.add('copied');
                copyBtn.innerHTML = `${checkSvg}<span>Copied!</span>`;
                if (copyTimer) clearTimeout(copyTimer);
                copyTimer = setTimeout(() => {
                    copyBtn.classList.remove('copied');
                    copyBtn.innerHTML = `${copySvg}<span>Copy Error</span>`;
                }, 1500);
            });
            dbgBtn?.addEventListener('click', () => {
                dbgDownload();
            });
        },
    });
}

// ─── Chat Events (SillyTavern) ──────────────────────────────────────────────

export async function onChatChanged() {
    closeChangeJournal();
    if (!isBucketForCurrentChat()) renderSession(null);
    // CHAT_CHANGED also fires for the chat that is already open: only a real chat switch aborts generation.
    if (state.generating && !isBucketForCurrentChat()) {
        const owner = state.generationOwner, controller = state.abortController;
        controller?.abort();
        if (state.generationOwner === owner) {
            if (state.abortController === controller) state.abortController = null;
            state.generating = false;
            state.generationOwner = null;
            cancelStreamRender();
            setGeneratingState(false);
        }
    }
    state.lastChatLen = -1;

    // clean cache
    if (uiWdgMod) uiWdgMod.closeFavoritesPanel();

    const badge = document.getElementById('scp-char-badge');
    if (badge) {
        const ctx = SillyTavern.getContext(); const char = ctx.characters?.[ctx.characterId];
        if (char) { badge.textContent = char.name; badge.style.display = ''; }
        else { badge.style.display = 'none'; }
    }

    await initChatBucket();

    if (uiSetMod) {
        uiSetMod.autoLoadBoundProfile();
        uiSetMod.updateSessionOverrideIndicator();
    }
    if (featCharUiMod) {
        featCharUiMod.refreshAltGreetingsPickers();
    }
    if (uiWdgMod) {
        uiWdgMod.renderQuickPromptsBar();
    }

    updateDepthSlidersMax();
    updatePickBtnState();
}

export function toggleSearchWholeWord() {
    state.searchWholeWord = !state.searchWholeWord;
    document.getElementById('scp-search-word')?.classList.toggle('active', state.searchWholeWord);
    if (state.searchQuery.trim()) performSearch();
}

export function setupDepthClickEdit() {
    const valEl = document.getElementById('scp-depth-val'); if (!valEl) return;

    const newEl = valEl.cloneNode(true);
    valEl.replaceWith(newEl);

    newEl.addEventListener('click', () => {
        const cur = getSettings().contextDepth;
        const input = document.createElement('input');
        input.type = 'number'; input.className = 'scp-depth-input';
        input.value = cur; input.min = 0;

        newEl.replaceWith(input);
        input.focus(); input.select();

        let isCommitted = false;
        const commit = () => {
            if (isCommitted || !input.parentNode) return;
            isCommitted = true;

            const val = Math.max(0, parseInt(input.value) || 0);
            getSettings().contextDepth = val; saveSettings();

            updateDepthSlidersMax();
            import('./ui-settings.js').then(m => m.syncOverlayUI('contextDepth', val));

            const span = document.createElement('span');
            span.className = 'scp-depth-val scp-depth-clickable'; span.id = 'scp-depth-val';
            span.title = 'Click to enter exact value'; span.textContent = val;

            input.parentNode.replaceChild(span, input);
            setupDepthClickEdit();

            const slider = document.getElementById('scp-depth-slider');
            if (slider) { slider.value = val; }
            updateMsgCount(getCurrentSession());
        };
        input.addEventListener('blur', commit);
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { e.preventDefault(); commit(); }
        });
    });
}

let _searchHotkeyHandler = null;

export function setupSearchHotkey() {
    if (_searchHotkeyHandler) document.removeEventListener('keydown', _searchHotkeyHandler, true);
    _searchHotkeyHandler = null;
    const s = getSettings();
    if (!s.enabled || !s.searchHotkeyEnabled || !s.searchHotkey) return;

    const parts = s.searchHotkey.toLowerCase().split('+').map(p => p.trim());
    const key = parts[parts.length - 1];
    const needAlt = parts.includes('alt');
    const needCtrl = parts.includes('ctrl') || parts.includes('control');
    const needShift = parts.includes('shift');
    const needMeta = parts.includes('meta') || parts.includes('cmd');

    _searchHotkeyHandler = e => {
        if (e.key.toLowerCase() !== key) return;
        if (needAlt !== e.altKey || needCtrl !== e.ctrlKey || needShift !== e.shiftKey || needMeta !== e.metaKey) return;

        if (!state.copilotActive) return;

        const win = document.getElementById('scp-window');
        if (!win || win.style.display === 'none') return;

        const overlays = ['scp-pm-modal', 'scp-journal-modal', 'scp-storage-modal', 'scp-lb-overlay', 'scp-settings-overlay', 'scp-picker-overlay', 'scp-diff-modal', 'scp-changelog-modal'];
        for (const id of overlays) {
            const el = document.getElementById(id);
            if (el && el.style.display !== 'none' && el.style.display !== '') return;
        }
        if (document.querySelector('.scp-dialog-overlay.visible')) return;

        e.preventDefault();
        e.stopPropagation();
        if (state.searchOpen) { document.getElementById('scp-search-input')?.focus(); }
        else openSearch();
    };
    document.addEventListener('keydown', _searchHotkeyHandler, true);
}
