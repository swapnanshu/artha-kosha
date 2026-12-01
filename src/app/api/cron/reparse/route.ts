import { secretMatches } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { reparseAlerts } from "@/lib/ingest/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Replays stored alert bodies through the current parser. Like the sync tick it
 * is a secret-authenticated cron entry point, so it is safe to schedule and
 * safe to leave unset: without CRON_SECRET it answers 503.
 */
export async function GET(request: Request) {
  const expected = serverEnv().CRON_SECRET;
  if (!expected) {
    return Response.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  }

  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const header = request.headers.get("x-cron-secret") ?? bearer;
  if (!secretMatches(header, expected)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const requested = Number(new URL(request.url).searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(requested) ? Math.min(200, Math.max(1, Math.trunc(requested))) : 100;

  const summary = await reparseAlerts(limit);
  return Response.json(
    { ok: true, at: new Date().toISOString(), ...summary },
    { headers: { "cache-control": "private, no-store" } },
  );
}
