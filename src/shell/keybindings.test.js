import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerCommand, _reset } from './commands.js';
import { bindingAllowed, findBinding, findChordStart, initKeybindings, CHORD_MS } from './keybindings.js';

const ev = (o) => ({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

test('plain keys do not fire inside fields; chords and F1/F5 do', () => {
  assert.equal(bindingAllowed('F5', true), true);
  assert.equal(bindingAllowed('F2', true), false);
  assert.equal(bindingAllowed('Ctrl+B', true), true);
  assert.equal(bindingAllowed('Ctrl+Alt+B', true), true);
  assert.equal(bindingAllowed('Ctrl+Shift+E', true), true);
  assert.equal(bindingAllowed('F2', false), true);
});

test('findBinding picks the enabled command with matching keys', () => {
  _reset();
  registerCommand({ id: 'x.side', title: 'Side', keys: 'Ctrl+B', run() {} });
  registerCommand({ id: 'x.aux', title: 'Aux', keys: 'Ctrl+Alt+B', run() {} });
  registerCommand({ id: 'x.off', title: 'Off', keys: 'Ctrl+J', when: () => false, run() {} });
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'b' })).id, 'x.side');
  assert.equal(findBinding(ev({ ctrlKey: true, altKey: true, key: 'b' })).id, 'x.aux');
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'j' })), null);
  assert.equal(findBinding(ev({ key: 'b' })), null);
  assert.equal(findBinding(ev({ key: 'b' }), { editing: true }), null);
});

test('Ctrl+N fires New Untitled File, also from inside the editor', () => {
  _reset();
  registerCommand({ id: 'workbench.action.files.newFile', title: 'New Untitled File', keys: 'Ctrl+N', run() {} });
  assert.equal(findBinding(ev({ ctrlKey: true, key: 'n', code: 'KeyN' }), { editing: true }).id, 'workbench.action.files.newFile');
  assert.equal(findBinding(ev({ ctrlKey: true, altKey: true, key: 'n', code: 'KeyN' })), null);
});

test('a chord matches only after its first part', () => {
  _reset();
  registerCommand({ id: 'x.keys', title: 'Keys', keys: 'Ctrl+K Ctrl+S', run() {} });
  registerCommand({ id: 'x.save', title: 'Save', keys: 'Ctrl+S', run() {} });
  const ctrl = (key) => ev({ ctrlKey: true, key, code: 'Key' + key.toUpperCase() });
  assert.equal(findChordStart(ctrl('k')), 'Ctrl+K');
  assert.equal(findChordStart(ctrl('s')), '');
  assert.equal(findBinding(ctrl('k')), null);
  assert.equal(findBinding(ctrl('s')).id, 'x.save');
  assert.equal(findBinding(ctrl('s'), { pending: 'Ctrl+K' }).id, 'x.keys');
  assert.equal(findBinding(ctrl('x'), { pending: 'Ctrl+K' }), null);
});

// Drives initKeybindings with fake keydown events; returns press(key, opts) -> the event, and the ids that ran.
function harness() {
  let onKey;
  const ran = [];
  const off = initKeybindings({ addEventListener: (t, f) => { onKey = f; }, removeEventListener() {} });
  _reset();
  for (const [id, keys] of [['x.keys', 'Ctrl+K Ctrl+S'], ['x.theme', 'Ctrl+K Ctrl+T'], ['x.save', 'Ctrl+S']]) {
    registerCommand({ id, title: id, keys, run: () => ran.push(id) });
  }
  const press = (key, { ctrl = /^[a-z]$/.test(key), inMonaco = false } = {}) => {
    const e = ev({ key, code: /^[a-z]$/.test(key) ? 'Key' + key.toUpperCase() : key, ctrlKey: ctrl, prevented: false, stopped: false,
      target: { closest: (sel) => (inMonaco && sel === '.monaco-editor') || (inMonaco && sel.includes('textarea')) ? {} : null } });
    e.preventDefault = () => { e.prevented = true; };
    e.stopPropagation = () => { e.stopped = true; };
    onKey(e);
    return e;
  };
  return { press, ran, off };
}

test('Ctrl+K then Ctrl+S runs the chord, not Save; Ctrl held down again between the parts is fine', () => {
  const { press, ran, off } = harness();
  const first = press('k');
  assert.ok(first.prevented && first.stopped, 'the first part is used up');
  press('Control', { ctrl: true });
  assert.ok(press('s').prevented);
  assert.deepEqual(ran, ['x.keys']);
  press('s');
  assert.deepEqual(ran, ['x.keys', 'x.save'], 'the chord is over, so Ctrl+S saves again');
  off();
});

test('a second key that matches no chord cancels it (and is used up); so does Escape', () => {
  const { press, ran, off } = harness();
  press('k');
  assert.ok(press('x').prevented);
  press('t');
  assert.deepEqual(ran, [], 'Ctrl+T alone is no chord');
  press('k');
  assert.ok(press('Escape', { ctrl: false }).prevented);
  press('t');
  assert.deepEqual(ran, []);
  off();
});

test('a chord gives up after CHORD_MS', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { press, ran, off } = harness();
  press('k');
  mock.timers.tick(CHORD_MS);
  press('s');
  assert.deepEqual(ran, ['x.save']);
  off();
  mock.timers.reset();
});

test('in Monaco chord keys still reach the editor, so its own Ctrl+K chords keep working', () => {
  const { press, ran, off } = harness();
  const first = press('k', { inMonaco: true });
  assert.ok(!first.prevented && !first.stopped, 'Monaco must see Ctrl+K to start its own chord');
  const mine = press('t', { inMonaco: true });
  assert.ok(mine.prevented && !mine.stopped, 'Monaco sees the second key, finds nothing and leaves chord mode');
  assert.deepEqual(ran, ['x.theme']);
  press('k', { inMonaco: true });
  const monacos = press('c', { inMonaco: true }); // Monaco's Ctrl+K Ctrl+C (add line comment)
  assert.ok(!monacos.stopped);
  assert.deepEqual(ran, ['x.theme']);
  off();
});
