import { compactSnapshots } from './feature-journal-policy.js';
import { EXT_DISPLAY, DEFAULT_MEMORY_PROMPT, MEMORY_FORMAT_BLOCK } from '../constants.js';
import { getSettings, saveSettings, getCurrentSession, getBindingKey, getChangeJournal, recordChangeProposalEvent, persistLocalJournalNow, getChatStorageIdentity, getSessionActivationToken, expandReadOnlyPromptMacros } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { escHtml, showCustomDialog } from '../utils/util-dom.js';
import { _ensureWrapped, promptHash } from '../utils/util-text.js';
import { canonical, clone, el, action, input, field, toggle, modal, select } from '../ui/ui-expansion.js';
import { multiSelectDropdown } from '../ui/ui-multi-select.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { createId } from '../utils/util-id.js';
import { I } from '../constants.js';
import { iconSvg } from '../ui/ui-icons.js';
import { createProposalTemplate, createProposalItemTemplate, populateProposalItemMeta } from '../ui/ui-proposal-template.js';
import { selectionFor } from '../ui/ui-proposal-review.js';

export function genMemoryId() {
    return 'mem_' + createId();
}

export function getMemories() {
    const s = getSettings();
    if (!s.memories || typeof s.memories !== 'object') s.memories = {};
    return s.memories;
}

export function getVisibleMemories() {
    expireTemporaryMemories();
    const { charId, chatId } = getBindingKey();
    const sessionId = getCurrentSession()?.id;
    const all = Object.values(getMemories());

    const debugDump = {
        currentContext: { charId, chatId, sessionId },
        totalStored: all.length,
        itemsProcessed: []
    };

    return all.filter(m => {
        if (m.disabled) return false;
        if (m.scope === 'global') return true;
        if (m.scope === 'character') return m.charId === charId;
        if (m.scope === 'chat') return m.charId === charId && m.chatId === chatId;
        if (m.scope === 'session') return m.charId === charId && m.chatId === chatId && m.sessionId === sessionId;
        return m.charId === charId; // fallback
    });
}

export function addMemory(key, value, scope = 'character', options = {}) {
    if(options.actor==='ai'&&getSettings().requireMemoryApproval)throw new Error('Memory approval is required. Submit a memory proposal.');
    const { charId, chatId } = getBindingKey();
    const ctx = SillyTavern.getContext();
    const charName = ctx.characters?.[charId]?.name || charId || 'Unknown Character';
    const chatName = chatId || 'Unknown Chat';
    const sessionObj = getCurrentSession();
    const sessionId = sessionObj?.id;
    const sessionName = sessionObj?.name || sessionId || 'Unknown Session';

    const id = genMemoryId();
    const memory = {
        id, key: key.trim(), value: value.trim(),
        createdAt: Date.now(),
        scope: ['global', 'character', 'chat', 'session'].includes(scope) ? scope : 'character',
        charId, charName,
        chatId, chatName,
        sessionId, sessionName,
        disabled: false, actor: options.actor || 'user', sourceMessageId: options.sourceMessageId || null,
        locked: !!options.locked,
        ...(Number.isInteger(options.ttlMessages)&&options.ttlMessages>0?{temporary:true,expiryChat:memoryClockKey(),expiresAtCount:memoryClock()+options.ttlMessages,ttlMessages:options.ttlMessages}:{})
    };
    auditMemoryChange(null,memory,options);
    getMemories()[id] = memory;
    saveSettings();
    updateMemoryDot();
    return id;
}

export function updateMemory(id, key, value, options = {}) {
    if(options.actor==='ai'&&getSettings().requireMemoryApproval)throw new Error('Memory approval is required. Submit a memory proposal.');
    const mem = getMemories()[id];
    if (!mem) return;
    if(options.actor==='ai'&&mem.locked)throw new Error('This memory is locked by the user.');
    const next={...structuredClone(mem),...options.patch,key:key.trim(),value:value.trim(),updatedAt:Date.now()};
    auditMemoryChange(mem,next,options);
    Object.assign(mem,next);
    saveSettings();
}

export function deleteMemory(id, options = {}) {
    if(options.actor==='ai'&&getSettings().requireMemoryApproval)throw new Error('Memory approval is required. Submit a memory proposal.');
    _dbgAdd('MEM_DELETE', { id });
    const memory=getMemories()[id];if(!memory)return;
    if(options.actor==='ai'&&memory.locked)throw new Error('This memory is locked by the user.');
    auditMemoryChange(memory,null,options);
    delete getMemories()[id];
    saveSettings();
    updateMemoryDot();
}

export function clearAllMemories() {
    _dbgAdd('MEM_CLEAR_ALL');
    for(const id of Object.keys(getMemories()))deleteMemory(id);
    saveSettings();
    updateMemoryDot();
}

export function updateMemoryDot() {
    const has = Object.keys(getMemories()).length > 0;
    document.getElementById('scp-sp-memory-dot')?.style.setProperty('display', has ? '' : 'none');
}

export function buildMemoryContextBlock(settings) {
    const s = settings || getSettings();
    if (!s.memoryEnabled || !s.memoryInject) return '';
    const mems = getVisibleMemories();
    if (!mems.length) return '';

    const lines = mems.map(m => `- [${m.scope.toUpperCase()}]${m.locked?'[LOCKED — AI must preserve]':''}${m.temporary?'[TEMPORARY]':''}[${m.key}]: ${m.value}`).join('\n');
    return `\n\n<persistent_memory>\nThese are facts about the user that you should remember and reference when relevant:\n${lines}\n</persistent_memory>`;
}

export function buildMemoryAIInstructions(settings, { previewState = null } = {}) {
    const s = settings || getSettings();
    if (!s.memoryEnabled) return '';
    const rawPrompt = s.memoryManagePrompt
        ? expandReadOnlyPromptMacros(s.memoryManagePrompt, { settings: s, previewState })
        : DEFAULT_MEMORY_PROMPT;

    const mems = getVisibleMemories();
    let memsText = 'None';
    if (mems.length > 0) {
        const grouped = {};
        for (const m of mems) {
            if (!grouped[m.scope]) grouped[m.scope] = [];
            grouped[m.scope].push(`"${m.key}"`);
        }
        memsText = Object.entries(grouped)
            .map(([scope, keys]) => `- ${scope.toUpperCase()}: "${keys.join('", ')}`)
            .join('\n');
    }

    const finalPrompt = rawPrompt
        .replace('{{memory_format}}', MEMORY_FORMAT_BLOCK)
        .replace('{{current_memories}}', memsText);

    const policy=`\nMemory policy: ${s.requireMemoryApproval?'Every AI memory add/edit/delete/consolidation is a proposal requiring user approval. Pending proposals are not saved memories.':'AI memory updates may apply automatically.'} Locked memories cannot be modified or deleted by AI. Use ttl_messages (positive integer) for temporary memories; their expiration is automatic. Keep scopes unchanged unless requested. To consolidate duplicates use {"action":"consolidate","scope":"character","keys":["key 1","key 2"],"reason":"why related"} in a memory-update array. Consolidation preserves all unique lines and requires identical ownership and expiration.\n`;
    return '\n\n' + _ensureWrapped(finalPrompt + '\n<memory_policy>' + policy + '</memory_policy>', 'memory_system');
}

