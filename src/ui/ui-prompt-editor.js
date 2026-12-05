import { getSettings, saveSettings } from '../session.js';
import { escHtml, showCustomDialog } from '../utils/util-dom.js';
import { el, action, modal } from './ui-expansion.js';

export async function macroNames() {
    const known = new Set([
        'char',
        'active_prompts_names',
        'prompt_edit_format',
        'user',
        'description',
        'personality',
        'scenario',
        'persona',
        'mesexamples',
        'original',
        'outlet',
        'trim',
        'newline',
        'space',
        'noop',
        'lastmessage',
        'lastusermessage',
        'lastcharmessage',
        'firstmessage',
        'time',
        'date',
        'isodate',
        'isotime',
        'random',
        'pick',
        'roll',
        'getvar',
        'setvar',
        'addvar',
        'incvar',
        'decvar',
        'getglobalvar',
        'setglobalvar',
        'if',
        'else',
        '/if',
    ]);
    try {
        const path = '/scripts/macros.js';
        const { MacrosParser } = await import(path);
        for (const row of MacrosParser) known.add(row.key.toLowerCase());
    } catch (_) {}
    try {
        const path = '/scripts/macros/macro-system.js';
        const { macros } = await import(path);
        for (const row of macros.registry.getAllMacros()) known.add(row.name.toLowerCase());
    } catch (_) {}
    return known;
}
export function inspectMacros(text, known) {
    return [...new Set(text.match(/\{\{[^{}]*\}\}/g) || [])].map((token) => {
        const name = token
            .slice(2, -2)
            .trim()
            .split(/::|\s|\(/)[0]
            .toLowerCase();
        return { token, known: known.has(name) || name.startsWith('//') || name.startsWith('!') || /^\d/.test(name) };
    });
}
export function highlightPrompt(text) {
    const pattern = /(\{\{[^{}]*\}\}|<\/?[\w:-]+\b[^>]*>|^#{1,6}\s.*$|\*\*[^\n]+?\*\*|`[^`\n]+`)/gm;
    let out = '',
        last = 0;
    for (const match of text.matchAll(pattern)) {
        out += escHtml(text.slice(last, match.index));
        const tag = match[0].startsWith('{{') ? 'mark' : match[0].startsWith('<') ? 'em' : 'b';
        out += `<${tag}>${escHtml(match[0])}</${tag}>`;
        last = match.index + match[0].length;
    }
    return out + escHtml(text.slice(last));
}
export function enhancePromptEditor(area, textarea, profile, row) {
    const key = JSON.stringify([profile.presetName, row.id]);
    const originals = (getSettings().nativePromptOriginals ||= {});
    if (!Object.hasOwn(originals, key)) {
        originals[key] = row.content;
        saveSettings();
    }
    const controls = el('div', null, 'scp-x-toolbar'),
        status = el('div', '', 'scp-sp-hint'),
        macros = el('div', '', 'scp-sp-hint');
    const preview = el('pre', null, 'scp-editor-highlight');
    preview.setAttribute('aria-label', 'Syntax preview');
    const wrap = textarea.closest('label') || textarea.parentElement;
    const surface=el('div',null,'scp-prompt-editor-surface');textarea.before(surface);surface.append(textarea);
    let fullscreen = false, expandedView = null,
        known = new Set(),
        timer;
    const update = () => {
        const tokens = Math.ceil([...textarea.value].length / 3.5),
            baseline = Math.ceil([...row.content].length / 3.5),
            delta = tokens - baseline;
        status.textContent = `≈ ${tokens.toLocaleString()} tokens (${delta >= 0 ? '+' : ''}${delta.toLocaleString()} from opened version)`;
        clearTimeout(timer);
        timer = setTimeout(() => {
            preview.innerHTML = highlightPrompt(textarea.value);
            const list = inspectMacros(textarea.value, known);
            macros.textContent = list.length
                ? 'Macros: ' +
                  list
                      .map((item) => item.token + (item.known ? '' : ' — unverified/custom; may resolve at generation'))
                      .join(' · ')
                : 'No macros';
        }, 120);
    };
    controls.append(
        action('Expand editor', () => {
            if (expandedView) { expandedView.close();return; }
            const placeholder=document.createComment('prompt editor position');surface.before(placeholder);
            fullscreen=true;
            expandedView=modal('scp-expanded-prompt-editor','Prompt editor',{wide:true,animate:true,onClose:()=>{
                placeholder.replaceWith(surface);fullscreen=false;expandedView=null;
                controls.firstChild.textContent='Expand editor';textarea.focus({preventScroll:true});
            }});
            expandedView.overlay.classList.add('scp-prompt-editor-overlay');
            controls.firstChild.textContent='Done editing';
            expandedView.body.append(el('p','Edits remain in your draft. Return to the prompt form to save to the preset.','scp-x-intro'),surface);
            requestAnimationFrame(()=>textarea.focus({preventScroll:true}));
        }),
        action('Restore original', async () => {
            if (
                !(await showCustomDialog({
                    type: 'confirm',
                    title: 'Restore original prompt?',
                    message:
                        'Replace this draft with the version saved before its first edit in Copilot? Save the preset to apply the restoration.',
                }))
            )
                return;
            textarea.value = originals[key];
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }),
    );
    controls.append(status);
    surface.prepend(controls);surface.append(macros, preview);
    const nativePath = '/scripts/PromptManager.js';
    import(nativePath)
        .then(({ chatCompletionDefaultPrompts }) => {
            const original = chatCompletionDefaultPrompts?.prompts?.find((prompt) => prompt.identifier === row.id);
            if (typeof original?.content !== 'string' || !original.content.trim() || !wrap.isConnected) return;
            controls.append(
                action('Restore SillyTavern default', async () => {
                    if (
                        !(await showCustomDialog({
                            type: 'confirm',
                            title: 'Restore SillyTavern default?',
                            message:
                                'Replace this draft with the built-in SillyTavern prompt? Save the preset to apply it.',
                        }))
                    )
                        return;
                    textarea.value = original.content;
                    textarea.dispatchEvent(new Event('input', { bubbles: true }));
                }),
            );
        })
        .catch(() => {});
    textarea.addEventListener('input', update);
    textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && fullscreen) {
            event.stopPropagation();
            expandedView?.close();
        }
    });
    macroNames().then((names) => {
        known = names;
        update();
    });
    update();
}

