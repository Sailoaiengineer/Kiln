import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { VSCODE_KEYMAP, KILN_KEY_GAPS, untitledFileBinding } from './vscode-keymap.js';
import { MENUS } from './menubar.js';
import { scanRegistrations, sourceFiles, readAll } from './command-scan.js';

// Commands are read from src/shell/*.js and src/main.js only (the brief's scope); the menu audit scans all of src.
const SHELL = fileURLToPath(new URL('.', import.meta.url));
const MAIN = fileURLToPath(new URL('../main.js', import.meta.url));
const registered = scanRegistrations(readAll([...sourceFiles(SHELL), MAIN]));
const withKeys = registered.filter((c) => c.keys);
const rowFor = (id) => VSCODE_KEYMAP.find((r) => r.id === id);

test('the table is well formed: every row has an id, keys and label, and no id is listed twice', () => {
  const ids = VSCODE_KEYMAP.map((r) => r.id);
  for (const r of VSCODE_KEYMAP) assert.ok(r.id && r.keys && r.label, `row missing fields: ${JSON.stringify(r)}`);
  assert.deepEqual([...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))], []);
});

test('every registered command with keys matches VS Code\'s Windows default (or a known gap)', () => {
  assert.ok(withKeys.length > 0, 'found no registered commands with keys; the regex scan is broken');
  const problems = [];
  for (const { id, keys } of withKeys) {
    const row = rowFor(id);
    if (!row) { problems.push(`${id} (${keys}) is not in VSCODE_KEYMAP: add its VS Code row`); continue; }
    if (keys === row.keys) continue;
    if (KILN_KEY_GAPS[id]?.keys === keys) continue;
    problems.push(`${id} binds ${keys}; VS Code binds ${row.keys} (${row.label})`);
  }
  assert.deepEqual(problems, []);
});

test('New Untitled File uses Ctrl+N on desktop and Ctrl+Alt+N in the browser, with the other as an alternate', () => {
  assert.deepEqual(untitledFileBinding({ desktop: true }), { keys: 'Ctrl+N', altKeys: ['Ctrl+Alt+N'] });
  assert.deepEqual(untitledFileBinding({ desktop: false }), { keys: 'Ctrl+Alt+N', altKeys: ['Ctrl+N'] });
});

test('menu hints show the same keys as the table', () => {
  const hints = [];
  const walk = (items) => items.forEach((it) => {
    if (typeof it === 'string') return; // separator
    if (it.sub) walk(it.sub);
    if (it.cmd && it.hint) hints.push(it);
  });
  MENUS.forEach((m) => walk(m.items));
  const problems = hints.flatMap((it) => {
    const row = rowFor(it.cmd);
    return row && row.keys !== it.hint ? [`${it.label} shows ${it.hint}; VS Code binds ${row.keys}`] : [];
  });
  assert.deepEqual(problems, []);
});

test('lists VS Code keys that Kiln does not implement (reported, not a failure)', (t) => {
  const bound = new Set(withKeys.map((c) => c.id));
  const missing = VSCODE_KEYMAP.filter((r) => !r.native && !bound.has(r.id));
  const gaps = Object.entries(KILN_KEY_GAPS);
  t.diagnostic(`Not implemented by Kiln yet (${missing.length}):`);
  for (const r of missing) t.diagnostic(`  ${r.keys.padEnd(16)} ${r.label}  [${r.id}]`);
  t.diagnostic(`Known gaps, Kiln key differs from VS Code (${gaps.length}):`);
  for (const [id, g] of gaps) t.diagnostic(`  ${g.keys.padEnd(16)} ${id}: ${g.why}`);
  t.diagnostic('New Untitled File: desktop Ctrl+N (VS Code); browser Ctrl+Alt+N (VS Code for the Web), with the other sequence accepted as an alternate.');
});