export function parseMemoryBlockFromText(text) {
    const re = new RegExp('```memory-update\\s*([\\s\\S]*?)```', 'i');
    const m = text.match(re);
    if (!m) return null;
    try { return JSON.parse(m[1].trim()); } catch(_) {}
    try { const fixed = m[1].trim().replace(/,\s*]/g, ']').replace(/,\s*}/g, '}'); return JSON.parse(fixed); }
    catch(_) {
        _dbgAdd('MEM_AI_UPDATE_BLOCK_FAILED', { raw: m[1] });
        return null;
    }
}

export function stripMemoryBlock(text) {
    return text.replace(/```memory-update[\s\S]*?```/gi, '').trim();
}

export function processMemoryUpdates(text, msgId) {
    const s = getSettings();
    if (!s.memoryEnabled) return;
    const changes = parseMemoryBlockFromText(text);
    if (!changes?.length) return;
    return processMemoryChangeList(changes,msgId);
}

export function processMemoryChangeList(changes,msgId) {
    const s=getSettings();if(!s.memoryEnabled)return;
    if(s.requireMemoryApproval){
        stageMemoryProposals(changes,msgId);return;
    }
    const applied = [];
    for (const ch of changes) {
        if(ch.action==='consolidate'){
            const entry=stageMemoryConsolidation(ch,msgId);if(entry){applyMemoryProposal(entry);applied.push({action:'update',key:entry.target,value:'Consolidated duplicate memories'});}continue;
        }
        if (ch.action === 'add' && ch.key && ch.value) {
            const targetScope = ['global', 'character', 'chat', 'session'].includes(ch.scope) ? ch.scope : 'character';
            const mem = getVisibleMemories().find(m => m.scope === targetScope && m.key === ch.key);

            if (mem) {
                const newVal = mem.value + '\n' + ch.value;
                if(mem.locked)continue;
                updateMemory(mem.id, ch.key, newVal,{actor:'ai',sourceMessageId:msgId});
                applied.push({ action: 'update', key: ch.key, value: newVal });
            } else {
                addMemory(ch.key, ch.value, ch.scope,{actor:'ai',sourceMessageId:msgId,ttlMessages:ch.ttl_messages});
                applied.push({ action: 'add', key: ch.key, value: ch.value });
            }
        } else if ((ch.action === 'edit' || ch.action === 'update') && ch.scope && ch.key && ch.value) {
            const mem = getVisibleMemories().find(m => m.scope === ch.scope && m.key === ch.key);
            if (mem) {
                if(mem.locked)continue;
                updateMemory(mem.id, ch.key, ch.value,{actor:'ai',sourceMessageId:msgId});
                applied.push({ action: 'update', key: ch.key, value: ch.value });
            }
        } else if (ch.action === 'delete' && ch.scope && ch.key) {
            const mem = getVisibleMemories().find(m => m.scope === ch.scope && m.key === ch.key);
            if (mem&&!mem.locked) { applied.push({ action: 'delete', key: mem.key }); deleteMemory(mem.id,{actor:'ai',sourceMessageId:msgId}); }
        } else {
            if (ch.action && !['add', 'edit', 'update', 'delete'].includes(ch.action)) {
                _dbgAdd('MEM_AI_ACTION_UNKNOWN', { action: ch.action });
            } else if (ch.scope && !['global', 'character', 'chat', 'session'].includes(ch.scope)) {
                _dbgAdd('MEM_SCOPE_INVALID', { scope: ch.scope });
            }
        }
    }
    if (applied.length) {
        if (s.memoryNotify) showMemoryToast(applied);
        if (document.getElementById('scp-sp-pane-memory')?.style.display !== 'none') renderMemoryList();
    }
}

