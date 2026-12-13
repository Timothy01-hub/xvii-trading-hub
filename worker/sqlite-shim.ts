/*
 * node:sqlite DatabaseSync shim backed by Durable Object SQLite storage
 * (ctx.storage.sql is synchronous, so the server's synchronous data layer keeps working).
 * wrangler.toml aliases 'node:sqlite' to this file for the Worker build only.
 */
type SqlStorage = { exec(query: string, ...bindings: any[]): any };
let sql: SqlStorage | null = null;
let txnSync: (<T>(fn: () => T) => T) | null = null;

export function bindSqlStorage(storage: { sql: SqlStorage; transactionSync?: <T>(fn: () => T) => T }) {
  sql = storage.sql;
  txnSync = storage.transactionSync ? storage.transactionSync.bind(storage) : null;
}

function getSql(): SqlStorage {
  if (!sql) throw new Error('SQLite storage is not bound yet');
  return sql;
}

function norm(v: any) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  return v;
}

/** Durable Object SQLite rejects journal/foreign_keys pragmas; defer FK checks instead. */
function rewrite(query: string): string {
  return query
    .replace(/PRAGMA\s+journal_mode\s*=\s*\w+\s*;?/gi, '')
    .replace(/PRAGMA\s+foreign_keys\s*=\s*(OFF|0|false)\s*;?/gi, 'PRAGMA defer_foreign_keys = ON;')
    .replace(/PRAGMA\s+foreign_keys\s*=\s*(ON|1|true)\s*;?/gi, '');
}

class StatementSync {
  constructor(private source: string) {}
  private exec_(params: any[]) { return getSql().exec(this.source, ...params.map(norm)); }
  get(...params: any[]) { const rows = this.exec_(params).toArray(); return rows[0]; }
  all(...params: any[]) { return this.exec_(params).toArray(); }
  iterate(...params: any[]) { return this.exec_(params).toArray()[Symbol.iterator](); }
  run(...params: any[]) {
    this.exec_(params).toArray();
    const meta = getSql().exec('SELECT changes() AS c, last_insert_rowid() AS r').one();
    return { changes: Number(meta.c || 0), lastInsertRowid: Number(meta.r || 0) };
  }
}

export class DatabaseSync {
  constructor(_path?: string, _opts?: any) {}
  exec(query: string) {
    const q = rewrite(query).trim();
    if (!q) return;
    if (!sql) { if (/^PRAGMA/i.test(q)) return; throw new Error('SQLite storage is not bound yet'); }
    getSql().exec(q).toArray();
  }
  prepare(query: string) { return new StatementSync(rewrite(query)); }
  transaction<T>(fn: () => T): T { return txnSync ? txnSync(fn) : fn(); }
  close() {}
}

export default { DatabaseSync };
