// Channels and direct messages list for the chat panel. Reads store.state, re-renders only the
// list a store reason touches, and keeps keyboard focus across re-renders.
import './chat-sidebar.css';
import { icon } from '../icons.js';

const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
const avatar = (u) => `<span class="av sm" style="background:${esc(u.color)}" aria-hidden="true">${esc(initials(u.name))}${u.online ? '<i class="pres"></i>' : ''}</span>`;
const emptyHtml = (text) => `<li class="chat-empty">${esc(text)}</li>`;

const TEMPLATE = `
<section class="chat-sec" aria-labelledby="chat-ch-h">
  <header class="chat-sec-h">
    <button type="button" class="chat-sec-t" id="chat-ch-h" data-act="toggle-sec" aria-expanded="true" aria-controls="chat-ch-body">${icon('chevron-down', 14, 'chat-chev')}<span>Channels</span></button>
    <span class="chat-sec-acts">
      <button class="icon-btn" type="button" data-act="browse" aria-label="Browse channels" aria-expanded="false" aria-controls="chat-browse" title="Browse channels">${icon('search', 14)}</button>
      <button class="icon-btn" type="button" data-act="new-channel" aria-label="Create channel" aria-expanded="false" aria-controls="chat-new-ch" title="New channel">${icon('plus', 14)}</button>
    </span>
  </header>
  <div class="chat-sec-body" id="chat-ch-body">
    <div class="chat-picker" id="chat-browse" hidden><ul class="chat-list" data-list="browse"></ul></div>
    <form class="chat-form" id="chat-new-ch" hidden novalidate>
      <label class="field"><span>Channel name</span>
        <input class="input" name="name" maxlength="32" autocomplete="off" spellcheck="false" placeholder="design-review" aria-describedby="chat-ch-err" required></label>
      <label class="chat-row"><span>Private</span><span class="toggle"><input type="checkbox" name="private" role="switch"><i></i></span></label>
      <p class="chat-err" id="chat-ch-err" role="alert" hidden></p>
      <div class="chat-form-actions">
        <button class="btn ghost" type="button" data-act="cancel-channel">Cancel</button>
        <button class="btn primary" type="submit">Create</button>
      </div>
    </form>
    <ul class="chat-list" data-list="channel"></ul>
  </div>
</section>
<section class="chat-sec" aria-labelledby="chat-dm-h">
  <header class="chat-sec-h">
    <button type="button" class="chat-sec-t" id="chat-dm-h" data-act="toggle-sec" aria-expanded="true" aria-controls="chat-dm-body">${icon('chevron-down', 14, 'chat-chev')}<span>Direct messages</span></button>
    <span class="chat-sec-acts">
      <button class="icon-btn" type="button" data-act="new-dm" aria-label="Start a direct message" aria-expanded="false" aria-controls="chat-picker" title="New direct message">${icon('plus', 14)}</button>
    </span>
  </header>
  <div class="chat-sec-body" id="chat-dm-body">
    <div class="chat-picker" id="chat-picker" hidden><ul class="chat-list" data-list="picker"></ul></div>
    <ul class="chat-list" data-list="dm"></ul>
  </div>
</section>
<p class="chat-err" data-err role="alert" hidden></p>
<p class="sr" aria-live="polite" data-live></p>`;

