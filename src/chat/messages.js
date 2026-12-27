import './chat-messages.css';
import { icon } from '../icons.js';
import { esc, renderBody, dayLabel, timeLabel, ago, groupMessages } from './format.js';
import { mountComposer } from './composer.js';
import { mountChannelMenu } from './channel-admin.js';

const NEAR_PX = 48;
const initials = (name) => String(name).split(' ').map((w) => w[0]).join('').slice(0, 2);
const firstName = (users, id) => String(users[id]?.name ?? 'Someone').split(' ')[0];
const sel = (act, id) => `[data-act="${act}"][data-id="${CSS.escape(id)}"]`;

// Renders a message list into `root` (a scroll container with role=log) and owns its row actions:
// reply, edit (inline), delete (inline confirm), copy code, retry. Used by the channel view and the thread pane.
// threadable: show "Reply in thread" and reply counts. onNew: called when a message arrives while scrolled up.
export function createMessageList(root, store, { users = {}, meId, threadable = true, onNew } = {}) {
  const ac = new AbortController();
  const opt = { signal: ac.signal };
  let items = [];
  let byId = new Map();
  let empty = '';
  let stuck = true;
  let firstSeen = null;
  let lastSeen = null;
  let editId = null;
  let draft = '';
  let confirmId = null;
  const errs = new Map(); // row id -> inline error text, cleared on the next action on that row
  const saving = new Set();

  const btn = (act, id, label, ic) => `<button type="button" class="icon-btn" data-act="${act}" data-id="${esc(id)}" aria-label="${label}" title="${label}">${icon(ic, 14)}</button>`;

  function actionsHtml(m, mine) {
    if (confirmId === m.id) {
      return `<div class="ch-acts on" role="group" aria-label="Confirm delete">
        <span class="ch-ask">Delete this message?</span>
        <button type="button" class="btn ghost" data-act="del-no" data-id="${esc(m.id)}">Cancel</button>
        <button type="button" class="btn danger" data-act="del-yes" data-id="${esc(m.id)}">Delete</button></div>`;
    }
    if (m.deleted || m.status || editId === m.id) return '';
    const own = mine ? btn('edit', m.id, 'Edit message', 'square-pen') + btn('del', m.id, 'Delete message', 'trash-2') : '';
    return `<div class="ch-acts" role="toolbar" aria-label="Message actions">${threadable ? btn('reply', m.id, 'Reply in thread', 'message-square') : ''}${own}</div>`;
  }

  function bodyHtml(m) {
    if (m.deleted) return '<p class="ch-del">Message deleted</p>';
    if (editId === m.id) {
      return `<div class="ch-edit"><textarea rows="2" data-act="edit-input" data-id="${esc(m.id)}" aria-label="Edit message">${esc(draft)}</textarea>
        <div class="ch-edit-row"><span class="ch-hint">Enter to save · Esc to cancel</span>
        <button type="button" class="btn ghost" data-act="edit-cancel" data-id="${esc(m.id)}">Cancel</button>
        <button type="button" class="btn primary" data-act="edit-save" data-id="${esc(m.id)}">Save</button></div></div>`;
    }
    if (m.kind === 'code') {
      return `<div class="ch-code"><div class="ch-code-h"><span>${esc(m.lang || 'text')}</span>
        <button type="button" class="icon-btn" data-act="copy" data-id="${esc(m.id)}" aria-label="Copy code" title="Copy code">${icon('copy', 13)}</button></div>
        <pre><code>${esc(m.body)}</code></pre></div>`;
    }
    return `<div class="ch-text">${renderBody(m.body, users)}</div>`;
  }

  function rowHtml(m, first) {
    const u = users[m.userId] ?? { name: 'Unknown user', color: '#64748B' };
    const mine = m.userId === meId;
    const n = m.replyCount ?? 0;
    const replies = threadable && n > 0 && !m.deleted
      ? `<button type="button" class="ch-replies" data-act="thread" data-id="${esc(m.id)}">${icon('message-square', 12)}<span>${n} ${n === 1 ? 'reply' : 'replies'} · last reply ${ago(m.lastReplyAt ?? m.createdAt)}</span></button>`
      : '';
    const status = m.status === 'failed'
      ? `<span class="ch-status failed">Not sent</span><button type="button" class="ch-retry" data-act="retry" data-id="${esc(m.id)}">Retry</button>`
      : m.status === 'sending' ? '<span class="ch-status">Sending…</span>' : '';
    const head = first
      ? `<div class="ch-who"><b>${esc(u.name)}</b><time datetime="${new Date(m.createdAt).toISOString()}">${timeLabel(m.createdAt)}</time></div>`
      : '';
    const avatar = first
      ? `<span class="av" style="background:${esc(u.color)}" aria-hidden="true">${esc(initials(u.name))}</span>`
      : '<span class="ch-gutter" aria-hidden="true"></span>';
    const edited = m.editedAt && !m.deleted ? ' <span class="ch-edited">(edited)</span>' : '';
    return `<article class="ch-msg${first ? '' : ' cont'}${m.status ? ` ${m.status}` : ''}" data-id="${esc(m.id)}" aria-label="${esc(u.name)}, ${esc(timeLabel(m.createdAt))}">
      ${avatar}<div class="ch-main">${head}${bodyHtml(m)}${edited}${replies}${status}${errs.has(m.id) ? `<p class="ch-err" role="alert">${esc(errs.get(m.id))}</p>` : ''}</div>${actionsHtml(m, mine)}</article>`;
  }

  function listHtml() {
    if (!items.length) return empty;
    const now = Date.now();
    return groupMessages(items).map((d) => `<div class="ch-day" role="separator"><span>${esc(dayLabel(d.ts, now))}</span></div>`
      + d.runs.map((r) => `<div class="ch-run">${r.messages.map((m, i) => rowHtml(m, i === 0)).join('')}</div>`).join('')).join('');
  }

  // Redraw keeping scroll (stick to bottom, or hold position when older messages were prepended) and focus.
  function paint(refocus) {
    const a = document.activeElement;
    const keep = root.contains(a) && a.dataset.act ? sel(a.dataset.act, a.dataset.id) : null;
    const prevH = root.scrollHeight;
    const prevTop = root.scrollTop;
    const prepend = firstSeen !== null && items.findIndex((m) => m.id === firstSeen) > 0;
    const grew = !prepend && !stuck && lastSeen !== null && items.at(-1)?.id !== lastSeen;
    root.innerHTML = listHtml();
    if (prepend) root.scrollTop = prevTop + root.scrollHeight - prevH;
    else if (stuck) root.scrollTop = root.scrollHeight;
    firstSeen = items[0]?.id ?? null;
    lastSeen = items.at(-1)?.id ?? null;
    if (grew) onNew?.();
    const target = refocus ?? keep;
    const el = target && root.querySelector(target);
    if (el) {
      el.focus({ preventScroll: true });
      if (el.localName === 'textarea') el.setSelectionRange(el.value.length, el.value.length);
    }
  }

  // Save keeps edit mode open with the text when the request fails, so nothing typed is lost.
  async function save(id) {
    if (saving.has(id)) return;
    const body = draft.trim();
    if (!body || body === byId.get(id)?.body) { editId = null; paint(sel('edit', id)); return; }
    saving.add(id);
    errs.delete(id);
    try {
      await store.edit(id, body);
      editId = null;
    } catch {
      errs.set(id, 'Could not save your edit. Your text is kept, try again.');
    } finally {
      saving.delete(id);
      paint(sel(editId === id ? 'edit-input' : 'edit', id));
    }
  }

  // Delete closes the confirm bar; on failure the message stays as it was, with an error under it.
  async function remove(id) {
    confirmId = null;
    errs.delete(id);
    try {
      await store.remove(id);
    } catch {
      errs.set(id, 'Could not delete this message. Try again.');
      paint(sel('del', id));
    }
  }

  // Opening a thread that fails closes the pane again and shows the error under the row.
  function openThread(id) {
    errs.delete(id);
    store.openThread(id).catch(() => {
      store.closeThread();
      errs.set(id, 'Could not open this thread. Try again.');
      paint();
    });
  }

  function copy(button, text) {
    navigator.clipboard?.writeText(text).then(() => {
      button.innerHTML = icon('check', 13);
      setTimeout(() => { button.innerHTML = icon('copy', 13); }, 1500);
    }, () => {});
  }

  root.addEventListener('scroll', () => { stuck = root.scrollHeight - root.scrollTop - root.clientHeight < NEAR_PX; }, opt);
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !root.contains(b)) return;
    const id = b.dataset.id;
    const m = byId.get(id);
    switch (b.dataset.act) {
      case 'reply':
      case 'thread': openThread(id); break;
      case 'edit': editId = id; draft = m.body; errs.delete(id); paint(sel('edit-input', id)); break;
      case 'edit-cancel': editId = null; paint(sel('edit', id)); break;
      case 'edit-save': save(id); break;
      case 'del': confirmId = id; paint(sel('del-no', id)); break;
      case 'del-no': confirmId = null; paint(sel('del', id)); break;
      case 'del-yes': remove(id); break;
      case 'copy': copy(b, m.body); break;
      case 'retry': store.retry(id); break;
    }
  }, opt);
  root.addEventListener('input', (e) => {
    if (e.target.dataset?.act === 'edit-input') draft = e.target.value;
  }, opt);
  root.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t.dataset?.act !== 'edit-input') return;
    // Esc cancels the edit here only; it must not reach the thread pane's Esc handler.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editId = null; paint(sel('edit', t.dataset.id)); }
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(t.dataset.id); }
  }, opt);

  return {
    render(list, emptyHtml = '') {
      items = list;
      byId = new Map(list.map((m) => [m.id, m]));
      empty = emptyHtml;
      paint();
    },
    toBottom() {
      stuck = true;
      root.scrollTop = root.scrollHeight;
    },
    // Call when switching to another channel: start at the bottom with no edit or delete in progress.
    reset() {
      stuck = true;
      firstSeen = null;
      lastSeen = null;
      editId = null;
      confirmId = null;
      draft = '';
    },
    dispose() {
      ac.abort();
      root.innerHTML = '';
    },
  };
}

