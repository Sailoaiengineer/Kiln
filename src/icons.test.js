import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const { icon, CODICON_MAP, hasIcon } = await import('./icons.js');
const { LANGUAGES, PLAIN } = await import('./languages/registry.js');

const CSS = new URL('../node_modules/@vscode/codicons/dist/codicon.css', import.meta.url);
// Names passed through variables or arrays (RAIL, PRIMS, TABS, btn(), tile(), SEV_ICON, toast defaults, chat item lists).
const VARIABLE_NAMES = [
  'files', 'search', 'git-branch', 'blocks', 'box', 'sparkles', 'message-square', 'layout-grid', 'cylinder', 'cone',
  'torus', 'circle', 'square', 'key-round', 'users', 'user', 'shield', 'pencil', 'log-out', 'trash-2', 'square-pen',
  'package', 'tree-pine', 'check', 'circle-check', 'circle-alert', 'triangle-alert', 'info', 'bell', 'chevron-up',
  'folder', 'folder-open', 'lock', 'lock-open', 'eye', 'eye-off', 'play', 'cloud-off', 'monitor', 'terminal',
  'rotate-3d', 'scaling', 'move', 'mouse-pointer-2', 'plus', 'x', 'send-horizontal', 'code-xml', 'mail', 'puzzle',
];

// Every literal icon('name') and `icon: 'name'` in the app source, plus the variable names above.
const usedNames = scanNames();
function scanNames() {
  const dir = new URL('.', import.meta.url);
  const names = new Set(VARIABLE_NAMES);
  for (const f of readdirSync(dir, { recursive: true })) {
    if (!f.endsWith('.js') || f.endsWith('.test.js') || f === 'icons.js') continue;
    const text = readFileSync(new URL(f, dir), 'utf8');
    for (const m of text.matchAll(/\bicon\(\s*['"]([a-z0-9-]+)['"]/g)) names.add(m[1]);
    for (const m of text.matchAll(/\bicon:\s*['"]([a-z0-9-]+)['"]/g)) names.add(m[1]);
  }
  return [...names].sort();
}

const isLucideOrCodicon = (html) => /codicon-[a-z0-9-]+/.test(html) || /<svg /.test(html);

test('every icon name used in the app renders a non-empty icon', () => {
  assert.ok(usedNames.length > 50, 'the scan should find the app icon names');
  for (const name of usedNames) {
    assert.ok(hasIcon(name), `${name} has no codicon or lucide mapping`);
    const html = icon(name);
    assert.ok(isLucideOrCodicon(html), `${name} renders neither a codicon nor a lucide svg`);
  }
});

test('every codicon name used by the mapping exists in the codicon font', () => {
  const css = readFileSync(CSS, 'utf8');
  for (const [lucide, cdn] of Object.entries(CODICON_MAP)) {
    assert.ok(css.includes(`.codicon-${cdn}:before`), `${lucide} -> codicon-${cdn} is not a codicon glyph`);
  }
});

test('file-type icons from the language registry all have a codicon', () => {
  const families = [...LANGUAGES, PLAIN].map((l) => l.icon);
  for (const name of new Set(families)) {
    assert.ok(Object.hasOwn(CODICON_MAP, name), `file icon ${name} has no codicon`);
    assert.match(icon(name, 15, 'fi ts'), /codicon codicon-/);
  }
});

test('icon() uses the codicon class with the colour class and aria-hidden', () => {
  const html = icon('search', 16, 'fi ts');
  assert.equal(html, '<i class="ic codicon codicon-search fi ts" style="font-size:16px" aria-hidden="true"></i>');
});

test('size is applied to codicons and svgs', () => {
  assert.match(icon('x', 20), /font-size:20px/);
  assert.match(icon('cylinder', 22), /width="22" height="22"/);
  assert.match(icon('search', 'bad'), /font-size:16px/);
});

test('class text is escaped, so no markup can be injected', () => {
  const html = icon('search', 16, '"><img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<img'), html);
  assert.ok(!/"><img/.test(html), html);
  assert.match(html, /aria-hidden="true"/);
});

test('unknown names still render a visible fallback, not nothing', () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const html = icon('no-such-icon-xyz');
    assert.match(html, /codicon-circle-outline/);
  } finally {
    console.warn = warn;
  }
});

test('prototype keys do not hijack the lookup', () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.match(icon('constructor'), /codicon-circle-outline/);
  } finally {
    console.warn = warn;
  }
});
