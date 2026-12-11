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
- Roles and permissions (RBAC): customers, sellers, admins, or any roles you define
- Sign in with Google (OAuth 2.0 + OpenID Connect, with PKCE)
- Account settings: change name, change email, delete account; your app chooses how the
  user confirms (password, emailed code, or nothing)
- Profile photo: direct, signed upload to Cloudinary, S3 or R2, checked before it is used
- Two-factor sign-in (authenticator apps + backup codes) and sign-in with an emailed code
- Organizations (shops, teams): members with their own role in each organization, invitations
- Admin tools: suspend users, end a user's sessions, create users, close sign-up
- Hooks: your code on sign-up, sign-in, password and email changes, deletion
- Postgres, MySQL/MariaDB and SQLite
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

Or paste the files in `migrations/` (in order) into your database's SQL editor. Tables are prefixed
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

## Roles and permissions

Every user has one or more roles; each role grants permissions. You define them:

```ts
const auth = createAuth({
  // ...
  roles: {
    customer: ["order:create", "review:create"],
    seller: ["product:*", "order:view-own"], // "product:*" = every product permission
    moderator: ["users:read", "review:delete"],
    admin: ["*"], // everything
  },
  defaultRole: "customer", // every new account gets this
});
```

Without `roles`, the default is `{ user: [], admin: ["*"] }` with `defaultRole: "user"`.

```ts
// Check access (server side)
const access = await auth.api.authorize(token, { permission: "product:create" });
// { role: ["seller", "admin"] } = any of these roles; permission arrays = all of them

// Every user object carries them, also in getSession()
session.data.user.roles;       // ["customer", "seller"]
session.data.user.permissions; // ["order:create", "order:view-own", "product:*", "review:create"]
hasPermission(session.data.user, "product:update"); // true

// Manage roles (needs "roles:assign"; lists need "users:read")
await auth.api.assignRole(adminToken, { userId, role: "seller" });
await auth.api.removeRole(adminToken, { userId, role: "seller" });
await auth.api.listUsers(adminToken, { role: "seller", search: "shop", limit: 20, cursor });
```

**Create the first admin from a script** (trusted server code, no checks). No sign-up is
needed: the account is verified at once and no email is sent. Without a password, the owner
sets one with "Forgot password" or signs in with Google.

```ts
await auth.admin.createUser({ email: "you@example.com", roles: ["admin"] }); // password?, name? too

// Or promote an existing account:
const user = await auth.admin.findUserByEmail("you@example.com");
if (user.ok) await auth.admin.assignRole(user.data.user.id, "admin");
```

**Closed sign-up** (office or school systems, where only admins make accounts):
`signUp: { enabled: false }`. Then `signUp()` returns `SIGN_UP_DISABLED`, Google sign-in
works for existing accounts only, and accounts come from `auth.admin.createUser`.

Rules RusAuth enforces:

- **Nobody becomes admin by signing up:** a role that can manage roles cannot be the
  `defaultRole`; `createAuth` refuses to start with such a config.
- **Live:** roles are read from the database on every request, so a new or removed role
  takes effect immediately, on existing sessions too.
- **No escalation:** you can only give or take roles whose every permission you have.
- **Role managers are admin-only:** roles that can manage roles (`*` or `roles:assign`) can
  only be given or taken by a full admin (`*`).
- **Never zero admins:** the last holder of such a role cannot lose it (`LAST_ADMIN`), even
  when two admins remove each other at the same moment.
- **Config is the source of truth:** a role removed from `roles` stops counting at once.

What RusAuth does not know is *your* data: "is this product owned by this seller?" stays a
one-line check in your app, e.g. `product.sellerId === session.user.id`.

## Account settings: your app chooses the flow

RusAuth does the checks; your app decides which confirmation a sensitive action needs.
For changing email and deleting the account, `confirmWith` lists what is accepted (any one
is enough), or `"none"`:

```ts
const auth = createAuth({
  // ...
  account: {
    changeEmail: { confirmWith: ["email-code"] },          // a code to the current email
    deleteAccount: { confirmWith: ["password", "email-code"] }, // either (this is the default)
    // confirmWith: "none"                                  // no confirmation at all
    beforeDelete: async (user) => { await deleteMyUploads(user.id); }, // your own clean-up
  },
});
```

```ts
// Name: no confirmation needed
await auth.api.updateProfile(token, { name: "Rubayet" });

// Email, step 1: confirm the user and send a code to the NEW address
const code = await auth.api.requestConfirmationCode(token, { action: "change-email" }); // if using email codes
const step1 = await auth.api.requestEmailChange(token, {
  newEmail: "new@example.com",
  confirm: { verificationId, code },   // or { password }, or nothing with "none"
});
// Email, step 2: the code from the new inbox
await auth.api.confirmEmailChange(token, { verificationId: step1.data.verification.verificationId, code });

// Delete
await auth.api.deleteAccount(token, { confirm: { password } });
```

