# rusauth.vercel.app

The Ru'sAuth website: homepage, documentation and a live demo. It is also a complete
example of the packages in a real Next.js app: the whole server integration is
[`src/lib/server/auth.ts`](src/lib/server/auth.ts) plus a one-line route.

| Page | What it is |
| --- | --- |
| `/` | Homepage |
| `/docs` | Documentation |
| `/demo` | Demo home: photo, profile, logout |
| `/login`, `/signup`, `/verify`, `/forgot-password`, `/new-password` | Sign-in flows |
| `/profile` | Details, photo, devices, logout, delete |
| `/profile/edit` | Edit Information: username, email (with verification), password |
| `/admin` | Admin dashboard (users, roles, sessions, clean-up), `admin` role only |

## Run it locally

From the **repository root**:

```bash
npm install
cp apps/web/.env.example apps/web/.env     # then fill in the values
npm run db:migrate -w web                  # creates the rusauth_ tables
npm run dev -w web                         # http://localhost:3000
```

`dev` and `build` build the packages first, so the site always uses the current code.

Make an admin (creates the account if it does not exist; no sign-up needed):

```bash
npm run make-admin -w web -- you@example.com
```

A newly created admin has no password yet: use "Forgot password" on the site to set one,
or sign in with Google using that email. Set `SIGN_UP_ENABLED=false` to close public sign-up.

## Deploy on Vercel

1. **Project → Settings → General → Root Directory:** `apps/web`. Leave "Include files
   outside the root directory" on (the packages live in `packages/`).
2. **Environment variables:** every name in `.env.example`, with production values.
   `APP_URL` = `https://rusauth.vercel.app`. Use a **new** `AUTH_SECRET`.
3. **Google Cloud Console → Credentials → your OAuth client → Authorized redirect URIs:**
   add `https://rusauth.vercel.app/api/auth/oauth/google/callback` (and
   `http://localhost:3000/api/auth/oauth/google/callback` for local use).
4. Run the migration once against the production database
   (`npm run db:migrate -w web` with the production `DATABASE_URL` in `apps/web/.env`).
5. Deploy. `vercel.json` installs from the repository root and schedules the daily
   clean-up at `/api/cron/cleanup` (protected by `CRON_SECRET`).

Google sign-in and photo upload switch on by themselves when their variables are set.

## Notes

- The old site's tables (`users`, `sessions`, ...) are not used. Old accounts are not
  moved over; drop those tables when you no longer need them.
- Colours follow the portfolio theme: page `#0E0F12`, surface `#17181C`, raised `#1C1D22`,
  border `#2A2C32`, text `#EAEAEA`, muted `#787878`, accent `#BA5B55`.
