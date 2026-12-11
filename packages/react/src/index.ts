"use client";

/**
 * @rusauth/react: the signed-in user in any React component, kept in step
 * with sign-in and sign-out in every tab.
 *
 * ```tsx
 * <AuthProvider initialUser={userFromServer}>
 *   <App />
 * </AuthProvider>
 *
 * const { user, status } = useSession();
 * const canSell = usePermission("product:create");
 * ```
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  createAuthClient,
  hasPermission,
  hasRole,
  type AuthClient,
  type ClientOptions,
  type ClientSession,
  type ClientUser,
} from "@rusauth/client";

export type SessionStatus = "loading" | "authenticated" | "unauthenticated";

export interface SessionState {
  status: SessionStatus;
  user: ClientUser | null;
  session: ClientSession | null;
  /** Reads the session again from the server (also renews the cookie). */
  refresh: () => Promise<void>;
}

interface AuthContextValue extends SessionState {
  client: AuthClient;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children?: ReactNode;
  /** Your own client; otherwise one is made from `options`. */
  client?: AuthClient;
  options?: ClientOptions;
  /**
   * The user your server already knows (e.g. from getServerSession), so the
   * first render has no "loading" flash. `null` means signed out.
   */
  initialUser?: ClientUser | null;
  /** Re-check when the window regains focus. Default true. */
  refetchOnFocus?: boolean;
}

export function AuthProvider({ children, client, options, initialUser, refetchOnFocus = true }: AuthProviderProps) {
  // One client for the provider's lifetime.
  const clientRef = useRef<AuthClient | null>(client ?? null);
  clientRef.current ??= createAuthClient(options);
  const authClient = clientRef.current;

  const [state, setState] = useState<{ status: SessionStatus; user: ClientUser | null; session: ClientSession | null }>(
    initialUser === undefined
      ? { status: "loading", user: null, session: null }
      : { status: initialUser ? "authenticated" : "unauthenticated", user: initialUser, session: null },
  );

  const refresh = useCallback(async () => {
    const result = await authClient.getSession();
    if (result.ok) {
      setState({ status: "authenticated", user: result.data.user, session: result.data.session });
    } else if (result.error.code === "UNAUTHORIZED") {
      setState({ status: "unauthenticated", user: null, session: null });
    }
    // Network errors keep the last known state.
  }, [authClient]);

  useEffect(() => {
    void refresh();
    const unsubscribe = authClient.subscribe(() => void refresh());

    const onFocus = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    if (refetchOnFocus && typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
      document.addEventListener("visibilitychange", onFocus);
    }

    return () => {
      unsubscribe();
      if (refetchOnFocus && typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
        document.removeEventListener("visibilitychange", onFocus);
      }
    };
  }, [authClient, refresh, refetchOnFocus]);

  const value = useMemo<AuthContextValue>(() => ({ ...state, refresh, client: authClient }), [state, refresh, authClient]);

  return createElement(AuthContext.Provider, { value }, children);
}

function useAuthContext(name: string): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error(`[rusauth] ${name} must be used inside <AuthProvider>.`);
  return value;
}

/** The RusAuth client: signIn, signOut, updateProfile, uploadImage... */
export function useAuthClient(): AuthClient {
  return useAuthContext("useAuthClient").client;
}

/** `{ status, user, session, refresh }`. */
export function useSession(): SessionState {
  const { status, user, session, refresh } = useAuthContext("useSession");
  return { status, user, session, refresh };
}

/** The signed-in user, or null. */
export function useUser(): ClientUser | null {
  return useAuthContext("useUser").user;
}

/** For showing or hiding UI; the server still checks. */
export function usePermission(permission: string): boolean {
  return hasPermission(useAuthContext("usePermission").user, permission);
}

/** True when the user has any of the roles. */
export function useRole(role: string | string[]): boolean {
  return hasRole(useAuthContext("useRole").user, role);
}

export { hasPermission, hasRole };
export type { AuthClient, ClientSession, ClientUser };
