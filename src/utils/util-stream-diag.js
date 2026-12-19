// Reads why a provider stopped (finish reason, safety block, in-stream error)
// from the raw response of a generation request.
//
// SillyTavern's ChatCompletionService drops finishReason / promptFeedback and
// swallows SSE errors inside tryParseStreamingError(..., { quiet: true }).
// Reading a clone of the response alongside SillyTavern lets Copilot explain
// empty or truncated replies instead of showing generic empty-response toasts.

const MAX_TOKENS_REASONS = ['length', 'max_tokens', 'max_output_tokens', 'stop_limit', 'model_length'];
const BLOCK_REASONS = [
    'safety', 'prohibited_content', 'blocklist', 'spii', 'recitation',
    'image_safety', 'content_filter', 'refusal', 'language', 'malformed_function_call',
];

function errorText(err) {
    if (!err) return null;
    if (typeof err === 'string') return err;
    if (err === true) return 'Unknown provider error';
    return err.message || err.error?.message || err.status || JSON.stringify(err).slice(0, 300);
}

// Folds one parsed JSON payload (an SSE `data:` object or a whole JSON body) into `diag`.
export function collectDiagnostics(diag, data) {
    if (!data || typeof data !== 'object') return diag;

    if (data.error) diag.error = errorText(data.error);
    else if (data.type === 'error') diag.error = errorText(data.error || data);
    else if (typeof data.message === 'string' && !data.choices && !data.candidates && !data.type) diag.error = data.message;
    else if (data.detail && !data.choices) diag.error = errorText(data.detail);

    if (data.promptFeedback?.blockReason) diag.blockReason = data.promptFeedback.blockReason;

    const addText = t => {
        if (typeof t !== 'string' || !t) return;
        diag.providerTextChars = (diag.providerTextChars || 0) + t.length;
        if ((diag.providerTextHead || '').length < 400) {
            diag.providerTextHead = ((diag.providerTextHead || '') + t).slice(0, 400);
        }
    };
    const addThought = t => {
        if (typeof t === 'string' && t) {
            diag.providerThoughtChars = (diag.providerThoughtChars || 0) + t.length;
        }
    };

    const cand = data.candidates?.[0];
    if (cand?.finishReason) diag.finishReason = cand.finishReason;
    if (cand?.finishMessage) diag.finishMessage = cand.finishMessage;
    for (const part of cand?.content?.parts || []) {
        // Only explicit `thought === true` marks hidden reasoning; `thought: null` is regular text.
        if (part?.thought === true) addThought(part.text);
        else addText(part?.text);
        if (part?.functionCall) diag.functionCall = part.functionCall.name || true;
    }

    for (const c of data.choices || []) {
        if (c?.finish_reason) diag.finishReason = c.finish_reason;
        const delta = c?.delta;
        const msg = c?.message;
        if (delta?.refusal || msg?.refusal) diag.refusal = delta?.refusal || msg?.refusal;
        const content = delta?.content ?? msg?.content;
        if (typeof content === 'string') addText(content);
        else if (Array.isArray(content)) {
            for (const block of content) {
                if (block?.type === 'thinking' || block?.thought === true) addThought(block.thinking || block.text);
                else if (typeof block?.text === 'string') addText(block.text);
            }
        }
        addThought(delta?.reasoning_content ?? delta?.reasoning ?? delta?.thinking ?? msg?.reasoning_content ?? msg?.reasoning ?? msg?.thinking);
        if (delta?.extra_content?.google?.thought === true) addThought(delta?.content);
        if (Array.isArray(delta?.reasoning_details)) {
            for (const rd of delta.reasoning_details) addThought(rd?.text || rd?.summary);
        }
        if (delta?.tool_calls || msg?.tool_calls) diag.functionCall = true;
    }

    if (data.type === 'content_block_delta') {
        if (data.delta?.type === 'text_delta') addText(data.delta.text);
        if (data.delta?.type === 'thinking_delta') addThought(data.delta.thinking);
    }
    if (Array.isArray(data.content)) {
        for (const b of data.content) {
            if (b?.type === 'text') addText(b.text);
            if (b?.type === 'thinking') addThought(b.thinking);
        }
    }
    if (data.delta?.stop_reason) diag.finishReason = data.delta.stop_reason;
    if (data.stop_reason) diag.finishReason = data.stop_reason;

    return diag;
}

export function diagnoseResponseText(text, diag = {}) {
    if (typeof text !== 'string' || !text) return diag;
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const body = JSON.parse(trimmed);
            for (const item of Array.isArray(body) ? body : [body]) collectDiagnostics(diag, item);
            return diag;
        } catch (_) { /* fall through to SSE parsing */ }
    }
    for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^data:\s?(.*)$/);
        if (!m || !m[1] || m[1] === '[DONE]') continue;
        try { collectDiagnostics(diag, JSON.parse(m[1])); } catch (_) { /* partial or non-JSON line */ }
    }
    return diag;
}

export async function diagnoseResponse(response) {
    const diag = { httpStatus: response?.status };
    try {
        diagnoseResponseText(await response.text(), diag);
    } catch (_) { /* aborted or unreadable */ }
    return diag;
}

export function isMaxTokensReason(reason) {
    return !!reason && MAX_TOKENS_REASONS.includes(String(reason).toLowerCase());
}

export function isBlockReason(reason) {
    return !!reason && BLOCK_REASONS.includes(String(reason).toLowerCase());
}

export function explainEmptyReply(diag) {
    if (!diag) return null;
    if (diag.error) return `The provider returned an error: ${diag.error}`;
    if (diag.blockReason) {
        return `The provider blocked the prompt (${diag.blockReason}). Try rephrasing or switching models for this request.`;
    }
    if (diag.refusal) return `The model refused: ${diag.refusal}`;
    if (isBlockReason(diag.finishReason)) {
        const extra = diag.finishMessage ? ` ${diag.finishMessage}` : '';
        return `The provider stopped the reply with no text (finish reason ${diag.finishReason}), which indicates a content filter or block.${extra}`;
    }
    if (diag.functionCall) {
        return 'The model returned a native function call instead of text, which ST-Copilot does not execute directly. Try regenerating or switching models.';
    }
    if (diag.providerTextChars > 0) {
        return `The provider sent ${diag.providerTextChars} characters of text, but SillyTavern passed none of it on. Preview: "${(diag.providerTextHead || '').slice(0, 120)}"`;
    }
    if (diag.providerThoughtChars > 0 && !isMaxTokensReason(diag.finishReason)) {
        return `The model only produced reasoning/thinking (${diag.providerThoughtChars} characters) and no final answer text. Try again or lower thinking effort.`;
    }
    if (isMaxTokensReason(diag.finishReason)) return null;
    if (diag.finishReason) return `The provider ended the reply with no text (finish reason ${diag.finishReason}).`;
    return null;
}