// canCreate: Viewers cannot create channels (the server answers 403), so their list has no New channel button.
export function mountChatSidebar(host, store, { users = {}, onSelect, canCreate = true } = {}) {
  const root = document.createElement('div');
  root.className = 'chat-side';
  root.innerHTML = TEMPLATE;
  host.append(root);
  const $ = (sel) => root.querySelector(sel);
  const chList = $('[data-list="channel"]');
  const dmList = $('[data-list="dm"]');
  const pickList = $('[data-list="picker"]');
  const picker = $('#chat-picker');
  const newDmBtn = $('[data-act="new-dm"]');
  const form = $('#chat-new-ch');
  const newChBtn = $('[data-act="new-channel"]');
  newChBtn.hidden = !canCreate;
  const nameInput = form.querySelector('[name=name]');
  const privateInput = form.querySelector('[name=private]');
  const submitBtn = form.querySelector('[type=submit]');
  const formErr = $('#chat-ch-err');
  const browseBtn = $('[data-act="browse"]');
  const browsePanel = $('#chat-browse');
  const browseList = $('[data-list="browse"]');
  const errEl = $('[data-err]');
  const live = $('[data-live]');
  const { meId } = store;
  let lastTotal = store.totalUnread();

  const who = (id) => users[id] ?? { id, name: 'Unknown user', color: '#64748B', online: false };
  const navItems = () => [...root.querySelectorAll('[data-nav]')].filter((el) => !el.closest('[hidden]'));
  const setRoving = (target) => { for (const el of root.querySelectorAll('[data-nav]')) el.tabIndex = el === target ? 0 : -1; };
  const showErr = (msg) => { errEl.textContent = msg; errEl.hidden = !msg; };
  const formError = (msg) => {
    formErr.textContent = msg;
    formErr.hidden = !msg;
    if (msg) nameInput.setAttribute('aria-invalid', 'true'); else nameInput.removeAttribute('aria-invalid');
  };

  function itemHtml({ kind, id, name, lead, active, count, mention, locked }) {
    const label = `${name}${locked ? ', private' : ''}${count ? `, ${count} unread` : ''}${mention ? ', mentioned you' : ''}`;
    return `<li><button type="button" class="chat-item${active ? ' on' : ''}${count ? ' unread' : ''}" data-nav data-kind="${kind}" data-id="${esc(id)}" aria-label="${esc(label)}"${active ? ' aria-current="true"' : ''}>${lead}<span class="chat-name">${esc(name)}</span>${locked ? icon('lock', 12, 'chat-lock') : ''}${count ? `<span class="chat-badge" aria-hidden="true">${count > 99 ? '99+' : count}</span>` : ''}</button></li>`;
  }

  function renderChannels() {
    const { channels, activeId, unread, mentions } = store.state;
    chList.innerHTML = channels.length
      ? [...channels].sort(byName).map((c) => itemHtml({
        kind: 'channel', id: c.id, name: c.name, lead: '<span class="chat-hash" aria-hidden="true">#</span>',
        active: c.id === activeId, count: unread.get(c.id) || 0, mention: mentions.has(c.id), locked: c.isPrivate,
      })).join('')
      : emptyHtml('No channels yet.');
  }

  function renderDms() {
    const { dms, activeId, unread, mentions } = store.state;
    const sorted = [...dms].sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
    dmList.innerHTML = sorted.length
      ? sorted.map((c) => {
        const u = who(c.memberIds?.find((id) => id !== meId));
        return itemHtml({
          kind: 'dm', id: c.id, name: u.name, lead: avatar(u), active: c.id === activeId,
          count: unread.get(c.id) || 0, mention: mentions.has(c.id),
        });
      }).join('')
      : emptyHtml('No direct messages yet.');
  }

  function renderPicker() {
    const list = Object.entries(users).map(([id, u]) => ({ id, ...u })).filter((u) => u.id !== meId).sort(byName);
    pickList.innerHTML = list.length
      ? list.map((u) => `<li><button type="button" class="chat-item" data-nav data-kind="user" data-id="${esc(u.id)}" aria-label="Message ${esc(u.name)}">${avatar(u)}<span class="chat-name">${esc(u.name)}</span></button></li>`).join('')
      : emptyHtml('No teammates to message yet.');
  }

  // Re-renders with focus kept on the same item, and one item left reachable by Tab.
  function paint(fns) {
    const f = root.contains(document.activeElement) && document.activeElement.hasAttribute('data-nav') ? document.activeElement : null;
    const key = f ? `${f.dataset.kind}:${f.dataset.id}` : null;
    for (const fn of fns) fn();
    const items = navItems();
    const back = key ? items.find((el) => `${el.dataset.kind}:${el.dataset.id}` === key) : undefined;
    setRoving(back ?? items.find((el) => el.getAttribute('aria-current')) ?? items[0]);
    if (back) back.focus();
  }

  const RENDER = {
    channels: [renderChannels],
    dms: [renderDms],
    project: [renderChannels, renderDms],
    active: [renderChannels, renderDms],
    unread: [renderChannels, renderDms],
  };
  const off = store.subscribe((reason) => {
    const fns = RENDER[reason];
    if (!fns) return;
    paint(fns);
    const total = store.totalUnread();
    if (reason === 'unread' && total > lastTotal) {
      const n = total - lastTotal;
      live.textContent = `${n} new ${n === 1 ? 'message' : 'messages'}`;
    }
    lastTotal = total;
  });
  paint(RENDER.project);

  function setForm(open) {
    form.hidden = !open;
    newChBtn.setAttribute('aria-expanded', String(open));
    if (open) { nameInput.focus(); return; }
    form.reset();
    formError('');
    newChBtn.focus();
  }

  function setPicker(open) {
    if (open) renderPicker();
    picker.hidden = !open;
    newDmBtn.setAttribute('aria-expanded', String(open));
    if (open) (picker.querySelector('[data-nav]') ?? newDmBtn).focus();
    else newDmBtn.focus();
  }

  function openItem(kind, id) {
    showErr('');
    const list = kind === 'dm' ? store.state.dms : store.state.channels;
    const channel = list.find((c) => c.id === id);
    store.select(id).catch((e) => showErr(e.message));
    onSelect?.(channel);
  }

  // Public channels of the project that the user has not joined. Re-fetched each time the list opens.
  function setBrowse(open) {
    browsePanel.hidden = !open;
    browseBtn.setAttribute('aria-expanded', String(open));
    if (!open) { browseBtn.focus(); return; }
    browseList.innerHTML = emptyHtml('Loading channels…');
    store.browse().then((list) => {
      browseList.innerHTML = list.length
        ? list.map((c) => `<li class="chat-browse-row"><div class="chat-browse-main"><span class="chat-browse-name"><span class="chat-hash" aria-hidden="true">#</span>${esc(c.name)}</span><span class="chat-meta">${c.memberIds.length} ${c.memberIds.length === 1 ? 'member' : 'members'}</span>${c.topic ? `<span class="chat-browse-topic">${esc(c.topic)}</span>` : ''}</div><button type="button" class="btn ghost" data-act="join" data-id="${esc(c.id)}" data-nav aria-label="Join #${esc(c.name)}">Join</button></li>`).join('')
        : emptyHtml('You have joined every public channel.');
      setRoving(navItems()[0]);
    }, (e) => { browseList.innerHTML = ''; showErr(e.message); });
  }

  function joinChannel(channelId) {
    showErr('');
    store.join(channelId).then((ch) => { setBrowse(false); onSelect?.(ch); }, (e) => showErr(e.message));
  }

  function startDm(userId) {
    showErr('');
    store.openDm(userId).then((ch) => { setPicker(false); onSelect?.(ch); }, (e) => showErr(e.message));
  }

  // Collapses a section (CHANNELS / DIRECT MESSAGES) like a tree view; hidden rows drop out of keyboard nav.
  function toggleSec(btn) {
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    btn.closest('.chat-sec').classList.toggle('collapsed', !open);
    btn.parentElement.nextElementSibling.hidden = !open;
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    if (b.dataset.act === 'toggle-sec') toggleSec(b);
    else if (b.dataset.act === 'browse') setBrowse(browsePanel.hidden);
    else if (b.dataset.act === 'join') joinChannel(b.dataset.id);
    else if (b.dataset.act === 'new-channel') setForm(form.hidden);
    else if (b.dataset.act === 'cancel-channel') setForm(false);
    else if (b.dataset.act === 'new-dm') setPicker(picker.hidden);
    else if (b.dataset.kind === 'channel' || b.dataset.kind === 'dm') openItem(b.dataset.kind, b.dataset.id);
    else if (b.dataset.kind === 'user') startDm(b.dataset.id);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = nameInput.value.trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-');
    const bad = !name ? 'Enter a channel name.'
      : !SLUG.test(name) ? 'Use lowercase letters, numbers and dashes. Start with a letter or number; 32 characters at most.'
        : '';
    if (bad) { formError(bad); nameInput.focus(); return; }
    submitBtn.disabled = true;
    store.createChannel({ name, isPrivate: privateInput.checked })
      .then((ch) => { setForm(false); onSelect?.(ch); }, (err) => formError(err.message))
      .finally(() => { submitBtn.disabled = false; });
  });
  nameInput.addEventListener('input', () => formError(''));

  root.addEventListener('focusin', (e) => { if (e.target.hasAttribute('data-nav')) setRoving(e.target); });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!form.hidden) setForm(false);
      else if (!picker.hidden) setPicker(false);
      else if (!browsePanel.hidden) setBrowse(false);
      return;
    }
    const items = navItems();
    const i = items.indexOf(e.target);
    if (i < 0) return;
    const next = { ArrowDown: items[i + 1], ArrowUp: items[i - 1], Home: items[0], End: items.at(-1) }[e.key];
    if (!next) return;
    e.preventDefault();
    next.focus();
  });

  return {
    dispose() {
      off();
      root.remove();
    },
  };
}
