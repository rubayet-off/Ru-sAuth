// Makes an account an admin, creating it if it does not exist yet:
//   npm run make-admin -- you@example.com
// A new account is created verified and without a password: set one with
// "Forgot password" on the site, or sign in with Google using that email.
import pg from "pg";
import { createAuth, scryptHasher } from "@rusauth/core";
import { consoleEmail } from "@rusauth/core/email";
import { postgresAdapter } from "@rusauth/core/postgres";

const email = process.argv[2];
if (!email) {
  console.error("Usage: npm run make-admin -- you@example.com");
  process.exit(1);
}

const connectionString = process.env.DATABASE_URL;
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(connectionString ?? "");
const pool = new pg.Pool({ connectionString, ssl: local ? false : { rejectUnauthorized: true } });

// Same roles as src/lib/server/auth.ts. Nothing is hashed or emailed here.
const auth = createAuth({
  secret: process.env.AUTH_SECRET,
  database: postgresAdapter(pool),
  email: { adapter: consoleEmail(), appName: "Ru'sAuth" },
  password: { hasher: scryptHasher() },
  roles: { user: [], admin: ["*"] },
  defaultRole: "user",
});

try {
  const found = await auth.admin.findUserByEmail(email);

  if (found.ok && found.data.user.emailVerified) {
    const result = await auth.admin.assignRole(found.data.user.id, "admin");
    console.log(result.ok ? `${email} is now an admin.` : `Failed: ${result.error.code}`);
  } else {
    // No account (or only an unverified sign-up, which is replaced).
    const created = await auth.admin.createUser({ email, roles: ["user", "admin"] });
    if (!created.ok) {
      console.error(`Failed: ${created.error.code}`);
      process.exitCode = 1;
    } else {
      console.log(`Created admin ${email}.`);
      console.log('Set its password with "Forgot password" on the site, or sign in with Google.');
    }
  }
} finally {
  await pool.end();
}
