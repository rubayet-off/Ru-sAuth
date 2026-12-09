# @rusauth/core

Headless, self-hosted authentication and account engine for JavaScript and TypeScript.
You bring the database, the email provider and the UI. RusAuth does the security-sensitive work.

> **Status: 0.1 (pre-release).** The core is complete and tested, but has not had an
> independent security review yet. Do not rely on it in production before 1.0.

## What it does

- Sign up with email and password, confirmed by a 6-digit email code
- Sign in, sign out, "stay signed in" with sliding expiry
- Forgot password, change password, add a password to an account that has none
- List devices, sign out one device or all others
- Works anywhere JavaScript runs on a server: Next.js, Express, Hono, Fastify, plain Node

Every function takes plain input and returns a result. It never touches requests,
responses or cookies, so you can call it from any route, server action, script or job.

## Install

```bash
npm install @rusauth/core @node-rs/argon2 pg
```

`@node-rs/argon2` gives Argon2id password hashing (prebuilt for Windows, macOS and Linux).
Without it, use the built-in `scryptHasher()`.

## Set up the database

Run once (for example in a script), not on every request:

```ts
import { Pool } from "pg";
import { migrate } from "@rusauth/core/postgres";

await migrate(new Pool({ connectionString: process.env.DATABASE_URL }));
```

Or paste `migrations/0001_init.sql` into your database's SQL editor. Tables are prefixed
with `rusauth_` so they never clash with your own.

## Configure

```ts
// lib/auth.ts
import { Pool } from "pg";
import nodemailer from "nodemailer";
import { createAuth } from "@rusauth/core";
import { postgresAdapter } from "@rusauth/core/postgres";
import { nodemailerEmail } from "@rusauth/core/email";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const auth = createAuth({
  secret: process.env.AUTH_SECRET!, // 32+ random characters
  database: postgresAdapter(pool),
  email: {
    appName: "My App",
    adapter: nodemailerEmail(nodemailer.createTransport(process.env.SMTP_URL), {
      from: "My App <no-reply@myapp.com>",
    }),
  },
});
```

Generate a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Use it

Every call returns `{ ok: true, data }` or `{ ok: false, error: { code, message, status } }`.
Show your own message for each `code`.

```ts
const context = { ipAddress, userAgent }; // used for rate limits and the device list

// Sign up → email code → verify
const signUp = await auth.api.signUp({ email, password, name }, context);
// signUp.data.verification.verificationId → keep it for the next step

const verified = await auth.api.verifyEmail({ verificationId, code }, context);
// verified.data.session.token → store it in an HttpOnly cookie

// Sign in
const result = await auth.api.signIn({ email, password }, context);
if (!result.ok && result.error.code === "EMAIL_NOT_VERIFIED") {
  // result.error.details.verification → show the code screen
}

// On every authenticated request
const session = await auth.api.getSession(tokenFromCookie);
if (!session.ok) {
  /* not signed in */
}
```

### Next.js (App Router) example

```ts
// app/api/sign-in/route.ts
import { cookies } from "next/headers";
import { auth } from "@/lib/auth";

export async function POST(request: Request) {
  const { email, password } = await request.json();
  const result = await auth.api.signIn(
    { email, password },
    {
      ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0],
      userAgent: request.headers.get("user-agent"),
    },
  );

  if (!result.ok) return Response.json({ error: result.error }, { status: result.error.status });

  (await cookies()).set("__Host-session", result.data.session.token, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    expires: result.data.session.session.expiresAt,
  });

  return Response.json({ user: result.data.user });
}
```

### Express example

```ts
app.post("/sign-in", async (req, res) => {
  const result = await auth.api.signIn(req.body, { ipAddress: req.ip, userAgent: req.get("user-agent") });

  if (!result.ok) return res.status(result.error.status).json({ error: result.error });

  res.cookie("__Host-session", result.data.session.token, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    expires: result.data.session.session.expiresAt,
  });
  res.json({ user: result.data.user });
});
```

You rarely need to write these routes yourself: `@rusauth/core/http` turns the engine
into a ready-made HTTP API (sessions in HttpOnly cookies, CSRF and CORS checks, body
limits), and the adapters mount it in one line:

```ts
import { createHandler } from "@rusauth/core/http";
const authHandler = createHandler(auth, { baseURL: "https://myapp.com" });

// Next.js:  export const { GET, POST, OPTIONS } = toNextHandler(authHandler);  (@rusauth/next)
// Express:  app.use("/api/auth", toNodeHandler(authHandler));                 (@rusauth/express)
// Anything that speaks web Request/Response (Hono, Bun, Deno, Remix, SvelteKit):
//           (request) => authHandler.handle(request)
```

