# 🔐 RusAuth

Self-hosted authentication and account management for JavaScript and TypeScript apps.
Your database, your email provider, your UI. RusAuth does the security.

## Packages

| Package | What it is | Status |
| --- | --- | --- |
| [`@rusauth/core`](packages/core) | The engine, plus a framework-free HTTP handler (`@rusauth/core/http`) | 0.1 |
| [`@rusauth/next`](packages/next) | Next.js App Router: route exports and `getServerSession` | 0.1 |
| [`@rusauth/express`](packages/express) | Express and plain Node.js | 0.1 |
| [`@rusauth/client`](packages/client) | Any frontend (React, Vue, plain JS) or mobile app | 0.1 |
| [`@rusauth/react`](packages/react) | React hooks: `useSession`, `useUser`, `usePermission` | 0.1 |
| [`apps/web`](apps/web) | rusauth.vercel.app: homepage, docs and live demo | 0.1 |

## How the pieces fit

```
Button in any UI ──> @rusauth/client ──HTTP──> @rusauth/next or /express ──> @rusauth/core ──> your Postgres
                                                                              └──> your email provider
```

## Roadmap

1. **Core** ✅ sign up, email codes, sign in, sessions, forgot / change / add password
2. **Handlers and client** ✅ HTTP handler, Next.js and Express adapters, `@rusauth/client`
3. **Accounts**
   - 3a ✅ Roles and permissions (RBAC): customer / seller / admin or any roles you define
   - 3b ✅ Google sign-in, name and email changes, account deletion (your app picks the confirmation)
   - 3c ✅ Profile photo (Cloudinary or your own storage)
4. **Website** ✅ homepage, documentation and live demo in [`apps/web`](apps/web) (rusauth.vercel.app)
5. **Complete feature set** ✅ suspend/ban users, hooks, two-factor sign-in (TOTP), email-code
   sign-in, organizations with per-organization roles, React hooks, S3/R2 storage, MySQL and SQLite
6. **1.0:** publish to npm, independent security review, then passkeys and more sign-in providers

## Develop

```bash
npm install
npm test                      # memory and SQLite
RUSAUTH_TEST_PG=127.0.0.1:5432:postgres:postgres npm test   # also against a real Postgres
RUSAUTH_TEST_MYSQL=mysql://root:pass@127.0.0.1:3306/rusauth_test npm test  # and MySQL (npm i -D mysql2 -w @rusauth/core)
npm run dev                   # the website on http://localhost:3000 (see apps/web/README.md)
```

The packages run on Node.js 20.19 or newer. Running the tests needs Node.js 22.18 or newer
(it runs the TypeScript sources directly).

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

MIT