Without the needed confirmation the answer is `CONFIRMATION_REQUIRED`, and
`error.details.methods` says what is accepted for this user (a Google-only account has no
password, so only `"email-code"` is listed).

Some things are not flow choices, so they always happen:

- **The new email must be proven** with a code sent to it. Otherwise anyone could put
  someone else's address on their account, and that person's sign-up, password reset or
  Google sign-in would land in the wrong account.
- **An address that belongs to another account** gets the same answer but no code, so the
  form cannot be used to find out who has an account.
- After a change, other codes are cancelled, other devices are signed out
  (`revokeOtherSessions: false` to keep them) and the old address gets a notice
  (`notifyOldEmail: false` to turn off).
- **The last admin cannot delete their account** (`LAST_ADMIN`); give the role to someone
  else first. Deleting removes sessions, codes, roles and linked Google accounts.

## Profile photo

The browser uploads straight to your storage with a short-lived signed ticket, so files never
pass through your server. Then RusAuth asks the storage service for the file's real format
and size before using it.

```ts
import { cloudinaryStorage } from "@rusauth/core/storage";

const auth = createAuth({
  // ...
  image: {
    storage: cloudinaryStorage({
      cloudName: process.env.CLOUDINARY_CLOUD_NAME!,
      apiKey: process.env.CLOUDINARY_API_KEY!,
      apiSecret: process.env.CLOUDINARY_API_SECRET!,
      transformation: "c_limit,w_1024,h_1024", // optional: scale big photos down
    }),
    formats: ["png", "jpg"],      // default; "jpg" covers .jpg and .jpeg
    maxBytes: 5 * 1024 * 1024,    // default 5 MiB
  },
});
```

In the browser it is one call: `await client.uploadImage(fileInput.files[0])`.

What happens:

1. `createImageUpload(token)` returns a ticket signed for one random key in this user's
   folder. Cloudinary itself refuses any format not on the list.
2. The browser posts the file to Cloudinary (without your site's cookies).
3. `setImage(token, { uploadId })` checks the upload belongs to this user and is under 15
   minutes old, asks Cloudinary for the real format and size, and refuses (and deletes)
   anything else. The previous photo is deleted.

- `removeImage(token)` removes the photo and deletes the file.
- **Deleting an account deletes the photo first.** If that fails, the account is kept
  (`STORAGE_ERROR`) so no file is left without an owner.
- A Google profile photo is only a link; nothing is uploaded or deleted for it.
- Other storage (S3, R2...): implement `StorageAdapter` (`createUpload`, `inspect`, `delete`).

## Sign in with Google

```ts
const auth = createAuth({
  // ...
  oauth: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      redirectURI: "https://myapp.com/api/auth/oauth/google/callback",
    },
  },
});
const authHandler = createHandler(auth, { oauth: { errorRedirect: "/login" } });
```

In Google Cloud Console, add the same `redirectURI` as an authorized redirect URI. Then a
plain link starts it: `<a href="/api/auth/oauth/google?redirectTo=/dashboard">`, or
`client.signInWithOAuth("google", { redirectTo: "/dashboard" })`. On failure the browser
goes to `/login?error=OAUTH_CANCELLED` (or another code).

What happens:

- **State + PKCE + nonce:** the state and PKCE verifier are kept encrypted in a short-lived
  HttpOnly cookie (10 minutes, used once). A forged or replayed callback fails.
- **Google's ID token is checked:** issuer, audience, expiry and nonce.
- **New person:** an account is created with the email marked verified, no password, the
  default role, and their Google name and photo.
- **Same email already has a verified account:** Google is linked to it, only because
  Google says the email is verified (`linkByEmail: false` to refuse instead).
- **Same email has an unverified sign-up:** that sign-up is replaced, so whoever chose its
  password cannot get in (pre-hijacking).
- `redirectTo` must be a path on your own site; anything else becomes `/`.

## Databases

```ts
import { postgresAdapter, migrate } from "@rusauth/core/postgres";       // pg or @neondatabase/serverless
import { mysqlAdapter, migrateMysql } from "@rusauth/core/mysql";        // mysql2 (MySQL 8+, MariaDB 10.5+)
import { sqliteAdapter, migrateSqlite } from "@rusauth/core/sqlite";     // node:sqlite or better-sqlite3

const pool = mysql.createPool({ uri: process.env.DATABASE_URL });
await migrateMysql(pool);                       // once, at deploy
const auth = createAuth({ database: mysqlAdapter(pool), ... });
```

Every feature behaves the same on each database: the same test suite runs against all of them.

## Admin tools

```ts
await auth.admin.createUser({ email: "owner@shop.com", roles: ["admin"] }); // verified, no sign-up needed
await auth.api.banUser(adminToken, { userId, reason: "Spam", until: "2026-12-31" }); // needs "users:ban"
await auth.api.unbanUser(adminToken, { userId });
await auth.api.listUserSessions(adminToken, { userId });     // needs "users:read"
await auth.api.revokeUserSessions(adminToken, { userId });   // needs "sessions:revoke"
```

A suspended user's sessions end at once and sign-in answers `ACCOUNT_SUSPENDED` (only after
the right password, so it reveals nothing to others). `until` makes it lift by itself. The
last active admin cannot be suspended. `signUp: { enabled: false }` closes public sign-up.

