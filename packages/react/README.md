# @rusauth/react

React hooks for RusAuth. The signed-in user in any component, kept in step with
sign-in and sign-out in every tab.

```bash
npm install @rusauth/react
```

```tsx
// app/providers.tsx
"use client";
import { AuthProvider } from "@rusauth/react";

export function Providers({ user, children }) {
  // `user` from getServerSession on the server: no loading flash.
  return <AuthProvider initialUser={user}>{children}</AuthProvider>;
}
```

```tsx
import { useAuthClient, usePermission, useSession } from "@rusauth/react";

function Header() {
  const { status, user } = useSession();       // "loading" | "authenticated" | "unauthenticated"
  const canSell = usePermission("product:create");
  const client = useAuthClient();               // signIn, signOut, uploadImage, ...

  if (status !== "authenticated") return <a href="/login">Login</a>;
  return (
    <>
      Hello {user.name}
      {canSell && <a href="/seller">My shop</a>}
      <button onClick={() => client.signOut()}>Logout</button>
    </>
  );
}
```

| Hook | Returns |
| --- | --- |
| `useSession()` | `{ status, user, session, refresh }` |
| `useUser()` | The user, or `null` |
| `usePermission(permission)` / `useRole(role)` | `true` / `false` (for UI only; the server still checks) |
| `useAuthClient()` | The `@rusauth/client` client |

`AuthProvider` props: `initialUser`, `client` (your own) or `options` (for a new one),
`refetchOnFocus` (default `true`).