export function showMemoryToast(applied) {
    const existing = document.querySelector('.scp-memory-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = 'scp-memory-toast';
    const icons = { add: '✦', update: '✎', delete: '✕' };
    const lines = applied.slice(0, 3).map(a => `${icons[a.action] || '·'} ${escHtml(a.key)}: ${escHtml((a.value || '(deleted)').slice(0, 60))}`).join("\n");
    const linesHtml = lines.split("\n").join("<br>");
    toast.innerHTML = `<span class="scp-memory-toast-icon"><i class="fa-solid fa-brain"></i></span><div class="scp-memory-toast-body"><div class="scp-memory-toast-title">Memory Updated (${applied.length})</div><div class="scp-memory-toast-text">${linesHtml}</div></div>`;
    document.body.appendChild(toast);
    toast.style.cursor = 'pointer';
    toast.addEventListener('click', () => {
        _dbgAdd('MEM_TOAST_DISMISS', { reason: 'click' });
        toast.remove();
    });
    setTimeout(() => {
        toast.style.animation = 'scp-toast-out 0.25s ease forwards';
        setTimeout(() => {
            _dbgAdd('MEM_TOAST_DISMISS', { reason: 'timeout' });
            toast.remove();
        }, 260);
    }, 12000);
}

export function renderMemoryList() {
    const listEl = document.getElementById('scp-sp-memory-list');
    const emptyEl = document.getElementById('scp-sp-memory-empty');
    if (!listEl) return;

    const allMems = Object.values(getMemories()).sort((a,b) => (b.createdAt||0) - (a.createdAt||0));
    listEl.innerHTML = '';

    if (!allMems.length) {
        if (emptyEl) emptyEl.style.display = '';
        return;
    }
    if (emptyEl) emptyEl.style.display = 'none';

    const tree = { global: [], characters: {} };

    allMems.forEach(m => {
        if (m.scope === 'global' || !m.scope) {
            tree.global.push(m);
        } else {
            const charId = m.charId || 'unknown';
            if (!tree.characters[charId]) {
                tree.characters[charId] = { name: m.charName || charId, memories: [], chats: {} };
            }
            const charNode = tree.characters[charId];

            if (m.scope === 'character') {
                charNode.memories.push(m);
            } else {
                const chatId = m.chatId || 'unknown';
                if (!charNode.chats[chatId]) {
                    charNode.chats[chatId] = { name: m.chatName || chatId, memories: [], sessions: {} };
                }
                const chatNode = charNode.chats[chatId];

                if (m.scope === 'chat') {
                    chatNode.memories.push(m);
                } else if (m.scope === 'session') {
                    const sessionId = m.sessionId || 'unknown';
                    if (!chatNode.sessions[sessionId]) {
                        chatNode.sessions[sessionId] = { name: m.sessionName || sessionId, memories: [] };
                    }
                    chatNode.sessions[sessionId].memories.push(m);
                }
            }
        }
    });

    const createMemEl = (mem) => {
        const item = document.createElement('div');
        item.className = 'scp-memory-item';
        if (mem.disabled) item.style.opacity = '0.5';
        item.dataset.id = mem.id;

        const isNew = (Date.now() - (mem.createdAt || 0)) < 5000;
        if (isNew) {
            const dot = document.createElement('div');
            dot.className = 'scp-memory-new-badge';
            item.appendChild(dot);
        }

        const timeStr = mem.updatedAt
            ? `Updated ${new Date(mem.updatedAt).toLocaleString()}`
            : `Added ${new Date(mem.createdAt || 0).toLocaleString()}`;

        item.innerHTML += `
            <div class="scp-memory-item-body">
                <div class="scp-memory-item-key">${escHtml(mem.key)}</div>
                <div class="scp-memory-item-val-ph"></div>
                <div class="scp-memory-item-meta">${escHtml(timeStr)}</div>
            </div>
            <div class="scp-memory-item-actions">
                <button class="scp-memory-item-toggle" title="${mem.disabled ? 'Enable Memory' : 'Disable Memory'}">
                    <i class="fa-solid ${mem.disabled ? 'fa-toggle-off' : 'fa-toggle-on'}"></i>
                </button>
                <button class="scp-memory-item-edit" title="Edit"><i class="fa-solid fa-pen"></i></button>
                <button class="scp-memory-item-del" title="Delete"><i class="fa-solid fa-trash"></i></button>
            </div>
        `;
        const valEl = document.createElement('div');
        valEl.className = 'scp-memory-item-val';
        const isLong = mem.value.length > 120;
        valEl.textContent = isLong ? mem.value.slice(0, 120) + '…' : mem.value;
        if (isLong) {
            valEl.style.cursor = 'pointer';
            valEl.title = 'Click to expand';
            let expanded = false;
            valEl.addEventListener('click', e => {
                e.stopPropagation();
                expanded = !expanded;
                valEl.textContent = expanded ? mem.value : mem.value.slice(0, 120) + '…';
                valEl.title = expanded ? 'Click to collapse' : 'Click to expand';
            });
        }
        item.querySelector('.scp-memory-item-val-ph').replaceWith(valEl);

        item.querySelector('.scp-memory-item-toggle').addEventListener('click', e => {
            e.stopPropagation();
            updateMemory(mem.id,mem.key,mem.value,{patch:{disabled:!mem.disabled}});
            _dbgAdd('MEM_TOGGLE_DISABLE', { id: mem.id, disabled: mem.disabled });
            saveSettings();
            renderMemoryList();
        });

        item.querySelector('.scp-memory-item-edit').addEventListener('click', async e => {
            e.stopPropagation();
            await editMemoryDialog(mem.id);
        });

        item.querySelector('.scp-memory-item-del').addEventListener('click', async e => {
            e.stopPropagation();
            const ok = await showCustomDialog({ type: 'confirm', title: 'Delete Memory', message: `Delete memory "${mem.key}"?` });
            if (!ok) return;
            deleteMemory(mem.id);
            renderMemoryList();
        });
        return item;
    };

    const buildDetails = (title, icon, contentEls, open = false) => {
        if (!contentEls || contentEls.length === 0) return null;
        const det = document.createElement('details');
        det.className = 'scp-mem-tree-details';
        if (open) det.open = true;
        const sum = document.createElement('summary');
        sum.className = 'scp-mem-tree-summary';
        sum.innerHTML = `<i class="fa-solid fa-${icon}"></i> ${escHtml(title)}`;
        const content = document.createElement('div');
        content.className = 'scp-mem-tree-content';
        contentEls.forEach(el => content.appendChild(el));
        det.appendChild(sum);
        det.appendChild(content);
        return det;
    };

    if (tree.global.length > 0) {
        const globDet = buildDetails('Global', 'globe', tree.global.map(createMemEl), true);
        if (globDet) listEl.appendChild(globDet);
    }

    const charKeys = Object.keys(tree.characters);
    if (charKeys.length > 0) {
        const charContent = [];

        charKeys.forEach(charId => {
            const cNode = tree.characters[charId];
            const nodeContent = [];

            cNode.memories.forEach(m => nodeContent.push(createMemEl(m)));

            const chatKeys = Object.keys(cNode.chats);
            if (chatKeys.length > 0) {
                const chatsWrapper = [];
                chatKeys.forEach(chatId => {
                    const chatNode = cNode.chats[chatId];
                    const chatContent = [];
                    chatNode.memories.forEach(m => chatContent.push(createMemEl(m)));

                    const sessKeys = Object.keys(chatNode.sessions);
                    if (sessKeys.length > 0) {
                        const sessWrapper = [];
                        sessKeys.forEach(sessId => {
                            const sNode = chatNode.sessions[sessId];
                            const sEls = sNode.memories.map(createMemEl);
                            const sDet = buildDetails(sNode.name, 'bolt', sEls);
                            if (sDet) sessWrapper.push(sDet);
                        });
                        if (sessWrapper.length > 0) {
                            const sMainDet = buildDetails('Sessions', 'layer-group', sessWrapper);
                            if (sMainDet) chatContent.push(sMainDet);
                        }
                    }

                    const cDet = buildDetails(chatNode.name, 'comments', chatContent);
                    if (cDet) chatsWrapper.push(cDet);
                });

                if (chatsWrapper.length > 0) {
                    const cMainDet = buildDetails('Chats', 'folder', chatsWrapper);
                    if (cMainDet) nodeContent.push(cMainDet);
                }
            }

            const charDet = buildDetails(cNode.name, 'user', nodeContent, true);
            if (charDet) charContent.push(charDet);
        });

        const charsMainDet = buildDetails('Characters', 'users', charContent, true);
        if (charsMainDet) listEl.appendChild(charsMainDet);
    }
}

export async function editMemoryDialog(id) {
    const activation=getSessionActivationToken(),identity=getChatStorageIdentity(),before=clone(id?getMemories()[id]:null);
    const mem = id ? getMemories()[id] : null;
    const isNew = !id;
    const result = await new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'scp-dialog-overlay scp-memory-editor-overlay';

        const scopeOptions = [
            {val: 'global', text: 'Global (All chats)'},
            {val: 'character', text: 'Character (All chats with this character)'},
            {val: 'chat', text: 'Chat (Only this specific chat)'},
            {val: 'session', text: 'Session (Only this Copilot session)'}
        ];
        const currentScope = mem?.scope || 'character';

        const scopeHtml = scopeOptions.map(o => `<option value="${o.val}" ${currentScope === o.val ? 'selected' : ''}>${o.text}</option>`).join('');

        overlay.innerHTML = `<div class="scp-dialog-box">
<div class="scp-dialog-title">${isNew ? 'Add Memory' : 'Edit Memory'}</div>
<div class="scp-dialog-msg">Give this memory a short, recognizable title.</div>
<label for="scp-mem-key-inp" class="scp-dialog-msg">Title</label>
<input type="text" class="scp-dialog-input" id="scp-mem-key-inp" placeholder="e.g. Preferences, About Me, Profession..." value="${escHtml(mem?.key || '')}">
<label for="scp-mem-val-inp" class="scp-dialog-msg">What should Copilot remember?</label>
<textarea class="scp-dialog-input" id="scp-mem-val-inp" rows="10" placeholder="Write a fact, preference, or useful detail…">${escHtml(mem?.value || '')}</textarea>
<label for="scp-mem-scope-inp" class="scp-dialog-msg">Attached to</label>
<select class="scp-dialog-input" id="scp-mem-scope-inp" style="margin-bottom:20px;">
${scopeHtml}
</select>
<div class="scp-memory-binding-hint"></div>
<div class="scp-memory-editor-error" role="alert"></div>
<div class="scp-dialog-btns">
<button class="scp-dialog-btn scp-dialog-cancel">Cancel</button>
<button class="scp-dialog-btn scp-dialog-ok">${isNew ? 'Add' : 'Save'}</button>
</div></div>`;
        document.body.appendChild(overlay);
        const keyInp = overlay.querySelector('#scp-mem-key-inp');
        const valInp = overlay.querySelector('#scp-mem-val-inp');
        const scopeInp = overlay.querySelector('#scp-mem-scope-inp');
        const okBtn = overlay.querySelector('.scp-dialog-ok');
        const cancelBtn = overlay.querySelector('.scp-dialog-cancel');
        overlay.querySelector('.scp-dialog-box').setAttribute('role','dialog');
        overlay.querySelector('.scp-dialog-box').setAttribute('aria-modal','true');
        overlay.querySelector('.scp-dialog-box').setAttribute('aria-label',isNew?'Add memory':'Edit memory');
        const previous = document.activeElement;
        let closed = false;
        const close = val => { if(closed)return;closed=true;overlay.classList.remove('visible'); setTimeout(() => overlay.remove(), 150); previous?.focus?.();resolve(val); };
        const bindingHint = () => {
            const sameBinding = mem && mem.scope === scopeInp.value;
            const { charId, chatId } = getBindingKey();
            const character = sameBinding ? mem.charName || mem.charId : SillyTavern.getContext().characters?.[charId]?.name || charId;
            overlay.querySelector('.scp-memory-binding-hint').textContent = scopeInp.value === 'global'
                ? 'Available in every character and chat.'
                : `${sameBinding ? 'Keeps its attachment' : 'Attach to current context'}: ${[character, ['chat','session'].includes(scopeInp.value) ? sameBinding ? mem.chatName || mem.chatId : chatId : '', scopeInp.value === 'session' ? sameBinding ? mem.sessionName || mem.sessionId : getCurrentSession()?.name : ''].filter(Boolean).join(' / ') || 'No active context'}`;
        };
        scopeInp.addEventListener('change',bindingHint);bindingHint();
        keyInp.focus();
        const submit = () => {
            if(!keyInp.value.trim() || !valInp.value.trim()) {
                overlay.querySelector('.scp-memory-editor-error').textContent='Add a title and memory text before saving.';
                (!keyInp.value.trim()?keyInp:valInp).focus();return;
            }
            if((isNew || scopeInp.value!==mem.scope) && scopeInp.value!=='global' && (getBindingKey().charId==='global' || scopeInp.value==='session'&&!getCurrentSession())) {
                overlay.querySelector('.scp-memory-editor-error').textContent='Open a character and Copilot session for this attachment.';return;
            }
            close({ key: keyInp.value, value: valInp.value, scope: scopeInp.value });
        };
        okBtn.addEventListener('click', submit);
        cancelBtn.addEventListener('click', () => close(null));
        overlay.addEventListener('click', e => { if (e.target === overlay) close(null); });
        overlay.addEventListener('keydown', e => {
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(null);}
            if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();submit();}
            if(e.key==='Tab'){
                const controls=[keyInp,valInp,scopeInp,cancelBtn,okBtn];
                if(e.shiftKey&&document.activeElement===keyInp){e.preventDefault();okBtn.focus();}
                else if(!e.shiftKey&&document.activeElement===okBtn){e.preventDefault();keyInp.focus();}
            }
        });
        requestAnimationFrame(() => overlay.classList.add('visible'));
    });

    if (!result?.key?.trim() || !result?.value?.trim()) return;
    if(activation!==getSessionActivationToken()||identity!==getChatStorageIdentity()||id&&canonical(getMemories()[id])!==canonical(before))throw new Error('The active context or memory changed. Reopen the memory editor.');

    _dbgAdd(isNew ? 'MEM_CREATE_MANUAL' : 'MEM_EDIT_MANUAL', { key: result.key, scope: result.scope });

    if (isNew) { addMemory(result.key, result.value, result.scope); }
    else {
        const { charId, chatId } = getBindingKey();
        const ctx = SillyTavern.getContext();
        const bindingPatch = result.scope === mem.scope ? {} : {charId,charName:ctx.characters?.[charId]?.name||charId,chatId,chatName:chatId,sessionId:getCurrentSession()?.id,sessionName:getCurrentSession()?.name};
        updateMemory(id,result.key,result.value,{patch:{scope:result.scope,...bindingPatch}});
    }
    renderMemoryList();
}

