import { createHash } from "node:crypto";
import { serverEnv } from "@/lib/env";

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

export function GET() {
  const env = serverEnv();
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
    },
    { headers: { "cache-control": "no-store" } },
  );
}