// Channel or DM view: header, message list, "New messages" pill, typing line and composer.
// compact: narrower side-panel variant (hides topic and member count).
export function mountChannelView(host, store, { users = {}, meId, compact = false, getRole } = {}) {
  const ac = new AbortController();
  const opt = { signal: ac.signal };
  host.classList.add('ch-view');
  if (compact) host.classList.add('ch-compact');
  host.innerHTML = `
    <header class="ch-head"></header>
    <div class="ch-stage">
      <div class="ch-list" role="log" aria-live="polite" aria-label="Messages" tabindex="0"></div>
      <button type="button" class="ch-new" hidden>${icon('chevron-down', 14)}<span>New messages</span></button>
    </div>
    <div class="ch-typing" aria-live="polite"></div>
    <div class="ch-compose"></div>`;
  const head = host.querySelector('.ch-head');
  const root = host.querySelector('.ch-list');
  const pill = host.querySelector('.ch-new');
  const typingEl = host.querySelector('.ch-typing');
  const composeEl = host.querySelector('.ch-compose');
  const list = createMessageList(root, store, { users, meId, threadable: true, onNew: () => { pill.hidden = false; } });
  let composer = null;
  let mounted;
  let olderBusy = false;
  let typingText = '';

  const find = (id) => [...(store.state.channels ?? []), ...(store.state.dms ?? [])].find((c) => c.id === id);
  let menu = null; // channel settings popover (page view only)
  // A DM's other participant (a self-DM points at me).
  const peerOf = (c) => c.memberIds?.find((id) => id !== meId) ?? meId;

  function headHtml(c) {
    if (!c) return '';
    if (c.kind === 'dm') {
      const u = users[peerOf(c)] ?? { name: c.name, color: '#64748B' };
      return `<span class="av" style="background:${esc(u.color)}" aria-hidden="true">${esc(initials(u.name))}</span>
        <div class="ch-title"><b>${esc(u.name)}</b><span class="ch-sub">${u.online ? 'Online' : 'Offline'}${u.title ? ` · ${esc(u.title)}` : ''}</span></div>`;
    }
    // Members are the people who joined the channel (public channels too).
    const count = c.memberIds?.length ?? 0;
    const settings = compact ? '' : `<button type="button" class="icon-btn ch-menu-btn" data-act="ch-menu" aria-haspopup="dialog" aria-expanded="${menu?.isOpen() ? 'true' : 'false'}" aria-label="Channel settings" title="Channel settings">${icon('ellipsis', 15)}</button>`;
    return `<div class="ch-title"><h2><span class="faint" aria-hidden="true">#</span> ${esc(c.name)}${c.isPrivate ? `<span class="ch-lock">${icon('lock', 12)}<span class="sr">Private channel</span></span>` : ''}</h2>${c.topic ? `<span class="ch-topic">${esc(c.topic)}</span>` : ''}</div>
      <span class="ch-members">${icon('users', 13)}<span>${count}</span><span class="sr">members</span></span>${settings}`;
  }

  function renderTyping() {
    const names = store.typingUsers(store.state.activeId).filter((uid) => uid !== meId).map((uid) => firstName(users, uid));
    const text = names.length === 0 ? ''
      : names.length === 1 ? `${names[0]} is typing…`
      : names.length === 2 ? `${names[0]} and ${names[1]} are typing…`
      : 'Several people are typing…';
    if (text === typingText) return;
    typingText = text;
    typingEl.innerHTML = text ? `<span class="ch-dots" aria-hidden="true"><i></i><i></i><i></i></span>${esc(text)}` : '';
  }

  function render() {
    const id = store.state.activeId;
    const c = find(id);
    if (id !== mounted) {
      mounted = id;
      list.reset();
      pill.hidden = true;
      composer?.dispose();
      composer = c ? mountComposer(composeEl, {
        users,
        placeholder: c.kind === 'dm' ? `Message ${firstName(users, peerOf(c))}` : `Message #${c.name}`,
        onSend: ({ body, kind, lang }) => {
          list.toBottom();
          store.send(id, body, { kind, lang });
        },
        onTyping: () => store.typing(id),
      }) : null;
    }
    head.innerHTML = headHtml(c);
    const messages = (store.state.messages?.get(id) ?? []).filter((m) => !m.parentId);
    const empty = c && c.kind === 'dm'
      ? `<div class="ch-empty">${icon('message-square', 24)}<div class="title">No messages yet</div><div>Say hi to ${esc(firstName(users, peerOf(c)))}.</div></div>`
      : c ? `<div class="ch-empty">${icon('message-square', 24)}<div class="title">No messages yet</div><div>Start the conversation in #${esc(c.name)}.</div></div>` : '';
    list.render(messages, empty);
    renderTyping();
  }

  root.addEventListener('scroll', () => {
    if (root.scrollHeight - root.scrollTop - root.clientHeight < NEAR_PX) pill.hidden = true;
    const id = store.state.activeId;
    if (root.scrollTop < 80 && !olderBusy && store.state.hasMore?.get(id)) {
      olderBusy = true;
      const done = () => { olderBusy = false; };
      Promise.resolve(store.loadOlder(id)).then(done, done);
    }
  }, opt);
  pill.addEventListener('click', () => { list.toBottom(); pill.hidden = true; }, opt);

  if (!compact && getRole) {
    menu = mountChannelMenu(host, store, { users, meId, getRole });
    host.addEventListener('click', (e) => { if (e.target.closest('[data-act="ch-menu"]')) menu.toggle(); }, opt);
  }

  const tick = setInterval(renderTyping, 1000);
  const unsub = store.subscribe(render);
  render();

  return {
    focusComposer() { composer?.focus(); },
    dispose() {
      unsub();
      clearInterval(tick);
      ac.abort();
      menu?.dispose();
      list.dispose();
      composer?.dispose();
      host.innerHTML = '';
      host.classList.remove('ch-view', 'ch-compact');
    },
  };
}