export function setupMemorySettingsUI() {
    const s = getSettings();

    const bindCheck = (id, key) => {
        const el = document.getElementById(id); if (!el) return;
        const newEl = el.cloneNode(true);
        el.parentNode.replaceChild(newEl, el);
        newEl.checked = !!s[key];
        newEl.addEventListener('change', () => {
            getSettings()[key] = newEl.checked;
            saveSettings();

            const stMap = {
                'memoryEnabled': 'scp-memory-enabled',
                'memoryInject': 'scp-memory-inject'
            };
            if (stMap[key]) {
                const stEl = document.getElementById(stMap[key]);
                if (stEl) stEl.checked = newEl.checked;
            }
        });
    };

    bindCheck('scp-sp-memory-enabled', 'memoryEnabled');
    bindCheck('scp-sp-memory-inject', 'memoryInject');
    bindCheck('scp-sp-memory-notify', 'memoryNotify');

    const promptEl = document.getElementById('scp-sp-memory-prompt');
    if (promptEl) {
        promptEl.value = s.memoryManagePrompt || DEFAULT_MEMORY_PROMPT;
        const newPromptEl = promptEl.cloneNode(true);
        promptEl.parentNode.replaceChild(newPromptEl, promptEl);
        newPromptEl.addEventListener('input', () => {
            getSettings().memoryManagePrompt = newPromptEl.value.trim() === DEFAULT_MEMORY_PROMPT.trim() ? '' : newPromptEl.value;
            saveSettings();
            const stEl = document.getElementById('scp-memory-prompt');
            if (stEl) stEl.value = newPromptEl.value;
        });
    }

    const resetBtn = document.getElementById('scp-sp-reset-memory-prompt');
    if (resetBtn) {
        const newResetBtn = resetBtn.cloneNode(true);
        resetBtn.parentNode.replaceChild(newResetBtn, resetBtn);
        newResetBtn.addEventListener('click', async () => {
            const ok = await showCustomDialog({ type: 'confirm', title: 'Reset Prompt', message: 'Reset memory prompt to default?' });
            if (!ok) return;
            getSettings().memoryManagePrompt = '';
            saveSettings();
            const el = document.getElementById('scp-sp-memory-prompt'); if (el) el.value = DEFAULT_MEMORY_PROMPT;
            const stEl = document.getElementById('scp-memory-prompt'); if (stEl) stEl.value = DEFAULT_MEMORY_PROMPT;
            toastr.success('Prompt reset.', EXT_DISPLAY);
        });
    }

    const addBtn = document.getElementById('scp-sp-memory-add-btn');
    if (addBtn) {
        const newAddBtn = addBtn.cloneNode(true);
        addBtn.parentNode.replaceChild(newAddBtn, addBtn);
        newAddBtn.addEventListener('click', async () => {
            await editMemoryDialog(null);
        });
    }

    const clearBtn = document.getElementById('scp-sp-memory-clear-all');
    if (clearBtn) {
        const newClearBtn = clearBtn.cloneNode(true);
        clearBtn.parentNode.replaceChild(newClearBtn, clearBtn);
        newClearBtn.addEventListener('click', async () => {
            const count = Object.keys(getMemories()).length;
            if (!count) { toastr.info('No memories to clear.', EXT_DISPLAY); return; }
            const ok = await showCustomDialog({ type: 'confirm', title: 'Clear All Memories', message: `Delete all ${count} stored memories? This cannot be undone.`, delayConfirm: 2 });
            if (!ok) return;
            clearAllMemories();
            renderMemoryList();
            toastr.success('All memories cleared.', EXT_DISPLAY);
        });
    }

    renderMemoryList();
    updateMemoryDot();
}


