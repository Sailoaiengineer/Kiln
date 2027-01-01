// main.js and the debugger drive either editor module (../editor.js or workbench.js) through the same names. A name that only
// editor.js has throws "is not a function" in the desktop app, where workbench.js is the editor. Read from the source, since
// neither module loads under node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const exportsOf = (code) => new Set([...code.matchAll(/^export\s+(?:async\s+)?(?:function|const|let)\s+([A-Za-z_$][\w$]*)|^export\s*\{([^}]*)\}/gm)]
  .flatMap((m) => (m[1] ? [m[1]] : m[2].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()))));
const usedIn = (code, re) => new Set([...code.matchAll(re)].map((m) => m[1]));

test('every editor call in main.js exists in both editor modules', () => {
  const kiln = exportsOf(src('../editor.js')), vs = exportsOf(src('./workbench.js'));
  // ed.commands, ed.openView and ed.mountSide are VS Code only: main.js reaches them only when vsOn is true.
  const vsOnly = new Set(['commands', 'openView', 'mountSide']);
  const used = usedIn(src('../main.js'), /\bed\??\.([A-Za-z_$][\w$]*)/g);
  assert.ok(used.size > 5);
  for (const name of used) {
    assert.ok(vs.has(name), `workbench.js lacks ${name}`);
    if (!vsOnly.has(name)) assert.ok(kiln.has(name), `editor.js lacks ${name}`);
  }
});

test('every editor call of the debugger exists in both editor modules', () => {
  const kiln = exportsOf(src('../editor.js')), vs = exportsOf(src('./workbench.js'));
  const used = usedIn(src('../debug/debug-view.js'), /host\.editor\(\)\??\.([A-Za-z_$][\w$]*)/g);
  assert.deepEqual([...used].sort(), ['cursorLine', 'paintDebug', 'setDebugHooks']);
  for (const name of used) { assert.ok(vs.has(name), `workbench.js lacks ${name}`); assert.ok(kiln.has(name), `editor.js lacks ${name}`); }
});

test('the history and source control diffs, notebooks and Review Changes use the running Monaco, not a second copy', () => {
  for (const p of ['../history/panel.js', '../scm/scm-page.js', '../notebook/notebook-view.js', '../review/review-view.js']) {
    const code = src(p);
    assert.doesNotMatch(code, /import\(['"](?:\.\.\/editor\.js|monaco-editor)['"]\)/, p);
    assert.match(code, /from '\.\.\/vscode\/start\.js'/, p);
  }
});

test('the status bar has one element for each id', () => {
  const ids = [...src('../shell/statusbar.js').matchAll(/\bid="([^"$]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
  assert.ok(ids.includes('sb-ext'), "VS Code's status bar is mounted in #sb-ext");
});
