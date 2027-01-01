import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepOpen, takeOpen, dropOpen } from './open-resume.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };

test('a file kept before the reload opens once in its project', () => {
  const s = mem();
  keepOpen(s, { projectId: 'p_1', file: 'src/a.py', line: 12 }, 1000);
  assert.deepEqual(takeOpen(s, 'p_1', 2000), { file: 'src/a.py', line: 12 });
  assert.equal(takeOpen(s, 'p_1', 2000), null);
});

test('another project, an old request, done or unreadable: nothing opens and it is dropped', () => {
  const s = mem();
  keepOpen(s, { projectId: 'p_1', file: 'a.py' }, 1000);
  assert.equal(takeOpen(s, 'p_2', 1000), null);
  assert.equal(s.m.size, 0);
  keepOpen(s, { projectId: 'p_1', file: 'a.py' }, 1000);
  assert.equal(takeOpen(s, 'p_1', 1000 + 3 * 60 * 1000), null);
  keepOpen(s, { projectId: 'p_1', file: 'a.py' }, 1000);
  dropOpen(s);
  assert.equal(takeOpen(s, 'p_1', 1000), null);
  s.setItem('kiln.openAfterReload', '{bad');
  assert.equal(takeOpen(s, 'p_1', 1000), null);
  assert.equal(takeOpen(undefined, 'p_1'), null);
});
