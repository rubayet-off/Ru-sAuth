# 🔐 RusAuth

Self-hosted authentication and account management for JavaScript and TypeScript apps.
Your database, your email provider, your UI. RusAuth does the security.

## Packages

| Package | What it is | Status |
| --- | --- | --- |
| [`@rusauth/core`](packages/core) | The engine: sign up, sign in, codes, sessions, passwords | 0.1, tested |
| `@rusauth/next` | Ready-made Next.js route handlers | planned |
| `@rusauth/express` | Ready-made Express routes | planned |
| `@rusauth/client` | Browser client for any frontend (React, Vue, plain JS) | planned |
| `apps/web` | rusauth.vercel.app: homepage, docs and live demo | planned |

## Roadmap

1. **Core** ✅ sign up, email codes, sign in, sessions, forgot / change / add password
2. **Handlers and client:** Next.js and Express adapters, `@rusauth/client`
3. **Accounts:** Google sign-in, email and name changes, profile photo, account deletion, roles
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
