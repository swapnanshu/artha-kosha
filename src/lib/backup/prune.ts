import "server-only";
import { collections } from "@/lib/firestore/collections";
import type { Backup } from "@/lib/types";
import {
  planRetention,
  type RetentionOptions,
  type RetentionPlan,
  type SnapshotFacts,
} from "./retention";

/** Chunks first, metadata last: a half-pruned snapshot still lists its chunks. */
async function deleteSnapshot(id: string): Promise<void> {
  const ref = collections.backups().doc(id);
  for (;;) {
    const page = await ref.collection("chunks").limit(400).get();
    if (page.empty) break;
    const batch = ref.firestore.batch();
    for (const doc of page.docs) batch.delete(doc.ref);
    await batch.commit();
  }
  await ref.delete();
}

export interface PruneResult extends RetentionPlan {
  deleted: string[];
}

/**
 * Apply the retention policy to what is actually stored. The newest snapshot is
 * never touched, and the byte cap never deletes it either — see retention.ts.
 */
export async function pruneBackups(options: RetentionOptions = {}): Promise<PruneResult> {
  const snapshot = await collections.backups().orderBy("createdAt", "desc").limit(200).get();

  const facts: SnapshotFacts[] = snapshot.docs.map((doc) => {
    const backup = doc.data() as Backup;
    return {
      id: doc.id,
      createdAt: backup.createdAt?.toDate() ?? new Date(0),
      status: backup.status ?? "partial",
      bytes: backup.bytes ?? 0,
    };
  });

  const plan = planRetention(facts, options);
  const deleted: string[] = [];
  for (const id of plan.remove) {
    await deleteSnapshot(id);
    deleted.push(id);
  }

  return { ...plan, deleted };
}
