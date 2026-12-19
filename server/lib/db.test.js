import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, tx, checkpoint } from './db.js';

function fileDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDb(join(dir, 'k.db'));
  t.after(() => { try { db.close(); } catch { /* closed by the test */ } });
  return { db, dir };
}
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('openDb sets WAL, synchronous NORMAL, a 20 MB cache and in-memory temp store', (t) => {
  const { db } = fileDb(t);
  const pragma = (p) => Object.values(db.prepare(`PRAGMA ${p}`).get())[0];
  assert.equal(pragma('journal_mode'), 'wal');
  assert.equal(pragma('synchronous'), 1); // NORMAL
  assert.equal(pragma('cache_size'), -20000);
  assert.equal(pragma('temp_store'), 2); // MEMORY
  assert.equal(pragma('foreign_keys'), 1);
});

test('migrate applies each migration once, in order, and a failing one is rolled back and not recorded', (t) => {
  const { db } = fileDb(t);
  migrate(db, [{ id: 'x-001', sql: 'CREATE TABLE a (id INTEGER PRIMARY KEY)' }, { id: 'x-002', sql: 'INSERT INTO a (id) VALUES (1)' }]);
  migrate(db, [{ id: 'x-001', sql: 'CREATE TABLE a (id INTEGER PRIMARY KEY)' }, { id: 'x-002', sql: 'INSERT INTO a (id) VALUES (1)' }]);
  assert.equal(count(db, 'a'), 1);

  assert.throws(() => migrate(db, [{ id: 'x-003', sql: 'CREATE TABLE b (id INTEGER PRIMARY KEY); INSERT INTO nope VALUES (1)' }]));
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'b'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM _migrations WHERE id = 'x-003'").get(), undefined);
});

test('fkOff rebuild: children survive dropping and recreating the parent, and foreign keys are back on afterwards', (t) => {
  const { db } = fileDb(t);
  migrate(db, [{ id: 'y-001', sql: `CREATE TABLE p (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a')));
    CREATE TABLE c (id TEXT PRIMARY KEY, p_id TEXT REFERENCES p(id) ON DELETE CASCADE);
    INSERT INTO p VALUES ('p1', 'a'); INSERT INTO c VALUES ('c1', 'p1');` }]);
  migrate(db, [{ id: 'y-002', fkOff: true, sql: `CREATE TABLE p_new (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a','b')));
    INSERT INTO p_new SELECT * FROM p; DROP TABLE p; ALTER TABLE p_new RENAME TO p;` }]);
  assert.equal(count(db, 'c'), 1, 'child row kept');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.exec("INSERT INTO p VALUES ('p2', 'b')"); // the new CHECK is in force
  assert.throws(() => db.exec("INSERT INTO p VALUES ('p3', 'z')"));
  assert.throws(() => db.exec("INSERT INTO c VALUES ('c2', 'nope')"), /FOREIGN KEY/);
});

test('tx commits on success and returns the callback value', (t) => {
  const { db } = fileDb(t);
  db.exec('CREATE TABLE k (v TEXT)');
  assert.equal(tx(db, () => { db.prepare('INSERT INTO k VALUES (?)').run('a'); return 42; }), 42);
  assert.equal(count(db, 'k'), 1);
});

test('tx rolls back and rethrows the original error when the callback throws', (t) => {
  const { db } = fileDb(t);
  db.exec('CREATE TABLE k (v TEXT)');
  assert.throws(() => tx(db, () => { db.prepare('INSERT INTO k VALUES (?)').run('a'); throw new Error('boom'); }), /boom/);
  assert.equal(count(db, 'k'), 0);
  // the connection is not stuck in a transaction afterwards
  tx(db, () => db.prepare('INSERT INTO k VALUES (?)').run('b'));
  assert.equal(count(db, 'k'), 1);
});

test('a tx inside a tx is a savepoint: an inner failure undoes only the inner work', (t) => {
  const { db } = fileDb(t);
  db.exec('CREATE TABLE k (v TEXT)');
  tx(db, () => {
    db.prepare('INSERT INTO k VALUES (?)').run('outer-1');
    assert.throws(() => tx(db, () => { db.prepare('INSERT INTO k VALUES (?)').run('inner'); throw new Error('inner fails'); }), /inner fails/);
    db.prepare('INSERT INTO k VALUES (?)').run('outer-2');
  });
  assert.deepEqual(db.prepare('SELECT v FROM k ORDER BY rowid').all().map((r) => r.v), ['outer-1', 'outer-2']);
});

test('a successful inner tx is undone when the outer tx fails', (t) => {
  const { db } = fileDb(t);
  db.exec('CREATE TABLE k (v TEXT)');
  assert.throws(() => tx(db, () => {
    tx(db, () => db.prepare('INSERT INTO k VALUES (?)').run('inner-ok'));
    throw new Error('outer fails');
  }), /outer fails/);
  assert.equal(count(db, 'k'), 0);
});

test('three levels of nesting: the deepest failure reaches only its own savepoint, and the depth resets afterwards', (t) => {
  const { db } = fileDb(t);
  db.exec('CREATE TABLE k (v TEXT)');
  tx(db, () => {
    db.prepare('INSERT INTO k VALUES (?)').run('L1');
    tx(db, () => {
      db.prepare('INSERT INTO k VALUES (?)').run('L2');
      assert.throws(() => tx(db, () => { db.prepare('INSERT INTO k VALUES (?)').run('L3'); throw new Error('deep'); }), /deep/);
    });
  });
  assert.deepEqual(db.prepare('SELECT v FROM k ORDER BY rowid').all().map((r) => r.v), ['L1', 'L2']);
  // back at top level: a new tx starts with BEGIN, not a savepoint
  tx(db, () => db.prepare('INSERT INTO k VALUES (?)').run('after'));
  assert.equal(count(db, 'k'), 3);
  assert.equal(db.isTransaction, false);
});

test('checkpoint(TRUNCATE) moves WAL pages into the main file and empties the -wal file', (t) => {
  const { db, dir } = fileDb(t);
  db.exec('CREATE TABLE k (v TEXT)');
  const ins = db.prepare('INSERT INTO k VALUES (?)');
  for (let i = 0; i < 200; i++) ins.run('x'.repeat(500));
  const walPath = join(dir, 'k.db-wal');
  assert.ok(existsSync(walPath) && statSync(walPath).size > 0, 'writes went to the WAL');
  const r = checkpoint(db, 'TRUNCATE');
  assert.equal(r.busy, 0);
  assert.equal(statSync(walPath).size, 0);
  assert.equal(count(db, 'k'), 200);
});

test('checkpoint accepts only the known modes and returns numbers for PASSIVE', (t) => {
  const { db } = fileDb(t);
  const r = checkpoint(db);
  assert.equal(typeof r.busy, 'number');
  assert.throws(() => checkpoint(db, 'DROP TABLE x; --'), /Unknown checkpoint mode/);
});
