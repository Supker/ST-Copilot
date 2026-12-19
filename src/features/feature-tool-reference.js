import { TOOL_DEFINITIONS } from '../constants.js';
import { getActiveSession } from '../session.js';
import { modal, el } from '../ui/ui-expansion.js';

export const TOOL_RESPONSE_FIELDS = {
    get_extension_readme: { extension: 'Extension name', source: 'installed or github', source_url: 'Documentation location', installed_version: 'Installed version, when verified', sections: 'Selected document sections', available_documents: 'Allowed linked guides', next_page: 'Next page or null', version_note: 'What this source can verify', error: 'Present when lookup fails' },
    get_extension_settings: { extensions: 'Inventory when no extension is supplied', controls: 'Labels, types, current values and disabled states; credentials redacted', text: 'Mounted help text', settings_available: 'Whether the settings are mounted', truncated: 'Whether the snapshot was shortened', error: 'Present on failure' },
    search_chat: { found: 'Number of matches returned', total_matches: 'Total matching messages', truncated: 'True if capped by max_results', results: 'Matching message indices, roles, names and match-centered snippets' },
    get_chat_messages: { messages: 'Requested messages with index, role, name, full content and optional swipe metadata', not_found: 'Out-of-range or hidden indices', truncated: 'True if capped', total_chat_messages: 'Total raw messages in chat' },
    search_lorebook_entry: { found: 'Number of matches returned', total_matches: 'Total matching entries', truncated: 'True if capped by max_results', results: 'Book, uid, name, keys, keysecondary, content_preview, trigger/outlet flags, characterFilter and native settings' },
    get_lorebook_entry: { entries: 'Full untruncated entries with book, uid, name, keys, keysecondary, content, flags, characterFilter and optional native settings', not_found: 'Requests that could not be matched or are hidden', truncated: 'True if capped' },
    get_lorebooks: { lorebooks: 'Active book names, or an object of book names to entry lists when include_entries is true', total: 'Book count when returning names only', next_offset: 'Offset for next page when truncated' },
    ask_user: { answer: 'The answer entered by the user; cancellation is handled without inventing an answer', note: 'Copilot pauses for input. This action does not change story data.' },
    get_char_info: { name: 'Active character name (or characters[] for batch group lookup)', requested_fields: 'One property for each requested character field; stored text keeps its macros', alternate_greetings: 'When requested: objects with id and text', user_persona: 'When requested: unexpanded active user persona', error: 'Present when no character is active or member not found' },
    get_chat_stats: { total_messages: 'Visible message count', total_raw_messages: 'Total messages including hidden', hidden_messages: 'Hidden message count', user_messages: 'User count', assistant_messages: 'Assistant count', approx_tokens: 'Text estimate', first_message_index: 'First real index in ctx.chat', last_message_index: 'Last real index in ctx.chat', char_name: 'Character name', user_name: 'User name', group_members: 'Member names in group chats' },
    get_recent_messages: { messages: 'Objects with index, role, name and content; long messages are truncated', note: 'How to use the returned message indices' },
};

export function getToolReference(name, session = getActiveSession(false)) {
    const tool = TOOL_DEFINITIONS.find(item => item.name === name);
    if (!tool) return null;
    const calls = (session?.messages || []).flatMap(message => message.swipes?.[message.swipeIndex || 0]?.toolCalls || message.toolCalls || []);
    return { tool, response: TOOL_RESPONSE_FIELDS[name], latest: calls.filter(call => call.name === name).at(-1) || null };
}

export function openToolReference(name) {
    const reference = getToolReference(name);
    if (!reference) return;
    const { tool, response, latest } = reference;
    const view = modal('scp-tool-reference', tool.label + ' · Parameters', { wide: true });
    const code = value => el('pre', JSON.stringify(value, null, 2).slice(0, 24000), 'scp-tool-reference-code');
    view.body.append(el('p', tool.description, 'scp-x-intro'), el('h3', 'Model sends'), el('p', 'The call uses { name, input }. Required fields and accepted values are defined below.', 'scp-sp-hint'), code({ name: tool.name, input_schema: tool.schema }), el('h3', 'Tool returns'), code(response));
    if (latest) {
        const history = el('details'); history.append(el('summary', 'Latest call in this session'), el('h4', 'Sent parameters'), code(latest.input || {}), el('h4', 'Received result'), code(latest.result ?? { status: latest.status }));
        view.body.append(history);
    } else view.body.append(el('p', 'No call to this tool has been recorded in the current session.', 'scp-sp-hint'));
}