export const memoryClockKey = () => JSON.stringify(JSON.parse(getChatStorageIdentity()).slice(0,3));
export function memoryClock() {
    const s=getSettings(),key=memoryClockKey(),length=SillyTavern.getContext().chat?.length||0;
    const clocks=s.memoryChatClocks||={};const clock=clocks[key]||={count:length,length};
    if(clock.length!==length){clock.count+=Math.max(0,length-clock.length);clock.length=length;saveSettings();}
    return clock.count;
}
export function expireTemporaryMemories() {
    const key=memoryClockKey(),count=memoryClock();
    for(const memory of Object.values(getMemories()))if(memory.temporary&&memory.expiryChat===key&&Number.isFinite(memory.expiresAtCount)&&memory.expiresAtCount<=count)deleteMemory(memory.id,{actor:'expiration',reason:'Temporary memory expired'});
}
export function auditMemoryChange(before,after,options={}) {
    const session=getCurrentSession();if(!session)return;
    const memory=after||before,id='memory_'+genMemoryId();
    const entry=recordChangeProposalEvent(session,{id,source:'memory',sourceMessageId:options.sourceMessageId||'',target:'Memory / '+memory.key,preview:(options.reason||options.actor||'user')+': '+(after?after.value:'Deleted'),reversible:true});
    entry.status='applied';entry.actor=options.actor||'user';entry.objectId=memory.id;entry.sessionName=session.name;
    entry.undoData={id:memory.id,before:clone(before),after:clone(after)};entry.historical={before:clone(before),after:clone(after)};
    entry.history.push({id:genMemoryId(),status:'applied',timestamp:Date.now()});entry.updatedAt=Date.now();persistLocalJournalNow(session);
}
export function stageMemoryProposals(changes,sourceMessageId) {
    const session=getCurrentSession();if(!session)return [];
    const staged=[];
    for(const change of changes){
        if(change?.action==='consolidate'){const entry=stageMemoryConsolidation(change,sourceMessageId);if(entry)staged.push(entry);continue;}
        if(!['add','edit','update','delete'].includes(change?.action)||typeof change.key!=='string')continue;
        const scope=['global','character','chat','session'].includes(change.scope)?change.scope:'character';
        const before=getVisibleMemories().find(memory=>memory.scope===scope&&memory.key===change.key);
        if(before?.locked){globalThis.toastr?.info('Locked memory preserved: '+before.key);continue;}
        if(change.action!=='add'&&!before)continue;
        if(change.action!=='delete'&&(typeof change.value!=='string'||!change.value.trim()))continue;
        const identity=getBindingKey(),id=before?.id||genMemoryId(),key='memory_proposal_'+promptHash(JSON.stringify([session.id,sourceMessageId,change]));
        if(getChangeJournal(session).some(entry=>entry.id===key))continue;
        const after=change.action==='delete'?null:{...(before?clone(before):{id,scope,charId:identity.charId,chatId:identity.chatId,sessionId:session.id,sessionName:session.name,createdAt:Date.now(),disabled:false}),key:change.key,value:change.action==='add'&&before?before.value+'\n'+change.value:change.value,updatedAt:Date.now(),actor:'ai',sourceMessageId:sourceMessageId||null};
        if(after&&!before&&Number.isInteger(change.ttl_messages)&&change.ttl_messages>0)Object.assign(after,{temporary:true,ttlMessages:change.ttl_messages,expiryChat:memoryClockKey(),expiresAtCount:memoryClock()+change.ttl_messages});
        const entry=recordChangeProposalEvent(session,{id:key,source:'memory',sourceMessageId:sourceMessageId||'',target:'Memory / '+change.key,preview:change.reason||change.value||'Delete memory',reversible:true});
        entry.actor='ai';entry.objectId=id;entry.submittedChange=clone(change);entry.undoData={id,before:clone(before||null),after};entry.diffData=clone(entry.undoData);entry.sessionName=session.name;staged.push(entry);
    }
    if(staged.length){persistLocalJournalNow(session);globalThis.toastr?.info(staged.length+' proposed memory change(s) await approval.');}
    return staged;
}
function persistMemoryDecision(session, entry, status, after) {
    // Keep the live draft and its controls usable when local storage refuses
    // the decision (quota, unavailable storage or a competing tab).
    const previous = { ...entry };
    const timestamp = Date.now();
    if (status === 'applied') {
        entry.undoData = { ...entry.undoData, after: clone(after) };
        entry.historical = { before: clone(entry.undoData.before), after: clone(after) };
    }
    entry.status = status;
    entry.updatedAt = timestamp;
    entry.history = [...entry.history, { id: genMemoryId(), status, timestamp }];
    const restore = status === 'applied' && getSettings().journalPolicy?.undo === false
        ? compactSnapshots([entry], 'Undo was off when this change was applied.') : null;
    try {
        persistLocalJournalNow(session);
    } catch (error) {
        restore?.();
        if (!Object.hasOwn(previous, 'historical')) delete entry.historical;
        Object.assign(entry, previous);
        throw error;
    }
}

