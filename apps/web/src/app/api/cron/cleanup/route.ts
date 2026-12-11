import { timingSafeEqual } from "node:crypto";

import { auth } from "@/lib/server/auth";

/**
 * Daily clean-up (see vercel.json): expired sessions and codes, and sign-ups
 * that were never verified. Vercel sends `Authorization: Bearer CRON_SECRET`.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret ?? ""}`;

  const allowed =
    !!secret &&
    given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected));

  if (!allowed) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const removed = await auth.api.cleanup();
  return Response.json({ ok: true, removed });
}
