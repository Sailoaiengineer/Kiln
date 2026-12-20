// node:sqlite's DatabaseSync over sql.js (SQLite compiled to WebAssembly). host.js sets SQL (the loaded module) and the
// starting bytes before the server opens its database.
export const boot = { SQL: null, bytes: null, db: null };
let generation = 0; // sql.js frees every prepared statement on export(); wrappers re-prepare when this changes

const bindable = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v);
class StatementSync {
  constructor(db, sql) { this.db = db; this.sql = sql; this.gen = -1; this.stmt = null; }
  _s(params) {
    if (this.gen !== generation || !this.stmt) { this.stmt = this.db.raw.prepare(this.sql); this.gen = generation; }
    this.stmt.reset();
    if (params.length) this.stmt.bind(params.map(bindable));
    return this.stmt;
  }
  run(...p) {
    const s = this._s(p);
    while (s.step()) { /* drain RETURNING rows */ }
    s.reset();
    return { changes: this.db.raw.getRowsModified(), lastInsertRowid: this.db._lastId() };
  }
  get(...p) { const s = this._s(p); const row = s.step() ? s.getAsObject() : undefined; s.reset(); return row; }
  all(...p) { const s = this._s(p); const rows = []; while (s.step()) rows.push(s.getAsObject()); s.reset(); return rows; }
  *iterate(...p) { yield* this.all(...p); }
}
export class DatabaseSync {
  constructor() {
    if (!boot.SQL) throw new Error('sql.js not loaded');
    this.raw = boot.bytes ? new boot.SQL.Database(boot.bytes) : new boot.SQL.Database();
    boot.db = this;
  }
  exec(sql) { this.raw.exec(sql); }
  prepare(sql) { return new StatementSync(this, sql); }
  _lastId() { return this.raw.exec('SELECT last_insert_rowid()')[0]?.values[0][0] ?? 0; }
  // export() closes and reopens the connection, which frees statements and resets per-connection pragmas.
  export() { generation++; const b = this.raw.export(); this.raw.exec('PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;'); return b; }
  close() { this.raw.close(); }
}
export default { DatabaseSync };
