import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEYMAP, actionFor, isEditableTarget, isMacPlatform } from './modeler-keys.js';

const key = (k, mods = {}, target = { tagName: 'DIV' }) => ({ key: k, target, ...mods });

test('actionFor: plain keys map to the modeler actions', () => {
  assert.equal(actionFor(key('w')), 'mode:translate');
  assert.equal(actionFor(key('E')), 'mode:rotate');
  assert.equal(actionFor(key('r')), 'mode:scale');
  assert.equal(actionFor(key('f')), 'frame');
  assert.equal(actionFor(key('Delete')), 'delete');
  assert.equal(actionFor(key('Backspace')), 'delete');
  assert.equal(actionFor(key('Escape')), 'deselect');
  assert.equal(actionFor(key('g')), 'snap');
  assert.equal(actionFor(key('1')), 'view:front');
  assert.equal(actionFor(key('3')), 'view:right');
  assert.equal(actionFor(key('7')), 'view:top');
  assert.equal(actionFor(key('5')), 'ortho');
  assert.equal(actionFor(key('0')), 'reset-camera');
  assert.equal(actionFor(key('q')), null);
  assert.equal(actionFor(key('2')), null);
});

test('actionFor: plain keys ignore Shift, Alt, Ctrl and Meta', () => {
  assert.equal(actionFor(key('w', { shiftKey: true })), null);
  assert.equal(actionFor(key('w', { altKey: true })), null);
  assert.equal(actionFor(key('w', { ctrlKey: true })), null);
  assert.equal(actionFor(key('w', { metaKey: true }), { mac: true }), null);
});

test('actionFor: Ctrl+D and Ctrl+A on Windows and Linux, Cmd on macOS', () => {
  assert.equal(actionFor(key('d', { ctrlKey: true })), 'duplicate');
  assert.equal(actionFor(key('a', { ctrlKey: true })), 'select-all');
  assert.equal(actionFor(key('d', { metaKey: true })), null);
  assert.equal(actionFor(key('d', { metaKey: true }), { mac: true }), 'duplicate');
  assert.equal(actionFor(key('a', { metaKey: true }), { mac: true }), 'select-all');
  assert.equal(actionFor(key('d', { ctrlKey: true }), { mac: true }), null);
  assert.equal(actionFor(key('d')), null);
});

test('actionFor: mod keys refuse extra modifiers', () => {
  assert.equal(actionFor(key('d', { ctrlKey: true, shiftKey: true })), null);
  assert.equal(actionFor(key('d', { ctrlKey: true, altKey: true })), null);
  assert.equal(actionFor(key('d', { ctrlKey: true, metaKey: true })), null);
  assert.equal(actionFor(key('d', { metaKey: true, ctrlKey: true }), { mac: true }), null);
});

test('actionFor: held keys do nothing extra', () => {
  assert.equal(actionFor({ ...key('d', { ctrlKey: true }), repeat: true }), null);
  assert.equal(actionFor({ ...key('w'), repeat: true }), null);
});

test('actionFor: ignores events from inputs, textareas, selects and Monaco', () => {
  assert.equal(actionFor(key('w', {}, { tagName: 'INPUT' })), null);
  assert.equal(actionFor(key('Delete', {}, { tagName: 'TEXTAREA' })), null);
  assert.equal(actionFor(key('g', {}, { tagName: 'select' })), null);
  assert.equal(actionFor(key('d', { ctrlKey: true }, { tagName: 'DIV', isContentEditable: true })), null);
  assert.equal(actionFor(key('Delete', {}, { tagName: 'TEXTAREA', closest: () => ({}) })), null);
  const inMonaco = { tagName: 'SPAN', closest: (sel) => (sel === '.monaco-editor' ? {} : null) };
  assert.equal(actionFor(key('f', {}, inMonaco)), null);
  assert.equal(actionFor(key('f', {}, { tagName: 'DIV', closest: () => null })), 'frame');
});

test('isEditableTarget: null target and plain elements are not editable', () => {
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget({ tagName: 'CANVAS' }), false);
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
});

test('isMacPlatform: from userAgentData or platform, false when unknown', () => {
  assert.equal(isMacPlatform({ userAgentData: { platform: 'macOS' } }), true);
  assert.equal(isMacPlatform({ platform: 'MacIntel' }), true);
  assert.equal(isMacPlatform({ platform: 'Win32' }), false);
  assert.equal(isMacPlatform({ userAgentData: { platform: 'Linux' }, platform: 'MacIntel' }), false);
  assert.equal(isMacPlatform(undefined), false);
});

test('KEYMAP: every entry has key, label and action', () => {
  assert.ok(KEYMAP.length >= 14);
  for (const e of KEYMAP) {
    assert.equal(typeof e.key, 'string');
    assert.equal(typeof e.label, 'string');
    assert.equal(typeof e.action, 'string');
  }
  assert.deepEqual(KEYMAP.find((e) => e.action === 'duplicate'), { key: 'Ctrl/Cmd+D', label: 'Duplicate selection', action: 'duplicate' });
});
