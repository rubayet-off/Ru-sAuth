// Creates or updates the RusAuth tables. Run once after install and after
// every RusAuth update:  npm run db:migrate
import pg from "pg";
import { migrate } from "@rusauth/core/postgres";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set (add it to apps/web/.env).");
  process.exit(1);
}

const local = /@(localhost|127\.0\.0\.1)[:/]/.test(connectionString);
const pool = new pg.Pool({ connectionString, ssl: local ? false : { rejectUnauthorized: true } });

try {
  const { applied } = await migrate(pool);
  console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Database is already up to date.");
} finally {
  await pool.end();
}
