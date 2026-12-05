import {
    getSettings,
    saveSettings,
    getChatBucket,
    getCurrentSession,
    saveSessionsToMetadata,
    setActiveSession,
    branchSessionAtMessage,
    getSessionActivationToken,
    createSession,
    showSessionDialog,
} from '../session.js';
import { showCustomDialog } from '../utils/util-dom.js';
import { el, action, input, field, toggle, modal } from '../ui/ui-expansion.js';
import { createId } from '../utils/util-id.js';
import { showColorPicker, tagColors } from '../utils/util-colorpicker.js';
import { icon, decorateAction } from '../ui/ui-icons.js';

export function getSessionTags() {
    return (getSettings().sessionTags ||= {});
}
export function renameSessionTag(id, name) {
    if (!getSessionTags()[id] || !String(name).trim()) return;
    getSessionTags()[id].name = String(name).trim();
    saveSettings();
}
export function deleteSessionTag(id) {
    delete getSessionTags()[id];
    for (const session of getChatBucket().sessions)
        session.tags = (session.tags || []).filter((tag) => tag !== id);
    saveSettings();
    saveSessionsToMetadata();
}
export function sortSessions(sessions) {
    return sessions
        .map((session, index) => ({ session, index }))
        .sort((a, b) => Number(!!b.session.pinned) - Number(!!a.session.pinned) || a.index - b.index)
        .map((row) => row.session);
}
export async function showSession(session, messageId) {
    const bucket = getChatBucket(),
        activation = getSessionActivationToken();
    if (!bucket.sessions.includes(session)) throw new Error('This session is no longer available.');
    const current = getCurrentSession();
    if (
        current !== session &&
        current?.isTemporary &&
        !(await showCustomDialog({
            type: 'confirm',
            title: 'Switch session?',
            message: 'The current temporary session will be deleted.',
        }))
    )
        return;
    if (getChatBucket() !== bucket || getSessionActivationToken() !== activation)
        throw new Error('The active chat or session changed. Reopen the session list.');
    setActiveSession(session.id);
    const selectedActivation = getSessionActivationToken();
    const [chat, app, windowUI] = await Promise.all([
        import('../ui/ui-chat.js'),
        import('../index.js'),
        import('../ui/ui-window.js'),
    ]);
    if (
        getChatBucket() !== bucket ||
        getSessionActivationToken() !== selectedActivation ||
        getCurrentSession() !== session
    )
        return;
    windowUI.showWindow();
    app.refreshSessionDropdown?.();
    chat.renderSession(session);
    if (messageId)
        requestAnimationFrame(() => {
            if (getChatBucket() === bucket && getSessionActivationToken() === selectedActivation)
            {
                const node = [...document.querySelectorAll('.scp-msg')].find(node => node.dataset.id === messageId);
                node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                node?.classList.add('scp-source-highlight');
                setTimeout(() => node?.classList.remove('scp-source-highlight'), 1800);
            }
        });
}
export async function branchFromMessage(messageId) {
    const source = getCurrentSession(),
        activation = getSessionActivationToken();
    if (
        !source ||
        !(await showCustomDialog({
            type: 'confirm',
            title: 'Branch conversation?',
            message:
                'Create an independent conversation through this message? Existing world changes remain applied. Copied proposals are historical and cannot be applied again.',
        }))
    )
        return;
    if (source !== getCurrentSession() || activation !== getSessionActivationToken())
        throw new Error('The active session changed.');
    const branch = branchSessionAtMessage(source, messageId);
    await showSession(branch);
}
export function sessionTagBadges(session) {
    const wrap = el('span', null, 'scp-x-tags');
    for (const id of session.tags || []) {
        const tag = getSessionTags()[id];
        if (!tag) continue;
        const badge = el('span', tag.name, 'scp-x-tag');
        const colors = tagColors(tag.color);
        badge.style.setProperty('--tag-color', colors.background);
        badge.style.background = colors.background;
        badge.style.color = colors.text;
        wrap.append(badge);
    }
    return wrap;
}
function formatSessionRelativeTime(session) {
    const lastMsg = session.messages?.[session.messages.length - 1];
    const ts = lastMsg?.timestamp || session.updatedAt || session.createdAt;
    if (!ts || !Number.isFinite(Number(ts))) return '';
    const diffMs = Math.max(0, Date.now() - Number(ts));
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    try {
        return new Date(Number(ts)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (_) {
        return '';
    }
}

function getSessionPreview(session) {
    const msgs = session.messages || [];
    if (!msgs.length) return '';
    const last = msgs[msgs.length - 1];
    const raw = String(last?.content || '').replace(/```[\s\S]*?```/g, '[code]').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    const prefix = last.role === 'user' ? 'You: ' : last.role === 'assistant' ? 'Copilot: ' : '';
    const clipped = raw.length > 105 ? raw.slice(0, 104).trimEnd() + '…' : raw;
    return prefix + clipped;
}

export function openSessionOrganizer({ pinnedOnly = false, tagsOnly = false } = {}) {
    const view = modal('scp-session-organizer', tagsOnly ? 'Session tags' : 'Copilot sessions');
    view.dialog?.classList?.add('scp-so-dialog');
    const bucket = getChatBucket();
    const valid = () => getChatBucket() === bucket;
    view.overlay._scpContextCheck = valid;
    const search = input('', 'search');
    search.placeholder = tagsOnly ? 'Search tags…' : 'Search session names, previews, or tags…';
    const filter = el('select', null, 'scp-sp-select');
    const redrawFilters = () => {
        const previous = filter.value;
        filter.replaceChildren();
        for (const [value, text] of [
            ['all', 'All sessions'],
            ['pinned', 'Pinned sessions'],
            ['untagged', 'Untagged'],
            ...Object.entries(getSessionTags()).map(([id, tag]) => [id, tag.name]),
        ]) {
            const option = el('option', text);
            option.value = value;
            filter.append(option);
        }
        filter.value = [...filter.options].some((o) => o.value === previous)
            ? previous
            : pinnedOnly
              ? 'pinned'
              : 'all';
    };
    redrawFilters();

    const headerBanner = el('div', null, 'scp-so-banner');
    const bannerCopy = el('div', null, 'scp-so-banner-copy');
    const bannerDesc = el(
        'p',
        tagsOnly
            ? 'Create reusable colored tags to group related Copilot threads across your chats.'
            : 'Switch between Copilot conversations for this chat, pin key threads to the top, or organize them with colored tags.',
        'scp-so-banner-desc',
    );
    const bannerMeta = el('div', null, 'scp-so-banner-meta');
    bannerCopy.append(bannerDesc, bannerMeta);
    headerBanner.append(bannerCopy);

    if (!tagsOnly) {
        const newSessionBtn = decorateAction(
            action('New session', async () => {
                if (!valid()) throw new Error('Chat changed.');
                const current = getCurrentSession();
                if (current?.isTemporary) {
                    const ok = await showCustomDialog({
                        type: 'confirm',
                        title: 'Delete Temporary Session?',
                        message: 'Your current session is temporary. Creating a new one will permanently delete it. Continue?',
                    });
                    if (!ok || !valid()) return;
                }
                const defaultName = `Session ${bucket.sessions.length + 1}`;
                const result = await showSessionDialog({ defaultName });
                if (result === null || !valid()) return;
                const created = createSession(result.name.trim() || defaultName, result.isTemporary);
                view.close();
                await showSession(created);
            }),
            'plus',
            'primary',
        );
        headerBanner.append(newSessionBtn);
    }

    const toolbar = el('div', null, 'scp-x-toolbar scp-so-toolbar');
    if (tagsOnly) toolbar.append(search);
    else toolbar.append(search, filter);

    let closePicker;
    const editTag = (id) => {
        const tag = getSessionTags()[id],
            editor = modal('scp-tag-edit', tag ? 'Edit tag' : 'Create tag', {
                isCurrent: valid,
                onClose: () => {
                    closePicker?.();
                },
            }),
            name = input(tag?.name || '');
        let value = tag?.color || '#68b5d5';
        const preview = el('span', name.value || 'Tag preview', 'scp-x-tag scp-tag-preview');
        const paint = () => {
            const colors = tagColors(value);
            preview.textContent = name.value.trim() || 'Tag preview';
            preview.style.background = colors.background;
            preview.style.color = colors.text;
            preview.style.borderColor = colors.background;
        };
        const color = decorateAction(
            action('Choose color', () => {
                closePicker = showColorPicker(color, value, (next) => {
                    value = next;
                    paint();
                });
            }),
            'tag',
        );
        name.setAttribute('aria-label', 'Tag name');
        name.addEventListener('input', paint);
        paint();
        editor.body.append(
            field('Tag name', name),
            el('small', 'Tags help you find related conversations.', 'scp-x-muted'),
            preview,
            color,
            action('Save', () => {
                if (!valid()) throw new Error('Chat changed.');
                if (!name.value.trim()) throw new Error('Enter a tag name.');
                getSessionTags()[id || createId()] = { name: name.value.trim(), color: value };
                saveSettings();
                editor.close();
                redrawFilters();
                render();
            }),
        );
    };
    toolbar.append(
        decorateAction(
            action('Create tag', () => editTag()),
            'tag',
        ),
    );
    const list = el('div', null, 'scp-so-list');
    view.body.append(headerBanner, toolbar, list);

    const editTags = (session) => {
        const edit = modal('scp-session-tags', 'Manage tags: ' + session.name);
        for (const [id, tag] of Object.entries(getSessionTags())) {
            const row = el('div', null, 'scp-x-toolbar scp-so-tag-assign-row');
            row.append(
                toggle(tag.name, (session.tags || []).includes(id), (checked) => {
                    if (!valid()) throw new Error('Chat changed.');
                    session.tags = checked
                        ? [...new Set([...(session.tags || []), id])]
                        : (session.tags || []).filter((t) => t !== id);
                    saveSessionsToMetadata();
                    render();
                }),
            );
            row.prepend(sessionTagBadges({ tags: [id] }));
            row.append(
                action('Edit tag', () => editTag(id)),
                action('Delete tag', async () => {
                    if (
                        !(await showCustomDialog({
                            type: 'confirm',
                            title: 'Delete tag?',
                            message: 'Remove this tag from all sessions? Sessions will be kept.',
                        }))
                    )
                        return;
                    if (!valid()) throw new Error('Chat changed.');
                    deleteSessionTag(id);
                    edit.close();
                    redrawFilters();
                    render();
                }),
            );
            edit.body.append(row);
        }
        if (!edit.body.childNodes.length) edit.body.append(el('p', 'Create a tag first to organize your sessions.', 'scp-x-empty'));
    };

    const buildSessionCard = (session) => {
        const isActive = session.id === bucket.activeSessionId;
        const card = el(
            'article',
            null,
            `scp-x-card scp-so-card${isActive ? ' is-active' : ''}${session.pinned ? ' is-pinned' : ''}`,
        );

        const top = el('div', null, 'scp-so-card-top');
        const mainBtn = el('button', null, 'scp-so-main');
        mainBtn.type = 'button';
        mainBtn.title = `Open "${session.name}"`;
        mainBtn.addEventListener('click', async () => {
            view.close();
            await showSession(session);
        });

        const titleRow = el('div', null, 'scp-so-title-row');
        const iconWrap = el('span', null, 'scp-so-icon');
        iconWrap.append(icon(session.pinned ? 'pin' : 'chat'));
        const nameEl = el('span', session.name, 'scp-so-name');
        titleRow.append(iconWrap, nameEl);

        if (isActive) titleRow.append(el('span', 'Active', 'scp-so-badge scp-so-badge-active'));
        if (session.isTemporary) titleRow.append(el('span', 'Temp', 'scp-so-badge scp-so-badge-temp'));
        if (session.overrides && Object.keys(session.overrides).length > 0) {
            titleRow.append(el('span', 'Custom', 'scp-so-badge scp-so-badge-custom'));
        }

        const previewText = getSessionPreview(session);
        const previewEl = el(
            'div',
            previewText || 'Empty session — click to open and start chatting',
            `scp-so-preview${previewText ? '' : ' is-empty'}`,
        );

        const metaRow = el('div', null, 'scp-so-meta');
        const msgCount = session.messages?.length || 0;
        metaRow.append(el('span', `${msgCount} ${msgCount === 1 ? 'message' : 'messages'}`, 'scp-so-meta-item'));
        const relTime = formatSessionRelativeTime(session);
        if (relTime) metaRow.append(el('span', '·', 'scp-so-meta-sep'), el('span', relTime, 'scp-so-meta-item'));
        const badges = sessionTagBadges(session);
        if (badges.childNodes.length) metaRow.append(badges);

        mainBtn.append(titleRow, previewEl, metaRow);

        const actions = el('div', null, 'scp-so-actions');
        const pinBtn = action(session.pinned ? 'Unpin' : 'Pin', () => {
            session.pinned = !session.pinned;
            saveSessionsToMetadata();
            render();
        });
        pinBtn.classList.add('scp-so-act-btn');
        if (session.pinned) pinBtn.classList.add('is-pinned');

        const tagsBtn = action('Tags', () => editTags(session));
        tagsBtn.classList.add('scp-so-act-btn');

        const renameBtn = action('Rename', async () => {
            const name = await showCustomDialog({
                type: 'prompt',
                title: 'Rename session',
                message: 'Session name:',
                defaultValue: session.name,
            });
            if (typeof name === 'string' && name.trim() && valid()) {
                session.name = name.trim();
                saveSessionsToMetadata();
                render();
            }
        });
        renameBtn.classList.add('scp-so-act-btn');

        actions.append(pinBtn, tagsBtn, renameBtn);
        top.append(mainBtn, actions);
        card.append(top);

        if (session.branchedFrom) {
            const branchRow = el('div', null, 'scp-so-branch');
            const origin = bucket.sessions.find((s) => s.id === session.branchedFrom.sessionId);
            if (origin) {
                const jumpBtn = action('Branched from: ' + session.branchedFrom.name, () => {
                    view.close();
                    return showSession(origin, session.branchedFrom.messageId);
                });
                jumpBtn.classList.add('scp-so-branch-btn');
                branchRow.append(jumpBtn);
            } else {
                branchRow.append(
                    el('small', 'Branched from: ' + session.branchedFrom.name + ' (source unavailable)', 'scp-x-muted'),
                );
            }
            card.append(branchRow);
        }
        return card;
    };

    const render = () => {
        list.replaceChildren();
        if (!valid()) {
            list.append(el('p', 'The chat changed. Reopen the session list.', 'scp-x-empty'));
            return;
        }
        if (tagsOnly) {
            const allTags = Object.entries(getSessionTags());
            bannerMeta.textContent = `${allTags.length} ${allTags.length === 1 ? 'tag' : 'tags'} defined`;
            for (const [id, tag] of allTags) {
                if (!tag.name.toLocaleLowerCase().includes(search.value.toLocaleLowerCase())) continue;
                const count = bucket.sessions.filter((s) => (s.tags || []).includes(id)).length;
                const card = el('article', null, 'scp-x-card scp-tag-library-row');
                const left = el('div', null, 'scp-so-tag-row-left');
                left.append(
                    sessionTagBadges({ tags: [id] }),
                    el('small', `${count} ${count === 1 ? 'session' : 'sessions'} in this chat`, 'scp-x-muted'),
                );
                const right = el('div', null, 'scp-so-actions');
                right.append(
                    action('Edit tag', () => editTag(id)),
                    action('Delete tag', async () => {
                        if (
                            await showCustomDialog({
                                type: 'confirm',
                                title: 'Delete tag?',
                                message: 'Remove this tag from every session?',
                            })
                        ) {
                            if (!valid()) return;
                            deleteSessionTag(id);
                            redrawFilters();
                            render();
                        }
                    }),
                );
                card.append(left, right);
                list.append(card);
            }
            if (!list.childNodes.length)
                list.append(
                    el(
                        'p',
                        'Create your first tag, then assign it from a session’s Tags button.',
                        'scp-x-empty',
                    ),
                );
            return;
        }

        const totalSessions = bucket.sessions.length;
        const pinnedTotal = bucket.sessions.filter((s) => s.pinned).length;
        bannerMeta.textContent = `${totalSessions} ${totalSessions === 1 ? 'session' : 'sessions'}${pinnedTotal ? ` · ${pinnedTotal} pinned` : ''}`;

        const query = search.value.toLocaleLowerCase().trim();
        const visible = [];
        for (const session of sortSessions(bucket.sessions)) {
            const tags = (session.tags || []).filter((id) => getSessionTags()[id]);
            if (
                (filter.value === 'pinned' && !session.pinned) ||
                (filter.value === 'untagged' && tags.length) ||
                (!['all', 'pinned', 'untagged'].includes(filter.value) && !tags.includes(filter.value))
            )
                continue;
            const hay = [session.name, getSessionPreview(session), ...tags.map((id) => getSessionTags()[id].name)]
                .join(' ')
                .toLocaleLowerCase();
            if (query && !hay.includes(query)) continue;
            visible.push(session);
        }

        if (!visible.length) {
            list.append(
                el(
                    'p',
                    query || filter.value !== 'all'
                        ? 'No sessions match these filters.'
                        : 'No sessions in this chat yet. Click “New session” to start one.',
                    'scp-x-empty',
                ),
            );
            return;
        }

        const pinnedList = visible.filter((s) => s.pinned);
        const regularList = visible.filter((s) => !s.pinned);
        const showGroups = filter.value === 'all' && pinnedList.length > 0 && regularList.length > 0;

        const appendGroup = (heading, sessions) => {
            if (!sessions.length) return;
            if (showGroups) {
                const label = el('div', null, 'scp-so-group-heading');
                label.append(el('span', heading), el('span', String(sessions.length), 'scp-so-group-count'));
                list.append(label);
            }
            for (const s of sessions) list.append(buildSessionCard(s));
        };

        appendGroup('Pinned', pinnedList);
        appendGroup('All sessions', regularList);
    };
    search.addEventListener('input', render);
    filter.addEventListener('change', render);
    render();
    return view;
}
