import { createHash } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { collections } from "@/lib/firestore/collections";
import type { Backup } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * An 8-hex fingerprint identifies a secret without revealing it. It exists so a
 * rotation can be checked: the value here must match the same hash of the local
 * .env.local value, otherwise the deployment is still running the old secret.
 */
function fingerprint(value: string | undefined): string | null {
  if (!value) return null;
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/**
 * Freshness of the backups, and nothing else about them. A monitor that cannot
 * tell "no snapshot for three days" from "all good" is not monitoring.
 */
async function backupHealth(): Promise<{
  lastCompleteAt: string | null;
  ageHours: number | null;
  chunks: number;
}> {
  try {
    // The newest few, not a status filter: `status ==` + `orderBy` would need a
    // composite index, and six documents is a cheaper way to skip a partial one.
    const snapshot = await collections.backups().orderBy("createdAt", "desc").limit(6).get();
    const last = snapshot.docs
      .map((doc) => doc.data() as Backup)
      .find((backup) => backup.status === "complete");
    if (!last) return { lastCompleteAt: null, ageHours: null, chunks: 0 };
    return {
      lastCompleteAt: last.createdAt.toDate().toISOString(),
      ageHours: Math.round(((Date.now() - last.createdAt.toMillis()) / 3_600_000) * 10) / 10,
      chunks: last.chunkCount,
    };
  } catch (error) {
    console.error("[health] backup freshness failed", error);
    return { lastCompleteAt: null, ageHours: null, chunks: 0 };
  }
}

export async function GET() {
  const env = serverEnv();
  const backup = await backupHealth();
  return Response.json(
    {
      ok: true,
      service: "artha-kosha",
      time: new Date().toISOString(),
      secrets: {
        TOKEN_ENC_KEY: fingerprint(env.TOKEN_ENC_KEY),
        CRON_SECRET: fingerprint(env.CRON_SECRET),
        SMS_WEBHOOK_SECRET: fingerprint(env.SMS_WEBHOOK_SECRET),
      },
      backup,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
