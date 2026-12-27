// Pure chat helpers (no DOM). Every string that reaches innerHTML goes through esc() first.

const MIN = 60_000;
const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const FENCE = /```[ \t]*([\w+-]*)[ \t]*\n([\s\S]*?)```/g;
const INLINE = /(https?:\/\/[^\s<]+)|(?<![\w@])@([A-Za-z0-9_-]+)|\*\*([^*\n]+?)\*\*/g;
// Trailing punctuation (and escaped quotes) that belongs to the sentence, not the URL.
const TAIL = /(?:&(?:quot|#39|gt|lt);|[.,!?;:)\]])+$/;

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ENT[c]);
}

// Lookup from a mention token (user id or first name, lowercase) to the display name.
function mentionMap(users) {
  const map = new Map();
  for (const [key, u] of Object.entries(users ?? {})) {
    map.set(key.toLowerCase(), u);
    map.set(String(u.name ?? '').split(' ')[0].toLowerCase(), u);
  }
  return map;
}

function link(raw) {
  const tail = raw.match(TAIL)?.[0] ?? '';
  const url = raw.slice(0, raw.length - tail.length);
  if (!url.replace(/^https?:\/\//, '')) return raw;
  return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${tail}`;
}

// Inline pass over escaped text: `code` spans are cut out first so nothing inside them is linked or bolded.
function inline(text, map) {
  return text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? `<code>${part}</code>` : part.replace(INLINE, (m, url, handle, bold) => {
    if (url) return link(url);
    if (bold) return `<strong>${bold}</strong>`;
    return map.has(handle.toLowerCase()) ? `<span class="ch-mention">@${handle}</span>` : m;
  }))).join('');
}

// Message text to safe HTML: links, inline code, **bold**, ``` fences and @mentions.
export function renderBody(body, users) {
  const src = esc(body);
  const map = mentionMap(users);
  let out = '';
  let last = 0;
  for (const m of src.matchAll(FENCE)) {
    const cls = m[1] ? ` class="language-${m[1]}"` : '';
    out += inline(src.slice(last, m.index), map) + `<pre class="ch-fence"><code${cls}>${m[2].replace(/\n$/, '')}</code></pre>`;
    last = m.index + m[0].length;
  }
  return out + inline(src.slice(last), map);
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

export function dayLabel(ts, now = Date.now()) {
  const d = new Date(ts);
  const n = new Date(now);
  const yesterday = new Date(n);
  yesterday.setDate(n.getDate() - 1);
  if (sameDay(d, n)) return 'Today';
  if (sameDay(d, yesterday)) return 'Yesterday';
  const year = d.getFullYear() !== n.getFullYear() ? { year: 'numeric' } : {};
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...year });
}

export function timeLabel(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Timestamps may be epoch ms or ISO strings (the store keeps createdAt as ISO); normalise before arithmetic.
const ms = (t) => new Date(t).getTime();

// Short relative age for "last reply 3m": "just now", "3m", "2h", then the day.
export function ago(ts, now = Date.now()) {
  const m = Math.floor((now - ms(ts)) / MIN);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : dayLabel(ts, now);
}

// Messages -> [{ key, ts, runs: [{ userId, messages }] }]. A run is consecutive messages by one author,
// each within `gap` ms of the previous one. A new day always starts a new group.
export function groupMessages(list, gap = 5 * MIN) {
  const days = [];
  for (const m of list) {
    const key = dayKey(m.createdAt);
    let day = days.at(-1);
    if (day?.key !== key) days.push((day = { key, ts: m.createdAt, runs: [] }));
    const run = day.runs.at(-1);
    const prev = run?.messages.at(-1);
    if (run && run.userId === m.userId && ms(m.createdAt) - ms(prev.createdAt) <= gap) run.messages.push(m);
    else day.runs.push({ userId: m.userId, messages: [m] });
  }
  return days;
}
