import { Camera, Globe, Lock, Mail, Refresh, User } from "@mynaui/icons-react";
import type { Metadata } from "next";

import {
  C,
  CheckList,
  Code,
  DeveloperCard,
  Eyebrow,
  Flow,
  Section,
  SiteFooter,
  TopBar,
  card,
} from "@/components/docs";
import { PenIcon } from "@/components/icons";
import { GITHUB_URL } from "@/components/Navbar";

export const metadata: Metadata = {
  title: "Documentation",
  description: "How to add Ru'sAuth to a Next.js, Express, React, JavaScript or TypeScript project.",
};

const SECTIONS = [
  { id: "start", label: "Get started" },
  { id: "nextjs", label: "Next.js" },
  { id: "express", label: "Express" },
  { id: "client", label: "Frontend" },
  { id: "flows", label: "Flows" },
  { id: "roles", label: "Roles" },
  { id: "account", label: "Account" },
  { id: "google", label: "Google" },
  { id: "photo", label: "Photo" },
  { id: "organizations", label: "Organizations" },
  { id: "more", label: "2FA, hooks, databases" },
  { id: "errors", label: "Errors" },
  { id: "security", label: "Security" },
  { id: "deploy", label: "Deploy" },
];

const ERRORS: [string, string][] = [
  ["INVALID_INPUT", "A field is missing or wrong"],
  ["INVALID_EMAIL", "Not a valid email address"],
  ["WEAK_PASSWORD", "Password breaks the policy (details.problems)"],
  ["INVALID_CREDENTIALS", "Wrong email or password"],
  ["EMAIL_NOT_VERIFIED", "Right password, email not confirmed; a code was sent"],
  ["EMAIL_IN_USE", "An account already uses this email"],
  ["INVALID_CODE", "Wrong or expired code (details.attemptsRemaining)"],
  ["TOO_MANY_ATTEMPTS", "Too many wrong codes; request a new one"],
  ["RATE_LIMITED", "Too many requests (retryAfter seconds)"],
  ["UNAUTHORIZED", "Not signed in, or the session ended"],
  ["PERMISSION_DENIED", "Signed in, but the role does not allow it"],
  ["CONFIRMATION_REQUIRED", "Needs a password or email code (details.methods)"],
  ["LAST_ADMIN", "The last admin cannot lose the role or be deleted"],
  ["SIGN_UP_DISABLED", "Public sign-up is closed; an admin creates accounts"],
  ["SIGN_UP_REJECTED", "Your beforeSignUp hook refused this sign-up"],
  ["ACCOUNT_SUSPENDED", "The account is suspended (details.until, details.reason)"],
  ["TWO_FACTOR_REQUIRED", "Send details.ticket with an authenticator code to verifyTwoFactor"],
  ["ORGANIZATION_NOT_FOUND", "No such organization, or not a member"],
  ["LAST_OWNER", "An organization must keep an owner"],
  ["INVITATION_NOT_FOUND", "No such invitation for you, or it expired"],
  ["SLUG_IN_USE / ALREADY_MEMBER", "Organization address taken / already a member"],
  ["PASSWORD_NOT_SET / PASSWORD_ALREADY_SET", "Change vs add password"],
  ["OAUTH_FAILED / OAUTH_CANCELLED", "Google sign-in failed or was cancelled"],
  ["OAUTH_EMAIL_NOT_VERIFIED", "Google has not verified that email"],
  ["INVALID_IMAGE", "Photo missing, too big or wrong type (details.reason)"],
  ["STORAGE_ERROR", "The image service failed"],
];

