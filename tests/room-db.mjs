import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'

// The main Worker only uses these D1 methods. In particular, batch must roll back
// all writes on an error, just like the local Wrangler integration tests.
export function roomDB(t) {
  const sql = new DatabaseSync(':memory:')
  t.after(() => sql.close())
  sql.exec(readFileSync(new URL('../drizzle/0000_rooms.sql', import.meta.url), 'utf8'))
  const db = {
    prepare(query) {
      const statement = sql.prepare(query)
      let args = []
      return {
        bind(...values) { args = values; return this },
        first() { return statement.get(...args) ?? null },
        all() { return {results:statement.all(...args)} },
        run() { return {meta:statement.run(...args)} }
      }
    },
    batch(statements) {
      sql.exec('BEGIN')
      try {
        const results = statements.map(s => s.run())
        sql.exec('COMMIT')
        return results
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    }
  }
  return {db, sql}
}
