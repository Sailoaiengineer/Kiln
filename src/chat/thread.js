import { icon } from '../icons.js';
import { mountComposer } from './composer.js';
import { createMessageList } from './messages.js';

// Right-hand thread pane for store.state.openThreadId: the parent message, its replies, and a composer that posts replies.
export function mountThread(host, store, { users = {}, meId } = {}) {
  const ac = new AbortController();
  const opt = { signal: ac.signal };
  host.classList.add('ch-thread');
  host.innerHTML = `
    <header class="ch-head">
      <h2 class="title">Thread</h2>
      <button type="button" class="icon-btn ch-close" aria-label="Close thread" title="Close thread (Esc)">${icon('x', 16)}</button>
    </header>
    <div class="ch-thread-parent"></div>
    <div class="ch-divider"></div>
    <div class="ch-list" role="log" aria-live="polite" aria-label="Replies" tabindex="0"></div>
    <div class="ch-compose"></div>`;
  const parentEl = host.querySelector('.ch-thread-parent');
  const countEl = host.querySelector('.ch-divider');
  const repliesEl = host.querySelector('.ch-list');
  const composeEl = host.querySelector('.ch-compose');
  const parentList = createMessageList(parentEl, store, { users, meId, threadable: false });
  const replyList = createMessageList(repliesEl, store, { users, meId, threadable: false });
  let composer = null;
  let composerFor = null;

  const findMessage = (id) => {
    for (const list of store.state.messages?.values() ?? []) {
      const m = list.find((x) => x.id === id);
      if (m) return m;
    }
    return null;
  };

  function render() {
    const id = store.state.openThreadId ?? null;
    host.hidden = !id;
    const parent = id ? findMessage(id) : null;
    // The composer needs the parent's channel, so it mounts once the parent is loaded.
    if (!parent) {
      composer?.dispose();
      composer = null;
      composerFor = null;
    } else if (composerFor !== id) {
      composer?.dispose();
      composerFor = id;
      composer = mountComposer(composeEl, {
        users,
        placeholder: 'Reply in thread',
        onSend: ({ body, kind, lang }) => {
          replyList.toBottom();
          store.send(parent.channelId, body, { kind, lang, parentId: id });
        },
        onTyping: () => store.typing(parent.channelId, id),
      });
      composer.focus();
    }
    parentList.render(parent ? [parent] : []);
    const replies = id ? store.state.threads?.get(id) ?? [] : [];
    replyList.render(replies, `<div class="ch-empty">${icon('message-square', 24)}<div class="title">No replies yet</div><div>Start the thread below.</div></div>`);
    const total = parent?.replyCount ?? replies.length;
    countEl.textContent = parent ? `${total} ${total === 1 ? 'reply' : 'replies'}` : '';
  }

  host.querySelector('.ch-close').addEventListener('click', () => store.closeThread(), opt);
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); store.closeThread(); }
  }, opt);

  const unsub = store.subscribe(render);
  render();

  return {
    dispose() {
      unsub();
      ac.abort();
      composer?.dispose();
      parentList.dispose();
      replyList.dispose();
      host.innerHTML = '';
      host.classList.remove('ch-thread');
    },
  };
}
