# @rusauth/client

Call a [RusAuth](../../README.md) server from any frontend (React, Vue, Svelte, plain
JavaScript) or from a mobile or desktop app. No dependencies, about 2 KB gzipped.

```bash
npm install @rusauth/client
```

```ts
import { createAuthClient } from "@rusauth/client";

export const authClient = createAuthClient(); // baseURL defaults to "/api/auth"
```

## Every call returns a result, never throws

```ts
const result = await authClient.signIn({ email, password });

if (result.ok) {
  console.log(result.data.user);
} else {
  // result.error.code is stable: show your own message for each one
  switch (result.error.code) {
    case "INVALID_CREDENTIALS": /* wrong email or password */ break;
    case "EMAIL_NOT_VERIFIED":  /* go to the code screen: result.error.details.verification */ break;
    case "RATE_LIMITED":        /* wait result.error.retryAfter seconds */ break;
    case "NETWORK_ERROR":       /* offline */ break;
  }
}
```

## Methods

| Method | Notes |
| --- | --- |
| `signUp({ email, password, name? })` | Returns `verification`; next call `verifyEmail` |
| `verifyEmail({ verificationId, code })` | Signs in |
| `resendCode({ verificationId })` | 60 s cooldown; use the new `verificationId` |
| `signIn({ email, password })` | |
| `signOut()` | |
| `getSession()` | Current user; also refreshes the cookie |
| `listSessions()`, `revokeSession({ sessionId })`, `revokeOtherSessions()` | Device manager |
| `forgotPassword({ email })` | Same answer for unknown emails |
| `checkResetCode({ verificationId, code })` | For a separate "new password" page |
| `resetPassword({ verificationId, code, newPassword })` | Signs out everywhere |
| `changePassword({ currentPassword, newPassword })` | Signs out other devices |
| `requestAddPassword()`, `addPassword({ verificationId, code, newPassword })` | Accounts without a password |
| `updateProfile({ name })` | |
| `listAccounts()` | Linked providers and whether a password is set |
| `requestConfirmationCode({ action })` | Code to the current email, for `"change-email"` / `"delete-account"` |
| `requestEmailChange({ newEmail, confirm? })`, `confirmEmailChange({ verificationId, code })` | `confirm` is `{ password }` or `{ verificationId, code }` |
| `deleteAccount({ confirm? })` | Signs out afterwards |
| `uploadImage(file)` | Profile photo in one call; checks type and size first, then the server checks with storage |
| `createImageUpload()`, `setImage({ uploadId })`, `removeImage()` | The same steps one by one |
| `oauthUrl("google", { redirectTo? })`, `signInWithOAuth("google", { redirectTo? })` | Google sign-in link / redirect |
| `requestSignInCode({ email })`, `signInWithCode({ verificationId, code })` | Sign in with an emailed code |
| `verifyTwoFactor({ ticket, code })` | Second step when sign-in answers `TWO_FACTOR_REQUIRED` |
| `twoFactor.status/startSetup/enable/disable/regenerateBackupCodes` | Two-factor settings |
| `organizations.create/list/get/update/delete/members/invite/accept/changeRole/removeMember/leave/transferOwnership` | Shops and teams |
| `admin.banUser/unbanUser/listUserSessions/revokeUserSessions` | Need `users:ban`, `users:read`, `sessions:revoke` |
| `subscribe(listener)` | Called when the session changes in this or another tab |
| `admin.listUsers({ role?, search?, limit?, cursor? })` | Needs `users:read` on the server |
| `admin.getUser({ userId })`, `admin.assignRole({ userId, role })`, `admin.removeRole(...)` | Needs `users:read` / `roles:assign` |
| `admin.deleteUser({ userId })` | Needs `users:delete` |

## Roles in the UI

```tsx
import { hasPermission, hasRole } from "@rusauth/client";

{hasRole(user, "seller") && <a href="/seller">My shop</a>}
{hasPermission(user, "product:create") && <button>Add product</button>}
```

These only decide what to *show*. The server checks every request itself, so hiding a
button is never the protection.

## Keep the UI in sync across tabs

```ts
const unsubscribe = authClient.subscribe(async () => {
  const session = await authClient.getSession();
  setUser(session.ok ? session.data.user : null);
});
```

Signing in or out in one tab updates every other open tab.

### React example

```tsx
import { useEffect, useState } from "react";
import { authClient } from "./auth-client";
import type { ClientUser } from "@rusauth/client";

export function useUser() {
  const [user, setUser] = useState<ClientUser | null | undefined>(undefined);

  useEffect(() => {
    const load = async () => {
      const result = await authClient.getSession();
      setUser(result.ok ? result.data.user : null);
    };
    void load();
    return authClient.subscribe(load);
  }, []);

  return user; // undefined while loading, null when signed out
}
```

## Mobile and desktop apps (bearer mode)

Browsers should use the default cookie mode: the token stays in an HttpOnly cookie that
JavaScript cannot read. Apps without cookies can use bearer mode (the server must enable
`bearer: true`):

```ts
import * as SecureStore from "expo-secure-store";

const authClient = createAuthClient({
  baseURL: "https://api.myapp.com/api/auth",
  mode: "bearer",
  tokenStorage: {
    get: () => SecureStore.getItemAsync("session"),
    set: (token) => (token ? SecureStore.setItemAsync("session", token) : SecureStore.deleteItemAsync("session")),
  },
});
```

Never use bearer mode with `localStorage` in a browser.