Then call it from the browser with `@rusauth/client`.

## All functions

| Function | What it does |
| --- | --- |
| `signUp({ email, password, name? })` | Creates an unverified account and emails a code |
| `verifyEmail({ verificationId, code })` | Confirms the email; signs in by default |
| `resendCode({ verificationId })` | Sends a new code (60 s cooldown) |
| `signIn({ email, password })` | Signs in |
| `getSession(token)` | Returns the user and session, or `UNAUTHORIZED` |
| `signOut(token)` | Ends the session |
| `listSessions(token)` | All signed-in devices, the current one flagged |
| `revokeSession(token, { sessionId })` | Signs out one device |
| `revokeOtherSessions(token)` | Signs out every other device |
| `requestPasswordReset({ email })` | Emails a reset code (same answer for unknown emails) |
| `checkPasswordResetCode({ verificationId, code })` | Checks a code without using it |
| `resetPassword({ verificationId, code, newPassword })` | Sets a new password, signs out everywhere |
| `changePassword(token, { currentPassword, newPassword })` | Needs the current password; signs out other devices |
| `requestAddPassword(token)` / `addPassword(token, {...})` | Adds a password to an account without one, confirmed by code |
| `createSession(userId)` | Server-side only: starts a session for a user you authenticated yourself |
| `cleanup()` | Deletes expired data and stale sign-ups; run on a schedule |

## Error codes

`INVALID_INPUT`, `INVALID_EMAIL`, `WEAK_PASSWORD`, `INVALID_CREDENTIALS`, `UNAUTHORIZED`,
`INVALID_CODE`, `TOO_MANY_ATTEMPTS`, `RATE_LIMITED` (with `retryAfter` seconds),
`EMAIL_IN_USE`, `EMAIL_NOT_VERIFIED`, `PASSWORD_NOT_SET`, `PASSWORD_ALREADY_SET`,
`SESSION_NOT_FOUND`.

## Security design

- **Passwords:** Argon2id (OWASP parameters). Hashes made with weaker settings, another
  algorithm or a legacy system (`password.legacyVerify`, e.g. bcrypt) are upgraded on the
  next sign-in.
- **Sessions:** opaque 256-bit random tokens. Only a SHA-256 hash is stored, so a database
  leak cannot be used to sign in. Revoking takes effect immediately.
- **Codes:** 6 digits, 10 minutes, 5 tries, 60 s resend cooldown, one active code per
  purpose. Stored as an HMAC bound to the code's id and purpose; attempts are counted
  atomically before checking, and a correct code can be used once.
- **Secrets:** one `AUTH_SECRET`, expanded with HKDF into a separate key per purpose.
  Pass an array (newest first) to rotate without invalidating codes in flight.
- **No account probing:** wrong email and wrong password give the same answer in the same
  time; password reset answers the same for unknown emails (use `backgroundTask` so the
  email is sent after the response).
- **Account pre-hijacking:** re-registering an unverified email replaces it with a new user
  id, so nobody can trick an owner into verifying an account whose password they chose.
- **Rate limits:** per email, per IP and per user, stored as HMACs (no raw emails or IPs).
- **Sensitive changes:** password change, reset and add sign out other devices.

## Configuration reference

```ts
createAuth({
  secret,                      // string | string[]
  database,                    // postgresAdapter(pool) or your own DatabaseAdapter
  email: { adapter, appName, templates? },
  password: { hasher?, policy?: { minLength: 12, maxLength: 128, validate? }, legacyVerify? },
  session: { expiresIn: 864000, updateAge: 86400 },       // seconds
  verification: { codeLength: 6, expiresIn: 600, maxAttempts: 5, resendCooldown: 60 },
  rateLimit: { signInPerEmail: { max: 10, windowSeconds: 900 }, ... },
  signUp: { autoSignInAfterVerification: true, unverifiedUserTtlMinutes: 60 },
  backgroundTask: (task) => waitUntil(task),
  logger: { error: (message, error) => {} },
});
```

## Bring your own database or email

Implement `DatabaseAdapter` or `EmailAdapter` (see `src/types.ts`). The Postgres adapter
works with any driver that has `query(text, params)`, including `pg` and
`@neondatabase/serverless`. Email adapters included: `nodemailerEmail`, `resendEmail`,
`consoleEmail` (development only).

## License

MIT