const SECURITY: { title: string; items: { title: string; tech: string; text: string }[] }[] = [
  {
    title: "Passwords and codes",
    items: [
      { title: "Strong hashing", tech: "Argon2id", text: "Passwords are hashed with OWASP's settings. Old or weaker hashes are upgraded at the next login." },
      { title: "Codes that cannot be guessed", tech: "HMAC · 5 tries", text: "6 digits, 10 minutes, 5 tries, then destroyed. Stored as a keyed hash; parallel guesses are counted too." },
      { title: "One code, one job", tech: "Purpose binding", text: "A code sent to change your email cannot delete your account or reset a password." },
      { title: "No account probing", tech: "Same answer", text: "Wrong email and wrong password look identical; password reset answers the same for unknown emails." },
    ],
  },
  {
    title: "Sessions",
    items: [
      { title: "Unguessable tokens", tech: "256-bit", text: "Only a SHA-256 hash is stored, so a database leak cannot be used to sign in." },
      { title: "Cookies scripts cannot read", tech: "HttpOnly · __Host-", text: "The session lives in an HttpOnly, Secure cookie locked to your exact domain." },
      { title: "Cross-site protection", tech: "Origin · JSON", text: "Requests from other sites are refused, and the API only accepts JSON, which forms cannot send." },
      { title: "Instant sign-out", tech: "Server-side", text: "Revoking a device or changing a password ends sessions immediately, not at expiry." },
    ],
  },
  {
    title: "Accounts",
    items: [
      { title: "Pre-hijacking blocked", tech: "Fresh user id", text: "An unverified sign-up for your email is replaced when you prove the inbox, so nobody can plant a password first." },
      { title: "New email proven", tech: "Code to new inbox", text: "An email changes only after a code sent to the new address; the old address is told." },
      { title: "No privilege escalation", tech: "RBAC", text: "You can only give roles whose permissions you have; role managers are admin-only; never zero admins." },
      { title: "Safe redirects", tech: "Same-site paths", text: "After Google sign-in the browser only returns to a path on your own site." },
    ],
  },
  {
    title: "Infrastructure",
    items: [
      { title: "Rate limits", tech: "Per email · IP · user", text: "Stored as keyed hashes, so the limits table holds no raw emails or IP addresses." },
      { title: "One secret, many keys", tech: "HKDF", text: "One AUTH_SECRET is split into separate keys per purpose; pass a list to rotate it." },
      { title: "Race-safe database", tech: "Transactions · locks", text: "Two admins removing each other at once, or two first Google sign-ins, still end correctly." },
      { title: "Uploads checked twice", tech: "Signed · inspected", text: "The upload ticket allows only PNG and JPG; then the stored file itself is checked." },
    ],
  },
];

