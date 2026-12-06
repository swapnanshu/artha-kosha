import { requireOwner } from "@/lib/auth/verify-owner";
import { collections } from "@/lib/firestore/collections";
import type { Backup } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Vercel's own response budget; a larger snapshot is restored in place. */
const MAX_BYTES = 50 * 1024 * 1024;

/**
 * The snapshot as one NDJSON file: one document per line, so `wc -l` counts the
 * documents and any editor can read it. Owner-only, like every other route.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireOwner();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }

  const { id } = await context.params;
  if (!id || id.includes("/")) return new Response("Not found", { status: 404 });

  const ref = collections.backups().doc(id);
  const meta = await ref.get();
  if (!meta.exists) return new Response("Not found", { status: 404 });

  const backup = meta.data() as Backup;
  if (backup.status === "running") {
    return new Response("This backup is still running; download it once it finishes.", {
      status: 409,
    });
  }

  const chunks = await ref.collection("chunks").orderBy("index").get();
  const parts: string[] = [];
  let total = 0;

  for (const chunk of chunks.docs) {
    const data = (chunk.data() as { data?: unknown }).data;
    if (typeof data !== "string") {
      return new Response(`Chunk ${chunk.id} is damaged and cannot be downloaded.`, {
        status: 500,
      });
    }
    total += Buffer.byteLength(data);
    if (total > MAX_BYTES) {
      return new Response(
        "This snapshot is larger than the 50 MB download limit. Restore it in place with scripts/restore-backup.ts instead.",
        { status: 413 },
      );
    }
    parts.push(data);
  }

  return new Response(parts.join(""), {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "content-disposition": `attachment; filename="artha-kosha-${id}.ndjson"`,
      "cache-control": "private, no-store",
    },
  });
}
