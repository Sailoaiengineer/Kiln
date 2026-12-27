import test from 'node:test';
import assert from 'node:assert/strict';
import { pickCopy } from './storage.js';

test('pickCopy never lets a local copy hide cloud changes it has not seen', () => {
  assert.equal(pickCopy(null, null), 'none');
  assert.equal(pickCopy({ savedAt: 9, base: null }, null), 'local');
  assert.equal(pickCopy(null, { savedAt: 1 }), 'cloud');
  assert.equal(pickCopy({ savedAt: 9, base: 5 }, { savedAt: 5 }), 'local'); // local edits on top of this cloud version
  assert.equal(pickCopy({ savedAt: 9, base: 5 }, { savedAt: 7 }), 'cloud'); // another device saved since
  assert.equal(pickCopy({ savedAt: 9, base: null }, { savedAt: 7 }), 'cloud'); // started while the cloud was unreachable
  assert.equal(pickCopy({ savedAt: 9 }, { savedAt: 7 }), 'local'); // before `base` existed
});
