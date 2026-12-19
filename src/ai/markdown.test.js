import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, esc } from './markdown.js';

const count = (html, re) => (html.match(re) ?? []).length;

test('esc escapes every HTML-significant character', () => {
  assert.equal(esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(esc(null), '');
  assert.equal(renderMarkdown(null), '');
  assert.equal(renderMarkdown(''), '');
});

test('paragraphs split on blank lines and single newlines become line breaks', () => {
  assert.equal(renderMarkdown('one\n\ntwo'), '<p>one</p><p>two</p>');
  assert.equal(renderMarkdown('one\ntwo'), '<p>one<br>two</p>');
  assert.equal(renderMarkdown('one\r\ntwo'), '<p>one<br>two</p>');
});

test('headings render as bold lines, never as large headings', () => {
  const out = renderMarkdown('# Title\n## Sub\n### Small');
  assert.equal(out, '<p class="ai-h"><strong>Title</strong></p><p class="ai-h"><strong>Sub</strong></p><p class="ai-h"><strong>Small</strong></p>');
  assert.doesNotMatch(out, /<h[1-6]/);
  assert.equal(renderMarkdown('#hashtag stays text'), '<p>#hashtag stays text</p>');
});

test('bold, italic and their underscore forms', () => {
  assert.equal(renderMarkdown('**bold** and *it* and _under_'), '<p><strong>bold</strong> and <em>it</em> and <em>under</em></p>');
  assert.equal(renderMarkdown('snake_case_name stays'), '<p>snake_case_name stays</p>');
  assert.equal(renderMarkdown('2 * 3 * 4'), '<p>2 * 3 * 4</p>');
});

test('inline code is literal: markers and HTML inside stay as typed', () => {
  assert.equal(renderMarkdown('use `a*b*` here'), '<p>use <code>a*b*</code> here</p>');
  assert.equal(renderMarkdown('`<img src=x onerror=alert(1)>`'), '<p><code>&lt;img src=x onerror=alert(1)&gt;</code></p>');
});

test('fenced code keeps its language label, a Copy button and escaped content', () => {
  const out = renderMarkdown('```js\nconst a = 1 < 2;\n```');
  assert.match(out, /<div class="ai-code"><div class="ai-code-h"><span>js<\/span>/);
  assert.match(out, /<button type="button" class="ai-copy" data-act="copy-code" aria-label="Copy code">Copy<\/button><button type="button" class="ai-copy" data-act="insert-code"/);
  assert.match(out, /<pre><code class="language-js">const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.doesNotMatch(out, /onclick/);
});

test('fenced code without a language is labelled text', () => {
  const out = renderMarkdown('```\nplain\n```');
  assert.match(out, /<span>text<\/span>/);
  assert.match(out, /<code>plain<\/code>/);
});

test('markdown inside a fence is not formatted', () => {
  const out = renderMarkdown('```\n**not bold** `x` [a](https://a.com)\n```');
  assert.doesNotMatch(out, /<strong>|<a |<em>/);
  assert.match(out, /\*\*not bold\*\* `x` \[a\]\(https:\/\/a\.com\)/);
});

test('an unclosed fence runs to the end of the text (streaming)', () => {
  const out = renderMarkdown('before\n```python\nprint(1)\nprint(2)');
  assert.match(out, /<p>before<\/p>/);
  assert.match(out, /<code class="language-python">print\(1\)\nprint\(2\)<\/code>/);
});

test('bullet and numbered lists', () => {
  assert.equal(renderMarkdown('- a\n* b\n+ c'), '<ul><li>a</li><li>b</li><li>c</li></ul>');
  assert.equal(renderMarkdown('1. one\n2. two'), '<ol><li>one</li><li>two</li></ol>');
  assert.equal(renderMarkdown('3) three\n4) four'), '<ol start="3"><li>three</li><li>four</li></ol>');
});

test('block quotes hold paragraphs and inline formatting', () => {
  assert.equal(renderMarkdown('> quoted **x**\n> more'), '<blockquote><p>quoted <strong>x</strong><br>more</p></blockquote>');
});

test('http and https links open in a new tab with noopener noreferrer', () => {
  assert.equal(
    renderMarkdown('[site](https://a.com/x?a=1&b=2)'),
    '<p><a href="https://a.com/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site</a></p>',
  );
  const bare = renderMarkdown('see https://a.com/docs.');
  assert.equal(bare, '<p>see <a href="https://a.com/docs" target="_blank" rel="noopener noreferrer">https://a.com/docs</a>.</p>');
});

test('edit fences are not rendered as code: they become a slot with the path', () => {
  const text = 'Here:\n```edit path=src/a.py\n<<<<<<< SEARCH\nx = 1\n=======\nx = 2\n>>>>>>> REPLACE\n```\nDone.';
  const out = renderMarkdown(text);
  assert.equal(out, '<p>Here:</p><div class="ai-edit-slot" data-path="src/a.py"></div><p>Done.</p>');
  assert.doesNotMatch(out, /SEARCH|REPLACE|x = 1/);
});

test('tilde and longer backtick edit fences give a slot, and only a matching closer ends them', () => {
  const body = '<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE';
  const slot = '<div class="ai-edit-slot" data-path="src/a.txt"></div>';
  assert.equal(renderMarkdown(`~~~edit path=src/a.txt\n${body}\n~~~\nAfter.`), `${slot}<p>After.</p>`);
  assert.equal(renderMarkdown(`~~~~edit path=src/a.txt\n${body}\n~~~~`), slot);
  assert.equal(renderMarkdown(`\`\`\`\`edit path=src/a.txt\n${body}\n\`\`\`\`\n\nAfter.`), `${slot}<p>After.</p>`);
  // a shorter or other-character line does not close a longer fence
  assert.equal(renderMarkdown('````\nx\n```\n~~~\ny\n````'), '<div class="ai-code"><div class="ai-code-h"><span>text</span><span class="ai-code-acts"><button type="button" class="ai-copy" data-act="copy-code" aria-label="Copy code">Copy</button><button type="button" class="ai-copy" data-act="insert-code" aria-label="Insert code into the editor">Insert</button></span></div><pre><code>x\n```\n~~~\ny</code></pre></div>');
});

test('an edit path with spaces gets the same slot path the parser proposes', () => {
  const body = '\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n```';
  assert.equal(renderMarkdown('```edit path=Assets/My Scene.json' + body), '<div class="ai-edit-slot" data-path="Assets/My Scene.json"></div>');
  assert.equal(renderMarkdown('```edit path="Assets/My Scene.json"' + body), '<div class="ai-edit-slot" data-path="Assets/My Scene.json"></div>');
  assert.equal(renderMarkdown('```edit-notes path=a.txt' + body), '<div class="ai-edit-slot" data-path="a.txt"></div>', 'edits.js also reads edit-notes as an edit fence');
});

test('an edit fence still streaming (unclosed) gives a slot, not code', () => {
  const out = renderMarkdown('```edit path=src/b.js\n<<<<<<< SEARCH\nlet a');
  assert.equal(out, '<div class="ai-edit-slot" data-path="src/b.js"></div>');
});

test('edit fence without a path gives an empty slot path', () => {
  assert.equal(renderMarkdown('```edit\n<<<<<<< SEARCH\n```'), '<div class="ai-edit-slot" data-path=""></div>');
});

test('script tags are inert text', () => {
  const out = renderMarkdown('<script>alert(1)</script>');
  assert.doesNotMatch(out, /<script/);
  assert.equal(out, '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
});

test('img and onerror attributes stay as text', () => {
  const out = renderMarkdown('<img src=x onerror=alert(1)>');
  assert.doesNotMatch(out, /<img/);
  assert.equal(out, '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
});

test('javascript: links are never linked', () => {
  for (const src of ['[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(2))', 'javascript:alert(3)', '[x](data:text/html,hi)']) {
    const out = renderMarkdown(src);
    assert.doesNotMatch(out, /<a /, src);
    assert.doesNotMatch(out, /href/, src);
  }
});

test('a URL cannot break out of the href attribute', () => {
  const out = renderMarkdown('https://a.com/"onmouseover="alert(1)');
  assert.doesNotMatch(out, /"onmouseover/);
  assert.match(out, /^<p><a href="https:\/\/a\.com\/&quot;onmouseover=&quot;alert\(1" target="_blank" rel="noopener noreferrer">/);
  assert.equal(count(out, /<a /g), 1);
  const md = renderMarkdown('[x](https://a.com/"><script>alert(1)</script>)');
  assert.doesNotMatch(md, /<script|"><script/);
});

test('an edit path cannot break out of data-path', () => {
  const out = renderMarkdown('```edit path=x"onmouseover="alert(1)\n```');
  assert.doesNotMatch(out, /onmouseover="/);
  assert.match(out, /<div class="ai-edit-slot" data-path="x&quot;onmouseover=&quot;alert\(1\)"><\/div>/);
});

test('HTML inside a code fence is escaped', () => {
  const out = renderMarkdown('```html\n<script>alert(1)</script>\n```');
  assert.doesNotMatch(out, /<script/);
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('control characters are dropped so placeholders cannot be forged', () => {
  const out = renderMarkdown('\u00010\u0002 and `x`');
  assert.equal(out, '<p>0 and <code>x</code></p>');
  assert.equal(count(out, /<code>/g), 1);
});

test('nested and crossing markers keep tags balanced', () => {
  const inputs = [
    '**bold *it* inside**',
    '*a **b** c*',
    '**a *b** c*',
    '`code **x**` and **y `z`**',
    '[**link text**](https://a.com) **[b](https://b.com)**',
    '***triple*** and ** lone * stars',
    '_a *b_ c*',
    '**unclosed and *also',
  ];
  for (const src of inputs) {
    const out = renderMarkdown(src);
    for (const tag of ['strong', 'em', 'code', 'a']) {
      const opens = count(out, new RegExp(`<${tag}[ >]`, 'g'));
      const closes = count(out, new RegExp(`</${tag}>`, 'g'));
      assert.equal(opens, closes, `${tag} unbalanced in ${src} -> ${out}`);
    }
  }
});

test('unclosed markers stay literal text', () => {
  assert.equal(renderMarkdown('**unclosed and *also'), '<p>**unclosed and *also</p>');
});

test('text inside an emphasis run that spans a code span stays intact', () => {
  assert.equal(renderMarkdown('*see `x` now*'), '<p><em>see <code>x</code> now</em></p>');
});

test('a long run of markers finishes quickly', () => {
  const big = '*'.repeat(5000) + ' x ' + '_'.repeat(5000);
  const t0 = Date.now();
  renderMarkdown(big);
  assert.ok(Date.now() - t0 < 1000);
});