export default function DocsPage() {
  return (
    <div id="top" className="min-h-screen bg-[#0E0F12] text-[#EAEAEA]">
      <TopBar
        links={[
          { href: "/", label: "Home" },
          { href: GITHUB_URL, label: "GitHub" },
          { href: "/demo", label: "Live demo", primary: true },
        ]}
      />

      <main className="mx-auto flex max-w-5xl flex-col gap-16 px-4 pb-20 pt-32 sm:px-6 sm:pt-36">
        <header className="flex flex-col gap-6">
          <Eyebrow>Documentation</Eyebrow>
          <h1 className="text-4xl font-extrabold tracking-tight sm:text-5xl">
            <span className="text-[#BA5B55]">Ru&apos;s</span>Auth docs
          </h1>
          <p className="max-w-2xl text-base leading-8 text-[#787878] sm:text-lg">
            Ru&apos;sAuth adds sign-up, login, sessions, roles and account settings to your own project. Every
            function takes plain input and returns either <C>{"{ ok: true, data }"}</C> or{" "}
            <C>{"{ ok: false, error: { code, message } }"}</C>, so your page decides what to show.
          </p>

          <div className={`${card} border-l-2 border-l-[#BA5B55] p-4 text-sm leading-6 text-[#787878]`}>
            <span className="font-semibold text-[#EAEAEA]">Pre-release (0.1).</span> The packages are complete and
            tested but not on npm yet and have not had an independent security review. Until then, use them from the{" "}
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="text-[#BA5B55] hover:underline">
              GitHub repository
            </a>
            .
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            {SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                className="border border-[#2A2C32] bg-[#17181C] px-3 py-1.5 text-sm text-[#787878] transition-colors hover:border-[#BA5B55] hover:text-[#EAEAEA]"
              >
                {section.label}
              </a>
            ))}
          </div>
        </header>

        <Section
          id="start"
          eyebrow="Get started"
          title="Install and configure"
          intro="You need Node.js 20.19 or newer, a Postgres database (Neon works) and a way to send email."
        >
          <Code title="Install">{`npm install @rusauth/core @node-rs/argon2 pg`}</Code>
          <Code title="Create the tables (run once, and after updates)">{`
import { Pool } from "pg";
import { migrate } from "@rusauth/core/postgres";

await migrate(new Pool({ connectionString: process.env.DATABASE_URL }));
// Tables start with rusauth_ so they never clash with yours.`}</Code>
          <Code title="lib/auth.ts">{`
import { Pool } from "pg";
import nodemailer from "nodemailer";
import { createAuth } from "@rusauth/core";
import { postgresAdapter } from "@rusauth/core/postgres";
import { nodemailerEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";

const transport = nodemailer.createTransport({
  service: "gmail",
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

export const auth = createAuth({
  secret: process.env.AUTH_SECRET!, // 32+ random characters
  database: postgresAdapter(new Pool({ connectionString: process.env.DATABASE_URL })),
  email: { appName: "My App", adapter: nodemailerEmail(transport, { from: "My App <me@gmail.com>" }) },
});

// Optional: your own password rule (this site uses 8+ with a letter, number and symbol).
// password: { policy: { minLength: 8, require: { letter: true, number: true, symbol: true } } },

// A ready HTTP API: cookies, CSRF and CORS checks, body limits.
export const authHandler = createHandler(auth, { baseURL: process.env.APP_URL });`}</Code>
          <Code title="Create AUTH_SECRET">{`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`}</Code>
        </Section>

        <Section
          id="nextjs"
          eyebrow="Next.js"
          title="Next.js App Router"
          intro="One route file serves the whole API at /api/auth/*. Server Components read the session directly."
        >
          <Code title="npm install">{`npm install @rusauth/next @rusauth/client`}</Code>
          <Code title="app/api/auth/[...rusauth]/route.ts">{`
import { toNextHandler } from "@rusauth/next";
import { authHandler } from "@/lib/auth";

export const { GET, POST, OPTIONS } = toNextHandler(authHandler);`}</Code>
          <Code title="app/dashboard/page.tsx (Server Component)">{`
import { redirect } from "next/navigation";
import { getServerSession, authorizeServer } from "@rusauth/next";
import { authHandler } from "@/lib/auth";

export default async function Dashboard() {
  const session = await getServerSession(authHandler);
  if (!session) redirect("/login");

  // Or check a role or permission:
  const access = await authorizeServer(authHandler, { role: "seller" });
  if (!access.ok) redirect(access.reason === "unauthenticated" ? "/login" : "/");

  return <p>Hello {session.user.name}</p>;
}`}</Code>
        </Section>

        <Section id="express" eyebrow="Express" title="Express and plain Node" intro="The same API, mounted with one line, plus guards for your own routes.">
          <Code title="npm install">{`npm install @rusauth/express`}</Code>
          <Code title="server.ts">{`
import express from "express";
import { toNodeHandler, requireSession, requirePermission } from "@rusauth/express";
import { authHandler } from "./auth";

const app = express();
app.use("/api/auth", toNodeHandler(authHandler)); // before or after express.json()

app.get("/api/me", requireSession(authHandler), (req, res) => {
  res.json({ user: res.locals.auth.user });
});

app.post("/api/products", requirePermission(authHandler, "product:create"), createProduct);`}</Code>
        </Section>

        <Section
          id="client"
          eyebrow="Frontend"
          title="Call it from any frontend"
          intro="@rusauth/client works in React, Vue, Svelte or plain JavaScript. It never throws: every call returns a result."
        >
          <Code title="Login form (React)">{`
"use client";
import { createAuthClient } from "@rusauth/client";

const client = createAuthClient(); // talks to /api/auth

async function onSubmit(email: string, password: string) {
  const result = await client.signIn({ email, password });

  if (!result.ok) {
    if (result.error.code === "EMAIL_NOT_VERIFIED") {
      const { verificationId } = result.error.details!.verification as { verificationId: string };
      return goToCodePage(verificationId); // the code was emailed
    }
    return showError(result.error.message);
  }

  router.push("/dashboard");
}`}</Code>
          <div className={`${card} p-5 text-sm leading-7 text-[#787878]`}>
            Methods: <C>signUp</C>, <C>verifyEmail</C>, <C>resendCode</C>, <C>signIn</C>, <C>signOut</C>,{" "}
            <C>getSession</C>, <C>listSessions</C>, <C>revokeSession</C>, <C>revokeOtherSessions</C>,{" "}
            <C>forgotPassword</C>, <C>checkResetCode</C>, <C>resetPassword</C>, <C>changePassword</C>,{" "}
            <C>requestAddPassword</C>, <C>addPassword</C>, <C>updateProfile</C>, <C>requestConfirmationCode</C>,{" "}
            <C>requestEmailChange</C>, <C>confirmEmailChange</C>, <C>deleteAccount</C>, <C>uploadImage</C>,{" "}
            <C>removeImage</C>, <C>signInWithOAuth</C>, <C>admin.*</C> and <C>subscribe</C> (sign-in and sign-out in
            other tabs). Mobile apps can use bearer mode instead of cookies.
          </div>
        </Section>

        <Section
          id="flows"
          eyebrow="Flows"
          title="How each flow works"
          intro="Each step is checked by the server before the next one, so no step can be skipped. The demo on this site uses exactly these."
        >
          <div className="flex flex-col gap-4">
            <Flow
              icon={User}
              title="Creating an account"
              steps={[
                { title: "signUp", text: "Name, email and password" },
                { title: "Email", text: "A 6-digit code is sent" },
                { title: "verifyEmail", text: "The code confirms the inbox" },
                { title: "Signed in", text: "A session starts" },
              ]}
              note="Sign-ups that are never confirmed are removed by cleanup() after an hour."
            />
            <Flow
              icon={Lock}
              title="Logging in"
              steps={[
                { title: "signIn", text: "Email and password" },
                { title: "Checked", text: "Same answer for any mistake" },
                { title: "Session", text: "HttpOnly cookie, 10 days" },
              ]}
              note="An active session renews itself (at most once a day), so regular users stay signed in."
            />
            <Flow
              icon={Refresh}
              title="Forgot password"
              steps={[
                { title: "forgotPassword", text: "Email only" },
                { title: "checkResetCode", text: "Code from the inbox" },
                { title: "resetPassword", text: "New password" },
                { title: "Signed out", text: "On every device" },
              ]}
            />
            <Flow
              icon={Mail}
              title="Changing email"
              steps={[
                { title: "Confirm", text: "Password or a code to the current email" },
                { title: "requestEmailChange", text: "Code sent to the new email" },
                { title: "confirmEmailChange", text: "Email changed" },
                { title: "Notice", text: "The old address is told" },
              ]}
            />
            <Flow
              icon={Globe}
              title="Google sign-in"
              steps={[
                { title: "Start", text: "State and PKCE in a short cookie" },
                { title: "Google", text: "The person picks an account" },
                { title: "Callback", text: "Everything is checked" },
                { title: "Signed in", text: "New, linked or existing user" },
              ]}
            />
          </div>
        </Section>

        <Section
          id="roles"
          eyebrow="Roles"
          title="Roles and permissions"
          intro="Name your roles and what each may do. A multi-vendor shop might look like this."
        >
          <Code title="lib/auth.ts">{`
export const auth = createAuth({
  // ...
  roles: {
    customer: ["order:create", "review:create"],
    seller: ["product:*", "order:view-own"],   // "product:*" = every product permission
    moderator: ["users:read", "review:delete"],
    admin: ["*"],                              // everything
  },
  defaultRole: "customer",                     // every new account gets this
});`}</Code>
          <Code title="Checking and managing roles">{`
await auth.api.authorize(token, { permission: "product:create" }); // UNAUTHORIZED / PERMISSION_DENIED
hasPermission(user, "product:update");  // in the UI too (from @rusauth/client)

await auth.api.assignRole(adminToken, { userId, role: "seller" });  // needs "roles:assign"
await auth.admin.assignRole(userId, "admin");                         // trusted scripts: the first admin`}</Code>
          <Code title="The first admin, staff accounts and closed sign-up">{`
// At deploy time, from a script: no sign-up needed, verified at once, no email sent.
await auth.admin.createUser({ email: "owner@shop.com", roles: ["admin"] });
// Without a password the owner sets one with "Forgot password" (or signs in with Google).

// An office or school system where only admins create accounts:
export const auth = createAuth({
  // ...
  signUp: { enabled: false }, // signUp() → SIGN_UP_DISABLED; Google signs in existing accounts only
});`}</Code>
          <CheckList
            items={[
              "Nobody becomes an admin by signing up: new accounts only get defaultRole, and a role that manages roles cannot be the default (the app refuses to start).",
              "Roles are read live: a new or removed role works at once, on existing sessions too.",
              "No escalation: you can only give or take roles whose every permission you have.",
              "Roles that manage roles (\"*\" or roles:assign) can only be given by a full admin.",
              "Never zero admins: the last one cannot lose the role, even if two admins act at the same moment.",
              "Your own data stays your check, for example product.sellerId === session.user.id.",
            ]}
          />
        </Section>

        <Section
          id="account"
          eyebrow="Account"
          title="Account settings: your app picks the flow"
          intro="For changing email and deleting the account, you choose how the user proves it's them."
        >
          <Code title="lib/auth.ts">{`
export const auth = createAuth({
  // ...
  account: {
    changeEmail: { confirmWith: ["email-code"] },               // only a code to the current email
    deleteAccount: { confirmWith: ["password", "email-code"] }, // either one (the default)
    // confirmWith: "none"                                      // no confirmation at all
    beforeDelete: async (user) => deleteMyFiles(user.id),       // your own clean-up
  },
});`}</Code>
          <Code title="Edit page (client)">{`
await client.updateProfile({ name: "Rubayet" });

// Email, step 1: prove it's you, and a code goes to the NEW address.
// With a password:
const step = await client.requestEmailChange({ newEmail, confirm: { password } });
// ...or with a code from the current inbox:
const proof = await client.requestConfirmationCode({ action: "change-email" });
// then confirm: { verificationId: proof.data.verification.verificationId, code: codeFromInbox }

// Email, step 2: the code from the new inbox.
await client.confirmEmailChange({ verificationId: step.data.verification.verificationId, code: newInboxCode });

await client.deleteAccount({ confirm: { password } });`}</Code>
          <CheckList
            items={[
              <>Without the needed proof the answer is <C>CONFIRMATION_REQUIRED</C> and <C>details.methods</C> lists what works for that user.</>,
              "The new email always has to be proven with a code; otherwise someone could put another person's address on their account.",
              "An address that belongs to someone else gets the same answer but no code, so the form cannot reveal who has an account.",
              "After an email change, other devices are signed out and the old address gets a notice.",
            ]}
          />
        </Section>

        <Section id="google" eyebrow="Google" title="Sign in with Google">
          <Code title="lib/auth.ts">{`
export const auth = createAuth({
  // ...
  oauth: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      redirectURI: "https://myapp.com/api/auth/oauth/google/callback",
    },
  },
});
export const authHandler = createHandler(auth, { oauth: { errorRedirect: "/login" } });`}</Code>
          <Code title="The button">{`
<a href="/api/auth/oauth/google?redirectTo=/dashboard">Continue with Google</a>
// or: client.signInWithOAuth("google", { redirectTo: "/dashboard" })`}</Code>
          <CheckList
            items={[
              "Add the same redirect URI in Google Cloud Console → Credentials → your OAuth client.",
              "A new person gets an account with the email verified, no password and the default role.",
              "An existing verified account with the same email is linked, only because Google says the email is verified.",
              "On failure the browser goes to /login?error=OAUTH_CANCELLED (or another code).",
            ]}
          />
        </Section>

        <Section
          id="photo"
          eyebrow="Photo"
          title="Profile photo"
          intro="The browser uploads straight to Cloudinary with a short-lived signed ticket; then the server asks Cloudinary for the real type and size."
        >
          <Code title="lib/auth.ts">{`
import { cloudinaryStorage } from "@rusauth/core/storage";

export const auth = createAuth({
  // ...
  image: {
    storage: cloudinaryStorage({
      cloudName: process.env.CLOUDINARY_CLOUD_NAME!,
      apiKey: process.env.CLOUDINARY_API_KEY!,
      apiSecret: process.env.CLOUDINARY_API_SECRET!,
    }),
    formats: ["png", "jpg"],   // "jpg" covers .jpeg
    maxBytes: 5 * 1024 * 1024,
  },
});`}</Code>
          <Code title="Upload from an <input type=file>">{`
const result = await client.uploadImage(file);
if (!result.ok) showError(result.error.code); // INVALID_IMAGE, STORAGE_ERROR, ...`}</Code>
          <div className={`${card} flex items-start gap-3 p-5 text-sm leading-6 text-[#787878]`}>
            <Camera size={20} stroke={1.5} className="mt-0.5 shrink-0 text-[#BA5B55]" />
            <span>
              A new photo deletes the old file. Deleting an account deletes the photo first; if that fails the account
              is kept, so no file is left without an owner.
            </span>
          </div>
        </Section>

        <Section
          id="organizations"
          eyebrow="Organizations"
          title="Shops, teams and companies"
          intro="For marketplaces and team apps: each member has a role inside each organization, separate from their site-wide role."
        >
          <Code title="lib/auth.ts">{`
export const auth = createAuth({
  // ...
  roles: { customer: [], seller: ["shop:create"], admin: ["*"] },
  organizations: {
    roles: {
      owner: ["*"],
      manager: ["organization:update", "members:invite", "members:remove", "members:roles", "product:*"],
      staff: ["product:create", "product:update"],
    },
    createPermission: "shop:create", // only sellers open shops
  },
});`}</Code>
          <Code title="Using it">{`
const shop = await client.organizations.create({ name: "Rahim Electronics" }); // you are the owner
await client.organizations.invite({ organizationId, email: "staff@x.com", role: "staff" });
await client.organizations.accept({ invitationId }); // by the invited person

// In your product route (server):
const access = await auth.api.authorizeOrganization(token, { organizationId, permission: "product:create" });`}</Code>
          <CheckList
            items={[
              "Manager in Shop A, nothing in Shop B: roles are per organization.",
              "Only the account whose verified email was invited can accept, once, within 7 days.",
              "No escalation inside a shop; owner roles are given only by owners.",
              "A shop always keeps an owner, even when two owners act at once; ownership can be transferred.",
              "People outside a shop cannot even tell that it exists.",
            ]}
          />
        </Section>

        <Section id="more" eyebrow="More" title="Two-factor sign-in, hooks, admin tools and databases">
          <Code title="Two-factor sign-in (authenticator apps)">{`
const setup = await client.twoFactor.startSetup({ confirm: { password } }); // show setup.data.otpauthUrl as a QR code
const { backupCodes } = (await client.twoFactor.enable({ code })).data;   // show the 10 backup codes once

const signIn = await client.signIn({ email, password });
if (!signIn.ok && signIn.error.code === "TWO_FACTOR_REQUIRED") {
  await client.verifyTwoFactor({ ticket: signIn.error.details!.ticket as string, code });
}`}</Code>
          <Code title="Hooks: your code at each moment">{`
createAuth({
  hooks: {
    beforeSignUp: ({ email }) => email.endsWith("@company.com") || "Company emails only.",
    onUserCreated: async (user) => createProfileRow(user.id),
    onSignIn: async (user, { method }) => audit("sign-in", user.id, method),
  },
});`}</Code>
          <Code title="Admin tools">{`
await auth.api.banUser(adminToken, { userId, reason: "Spam", until: "2026-12-31" }); // sessions end at once
await auth.api.revokeUserSessions(adminToken, { userId });                       // e.g. a hacked account`}</Code>
          <Code title="Your database">{`
import { postgresAdapter } from "@rusauth/core/postgres"; // Postgres, Neon
import { mysqlAdapter } from "@rusauth/core/mysql";       // MySQL, MariaDB
import { sqliteAdapter } from "@rusauth/core/sqlite";     // SQLite`}</Code>
          <CheckList
            items={[
              "Sign in with an emailed code instead of a password: emailCodeSignIn: { enabled: true }.",
              "React: @rusauth/react gives useSession(), useUser() and usePermission().",
              "Photos on Amazon S3 or Cloudflare R2 with s3Storage(), checked from the file's own bytes.",
            ]}
          />
        </Section>

        <Section id="errors" eyebrow="Errors" title="Error codes" intro="Codes never change meaning, so you can safely show your own message for each.">
          <div className={`${card} divide-y divide-[#2A2C32]`}>
            {ERRORS.map(([code, text]) => (
              <div key={code} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:gap-6">
                <p className="font-mono text-xs font-semibold text-[#EAEAEA] sm:w-80 sm:shrink-0">{code}</p>
                <p className="text-sm text-[#787878]">{text}</p>
              </div>
            ))}
          </div>
        </Section>

        <Section
          id="security"
          eyebrow="Security"
          title="How accounts are protected"
          intro="Protection is built into every layer. Each rule here is covered by automated tests."
        >
          <div className="grid gap-4 lg:grid-cols-2">
            {SECURITY.map((group) => (
              <div key={group.title} className={`${card} flex flex-col`}>
                <h3 className="border-b border-[#2A2C32] px-5 py-4 text-base font-semibold sm:px-6">{group.title}</h3>
                <ul className="flex flex-col divide-y divide-[#2A2C32]">
                  {group.items.map((item) => (
                    <li key={item.title} className="flex flex-col gap-1.5 px-5 py-4 sm:px-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold">{item.title}</p>
                        <span className="border border-[#2A2C32] bg-[#0E0F12] px-2 py-0.5 text-[11px] font-medium text-[#787878]">
                          {item.tech}
                        </span>
                      </div>
                      <p className="text-sm leading-6 text-[#787878]">{item.text}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Section>

        <Section id="deploy" eyebrow="Deploy" title="Going live">
          <CheckList
            items={[
              <>Set <C>AUTH_SECRET</C>, <C>DATABASE_URL</C> and your email settings as environment variables, never in code.</>,
              <>Run the migration once against the production database.</>,
              <>Pass your public address as <C>baseURL</C>; on HTTPS the cookie becomes <C>__Host-</C> automatically.</>,
              <>Run <C>auth.api.cleanup()</C> on a schedule (for example a daily cron job).</>,
              <>Give the first admin role from a script with <C>auth.admin.assignRole</C>.</>,
            ]}
          />
          <div className={`${card} flex items-start gap-3 p-5 text-sm leading-6 text-[#787878]`}>
            <PenIcon size={18} className="mt-1 shrink-0 text-[#BA5B55]" />
            <span>
              The source of this whole website, including its setup, is in <C>apps/web</C> of the repository: a
              complete example of Ru&apos;sAuth in a real Next.js app.
            </span>
          </div>
        </Section>

        <Section id="developer" eyebrow="Developer" title="Built by">
          <DeveloperCard />
        </Section>
      </main>

      <SiteFooter />
    </div>
  );
}
