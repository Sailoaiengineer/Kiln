import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonText, folderSaveToast, folderStatusToasts, sha256Hex } from './folder-messages.js';

test('Save says saved only when there are no errors', () => {
  assert.deepEqual(folderSaveToast({ ok: true, errors: [] }), { text: 'Saved to the folder.', icon: 'circle-check' });
  assert.equal(folderSaveToast({ ok: false, errors: [{ path: 'a.txt', message: 'The file is over 1 MB, so it was not saved.' }] }).icon, 'triangle-alert');
  assert.equal(folderSaveToast({ ok: false, errors: [{ path: 'a.txt', message: 'x' }, { path: 'b.txt', message: 'y' }] }).text, 'Not saved. a.txt: x (and 1 more)');
  assert.equal(folderSaveToast(undefined).text, 'Saved to the folder.');
});

test('background status shows copies as info and errors as warnings', () => {
  const out = folderStatusToasts({ notices: ['a.txt changed in Kiln and on disk.'], errors: [{ path: 'b.txt', message: 'Disk full.' }] });
  assert.deepEqual(out, [
    { text: 'a.txt changed in Kiln and on disk.', icon: 'info' },
    { text: 'Not saved. b.txt: Disk full.', icon: 'triangle-alert' },
  ]);
  assert.deepEqual(folderStatusToasts({}), []);
});

test('sha256Hex gives the standard SHA-256 of the text, and canonText drops CRLF', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(canonText('a\r\nb\n'), 'a\nb\n');
});
