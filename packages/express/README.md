# @rusauth/express

Express and plain Node.js (`node:http`) adapter for [RusAuth](../../README.md).
It has no dependency on Express, so it also works with Fastify (raw `req`/`res`),
Koa (through a bridge) or a bare Node server.

```bash
npm install @rusauth/core @rusauth/express @node-rs/argon2 pg
```

## Mount the routes

```ts
import express from "express";
import { createHandler } from "@rusauth/core/http";
import { toNodeHandler, requireSession } from "@rusauth/express";
import { auth } from "./auth"; // createAuth({...}), see @rusauth/core

const app = express();
const authHandler = createHandler(auth);

app.use("/api/auth", toNodeHandler(authHandler));
// express.json() before or after is fine: an already parsed body is reused.

app.get("/api/me", requireSession(authHandler), (req, res) => {
  res.json({ user: res.locals.auth.user });
});

app.listen(3000);
```

Routes available under `/api/auth`: `POST /sign-up`, `/verify-email`, `/resend-code`,
`/sign-in`, `/sign-out`, `/sessions/revoke`, `/sessions/revoke-others`,
`/password/forgot`, `/password/check-code`, `/password/reset`, `/password/change`,
`/password/add/request`, `/password/add`, and `GET /session`, `/sessions`.

## Roles and permissions

```ts
import { requireRole, requirePermission } from "@rusauth/express";

app.post("/api/products", requirePermission(authHandler, "product:create"), createProduct);
app.get("/api/admin/stats", requireRole(authHandler, "admin"), stats);
app.get("/api/shop", requireSession(authHandler, { role: ["seller", "admin"] }), shop);
```

Not signed in → 401 `UNAUTHORIZED`; signed in without access → 403 `PERMISSION_DENIED`.

Admin routes are built in: `GET /api/auth/admin/users`, `GET /api/auth/admin/user?userId=`,
`POST /api/auth/admin/roles/assign` and `/admin/roles/remove` (permission-checked).

## Behind a proxy

By default the adapter uses the socket address as the client IP and **ignores**
`X-Forwarded-For`, because a client talking to the server directly could fake it to dodge
rate limits. Behind nginx, Render, Railway or a load balancer, turn it on:

```ts
app.set("trust proxy", true);
app.use("/api/auth", toNodeHandler(authHandler, { trustProxy: true }));
```

and give the handler your public URL: `createHandler(auth, { baseURL: "https://api.myapp.com" })`.

## A frontend on another domain

If your React or Vue app is served from another origin, list it so it passes the CSRF
check and gets CORS headers:

```ts
createHandler(auth, {
  trustedOrigins: ["https://app.myapp.com"],
  // Only if the two sites are different registrable domains:
  cookie: { sameSite: "none" },
});
```

Prefer serving both under one site (e.g. `myapp.com` and `api.myapp.com`), because
browsers increasingly block third-party cookies.

## Mobile apps

Enable `bearer: true` in `createHandler`; apps then use `@rusauth/client` in bearer
mode and send `Authorization: Bearer <token>`. `requireSession` accepts both.

## Server-side helpers

- `getSession(handler, req)`: the user and session for any Node request.
- `requireSession(handler, rule?)`: middleware, puts `{ user, session }` in `res.locals.auth`.
- `requireRole(handler, role)`, `requirePermission(handler, permission)`: shortcuts.
