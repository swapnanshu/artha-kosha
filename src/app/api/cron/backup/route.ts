import { Timestamp } from "firebase-admin/firestore";
import { secretMatches } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { collections } from "@/lib/firestore/collections";
import { createBackup } from "@/lib/backup/writer";
import { pruneBackups } from "@/lib/backup/prune";
import type { IngestRun } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Hit once a day by Vercel Cron (vercel.json, 08:00 IST) with CRON_SECRET.
 * Writes the snapshot, prunes under the retention policy, and leaves an
 * `ingestRuns` receipt of kind "backup" either way — a backup nobody can see
 * failing may as well not exist.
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

  const started = Date.now();
  const { id, backup } = await createBackup({ kind: "daily" });

  let pruned: string[] = [];
  try {
    const plan = await pruneBackups();
    pruned = plan.deleted;
  } catch (error) {
    console.error("[backup] prune failed", error);
  }

  const run: IngestRun = {
    kind: "backup",
    sourceId: null,
    fetched: backup.docCount,
    created: backup.chunkCount,
    merged: 0,
    failed: backup.status === "complete" ? 0 : 1,
    messagesSeen: backup.docCount,
    error: backup.error,
    durationMs: Date.now() - started,
    startedAt: Timestamp.fromMillis(started),
  };
  await collections.ingestRuns().add(run);

  const headers = { "cache-control": "private, no-store" };
  const body = {
    ok: backup.status === "complete",
    id,
    status: backup.status,
    docCount: backup.docCount,
    docCounts: backup.docCounts,
    chunkCount: backup.chunkCount,
    bytes: backup.bytes,
    durationMs: backup.durationMs,
    pruned: pruned.length,
    error: backup.error,
  };

  return Response.json(body, { status: backup.status === "complete" ? 200 : 500, headers });
}
