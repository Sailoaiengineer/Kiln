import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { MENUS } from './menubar.js';
import { scanRegistrations, sourceFiles, readAll } from './command-scan.js';

// Every command id registered anywhere in src/ (non-test files), found by regex.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const registeredIds = new Set(scanRegistrations(readAll(sourceFiles(SRC))).map((c) => c.id));

// Walks every menu and submenu; calls visit(items, where) for each list of items.
function eachList(visit) {
  const walk = (items, where) => {
    visit(items, where);
    for (const it of items) if (typeof it !== 'string' && it.sub) walk(it.sub, `${where} > ${it.label}`);
  };
  for (const m of MENUS) walk(m.items, m.label);
}

test('top-level menus are exactly File, Edit, Selection, View, Go, Run, Terminal, Help, in that order', () => {
  assert.deepEqual(MENUS.map((m) => m.label), ['File', 'Edit', 'Selection', 'View', 'Go', 'Run', 'Terminal', 'Help']);
});

test('every menu item names a registered command or a submenu (no dead rows)', () => {
  assert.ok(registeredIds.size > 0, 'found no command registrations; the regex scan is broken');
  const problems = [];
  eachList((items, where) => items.forEach((it) => {
    if (typeof it === 'string') return; // separator
    if (it.sub) return;
    if (!it.cmd) problems.push(`${where}: "${it.label}" has neither cmd nor sub`);
    else if (!registeredIds.has(it.cmd)) problems.push(`${where}: "${it.label}" -> ${it.cmd} is not registered in src/`);
  }));
  assert.deepEqual(problems, []);
});

test('no menu or submenu has two separators in a row, or one at either end', () => {
  const problems = [];
  eachList((items, where) => {
    items.forEach((it, i) => {
      if (it !== '-') return;
      if (i === 0 || i === items.length - 1) problems.push(`${where}: separator at the ${i === 0 ? 'start' : 'end'}`);
      else if (items[i + 1] === '-') problems.push(`${where}: two separators in a row at ${i}`);
    });
  });
  assert.deepEqual(problems, []);
});
