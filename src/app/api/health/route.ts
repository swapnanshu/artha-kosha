import { healthSnapshot } from "@/lib/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The same snapshot Settings → Data renders, so the two can never disagree. */
export async function GET() {
  const health = await healthSnapshot();
  return Response.json(health, { headers: { "cache-control": "no-store" } });
}