export function applyMemoryProposal(entry) {
    const session=getCurrentSession(),data=entry.undoData;
    if(!getChangeJournal(session).includes(entry)||entry.status!=='pending'||!data)throw new Error('This proposal is unavailable.');
    if(data.kind==='batch'){
        const current=Object.fromEntries(data.ids.map(id=>[id,getMemories()[id]||null]));
        if(canonical(current)!==canonical(data.before))throw new Error('Conflict: a selected memory changed.');
        if(entry.actor==='ai'&&data.ids.some(id=>getMemories()[id]?.locked))throw new Error('A selected memory is locked.');
        persistMemoryDecision(session, entry, 'applied', data.after);
        for(const id of data.ids){if(data.after[id])getMemories()[id]=clone(data.after[id]);else delete getMemories()[id];}saveSettings();updateMemoryDot();return;
    }
    if(canonical(getMemories()[data.id]||null)!==canonical(data.before))throw new Error('Conflict: this memory changed since the proposal was created. Review a new proposal.');
    if(getMemories()[data.id]?.locked)throw new Error('Unlock this memory before applying an AI change.');
    const after=clone(data.after);if(after?.temporary&&!data.before){after.expiryChat=memoryClockKey();after.expiresAtCount=memoryClock()+after.ttlMessages;}
    persistMemoryDecision(session, entry, 'applied', after);
    if(after)getMemories()[data.id]=after;else delete getMemories()[data.id];saveSettings();updateMemoryDot();
}
export function undoMemoryProposal(data) {
    if(data?.kind==='batch'){
        if(canonical(Object.fromEntries(data.ids.map(id=>[id,getMemories()[id]||null])))!==canonical(data.after))return {status:'conflict',reason:'One of the consolidated memories changed.'};
        for(const id of data.ids){if(data.before[id])getMemories()[id]=clone(data.before[id]);else delete getMemories()[id];}saveSettings();updateMemoryDot();return {status:'undone'};
    }
    if(!data||canonical(getMemories()[data.id]||null)!==canonical(data.after))return {status:'conflict',reason:'The memory has changed outside this journal entry.'};
    if(data.before)getMemories()[data.id]=clone(data.before);else delete getMemories()[data.id];saveSettings();updateMemoryDot();return {status:'undone'};
}
export async function consolidateMemories(ids) {
    const activation=getSessionActivationToken(),identity=getChatStorageIdentity();
    const selected=ids.map(id=>getMemories()[id]).filter(Boolean);if(selected.length<2)throw new Error('Select at least two memories.');
    if(selected.some(memory=>memory.locked))throw new Error('Unlock selected memories before consolidating them.');
    const first=selected[0],scopeKey=memory=>JSON.stringify([memory.scope,memory.scope!=='global'&&memory.charId,['chat','session'].includes(memory.scope)&&memory.chatId,memory.scope==='session'&&memory.sessionId,memory.temporary,memory.expiryChat,memory.expiresAtCount]);
    if(selected.some(memory=>scopeKey(memory)!==scopeKey(first)))throw new Error('Consolidation requires the same scope, owner and temporary lifetime.');
    const facts=[...new Set(selected.flatMap(memory=>memory.value.split('\n')).map(line=>line.trim()).filter(Boolean))].join('\n');
    const view=modal('scp-memory-consolidation','Review memory consolidation',{isCurrent:()=>activation===getSessionActivationToken()&&identity===getChatStorageIdentity()}),text=el('textarea',null,'scp-sp-textarea');text.rows=12;text.value=facts;
    const snapshots=selected.map(clone);view.body.append(el('p','All unique lines are retained. Review the merged text before replacing the selected memories.'),text,action('Consolidate',()=>{
        if(!text.value.trim())throw new Error('Merged memory cannot be empty.');
        if(snapshots.some(memory=>canonical(memory)!==canonical(getMemories()[memory.id])))throw new Error('A selected memory changed. Reopen consolidation.');
        const entry=stageMemoryConsolidation({ids:selected.map(memory=>memory.id),reason:'User-reviewed consolidation',value:text.value},null,'user');
        if(entry)applyMemoryProposal(entry);view.close();openMemoryManager();
    }));
}
export function renderProposedMemoryChanges(container,sourceMessageId) {
    container.querySelectorAll('.scp-memory-proposal-card, .scp-memory-pending, .scp-memory-apply-selected').forEach(node=>node.remove());
    const session=getCurrentSession(),activation=getSessionActivationToken(),identity=getChatStorageIdentity();
    if(!session)return 0;
    const current=()=>session===getCurrentSession()&&activation===getSessionActivationToken()&&identity===getChatStorageIdentity();
    const entries=getChangeJournal(session).filter(entry=>entry.source==='memory'&&entry.status==='pending'&&(!sourceMessageId||entry.sourceMessageId===sourceMessageId));
    if(!entries.length)return 0;

    const { card: frame, header, countBadge, dismissButton, list, footer } = createProposalTemplate({
        title: entries.length === 1 ? 'Proposed Memory Change' : 'Proposed Memory Changes',
        count: `${entries.length} pending`,
        iconHtml: iconSvg('memory'),
    });
    frame.classList.add('scp-memory-proposal-card');
    if (sourceMessageId) frame.dataset.for = sourceMessageId;
    frame.append(header, list, footer);

    const itemEls = [];
    const itemStates = entries.map(() => 'pending');
    const itemAppliers = [];

    const batchApplyBtn = document.createElement('button');
    batchApplyBtn.type = 'button';
    batchApplyBtn.className = 'scp-lb-proposal-apply scp-memory-apply-selected';
    batchApplyBtn.textContent = entries.length > 1 ? 'Apply All' : 'Apply';

    const batchRejectBtn = document.createElement('button');
    batchRejectBtn.type = 'button';
    batchRejectBtn.className = 'scp-lb-proposal-reject';
    batchRejectBtn.textContent = entries.length > 1 ? 'Reject All' : 'Reject';

    const syncFrame = () => {
        const remaining = itemStates.filter(s => s === 'pending').length;
        countBadge.textContent = `${remaining} pending`;
        if (!remaining) frame.remove();
    };

    const getSelection = () => selector?.sync?.();
    let selector = null;

    entries.forEach((entry, index) => {
        const isBatch = entry.undoData?.kind === 'batch';
        const before = isBatch ? null : (entry.undoData?.before || null);
        const next = isBatch ? Object.values(entry.undoData.after || {}).find(Boolean) : (entry.undoData?.after || null);
        const source = next || before || {};
        const scopeLabel = source.scope ? String(source.scope) : 'global';
        const actionMeta = isBatch
            ? { cls: 'scp-lb-proposal-edit', label: 'Consolidate', icon: 'layers' }
            : !before && next
                ? { cls: 'scp-lb-proposal-add', label: 'Add Memory', icon: 'plus' }
                : before && !next
                    ? { cls: 'scp-lb-proposal-delete', label: 'Delete Memory', icon: 'trash' }
                    : { cls: 'scp-lb-proposal-edit', label: 'Update Memory', icon: 'edit' };

        const { item, header: itemHeader, meta: itemMeta, actions } = createProposalItemTemplate(`${actionMeta.cls} scp-memory-pending`);
        item.dataset.memoryProposal = entry.id;
        item.dataset.memoryScope = source.scope || '';
        item.dataset.memorySearch = [entry.target, entry.preview, source.key, source.value, source.scope].join(' ').toLocaleLowerCase();
        item._scpContextCheck = current;

        const scopePill = el('span', scopeLabel, 'scp-memory-scope-pill');
        scopePill.title = `Scope: ${scopeLabel}`;
        const rawTitle = next?.key || before?.key || String(entry.target || 'Memory').replace(/^Memory\s*\/\s*/i, '');
        const { titleEl } = populateProposalItemMeta(itemMeta, {
            title: rawTitle,
            action: actionMeta.label,
            actionIcon: actionMeta.icon,
            titleExtra: [scopePill],
        });

        const previewText = next?.value || before?.value || entry.preview || '';
        const previewEl = el('div', null, 'scp-lb-proposal-preview scp-memory-proposal-preview');
        const isLong = previewText.length > 180;
        previewEl.textContent = isLong ? previewText.slice(0, 180) + '…' : previewText;
        if (isLong) {
            let expanded = false;
            previewEl.title = 'Click to expand';
            previewEl.style.cursor = 'pointer';
            previewEl.addEventListener('click', ev => {
                ev.stopPropagation();
                if (window.getSelection()?.toString()) return;
                expanded = !expanded;
                previewEl.textContent = expanded ? previewText : previewText.slice(0, 180) + '…';
                previewEl.style.whiteSpace = expanded ? 'pre-wrap' : '';
            });
        }

        const finish = (nextStatus) => {
            itemStates[index] = nextStatus;
            item.remove();
            syncFrame();
            getSelection();
        };

        const applyOne = () => {
            if (!current() || entry.status !== 'pending' || itemStates[index] !== 'pending') return;
            if (next && (!String(next.value || '').trim() || !String(next.key || '').trim())) {
                throw new Error('Key and value are required.');
            }
            applyMemoryProposal(entry);
            finish('applied');
        };
        itemAppliers.push(applyOne);

        const rejectOne = () => {
            if (!current() || entry.status !== 'pending' || itemStates[index] !== 'pending') return;
            persistMemoryDecision(session, entry, 'rejected');
            finish('rejected');
        };

        let editPanel = null;
        if (next) {
            const keyInput = input(next.key || '');
            const valInput = el('textarea', null, 'scp-sp-textarea');
            valInput.rows = 4;
            valInput.value = next.value || '';
            const saveDraft = () => {
                if (!current() || entry.status !== 'pending') return;
                next.key = keyInput.value;
                next.value = valInput.value;
                titleEl.textContent = keyInput.value.trim() || rawTitle;
                const updatedText = valInput.value;
                previewEl.textContent = updatedText.length > 180 ? updatedText.slice(0, 180) + '…' : updatedText;
                entry.updatedAt = Date.now();
                persistLocalJournalNow(session);
            };
            let draftTimer;
            const queueDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 180); };
            keyInput.addEventListener('change', saveDraft);
            valInput.addEventListener('change', saveDraft);
            keyInput.addEventListener('input', queueDraft);
            valInput.addEventListener('input', queueDraft);

            editPanel = el('div', null, 'scp-memory-edit-panel');
            editPanel.style.display = 'none';
            editPanel.append(field('Title / Key', keyInput), field('Memory text', valInput));

            const editToggle = document.createElement('button');
            editToggle.type = 'button';
            editToggle.className = 'scp-lb-proposal-edit-toggle';
            editToggle.title = 'Edit before applying';
            editToggle.setAttribute('aria-label', 'Edit memory proposal');
            editToggle.innerHTML = I.edit;
            editToggle.addEventListener('click', ev => {
                ev.stopPropagation();
                const open = editPanel.style.display === 'none';
                editPanel.style.display = open ? '' : 'none';
                editToggle.classList.toggle('active', open);
                if (open) valInput.focus();
            });
            actions.append(editToggle);
        }

        const diffBtn = document.createElement('button');
        diffBtn.type = 'button';
        diffBtn.className = 'scp-lb-proposal-diff-btn';
        diffBtn.title = 'View diff';
        diffBtn.setAttribute('aria-label', 'View memory diff');
        diffBtn.innerHTML = I.diff;
        diffBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            const left = isBatch
                ? JSON.stringify(entry.undoData.before, null, 2)
                : (before ? `${before.key || ''}\n\n${before.value || ''}` : '');
            const right = isBatch
                ? JSON.stringify(entry.undoData.after, null, 2)
                : (next ? `${next.key || ''}\n\n${next.value || ''}` : '');
            openTextDiffModal(entry.target, left, right);
        });

        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'scp-lb-proposal-item-apply';
        applyBtn.title = 'Apply this memory change';
        applyBtn.setAttribute('aria-label', 'Apply memory change');
        applyBtn.innerHTML = I.check;
        applyBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            try { applyOne(); } catch (err) { globalThis.toastr?.warning?.(err?.message || 'Could not apply memory change.', EXT_DISPLAY); }
        });

        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'scp-lb-proposal-item-reject';
        rejectBtn.title = 'Reject this memory change';
        rejectBtn.setAttribute('aria-label', 'Reject memory change');
        rejectBtn.innerHTML = I.x;
        rejectBtn.addEventListener('click', ev => { ev.stopPropagation(); rejectOne(); });

        actions.append(diffBtn, applyBtn, rejectBtn);
        itemHeader.append(itemMeta, actions);
        item.append(itemHeader, previewEl);
        if (editPanel) item.append(editPanel);
        list.append(item);
        itemEls.push(item);
    });

    selector = selectionFor(itemEls, i => itemStates[i] === 'pending', batchApplyBtn);
    selector.sync();

    batchApplyBtn.addEventListener('click', () => {
        if (!current()) return;
        for (let i = 0; i < entries.length; i++) {
            if (itemStates[i] !== 'pending' || !selector.includes(i) || !itemEls[i].isConnected) continue;
            try { itemAppliers[i](); } catch (err) { globalThis.toastr?.warning?.(err?.message || 'Could not apply memory change.', EXT_DISPLAY); }
        }
    });

    const rejectAll = () => {
        if (!current()) return;
        for (let i = 0; i < entries.length; i++) {
            if (itemStates[i] !== 'pending' || !itemEls[i].isConnected) continue;
            persistMemoryDecision(session, entries[i], 'rejected');
            itemStates[i] = 'rejected';
            itemEls[i].remove();
        }
        syncFrame();
    };
    batchRejectBtn.addEventListener('click', rejectAll);
    dismissButton.addEventListener('click', rejectAll);
    footer.append(batchApplyBtn, batchRejectBtn);

    const msgActions = container.querySelector('.scp-msg-actions');
    if (msgActions) container.insertBefore(frame, msgActions);
    else container.append(frame);
    return entries.length;
}
export async function openMemoryManager({focusId,pendingOnly=false}={}) {
    expireTemporaryMemories();
    const activation=getSessionActivationToken(), identity=getChatStorageIdentity();
    const view=modal('scp-memory-manager','Memory Manager',{wide:true,animate:true,isCurrent:()=>activation===getSessionActivationToken()&&identity===getChatStorageIdentity()});
    const search=input('','search');search.placeholder='Search memories, characters, or sessions…';search.setAttribute('aria-label','Search memories');
    const scopes=multiSelectDropdown('Scopes',[['global','Global'],['character','Character'],['chat','Roleplay chat'],['session','Copilot session']],{allLabel:'All scopes'});
    const states=multiSelectDropdown('States',[['locked','Locked'],['temporary','Temporary'],['permanent','Permanent'],['pending','Pending proposals']],{selected:pendingOnly?['pending']:['locked','temporary','permanent'],allLabel:'All states'});
    const availability=select([['all','All attachments'],['current','Active in this context'],['disabled','Disabled memories']],'all');availability.setAttribute('aria-label','Memory availability');
    const toolbar=el('div',null,'scp-x-toolbar scp-memory-toolbar'),summary=el('div',null,'scp-memory-summary'),list=el('div',null,'scp-memory-groups'),checked=new Set();
    const consolidate=action('Consolidate selected',async()=>{await consolidateMemories([...checked]);checked.clear();render();});
    consolidate.disabled=true;consolidate.title='Select at least two memories with matching scope and lifetime.';
    toolbar.append(search,scopes.element,states.element,availability,action('Add memory',()=>editMemoryDialog().then(render)),consolidate);
    view.body.append(el('p','A home for the details worth remembering. Memories are grouped by where they belong.','scp-x-intro'),summary,toolbar,list);
    const render=()=>{
        list.replaceChildren();
        const allMemories=Object.values(getMemories()),activeIds=new Set(getVisibleMemories().map(memory=>memory.id));
        summary.textContent=allMemories.length+' saved · '+activeIds.size+' active here · '+allMemories.filter(memory=>memory.locked).length+' locked';
        for(const id of checked)if(!getMemories()[id])checked.delete(id);
        consolidate.disabled=checked.size<2;
        const selectedScopes=scopes.getSelected(),selectedStates=states.getSelected(),query=search.value.toLocaleLowerCase().trim(),groups=new Map();let shown=0;
        if(selectedStates.has('pending')){
            const pending=el('section',null,'scp-memory-pending-group');renderProposedMemoryChanges(pending);
            for(const card of pending.querySelectorAll('.scp-memory-pending'))if(!selectedScopes.has(card.dataset.memoryScope)||!card.dataset.memorySearch?.includes(query))card.remove();
            if(pending.querySelector('.scp-memory-pending')){pending.prepend(el('h3','Pending proposals'));list.append(pending);}
        }
        const order=['global','character','chat','session'];
        for(const memory of allMemories.sort((a,b)=>order.indexOf(a.scope)-order.indexOf(b.scope)||(b.updatedAt||b.createdAt||0)-(a.updatedAt||a.createdAt||0))){
            const stateMatch=(memory.locked&&selectedStates.has('locked'))||(memory.temporary&&selectedStates.has('temporary'))||(!memory.temporary&&selectedStates.has('permanent'));
            if(!selectedScopes.has(memory.scope)||!stateMatch||!JSON.stringify(memory).toLocaleLowerCase().includes(query))continue;
            if(availability.value==='current'&&!activeIds.has(memory.id)||availability.value==='disabled'&&!memory.disabled)continue;
            const attachment=memory.scope==='global'?'All characters and chats':[memory.charName||memory.charId||'Unknown character',['chat','session'].includes(memory.scope)?memory.chatName||memory.chatId||'Unknown chat':'',memory.scope==='session'?memory.sessionName||memory.sessionId||'Unknown session':''].filter(Boolean).join(' / ');
            const groupKey=JSON.stringify([memory.scope,memory.scope==='global'?'':memory.charId,['chat','session'].includes(memory.scope)?memory.chatId:'',memory.scope==='session'?memory.sessionId:'']);
            if(!groups.has(groupKey)){
                const section=el('section',null,'scp-memory-group'),heading=el('div',null,'scp-memory-group-heading'),count=el('span','0','scp-memory-group-count');
                section.dataset.scope=memory.scope;
                heading.append(el('span',({global:'Global',character:'Character',chat:'Roleplay chat',session:'Copilot session'})[memory.scope]||memory.scope,'scp-memory-scope'),el('strong',attachment),count);
                section.append(heading);list.append(section);groups.set(groupKey,{section,count,total:0});
            }
            const group=groups.get(groupKey);group.count.textContent=String(++group.total);shown++;
            const card=el('article',null,'scp-x-card scp-memory-card'+(memory.locked?' scp-memory-locked':'')+(memory.disabled?' scp-memory-disabled':'')),controls=el('div',null,'scp-x-toolbar scp-memory-card-actions');card.dataset.memoryId=memory.id;
            const box=input('','checkbox');box.checked=checked.has(memory.id);box.setAttribute('aria-label','Select '+memory.key);
            box.addEventListener('change',()=>{box.checked?checked.add(memory.id):checked.delete(memory.id);consolidate.disabled=checked.size<2;view.status.textContent=shown+' saved memories shown · '+checked.size+' selected';});
            controls.append(box,toggle('Locked',memory.locked,value=>{updateMemory(memory.id,memory.key,memory.value,{patch:{locked:value}});render();}),toggle('Enabled',!memory.disabled,value=>{updateMemory(memory.id,memory.key,memory.value,{patch:{disabled:!value}});render();}),action('Edit',()=>editMemoryDialog(memory.id).then(render)),action('History',async()=>{(await import('./feature-journal-history.js')).openJournalHistory({objectId:memory.id});}),action('Delete',async()=>{if(await showCustomDialog({type:'confirm',title:'Delete memory?',message:memory.key})){deleteMemory(memory.id);render();}}));
            const heading=el('div',null,'scp-memory-card-heading');heading.append(el('strong',memory.key),el('span',memory.disabled?'Disabled':activeIds.has(memory.id)?'Active here':'Other context','scp-memory-state'));
            card.append(heading,el('div',memory.value,'scp-memory-content'),el('small',(memory.updatedAt?'Updated ':'Created ')+new Date(memory.updatedAt||memory.createdAt||0).toLocaleString()+' · '+(memory.actor==='ai'?'Saved by Copilot':'Saved by you'),'scp-x-muted'));
            if(memory.temporary)card.append(el('div',memory.expiryChat===memoryClockKey()?'Temporary · '+Math.max(0,memory.expiresAtCount-memoryClock())+' roleplay messages remaining':'Temporary · expires by messages in its source chat','scp-memory-expiry'));
            const lifetimeDetails=el('details',null,'scp-memory-lifetime');lifetimeDetails.append(el('summary','Lifetime settings'));
            const lifetime=input(memory.temporary?memory.ttlMessages||1:'','number');lifetime.min='1';lifetime.setAttribute('aria-label','Lifetime in roleplay messages');lifetime.placeholder='Roleplay messages';
            lifetimeDetails.append(lifetime,action('Set temporary lifetime',()=>{const ttl=Number(lifetime.value);if(!Number.isInteger(ttl)||ttl<1)throw new Error('Enter a positive whole number.');if(memory.scope!=='global'&&memory.charId!==getBindingKey().charId||['chat','session'].includes(memory.scope)&&memory.chatId!==getBindingKey().chatId)throw new Error('Open the source chat before changing this memory lifetime.');updateMemory(memory.id,memory.key,memory.value,{patch:{temporary:true,ttlMessages:ttl,expiryChat:memoryClockKey(),expiresAtCount:memoryClock()+ttl}});render();}));
            if(memory.temporary)lifetimeDetails.append(action('Keep permanently',()=>{updateMemory(memory.id,memory.key,memory.value,{patch:{temporary:false,ttlMessages:null,expiryChat:null,expiresAtCount:null}});render();}));card.append(lifetimeDetails);
            if(memory.sourceMessageId)controls.append(action('Source',async()=>{const session=(await import('../session.js')).getChatBucket().sessions.find(s=>s.id===memory.sessionId);if(!session)throw new Error('Source session unavailable.');view.close();await (await import('./feature-session-organizer.js')).showSession(session,memory.sourceMessageId);}));
            card.append(controls);group.section.append(card);
        }
        if(!list.childNodes.length)list.append(el('p',selectedStates.has('pending')&&selectedStates.size===1?'No pending proposals match these filters.':'No memories match these filters. Add a memory or try another search.','scp-x-empty'));
        view.status.textContent=shown+' saved memories shown'+(checked.size?' · '+checked.size+' selected':'');
        if(focusId){const id=focusId;focusId=null;requestAnimationFrame(()=>[...list.querySelectorAll('[data-memory-id]')].find(node=>node.dataset.memoryId===id)?.scrollIntoView({block:'center'}));}
    };
    search.addEventListener('input',render);availability.addEventListener('change',render);scopes.onChange(render);states.onChange(render);render();return view;
}

