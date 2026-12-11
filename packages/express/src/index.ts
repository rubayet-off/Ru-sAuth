import type { IncomingMessage, ServerResponse } from "node:http";

import type { AccessRule, Session, User } from "@rusauth/core";
import type { RusAuthHandler } from "@rusauth/core/http";

export interface NodeAdapterOptions {
  /**
   * Trust X-Forwarded-For / -Proto / -Host. Default false: a server reached
   * directly would let clients fake their IP to dodge rate limits. Turn it on
   * behind a reverse proxy or a host like Render or Railway (and set
   * Express's `trust proxy` too).
   */
  trustProxy?: boolean;
  /** Stop reading a request body after this many bytes. Default 64 KiB. */
  maxBodyBytes?: number;
}

type NodeRequest = IncomingMessage & { originalUrl?: string; body?: unknown };
/** A fetch Request body (spelled this way so it works with Node-only types, without the DOM lib). */
type Body = NonNullable<RequestInit["body"]>;
type Next = (error?: unknown) => void;

function first(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(",")[0]?.trim() || undefined;
}

// The body is re-sent from memory, so its original framing headers no longer apply.
const DROPPED_HEADERS = new Set(["content-length", "transfer-encoding", "connection"]);

function toHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();

  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || DROPPED_HEADERS.has(name)) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else headers.set(name, value);
  }

  return headers;
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string | null {
  if (trustProxy) {
    const forwarded = first(req.headers["x-forwarded-for"]);
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress ?? null;
}

function requestUrl(req: NodeRequest, trustProxy: boolean): URL {
  const encrypted = (req.socket as { encrypted?: boolean } | null)?.encrypted === true;
  const proto = (trustProxy && first(req.headers["x-forwarded-proto"])) || (encrypted ? "https" : "http");
  const host = (trustProxy && first(req.headers["x-forwarded-host"])) || req.headers.host || "localhost";

  return new URL(req.originalUrl ?? req.url ?? "/", `${proto}://${host}`);
}

/**
 * Reads at most `limit + 1` bytes. A longer body is cut there (and the rest
 * discarded), which the handler then rejects as too large.
 */
function readRawBody(req: IncomingMessage, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      // Copy into a plain Uint8Array (a valid fetch body in every TS/Node version).
      resolve(new Uint8Array(Buffer.concat(chunks).subarray(0, limit + 1)));
    };

    // Past the limit, stop keeping data but keep draining the stream, so the
    // connection stays usable for the error response.
    req.on("data", (chunk: Uint8Array) => {
      if (settled) return;
      chunks.push(chunk);
      total += chunk.byteLength;
      if (total > limit) finish();
    });
    req.on("end", finish);
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function bodyFrom(req: NodeRequest, limit: number): Promise<Body> | Body {
  const parsed = req.body;

  // A body parser (express.json, express.raw, express.text) already read the stream.
  if (parsed instanceof Uint8Array) return new Uint8Array(parsed);
  if (typeof parsed === "string") return parsed;
  if (parsed !== undefined && parsed !== null && typeof parsed === "object") return JSON.stringify(parsed);

  return readRawBody(req, limit);
}

/**
 * Mounts the RusAuth HTTP handler on Express, Fastify (raw mode), Koa via a
 * bridge, or a plain `node:http` server.
 *
 * ```ts
 * app.use("/api/auth", toNodeHandler(handler));   // Express, before express.json() is fine too
 * ```
 */
export function toNodeHandler(handler: RusAuthHandler, options: NodeAdapterOptions = {}) {
  const trustProxy = options.trustProxy ?? false;
  const maxBodyBytes = options.maxBodyBytes ?? 64 * 1024;

  return async (req: NodeRequest, res: ServerResponse, next?: Next): Promise<void> => {
    try {
      const method = req.method ?? "GET";
      // Read everything from the socket before consuming the body.
      const url = requestUrl(req, trustProxy);
      const headers = toHeaders(req);
      const ipAddress = clientIp(req, trustProxy);
      let body: Body | undefined;

      if (method !== "GET" && method !== "HEAD") {
        body = await bodyFrom(req, maxBodyBytes);
      }

      const request = new Request(url, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
      });

      const response = await handler.handle(request, { ipAddress });

      res.statusCode = response.status;
      response.headers.forEach((value, name) => {
        if (name !== "set-cookie") res.setHeader(name, value);
      });

      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) res.setHeader("Set-Cookie", cookies);

      res.end(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      if (next) next(error);
      else {
        res.statusCode = 500;
        res.end();
      }
    }
  };
}

/** Resolves the current session from a Node/Express request. */
export function getSession(handler: RusAuthHandler, req: IncomingMessage) {
  return handler.getSession(toHeaders(req));
}

export interface AuthLocals {
  user: User;
  session: Session;
}

/**
 * Express middleware: continues with `res.locals.auth = { user, session }`,
 * or answers 401 (not signed in) / 403 (rule not met) as JSON.
 *
 * ```ts
 * app.get("/api/me", requireSession(handler), (req, res) => res.json(res.locals.auth.user));
 * app.post("/api/products", requireSession(handler, { permission: "product:create" }), createProduct);
 * ```
 */
export function requireSession(handler: RusAuthHandler, rule: AccessRule = {}) {
  return async (
    req: IncomingMessage,
    res: ServerResponse & { locals?: Record<string, unknown> },
    next: Next,
  ): Promise<void> => {
    try {
      const result = await handler.authorize(toHeaders(req), rule);

      if (!result.ok) {
        res.statusCode = result.error.status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ error: { code: result.error.code, message: result.error.message } }));
        return;
      }

      res.locals = { ...res.locals, auth: { user: result.data.user, session: result.data.session } satisfies AuthLocals };
      next();
    } catch (error) {
      next(error);
    }
  };
}

/** Middleware: signed in and has at least one of the roles. */
export const requireRole = (handler: RusAuthHandler, role: string | string[]) => requireSession(handler, { role });

/** Middleware: signed in and has every listed permission. */
export const requirePermission = (handler: RusAuthHandler, permission: string | string[]) =>
  requireSession(handler, { permission });

/**
 * Middleware: signed in, a member of the organization the request names, and
 * allowed to do `permission`. The membership is in `res.locals.auth.membership`.
 *
 * ```ts
 * app.post("/api/shops/:shopId/products",
 *   requireOrganization(handler, { organizationId: (req) => req.params.shopId, permission: "product:create" }),
 *   createProduct);
 * ```
 */
export function requireOrganization<R extends IncomingMessage>(
  handler: RusAuthHandler,
  rule: { organizationId: (req: R) => string | undefined; permission?: string | string[]; role?: string | string[] },
) {
  return async (req: R, res: ServerResponse & { locals?: Record<string, unknown> }, next: Next): Promise<void> => {
    try {
      const result = await handler.authorizeOrganization(toHeaders(req), {
        organizationId: rule.organizationId(req),
        ...(rule.permission !== undefined ? { permission: rule.permission } : {}),
        ...(rule.role !== undefined ? { role: rule.role } : {}),
      });

      if (!result.ok) {
        res.statusCode = result.error.status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ error: { code: result.error.code, message: result.error.message } }));
        return;
      }

      res.locals = { ...res.locals, auth: { user: result.data.user, session: result.data.session, membership: result.data.membership } };
      next();
    } catch (error) {
      next(error);
    }
  };
}

export { hasPermission, hasRole } from "@rusauth/core";
