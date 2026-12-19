import { icon } from '../icons.js';
import { esc } from './format.js';

const LANGS = ['plaintext', 'js', 'ts', 'python', 'rust', 'c', 'cpp', 'go', 'java', 'json', 'html', 'css'];
const LIMIT = 8000;
const NEAR = 7000;
const LINE = 20;
const PAD = 12;
const MAX_H = LINE * 8 + PAD;
let seq = 0;

// The text a picked mention inserts. The server resolves @first-name, or @full-name when another member shares the first name. Ids never resolve.
export function mentionToken(user, people) {
  const first = (p) => p.name.trim().split(/\s+/)[0] || p.id;
  const shared = people.some((o) => o.id !== user.id && first(o).toLowerCase() === first(user).toLowerCase());
  return shared && user.name.trim() ? user.name.trim() : first(user);
}

// Message composer: autosizing textarea, Enter sends, code snippet mode, @mention autocomplete.
// users: { [id]: { id, name } }. Returns { focus, dispose }.
export function mountComposer(host, { onSend, onTyping, users = {}, placeholder = 'Message' }) {
  const ac = new AbortController();
  const opt = { signal: ac.signal };
  const uid = `ch-cmp-${++seq}`;
  const people = Object.entries(users).map(([id, u]) => ({ id, name: String(u.name ?? id) }));
  host.innerHTML = `
    <form class="ch-cmp" novalidate>
      <div class="ch-cmp-snip" hidden>
        <select name="lang" aria-label="Snippet language">${LANGS.map((l) => `<option value="${l}">${l}</option>`).join('')}</select>
      </div>
      <div class="ch-pop" id="${uid}-pop" role="listbox" aria-label="Mention suggestions" hidden></div>
      <div class="ch-box">
        <textarea rows="1" maxlength="${LIMIT}" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${uid}-pop"></textarea>
        <div class="ch-cmp-row">
          <button type="button" class="icon-btn ch-snip" aria-pressed="false" aria-label="Code snippet" title="Code snippet">${icon('code-xml', 14)}</button>
          <span class="ch-count"></span>
          <button type="submit" class="ch-send" aria-label="Send message" title="Send message" disabled>${icon('send-horizontal', 14)}</button>
        </div>
      </div>
      <div class="ch-cmp-foot"><span>Enter to send, Shift+Enter for new line</span></div>
    </form>`;
  const form = host.querySelector('form');
  const ta = host.querySelector('textarea');
  const snipBtn = host.querySelector('.ch-snip');
  const snipWrap = host.querySelector('.ch-cmp-snip');
  const lang = host.querySelector('select');
  const send = host.querySelector('.ch-send');
  const count = host.querySelector('.ch-count');
  const pop = host.querySelector('.ch-pop');
  let snip = false;
  let items = [];
  let active = 0;
  let lastTyping = 0;

  const sync = () => {
    const len = ta.value.length;
    send.disabled = !ta.value.trim() || len > LIMIT;
    count.textContent = len >= NEAR ? `${len} / ${LIMIT}` : '';
    count.classList.toggle('near', len >= NEAR && len < LIMIT);
    count.classList.toggle('over', len >= LIMIT);
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, MAX_H)}px`;
    ta.style.overflowY = ta.scrollHeight > MAX_H ? 'auto' : 'hidden';
  };

  // Mention query: the text from an @ at the start of a word up to the caret.
  const mentionAt = () => {
    const pre = ta.value.slice(0, ta.selectionStart);
    const m = /(?:^|\s)@([\w-]*)$/.exec(pre);
    return m ? { q: m[1].toLowerCase(), at: pre.length - m[1].length - 1 } : null;
  };
  const open = () => pop.hidden === false;
  const close = () => {
    pop.hidden = true;
    pop.innerHTML = '';
    ta.setAttribute('aria-expanded', 'false');
    ta.removeAttribute('aria-activedescendant');
  };
  const setActive = (i) => {
    active = i;
    pop.querySelectorAll('[role=option]').forEach((o, j) => o.setAttribute('aria-selected', String(j === i)));
    ta.setAttribute('aria-activedescendant', `${uid}-o${i}`);
  };
  const suggest = () => {
    const mq = mentionAt();
    items = mq ? people.filter((p) => p.id.startsWith(mq.q) || p.name.toLowerCase().includes(mq.q)).slice(0, 6) : [];
    if (!items.length) return close();
    pop.innerHTML = items.map((p, i) => `<button type="button" role="option" tabindex="-1" id="${uid}-o${i}" aria-selected="false" data-i="${i}"><span class="ch-av">${esc(p.name.charAt(0))}</span><span>${esc(p.name)}</span><span class="faint">@${esc(p.id)}</span></button>`).join('');
    pop.hidden = false;
    ta.setAttribute('aria-expanded', 'true');
    setActive(0);
  };
  const pick = (i) => {
    const mq = mentionAt();
    if (!mq || !items[i]) return close();
    const ins = `@${mentionToken(items[i], people)} `;
    const head = ta.value.slice(0, mq.at) + ins;
    ta.value = head + ta.value.slice(ta.selectionStart);
    ta.setSelectionRange(head.length, head.length);
    close();
    sync();
  };
  const submit = () => {
    const text = snip ? ta.value.replace(/^\n+|\s+$/g, '') : ta.value.trim();
    if (!text || text.length > LIMIT) return;
    onSend({ body: text, kind: snip ? 'code' : 'text', lang: snip ? lang.value : null });
    ta.value = '';
    close();
    sync();
    ta.focus();
  };

  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); }, opt);
  snipBtn.addEventListener('click', () => {
    snip = !snip;
    snipBtn.setAttribute('aria-pressed', String(snip));
    snipWrap.hidden = !snip;
    ta.classList.toggle('mono', snip);
    sync();
    ta.focus();
  }, opt);
  ta.addEventListener('input', () => {
    sync();
    suggest();
    const t = Date.now();
    if (onTyping && t - lastTyping > 2000) { lastTyping = t; onTyping(); }
  }, opt);
  ta.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) suggest();
  }, opt);
  ta.addEventListener('keydown', (e) => {
    if (open()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(active); return; }
      // Esc closes the suggestions only; it must not reach the thread pane's Esc handler.
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  }, opt);
  // Keep focus in the textarea when a suggestion is clicked.
  pop.addEventListener('mousedown', (e) => e.preventDefault(), opt);
  pop.addEventListener('click', (e) => {
    const o = e.target.closest('[role=option]');
    if (o) pick(Number(o.dataset.i));
  }, opt);

  sync();
  return {
    focus: () => ta.focus(),
    dispose() {
      ac.abort();
      host.innerHTML = '';
    },
  };
}