## Hooks

```ts
createAuth({
  hooks: {
    beforeSignUp: ({ email }) => email.endsWith("@company.com") || "Company emails only.",
    onUserCreated: async (user, { method }) => db.profiles.create({ userId: user.id }),
    onSignIn: async (user, { method, session }) => audit("sign-in", user.id),
    onPasswordChange, onEmailChange, onSignOut, onTwoFactorChange,
    onUserBanned, onUserUnbanned, onUserDeleted,
  },
});
```

"After" hooks run once the change is saved; if one throws, the error is logged and the
user's action still succeeds. `beforeSignUp` can refuse (`SIGN_UP_REJECTED`).

## Two-factor sign-in

```ts
const setup = await auth.api.startTwoFactorSetup(token, { confirm: { password } });
// show setup.data.otpauthUrl as a QR code
const on = await auth.api.enableTwoFactor(token, { code: "123456" }); // returns 10 backup codes once

const signIn = await auth.api.signIn({ email, password });
// → TWO_FACTOR_REQUIRED with details.ticket (5 minutes)
await auth.api.verifyTwoFactor({ ticket, code: "654321" });   // or { ticket, backupCode }
```

TOTP (RFC 6238, works with every authenticator app). Each code works once (replays are
refused), backup codes are stored as keyed hashes and removed when used, and attempts are
rate limited. Google and email-code sign-in also ask for the second factor.
`auth.admin.disableTwoFactor(userId)` helps someone who lost their phone.

## Sign in with an emailed code

```ts
createAuth({ emailCodeSignIn: { enabled: true, allowSignUp: false, link: ({ verificationId, code }) => `https://myapp.com/code?v=${verificationId}&c=${code}` } });

const sent = await auth.api.requestSignInCode({ email });           // same answer for unknown emails
await auth.api.signInWithCode({ verificationId, code });
```

## Organizations (shops, teams)

```ts
createAuth({
  roles: { customer: [], seller: ["shop:create"], support: ["organizations:manage"], admin: ["*"] },
  organizations: {
    roles: {
      owner: ["*"],
      manager: ["organization:update", "members:invite", "members:remove", "members:roles", "product:*"],
      staff: ["product:create", "product:update"],
    },
    createPermission: "shop:create",   // only sellers open shops (default: anyone signed in)
    formerOwnerRole: "manager",
  },
});

const shop = await auth.api.createOrganization(token, { name: "Rahim Electronics" }); // creator = owner
await auth.api.inviteMember(token, { organizationId, email: "staff@x.com", role: "staff" });
await auth.api.acceptInvitation(staffToken, { invitationId });

// In your product route:
const access = await auth.api.authorizeOrganization(token, { organizationId, permission: "product:create" });
```

- A person can be manager in one shop and nothing in another.
- Only the account whose verified email was invited can accept, once, within 7 days.
- No escalation: you only give roles whose permissions you have; owner roles only by owners.
- Every organization keeps an owner (`LAST_OWNER`), even when two owners act at once;
  `transferOwnership` hands it over. Deleting a user who is the last owner of a shared
  organization is refused; organizations where they were alone are deleted with them.
- Non-members get `ORGANIZATION_NOT_FOUND`, so private organizations cannot be discovered.
- Site staff with `organizations:manage` act as owners everywhere.
- Next.js: `authorizeOrganizationServer(handler, { organizationId, permission })`;
  Express: `requireOrganization(handler, { organizationId: (req) => req.params.shopId, permission })`.

## Photo storage on S3 or R2

```ts
import { s3Storage } from "@rusauth/core/storage";

