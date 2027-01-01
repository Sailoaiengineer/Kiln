import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMenuTemplate } from '../menu.js';

const actions = { switchServer() {}, about() {} };
const flat = (items) => items.flatMap((i) => [i, ...flat(i.submenu ?? [])]);
const labelOf = (m) => m.label;
const find = (tpl, label) => tpl.find((m) => labelOf(m) === label);

test('mac gets an app menu first and no Quit inside File', () => {
  const tpl = buildMenuTemplate({ platform: 'darwin', isDev: false, actions });
  assert.equal(tpl[0].label, 'Kiln');
  assert.ok(flat(tpl).some((i) => i.role === 'quit'));
  assert.equal(find(tpl, 'File').submenu.some((i) => i.role === 'quit'), false);
  assert.equal(find(tpl, 'File').submenu[0].label, 'Switch server…');
});

test('win and linux have no app menu and put Quit in File', () => {
  for (const platform of ['win32', 'linux']) {
    const tpl = buildMenuTemplate({ platform, isDev: false, actions });
    assert.deepEqual(tpl.map(labelOf), ['File', 'Edit', 'View', 'Window', 'Help']);
    const file = find(tpl, 'File');
    assert.equal(file.submenu.at(-1).role, 'quit');
  }
});

test('devtools only in development', () => {
  const prod = buildMenuTemplate({ platform: 'linux', isDev: false, actions });
  const dev = buildMenuTemplate({ platform: 'linux', isDev: true, actions });
  assert.equal(flat(prod).some((i) => i.role === 'toggleDevTools'), false);
  assert.equal(flat(dev).some((i) => i.role === 'toggleDevTools'), true);
});

test('view has reload, zoom and fullscreen; edit has standard roles', () => {
  const tpl = buildMenuTemplate({ platform: 'win32', isDev: false, actions });
  const roles = (label) => find(tpl, label).submenu.map((i) => i.role).filter(Boolean);
  assert.deepEqual(roles('View'), ['reload', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']);
  assert.deepEqual(roles('Edit'), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
});

test('accelerators are set and switch server and about call their actions', () => {
  let switched = 0; let about = 0;
  const tpl = buildMenuTemplate({
    platform: 'linux', isDev: false,
    actions: { switchServer: () => switched++, about: () => about++ },
  });
  const sw = find(tpl, 'File').submenu[0];
  assert.equal(sw.accelerator, 'CmdOrCtrl+Alt+S');
  sw.click();
  find(tpl, 'Help').submenu[0].click();
  assert.equal(switched, 1);
  assert.equal(about, 1);
  for (const i of flat(tpl)) {
    if (i.accelerator) assert.match(i.accelerator, /^[A-Za-z0-9+]+$/);
  }
});

test('Help has Check for Updates and the start-up tick when the updater actions exist', () => {
  let checks = 0; const ticks = [];
  for (const platform of ['win32', 'linux', 'darwin']) {
    const tpl = buildMenuTemplate({
      platform, isDev: false, updates: { autoCheck: false },
      actions: { ...actions, checkForUpdates: () => checks++, setAutoUpdate: (on) => ticks.push(on) },
    });
    const help = find(tpl, 'Help').submenu;
    assert.equal(help[0].label, 'About Kiln');
    const item = help.find((i) => i.label === 'Check for Updates…');
    assert.ok(item, platform);
    item.click();
    const tick = help.find((i) => i.label === 'Check for Updates at Start');
    assert.equal(tick.type, 'checkbox');
    assert.equal(tick.checked, false);
    tick.click({ checked: true });
    if (platform === 'darwin') assert.ok(find(tpl, 'Kiln').submenu.some((i) => i.label === 'Check for Updates…'));
  }
  assert.equal(checks, 3);
  assert.deepEqual(ticks, [true, true, true]);
  const on = buildMenuTemplate({ platform: 'win32', isDev: false, actions: { ...actions, checkForUpdates() {}, setAutoUpdate() {} } });
  assert.equal(flat(on).find((i) => i.label === 'Check for Updates at Start').checked, true);
});

test('without updater actions the menu has no update items', () => {
  const tpl = buildMenuTemplate({ platform: 'win32', isDev: false, actions });
  assert.equal(flat(tpl).some((i) => /Update/.test(i.label ?? '')), false);
});

test('main.js wires the updater into the menu and the start-up check', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(main, /checkForUpdates: \(\) => updater\.check\(\)/);
  assert.match(main, /setAutoUpdate: /);
  assert.match(main, /updater\.scheduleStartupCheck\(\)/);
  assert.match(main, /from '\.\/updater\.js'/);
});
