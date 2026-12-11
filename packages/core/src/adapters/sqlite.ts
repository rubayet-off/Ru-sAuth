/**
 * SQLite: `sqliteAdapter(new DatabaseSync("auth.db"))` (node:sqlite, Node 22.5+)
 * or `sqliteAdapter(new Database("auth.db"))` (better-sqlite3).
 * Create the adapter once per database and reuse it.
 */
export {
  migrateSqlite,
  sqliteAdapter,
  sqliteDriver,
  sqlMigrations,
  type SqliteDatabaseLike,
  type SqlDriver,
} from "./sql.ts";
