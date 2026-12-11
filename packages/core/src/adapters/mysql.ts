/**
 * MySQL 8+ / MariaDB 10.5+ through mysql2:
 * `mysqlAdapter(mysql.createPool({ uri: process.env.DATABASE_URL }))`.
 */
export { migrateMysql, mysqlAdapter, mysqlDriver, sqlMigrations, type MysqlPoolLike, type SqlDriver } from "./sql.ts";