export function attachPromptDrag(nav, onReorder) {
    let drag = null;
    nav.addEventListener('pointerdown', (event) => {
        const handle = event.target.closest('.scp-pm-drag');
        if (!handle || handle.disabled || event.button > 0) return;
        event.preventDefault();
        const row = handle.closest('.scp-pm-nav-row');
        drag = { row, handle, original: [...nav.children], pointer: event.pointerId };
        handle.setPointerCapture(event.pointerId);
        row.classList.add('scp-pm-dragging');
    });
    nav.addEventListener('pointermove', (event) => {
        if (!drag || event.pointerId !== drag.pointer) return;
        event.preventDefault();
        const rows = [...nav.children].filter((row) => row !== drag.row),
            target = rows.find(
                (row) => event.clientY < row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2,
            );
        const positions = new Map([...nav.children].map((row) => [row, row.getBoundingClientRect().top]));
        nav.insertBefore(drag.row, target || null);
        for (const row of nav.children) {
            const offset = positions.get(row) - row.getBoundingClientRect().top;
            if (offset && row.animate)
                row.animate([{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }], {
                    duration: 160,
                });
        }
        const bounds = nav.getBoundingClientRect();
        if (event.clientY < bounds.top + 35) nav.scrollTop -= 12;
        else if (event.clientY > bounds.bottom - 35) nav.scrollTop += 12;
    });
    const finish = async (event, cancel) => {
        if (!drag || event.pointerId !== drag.pointer) return;
        const current = drag;
        drag = null;
        current.row.classList.remove('scp-pm-dragging');
        if (cancel) {
            nav.replaceChildren(...current.original);
            return;
        }
        const ids = [...nav.children].map((row) => row.dataset.promptId);
        if (ids.join('|') === current.original.map((row) => row.dataset.promptId).join('|')) return;
        try {
            await onReorder(ids);
        } catch (error) {
            nav.replaceChildren(...current.original);
            globalThis.toastr?.error(error.message);
        }
    };
    nav.addEventListener('pointerup', (event) => finish(event, false));
    nav.addEventListener('pointercancel', (event) => finish(event, true));
}
