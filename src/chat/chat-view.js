// Chat in the primary side bar (view #view-chat). Three states: the conversation list (sidebar.js), one
// conversation with its thread (messages.js, thread.js), and empty states for This computer and the Personal project.
// The store (store.js) holds the data; this file lays out the states and sends the announcements.
import './chat-view.css';
import * as rt from '../realtime.js';
import { icon } from '../icons.js';
import { mountChatSidebar } from './sidebar.js';
import { mountChannelView } from './messages.js';
import { mountThread } from './thread.js';
import { shouldAnnounce } from './notify.js';
import { PERSONAL_CHAT_MSG } from '../solo.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let openId = null; // the conversation the side bar shows now, or null while the list is shown
const announced = new Set(); // conversations already announced and not opened since

// Unread count on the Chat icon in the activity bar (the element is in main.js's rail markup).
export function paintChatBadge(store) {
  const el = document.getElementById('chat-badge');
  if (!el) return;
  const n = store?.totalUnread() ?? 0;
  el.textContent = n > 99 ? '99+' : String(n);
  el.hidden = !n;
}

// Always on while a project is open, even with the side bar closed: keeps the badge right and announces new direct messages.
// sideShowingChat() says whether the Chat view is on screen. onNotice(message) shows the announcement.
export function attachChat(store, { meId, sideShowingChat = () => false, onNotice = () => {} }) {
  announced.clear();
  openId = null;
  const offStore = store.subscribe(() => paintChatBadge(store));
  const offMessage = rt.on('chat.message', ({ channelId, message }) => {
    const open = channelId === openId && sideShowingChat();
    const isChannel = store.state.channels.some((c) => c.id === channelId);
    if (!shouldAnnounce({ message, meId, isChannel, open, announced })) return;
    announced.add(channelId);
    onNotice(message);
  });
  return () => { offStore(); offMessage(); announced.clear(); openId = null; };
}

const emptyCard = (mode) => {
  if (mode === 'local') {
    const canPick = !!window.kilnDesktop?.openServerPicker;
    return `<div class="empty chat-empty">${icon('message-square', 24)}<div class="title">Chat needs a team server</div>
      <p class="muted">On This computer only you have an account, so nobody else can be here.</p>
      ${canPick ? '<button type="button" class="btn primary" data-act="chat-server">Choose a team server</button>' : '<p class="muted">Sign in to a team server to chat with your team.</p>'}</div>`;
  }
  return `<div class="empty chat-empty">${icon('message-square', 24)}<div class="title">Chat is for projects</div>
    <p class="muted">${esc(PERSONAL_CHAT_MSG)}</p>
    <button type="button" class="btn primary" data-act="new-project">${icon('plus', 14)} New Project...</button></div>`;
};

// Mounts the Chat view into host. mode: team | personal | local. alone: the project has nobody else yet.
export function mountChatView(host, store, { mode = 'team', users = {}, meId, canEdit = true, alone = false } = {}) {
  host.innerHTML = '';
  if (mode !== 'team') {
    const onClick = (e) => { if (e.target.closest('[data-act="chat-server"]')) window.kilnDesktop?.openServerPicker(); };
    host.addEventListener('click', onClick);
    host.insertAdjacentHTML('afterbegin', `<div class="panel-head"><span>CHAT</span></div>${emptyCard(mode)}`);
    return { dispose() { host.removeEventListener('click', onClick); host.innerHTML = ''; } };
  }
  const root = document.createElement('div');
  root.className = 'chat-view';
  root.innerHTML = `<div class="panel-head"><span>CHAT</span></div>
    <div class="chat-pane-list"></div>
    <div class="chat-pane-conv" hidden>
      <div class="chat-conv-bar"><button type="button" class="icon-btn" data-act="chat-back" aria-label="All conversations" title="All conversations">${icon('chevron-left', 16)}</button><span class="chat-conv-name">Conversations</span></div>
      <div class="chat-conv-body"></div>
      <div class="chat-thread-body"></div>
    </div>`;
  host.append(root);
  const listPane = root.querySelector('.chat-pane-list');
  const convPane = root.querySelector('.chat-pane-conv');
  const convBody = root.querySelector('.chat-conv-body');
  const threadBody = root.querySelector('.chat-thread-body');
  if (alone) listPane.insertAdjacentHTML('afterbegin', '<p class="chat-hint">Only you are in this project so far. Use Share to invite people to chat with.</p>');
  const list = mountChatSidebar(listPane, store, { users, canCreate: canEdit, onSelect: (c) => { if (c) show(c.id); } });
  let view = null, thread = null;

  // A thread takes the place of the conversation's messages until it is closed.
  const syncPanes = () => { convBody.hidden = !!store.state.openThreadId; };
  const offStore = store.subscribe(() => { if (openId) syncPanes(); });

  function show(id) {
    if (id) {
      openId = id;
      announced.delete(id);
      listPane.hidden = true;
      convPane.hidden = false;
      view?.dispose(); thread?.dispose();
      view = mountChannelView(convBody, store, { users, meId, compact: true });
      thread = mountThread(threadBody, store, { users, meId });
      syncPanes();
      convPane.querySelector('[data-act="chat-back"]').focus();
    } else {
      openId = null;
      view?.dispose(); thread?.dispose(); view = thread = null;
      convPane.hidden = true;
      listPane.hidden = false;
      listPane.querySelector('[aria-current="true"]')?.focus();
    }
  }

  const onClick = (e) => { if (e.target.closest('[data-act="chat-back"]')) show(null); };
  root.addEventListener('click', onClick);

  return {
    show, // show(channelId): opens that conversation, as a click on it in the list does (Welcome's Message button)
    dispose() {
      offStore();
      root.removeEventListener('click', onClick);
      list.dispose();
      view?.dispose(); thread?.dispose();
      openId = null;
      host.innerHTML = '';
    },
  };
}