export function stageMemoryConsolidation(change,sourceMessageId,actor='ai') {
    const session=getCurrentSession(),visible=getVisibleMemories();
    const pool = actor === 'user' ? Object.values(getMemories()) : visible;
    const selected = Array.isArray(change.ids)
        ? [...new Set(change.ids)].map(id => pool.find(memory => memory.id === id))
        : visible.filter(memory => memory.scope === (change.scope || 'character') && Array.isArray(change.keys) && change.keys.includes(memory.key));
    if (selected.some(memory => !memory)) return null;
    if(selected.length<2)return null;
    if(selected.some(memory=>memory.locked))throw new Error('Locked memories cannot be consolidated. Unlock them first.');
    const first=selected[0],scopeKey=memory=>canonical([memory.scope,memory.scope!=='global'&&memory.charId,['chat','session'].includes(memory.scope)&&memory.chatId,memory.scope==='session'&&memory.sessionId,!!memory.temporary,memory.expiryChat,memory.expiresAtCount]);
    if(selected.some(memory=>scopeKey(memory)!==scopeKey(first)))throw new Error('Consolidation requires the same scope, owner and lifetime.');
    const id='memory_merge_'+promptHash(canonical([session.id,sourceMessageId,selected.map(memory=>[memory.id,memory.updatedAt||memory.createdAt]),change.value]));
    const existing=getChangeJournal(session).find(entry=>entry.id===id);if(existing)return existing.status==='pending'?existing:null;
    const before=Object.fromEntries(selected.map(memory=>[memory.id,clone(memory)])),after=Object.fromEntries(selected.map(memory=>[memory.id,null]));
    after[first.id]={...clone(first),value:actor==='user'?change.value:[...new Set(selected.flatMap(memory=>memory.value.split('\n')).map(line=>line.trim()).filter(Boolean))].join('\n'),updatedAt:Date.now(),actor,consolidatedFrom:selected.map(memory=>memory.id)};
    const entry=recordChangeProposalEvent(session,{id,source:'memory',sourceMessageId:sourceMessageId||'',target:'Memory consolidation / '+first.key,preview:change.reason||'Merge duplicate facts without losing unique lines',reversible:true});
    entry.actor=actor;entry.objectId=first.id;entry.undoData={kind:'batch',ids:selected.map(memory=>memory.id),before,after};entry.sessionName=session.name;persistLocalJournalNow(session);return entry;
}
