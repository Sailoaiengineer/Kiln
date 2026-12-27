// Chat state for one project: channels, DMs, messages, threads, unread counts and typing.
// No DOM. REST results and realtime pushes both land here; views call subscribe(fn) and
// re-render on the reasons they care about.

const PAGE = 50;
const TYPING_TTL = 4000;
const TYPING_GAP = 2000;

const byTime = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
// Inserts in createdAt order, or replaces when the id is already there (dedupe by id).
function upsert(list, msg) {
  const i = list.findIndex((m) => m.id === msg.id);
  if (i >= 0) { list[i] = msg; return; }
  let j = list.length;
  while (j > 0 && byTime(msg, list[j - 1]) < 0) j--;
  list.splice(j, 0, msg);
}
const swap = (list, msg) => { const i = list.findIndex((m) => m.id === msg.id); if (i >= 0) list[i] = msg; };
const drop = (list, id) => { const i = list.findIndex((m) => m.id === id); if (i >= 0) list.splice(i, 1); };
const putChannelIn = (list, ch) => { const i = list.findIndex((c) => c.id === ch.id); if (i >= 0) list[i] = ch; else list.push(ch); };
const bump = (map, id) => map.set(id, (map.get(id) ?? 0) + 1);

export function createChatStore({ api, rt, meId, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms) }) {
  const state = {
    projectId: null, channels: [], dms: [], activeId: null,
    messages: new Map(), threads: new Map(), openThreadId: null,
    unread: new Map(), mentions: new Map(), typing: new Map(), hasMore: new Map(),
  };
  const listeners = new Set();
  const unsubs = [];
  const loadingOlder = new Set();
  const lastTyping = new Map();
  const seen = new Set(); // message ids already handled from pushes, so a replayed push is not counted twice
  const deletedIds = new Set(); // deleted by a push: a history snapshot taken before it must not bring the text back
  const editedById = new Map(); // id -> last edit pushed: a snapshot taken before it must not revert it
  // A history snapshot as it should be shown, given the delete and edit pushes that arrived while it loaded.
  const fresh = (m) => {
    if (deletedIds.has(m.id)) return { ...m, deleted: true, body: '' };
    const e = editedById.get(m.id);
    return e && (e.editedAt ?? 0) >= (m.editedAt ?? 0) ? e : m;
  };
  let seq = 0;
  let refreshGen = 0; // a newer refresh (reconnect fired again) supersedes one still in flight
  let unreadSeq = 0; // bumped on every unread change received or made: a snapshot fetched across one may be stale
  const emit = (reason, channelId) => { for (const fn of listeners) fn(reason, channelId); };

  // Top-level messages of a channel, or the replies of a thread (keyed by the parent's id).
  function listOf(channelId, parentId, create = false) {
    const map = parentId ? state.threads : state.messages;
    const key = parentId || channelId;
    if (create && !map.has(key)) map.set(key, []);
    return map.get(key);
  }
  function locate(id) {
    for (const map of [state.messages, state.threads]) {
      for (const list of map.values()) {
        const m = list.find((x) => x.id === id);
        if (m) return { m, list };
      }
    }
    return null;
  }
  function tombstone(id) {
    const at = locate(id);
    if (!at) return;
    swap(at.list, { ...at.m, deleted: true, body: '' });
    emit('messages', at.m.channelId);
  }
  const markRead = (channelId) => api.post(`/api/chat/channels/${channelId}/read`).catch(() => {});
  // The server takes at most 200 ids per chat.subscribe, and DMs are account-wide, so subscribe in batches of 200.
  const subscribeAll = () => {
    const ids = [...state.channels, ...state.dms].map((c) => c.id);
    return Promise.all(Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => rt.request({ t: 'chat.subscribe', channelIds: ids.slice(i * 200, i * 200 + 200) })));
  };

  // Removes a channel from the sidebar (left, removed, or a public one we never joined). Returns false: nothing was added.
  function dropChannel(id) {
    const i = state.channels.findIndex((c) => c.id === id);
    if (i < 0) return false;
    state.channels.splice(i, 1);
    state.unread.delete(id);
    state.mentions.delete(id);
    if (state.activeId === id) { state.activeId = null; state.openThreadId = null; emit('active', id); }
    emit('channels', id);
    return false;
  }

  // Public channels show in the sidebar only for members; the server pushes every change to the whole project.
  function putChannel(ch) {
    const dm = ch.kind === 'dm';
    if (!dm && ch.projectId !== state.projectId) return false;
    if (!dm && !ch.memberIds.includes(meId)) return dropChannel(ch.id);
    const list = dm ? state.dms : state.channels;
    const isNew = !list.some((c) => c.id === ch.id);
    putChannelIn(list, ch);
    emit(dm ? 'dms' : 'channels', ch.id);
    return isNew;
  }

  async function loadLatest(channelId) {
    const pid = state.projectId;
    const page = await api.get(`/api/chat/channels/${channelId}/messages?limit=${PAGE}`);
    if (state.projectId !== pid) return;
    if (!state.hasMore.has(channelId)) state.hasMore.set(channelId, page.length === PAGE);
    const list = listOf(channelId, null, true);
    for (const m of page) if (!m.parentId) upsert(list, fresh(m));
    emit('messages', channelId);
  }

  // Fetches the unread counts again until no unread change landed while the fetch was in flight. A change that
  // arrived mid-fetch may or may not be in the snapshot; a fetch sent after it is, so the snapshot replaces the
  // local counts rather than adding to them, which keeps a counted message from being counted twice.
  // Under constant traffic it stops after 3 tries and keeps the higher of each snapshot and local count (never loses one).
  async function fetchUnread() {
    for (let i = 0; ; i++) {
      const seq = unreadSeq;
      const counts = await api.get('/api/chat/unread');
      if (seq === unreadSeq) return counts;
      if (i === 2) {
        const merged = { ...counts };
        for (const [id, n] of state.unread) merged[id] = Math.max(merged[id] ?? 0, n);
        return merged;
      }
    }
  }

  async function refresh() {
    const pid = state.projectId;
    const gen = ++refreshGen;
    const before = new Set(state.dms.map(c => c.id));
    const beforeChannels = new Set(state.channels.map(c => c.id));
    const [channels, dms, unread] = await Promise.all([
      api.get(`/api/chat/projects/${pid}/channels`),
      api.get('/api/chat/dms'),
      fetchUnread(),
    ]);
    if (state.projectId !== pid || gen !== refreshGen) return;
    const fetchedChannels = new Set(channels.map(c => c.id));
    state.channels = [...channels, ...state.channels.filter(c => !beforeChannels.has(c.id) && !fetchedChannels.has(c.id))];
    const fetched = new Set(dms.map(c => c.id));
    state.dms = [...dms, ...state.dms.filter(dm => !before.has(dm.id) && !fetched.has(dm.id))];
    const known = new Set([...state.channels, ...state.dms].map((c) => c.id));
    state.unread.clear();
    for (const [channelId, n] of Object.entries(unread)) { // { [channelId]: count }
      if (n > 0 && known.has(channelId) && channelId !== state.activeId) state.unread.set(channelId, n);
    }
    await subscribeAll();
    if (state.activeId) await loadLatest(state.activeId);
    emit('project');
  }

  async function loadProject(projectId) {
    Object.assign(state, {
      projectId, channels: [], dms: [], activeId: null, openThreadId: null,
      messages: new Map(), threads: new Map(), unread: new Map(), mentions: new Map(), typing: new Map(), hasMore: new Map(),
    });
    emit('project');
    await refresh();
  }

  async function select(channelId) {
    if (channelId !== state.activeId) state.openThreadId = null;
    state.activeId = channelId;
    unreadSeq++;
    state.unread.delete(channelId);
    state.mentions.delete(channelId);
    emit('unread', channelId);
    emit('active', channelId);
    markRead(channelId);
    await loadLatest(channelId);
  }

  // Older top-level messages before the oldest confirmed one. Resolves to the number fetched.
  async function loadOlder(channelId) {
    const oldest = listOf(channelId, null)?.find((m) => !m.status);
    if (!oldest || !state.hasMore.get(channelId) || loadingOlder.has(channelId)) return 0;
    const pid = state.projectId;
    loadingOlder.add(channelId);
    try {
      const page = await api.get(`/api/chat/channels/${channelId}/messages?before=${encodeURIComponent(oldest.id)}&limit=${PAGE}`);
      if (state.projectId !== pid) return 0;
      state.hasMore.set(channelId, page.length === PAGE);
      const list = listOf(channelId, null, true);
      for (const m of page) if (!m.parentId) upsert(list, fresh(m));
      emit('messages', channelId);
      return page.length;
    } finally {
      loadingOlder.delete(channelId);
    }
  }

  // Sends one message. Shows it at once as a 'sending' copy keyed by clientId; resolves to the
  // saved message, or null after marking the copy 'failed' (retry(clientId) sends it again).
  async function send(channelId, body, { kind = 'text', lang = null, parentId = null } = {}) {
    if (!body.trim()) return null;
    const clientId = globalThis.crypto?.randomUUID?.() ?? `tmp-${now().toString(36)}-${++seq}`;
    const tmp = {
      id: clientId, clientId, channelId, parentId, userId: meId, body, kind, lang,
      createdAt: now(), editedAt: null, deleted: false,
      replyCount: 0, lastReplyAt: null, mentions: [], status: 'sending',
    };
    upsert(listOf(channelId, parentId, true), tmp);
    emit('messages', channelId);
    return transmit(tmp);
  }

  async function transmit(tmp) {
    const { channelId, parentId, clientId } = tmp;
    try {
      const { message } = await rt.request({ t: 'chat.send', channelId, body: tmp.body, kind: tmp.kind, lang: tmp.lang, parentId, clientId });
      const list = listOf(channelId, parentId, true);
      drop(list, clientId);
      upsert(list, message);
      emit('messages', channelId);
      return message;
    } catch {
      const at = locate(clientId);
      if (at) swap(at.list, { ...at.m, status: 'failed' });
      emit('messages', channelId);
      return null;
    }
  }

  async function retry(tempId) {
    const at = locate(tempId);
    if (!at || at.m.status !== 'failed') return null;
    const tmp = { ...at.m, status: 'sending' };
    swap(at.list, tmp);
    emit('messages', tmp.channelId);
    return transmit(tmp);
  }

  async function edit(id, body) {
    const m = await api.patch(`/api/chat/messages/${id}`, { body });
    const at = locate(id);
    if (at) { swap(at.list, m); emit('messages', at.m.channelId); }
    return m;
  }

  async function remove(id) {
    const m = await api.del(`/api/chat/messages/${id}`);
    const at = locate(id);
    if (at) { swap(at.list, m); emit('messages', at.m.channelId); }
    return m;
  }

  // GET /api/chat/messages/:id/thread -> { parent, replies }
  async function openThread(parentId) {
    const pid = state.projectId;
    state.openThreadId = parentId;
    listOf(null, parentId, true);
    emit('thread', parentId);
    const { parent, replies } = await api.get(`/api/chat/messages/${parentId}/thread`);
    if (state.projectId !== pid) return;
    const top = listOf(parent.channelId, null);
    if (top) { swap(top, fresh(parent)); emit('messages', parent.channelId); }
    const list = listOf(null, parentId, true);
    for (const r of replies) upsert(list, fresh(r));
    emit('thread', parentId);
  }

  function closeThread() {
    state.openThreadId = null;
    emit('thread');
  }

  async function openDm(userId) {
    const ch = await api.post('/api/chat/dms', { userId });
    putChannel(ch);
    subscribeAll().catch(() => {});
    await select(ch.id);
    return ch;
  }

  async function createChannel({ name, topic = '', isPrivate = false }) {
    const ch = await api.post(`/api/chat/projects/${state.projectId}/channels`, { name, topic, isPrivate });
    putChannel(ch);
    subscribeAll().catch(() => {});
    await select(ch.id);
    return ch;
  }

  // Public channels of the project that we have not joined. Read-only: nothing is stored.
  const browse = () => api.get(`/api/chat/projects/${state.projectId}/channels/browse`);

  async function join(channelId) {
    const ch = await api.post(`/api/chat/channels/${channelId}/join`);
    putChannel(ch);
    subscribeAll().catch(() => {});
    await select(ch.id);
    return ch;
  }

  async function leave(channelId) {
    const ch = await api.post(`/api/chat/channels/${channelId}/leave`);
    dropChannel(channelId);
    return ch;
  }

  // Name and topic: the server allows the creator and project Admins; the UI shows the form only to them.
  async function updateChannel(channelId, { name, topic } = {}) {
    const body = {};
    if (name !== undefined) body.name = name;
    if (topic !== undefined) body.topic = topic;
    const ch = await api.patch(`/api/chat/channels/${channelId}`, body);
    putChannel(ch);
    return ch;
  }

  async function addMember(channelId, userId) {
    const ch = await api.post(`/api/chat/channels/${channelId}/members`, { userId });
    putChannel(ch);
    return ch;
  }

  async function removeMember(channelId, userId) {
    const ch = await api.del(`/api/chat/channels/${channelId}/members/${encodeURIComponent(userId)}`);
    if (userId === meId) dropChannel(channelId); else putChannel(ch);
    return ch;
  }

  // Sends a typing signal at most once per 2 s per channel or thread. Returns whether it sent.
  function typing(channelId, parentId = null) {
    const key = `${channelId}|${parentId ?? ''}`;
    const t = now();
    if (t - (lastTyping.get(key) ?? -Infinity) < TYPING_GAP) return false;
    lastTyping.set(key, t);
    rt.send({ t: 'chat.typing', channelId, parentId });
    return true;
  }

  function typingUsers(channelId) {
    const users = state.typing.get(channelId);
    const t = now();
    return users ? [...users].filter(([, until]) => until > t).map(([id]) => id) : [];
  }

  function expireTyping() {
    const t = now();
    let changed = false;
    for (const [channelId, users] of state.typing) {
      for (const [userId, until] of users) {
        if (until <= t) { users.delete(userId); changed = true; }
      }
      if (!users.size) state.typing.delete(channelId);
    }
    if (changed) emit('typing');
  }

  function totalUnread() {
    let n = 0;
    for (const v of state.unread.values()) n += v;
    return n;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  unsubs.push(
    // Pushes carry no clientId, so our own message is only inserted here (deduped by id). The pending copy
    // is removed by clientId when its .ok reply arrives, in whichever order the two come.
    rt.on('chat.message', ({ channelId, message: m }) => {
      if (seen.has(m.id)) return;
      seen.add(m.id);
      if (m.userId !== meId) {
        unreadSeq++;
        if (channelId === state.activeId) markRead(channelId);
        else { bump(state.unread, channelId); emit('unread', channelId); }
      }
      const list = listOf(channelId, m.parentId);
      if (list) upsert(list, m);
      emit('messages', channelId);
    }),
    rt.on('chat.message.edited', ({ channelId, message: m }) => {
      editedById.set(m.id, m);
      const list = listOf(channelId, m.parentId);
      if (list) swap(list, m);
      emit('messages', channelId);
    }),
    rt.on('chat.message.deleted', ({ messageId }) => { deletedIds.add(messageId); tombstone(messageId); }),
    rt.on('chat.thread', ({ channelId, parentId, replyCount, lastReplyAt }) => {
      const list = listOf(channelId, null);
      const parent = list?.find((x) => x.id === parentId);
      if (!parent) return;
      swap(list, { ...parent, replyCount, lastReplyAt });
      emit('messages', channelId);
    }),
    // Thread typing (parentId set) has no indicator of its own, so it must not show in the channel's typing line.
    rt.on('chat.typing', ({ channelId, userId, parentId }) => {
      if (userId === meId || parentId) return;
      if (!state.typing.has(channelId)) state.typing.set(channelId, new Map());
      state.typing.get(channelId).set(userId, now() + TYPING_TTL);
      setTimer(expireTyping, TYPING_TTL);
      emit('typing', channelId);
    }),
    rt.on('chat.read', ({ channelId, userId }) => {
      if (userId !== meId) return;
      unreadSeq++;
      state.unread.delete(channelId);
      state.mentions.delete(channelId);
      emit('unread', channelId);
    }),
    rt.on('chat.channel', ({ channel }) => { if (putChannel(channel)) subscribeAll().catch(() => {}); }),
    rt.on('chat.mention', ({ channelId }) => {
      if (channelId === state.activeId) return;
      bump(state.mentions, channelId);
      emit('unread', channelId);
    }),
    // Re-subscribe and re-fetch what was missed. A failed refresh is retried on the next reconnect.
    rt.onReconnect(() => { if (state.projectId) refresh().catch(() => {}); }),
  );

  return {
    state, meId, subscribe, loadProject, select, loadOlder, send, retry, edit, remove,
    openThread, closeThread, openDm, createChannel, browse, join, leave, updateChannel, addMember, removeMember,
    typing, typingUsers, totalUnread,
    dispose() { for (const off of unsubs) off(); listeners.clear(); },
  };
}
