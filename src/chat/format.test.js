import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc, renderBody, dayLabel, timeLabel, ago, groupMessages } from './format.js';

const users = {
  alex: { id: 'alex', name: 'Alex Rivera' },
  jamie: { id: 'jamie', name: 'Jamie Park' },
};
const at = (y, mo, d, h = 9, mi = 0) => new Date(y, mo, d, h, mi).getTime();

test('esc escapes every HTML-significant character', () => {
  assert.equal(esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(esc(null), '');
});

test('script tags and event handlers in text stay inert', () => {
  const out = renderBody('<script>alert(1)</script><img src=x onerror=alert(1)>', users);
  assert.doesNotMatch(out, /<script|<img/);
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('javascript: URLs are not linked', () => {
  const out = renderBody('javascript:alert(1) and [x](javascript:alert(2))', users);
  assert.doesNotMatch(out, /<a /);
  assert.doesNotMatch(out, /href/);
});

test('attribute injection through a URL cannot break out of href', () => {
  const out = renderBody('https://a.com/"onmouseover="alert(1)', users);
  assert.doesNotMatch(out, /"onmouseover/);
  assert.doesNotMatch(out, /\sonmouseover=/);
  assert.match(out, /^<a href="https:\/\/a\.com\/&quot;onmouseover=&quot;alert\(1" target="_blank" rel="noopener noreferrer">[^<]*<\/a>\)$/);
});

test('mentions with HTML in user names never inject markup', () => {
  const evil = { x: { id: 'x', name: '<img src=x onerror=alert(1)>' } };
  const out = renderBody('hi @x and @<b>x</b>', evil);
  assert.doesNotMatch(out, /<img|<b>/);
  assert.match(out, /<span class="ch-mention">@x<\/span>/);
});

test('linkify adds safe attributes and trims trailing punctuation', () => {
  const out = renderBody('see https://kiln.dev/docs, then (http://x.io/a?b=1&c=2).', users);
  assert.match(out, /<a href="https:\/\/kiln\.dev\/docs" target="_blank" rel="noopener noreferrer">https:\/\/kiln\.dev\/docs<\/a>,/);
  assert.match(out, /<a href="http:\/\/x\.io\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">http:\/\/x\.io\/a\?b=1&amp;c=2<\/a>\)\./);
});

test('inline code blocks URLs, bold and mentions', () => {
  const out = renderBody('run `**x** https://a.com @alex` now', users);
  assert.equal(out, 'run <code>**x** https://a.com @alex</code> now');
});

test('bold and mention highlight match users only', () => {
  const out = renderBody('**ship** it @alex @nobody @Jamie', users);
  assert.equal(out, '<strong>ship</strong> it <span class="ch-mention">@alex</span> @nobody <span class="ch-mention">@Jamie</span>');
});

test('fenced blocks are escaped, keep their language and skip inline rules', () => {
  const out = renderBody('before **b**\n```js\nif (a < b) { https://x.io }\n```\nafter', users);
  assert.equal(out, 'before <strong>b</strong>\n<pre class="ch-fence"><code class="language-js">if (a &lt; b) { https://x.io }</code></pre>\nafter');
});

test('an unterminated fence stays plain text', () => {
  assert.equal(renderBody('```js\nlet a = 1', users), '```js\nlet a = 1');
});

test('dayLabel names today, yesterday and older dates', () => {
  const now = at(2026, 11, 17, 15);
  assert.equal(dayLabel(at(2026, 11, 17, 8), now), 'Today');
  assert.equal(dayLabel(at(2026, 11, 16, 23), now), 'Yesterday');
  assert.match(dayLabel(at(2026, 11, 10), now), /Dec/);
  assert.match(dayLabel(at(2025, 11, 10), now), /2025/);
});

test('timeLabel returns a clock time', () => {
  assert.match(timeLabel(at(2026, 11, 17, 14, 5)), /2:05/);
});

test('ago gives short relative ages', () => {
  const now = at(2026, 11, 17, 12);
  assert.equal(ago(now - 20_000, now), 'just now');
  assert.equal(ago(now - 3 * 60_000, now), '3m');
  assert.equal(ago(now - 2 * 3_600_000, now), '2h');
});

test('groupMessages runs by author within five minutes', () => {
  const t = at(2026, 11, 17, 9);
  const msgs = [
    { id: 1, userId: 'alex', createdAt: t },
    { id: 2, userId: 'alex', createdAt: t + 4 * 60_000 },
    { id: 3, userId: 'alex', createdAt: t + 9 * 60_000 + 1 },
    { id: 4, userId: 'jamie', createdAt: t + 10 * 60_000 },
    { id: 5, userId: 'alex', createdAt: t + 11 * 60_000 },
  ];
  const [day] = groupMessages(msgs);
  assert.equal(day.runs.length, 4);
  assert.deepEqual(day.runs[0].messages.map((m) => m.id), [1, 2]);
  assert.deepEqual(day.runs[1].messages.map((m) => m.id), [3]);
  assert.deepEqual(day.runs[2].messages.map((m) => m.id), [4]);
  assert.deepEqual(day.runs[3].messages.map((m) => m.id), [5]);
});

test('groupMessages starts a new day group at midnight', () => {
  const msgs = [
    { id: 1, userId: 'alex', createdAt: at(2026, 11, 16, 23, 58) },
    { id: 2, userId: 'alex', createdAt: at(2026, 11, 17, 0, 1) },
  ];
  const days = groupMessages(msgs);
  assert.equal(days.length, 2);
  assert.equal(days[1].ts, msgs[1].createdAt);
  assert.equal(days[1].runs[0].messages.length, 1);
});

test('ISO timestamps (what the store keeps) group and age like epoch ms', () => {
  const t = new Date(2026, 11, 17, 9).getTime();
  const iso = (ms) => new Date(ms).toISOString();
  const msgs = [
    { id: 1, userId: 'alex', createdAt: iso(t) },
    { id: 2, userId: 'alex', createdAt: iso(t + 60_000) },
    { id: 3, userId: 'alex', createdAt: iso(t + 20 * 60_000) },
  ];
  const [day] = groupMessages(msgs);
  assert.deepEqual(day.runs.map((r) => r.messages.length), [2, 1]);
  assert.equal(ago(iso(t), t + 3 * 60_000), '3m');
});

test('groupMessages on an empty list returns no days', () => {
  assert.deepEqual(groupMessages([]), []);
});