image: {
  storage: s3Storage({
    bucket: "my-bucket", region: "auto",
    accessKeyId: process.env.R2_KEY!, secretAccessKey: process.env.R2_SECRET!,
    endpoint: "https://<account>.r2.cloudflarestorage.com",   // leave out for AWS S3
    publicUrl: "https://images.myapp.com",
  }),
}
```

The presigned upload fixes the key, the size limit and an image type, so S3 refuses
anything else; then RusAuth reads the file's first bytes to confirm the real format. The
bucket needs CORS allowing POST from your site.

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
| `authorize(token, { role?, permission? })` | Session + access check: `UNAUTHORIZED` or `PERMISSION_DENIED` |
| `listUsers(token, { role?, search?, limit?, cursor?, includeUnverified? })` | Needs `users:read`; newest first, paged |
| `getUser(token, { userId })` | Needs `users:read` |
| `assignRole(token, { userId, role })` / `removeRole(...)` | Needs `roles:assign` (see the rules above) |
| `deleteUser(token, { userId })` | Needs `users:delete`; only users whose permissions you have |
| `updateProfile(token, { name })` | Changes the name |
| `listAccounts(token)` | Linked providers (Google) and whether a password is set |
| `requestConfirmationCode(token, { action })` | Emails a code for `"change-email"` or `"delete-account"` |
| `requestEmailChange(token, { newEmail, confirm? })` | Step 1: code to the new address |
| `confirmEmailChange(token, { verificationId, code })` | Step 2: changes the email |
| `deleteAccount(token, { confirm? })` | Deletes the account permanently |
| `startOAuth({ provider, redirectTo? })` / `finishOAuth(...)` | Google sign-in, if you build the routes yourself |
| `createImageUpload(token)` / `setImage(token, { uploadId })` | Profile photo upload, checked with storage |
| `removeImage(token)` | Removes the photo and deletes the file |
| `auth.admin.*` | Trusted scripts, no session: roles, users, `deleteUser`, `updateUser` |
| `cleanup()` | Deletes expired data and stale sign-ups; run on a schedule |

## Error codes

`INVALID_INPUT`, `INVALID_EMAIL`, `WEAK_PASSWORD`, `INVALID_CREDENTIALS`, `UNAUTHORIZED`,
`INVALID_CODE`, `TOO_MANY_ATTEMPTS`, `RATE_LIMITED` (with `retryAfter` seconds),
`EMAIL_IN_USE`, `EMAIL_NOT_VERIFIED`, `PASSWORD_NOT_SET`, `PASSWORD_ALREADY_SET`,
`SESSION_NOT_FOUND`, `PERMISSION_DENIED`, `USER_NOT_FOUND`, `INVALID_ROLE`, `LAST_ADMIN`, `SIGN_UP_DISABLED`,
`CONFIRMATION_REQUIRED`, `OAUTH_FAILED`, `OAUTH_CANCELLED`, `OAUTH_EMAIL_NOT_VERIFIED`,
`SIGN_UP_REJECTED`, `ACCOUNT_SUSPENDED`, `TWO_FACTOR_REQUIRED`, `ORGANIZATION_NOT_FOUND`,
`SLUG_IN_USE`, `ALREADY_MEMBER`, `LAST_OWNER`, `INVITATION_NOT_FOUND`, `ORGANIZATION_LIMIT`,
`INVALID_IMAGE` (`details.reason`: `format`, `size`, `missing`, `expired`, `invalid`),
`STORAGE_ERROR`.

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
- **Sensitive changes:** password change, reset and add, and email change sign out other
  devices. Confirmation codes are bound to their action: a code sent for "change email"
  cannot delete the account.

## Configuration reference

```ts
createAuth({
  secret,                      // string | string[]
  database,                    // postgresAdapter(pool) or your own DatabaseAdapter
  email: { adapter, appName, templates?, notices? },
  password: {
    hasher?, legacyVerify?,
    // minLength 8 or more; require any of letter, lowercase, uppercase, number, symbol
    policy?: { minLength: 12, maxLength: 128, require?: { letter: true, number: true, symbol: true }, validate? },
  },
  session: { expiresIn: 864000, updateAge: 86400 },       // seconds
  verification: { codeLength: 6, expiresIn: 600, maxAttempts: 5, resendCooldown: 60 },
  rateLimit: { signInPerEmail: { max: 10, windowSeconds: 900 }, ... },
  signUp: { enabled: true, autoSignInAfterVerification: true, unverifiedUserTtlMinutes: 60 },
  account: {
    changeEmail: { confirmWith: ["password", "email-code"], notifyOldEmail: true, revokeOtherSessions: true },
    deleteAccount: { confirmWith: ["password", "email-code"] },
    beforeDelete: async (user) => {},
  },
  oauth: { google: { clientId, clientSecret, redirectURI, prompt? }, linkByEmail: true },
  image: { storage, formats: ["png", "jpg"], maxBytes: 5242880, uploadExpiresIn: 900, folder: "rusauth/avatars" },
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
