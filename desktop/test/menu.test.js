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

test('Check for Updates is in the app menu on macOS and under Help elsewhere', () => {
  let checks = 0;
  const actions = { switchServer() {}, about() {}, checkForUpdates: () => checks++ };
  const item = (tpl, label) => flat(tpl).find((i) => i.label === label);
  const mac = buildMenuTemplate({ platform: 'darwin', isDev: false, actions });
  assert.equal(find(mac, 'Help').submenu.some((i) => i.label === 'Check for Updates…'), false);
  item(mac, 'Check for Updates…').click();
  const win = buildMenuTemplate({ platform: 'win32', isDev: false, actions });
  assert.equal(find(win, 'Help').submenu.at(-1).label, 'Check for Updates…');
  item(win, 'Check for Updates…').click();
  assert.equal(checks, 2);
});
