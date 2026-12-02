// D1's binding API (prepare/bind/first/all/run/batch) over Node's built-in SQLite, for running the Worker on a
// server. The Worker only uses this surface; the server tests run through it as well.
import { DatabaseSync } from 'node:sqlite';

// D1 accepts booleans and ArrayBuffers and rejects undefined; node:sqlite rejects booleans.
function value(v) {
  if (v === undefined) throw new TypeError('D1_TYPE_ERROR: Type \'undefined\' not supported for value \'undefined\'');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v;
}

export function openD1(path, { onQuery = () => {} } = {}) {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
  db.exec('PRAGMA foreign_keys=ON;');
  const prepare = sql => {
    let values = [];
    const statement = db.prepare(sql);
    const select = statement.columns().length > 0;
    const meta = r => ({ changes: Number(r?.changes ?? 0), last_row_id: Number(r?.lastInsertRowid ?? 0) });
    const exec = () => {
      onQuery(sql);
      if (select) return { results: statement.all(...values), success: true, meta: meta() };
      return { results: [], success: true, meta: meta(statement.run(...values)) };
    };
    return {
      bind(...v) { values = v.map(value); return this; },
      async first(column) {
        onQuery(sql);
        const row = statement.get(...values) ?? null;
        return column === undefined || row === null ? row : row[column] ?? null;
      },
      async all() { return exec(); },
      async run() { return exec(); },
      _exec: exec,
    };
  };
  return {
    prepare,
    // D1 runs a batch as one transaction and returns each statement's result.
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try { const out = statements.map(s => s._exec()); db.exec('COMMIT'); return out; }
      catch (err) { db.exec('ROLLBACK'); throw err; }
    },
    async exec(sql) { db.exec(sql); return { count: 1, duration: 0 }; },
    close() { db.close(); },
    raw: db,
  };
}
