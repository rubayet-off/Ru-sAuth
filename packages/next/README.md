# @rusauth/next

Next.js (App Router) adapter for [RusAuth](../../README.md). Three files and you have
sign up, sign in, email codes, password reset and device management.

```bash
npm install @rusauth/core @rusauth/next @rusauth/client @node-rs/argon2 pg
```

## 1. Configure the engine

```ts
// lib/auth.ts
import { Pool } from "pg";
import nodemailer from "nodemailer";
import { after } from "next/server";
import { createAuth } from "@rusauth/core";
import { postgresAdapter } from "@rusauth/core/postgres";
import { nodemailerEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const auth = createAuth({
  secret: process.env.AUTH_SECRET!,
  database: postgresAdapter(pool),
  email: {
    appName: "My App",
    adapter: nodemailerEmail(nodemailer.createTransport(process.env.SMTP_URL), {
      from: "My App <no-reply@myapp.com>",
    }),
  },
  // Password-reset emails are sent after the response (no timing leak).
  backgroundTask: (task) => after(task),
});

export const authHandler = createHandler(auth, {
  baseURL: process.env.NEXT_PUBLIC_APP_URL, // e.g. https://myapp.com
});
```

Create the tables once with `migrate()` (see `@rusauth/core`).

## 2. Mount the routes

```ts
// app/api/auth/[...rusauth]/route.ts
import { toNextHandler } from "@rusauth/next";
import { authHandler } from "@/lib/auth";

export const { GET, POST, OPTIONS } = toNextHandler(authHandler);
```

## 3. Read the user on the server

```tsx
// app/profile/page.tsx
import { redirect } from "next/navigation";
import { getServerSession } from "@rusauth/next";
import { authHandler } from "@/lib/auth";

export default async function ProfilePage() {
  const session = await getServerSession(authHandler);
  if (!session) redirect("/login");

  return <h1>Hello {session.user.name ?? session.user.email}</h1>;
}
```

For role-based pages:

```tsx
// app/seller/page.tsx
import { redirect } from "next/navigation";
import { authorizeServer } from "@rusauth/next";
import { authHandler } from "@/lib/auth";

export default async function SellerDashboard() {
  const access = await authorizeServer(authHandler, { role: "seller" });
  if (!access.ok) redirect(access.reason === "unauthenticated" ? "/login" : "/");

  return <h1>Your shop</h1>;
}
```

`authorizeServer` also takes `{ permission: "product:create" }`. `hasRole` and
`hasPermission` are exported for showing or hiding parts of a page.

The same calls work in Server Actions and Route Handlers. To protect many pages at once,
call `authHandler.getSession(request.headers)` in `proxy.ts` (`middleware.ts` before
Next.js 16).

## 4. Call it from any button

```tsx
"use client";
import { createAuthClient } from "@rusauth/client";

const authClient = createAuthClient();

export function LoginButton({ email, password }: { email: string; password: string }) {
  return (
    <button
      onClick={async () => {
        const result = await authClient.signIn({ email, password });
        if (!result.ok) alert(result.error.message);
      }}
    >
      Log in
    </button>
  );
}
```

See [`@rusauth/client`](../client/README.md) for every method.

## Notes

- The session lives in an HttpOnly `__Host-rusauth.session` cookie on HTTPS
  (`rusauth.session` on `http://localhost`). JavaScript never sees the token.
- On Vercel, `X-Forwarded-For` is set by the platform, so the default
  `trustProxyHeaders: true` gives correct IPs for rate limiting.
