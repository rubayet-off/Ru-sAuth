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
| `apps/web` | rusauth.vercel.app: homepage, docs and live demo | planned |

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
4. **Website:** homepage, documentation and demo built on the published packages
5. **1.0:** migration CLI, independent security review, MFA (TOTP), then passkeys

## Develop

```bash
npm install
npm test                      # memory adapter
RUSAUTH_TEST_PG=127.0.0.1:5432:postgres:postgres npm test   # also against a real Postgres
```

The packages run on Node.js 20.19 or newer. Running the tests needs Node.js 22.18 or newer
(it runs the TypeScript sources directly).

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

MIT
