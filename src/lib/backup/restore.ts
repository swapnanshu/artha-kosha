import "server-only";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firestore/collections";
import type { Backup } from "@/lib/types";
import { parseLine } from "./codec";

export interface RestoreOptions {
  id: string;
  /** Only these collections; every one in the snapshot when null. */
  collections?: string[] | null;
  /** Required to write into a collection that already holds documents. */
  replace?: boolean;
  dryRun?: boolean;
  db?: Firestore;
  batchSize?: number;
  pauseMs?: number;
  onProgress?: (message: string) => void;
}

export interface CollectionRestore {
  collection: string;
  found: number;
  existing: number;
  written: number;
}

export interface RestoreResult {
  id: string;
  dryRun: boolean;
  status: Backup["status"];
  collections: CollectionRestore[];
  totalDocs: number;
}

/**
 * Restore is deliberately boring: one `set()` per document, never a merge, so
 * a restored doc is byte-for-byte the one the snapshot holds. `--replace` only
 * allows overwriting documents that are already there; it does not delete rows
 * the snapshot never had (a restore must not be able to silently empty a
 * collection it knows nothing about).
 */
export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const db = options.db ?? adminDb();
  const ref = collections.backups().doc(options.id);
  const metaSnapshot = await ref.get();
  if (!metaSnapshot.exists) throw new Error(`No backup with id ${options.id}.`);

  const backup = metaSnapshot.data() as Backup;
  if (backup.status === "running") {
    throw new Error(`Backup ${options.id} is still running; restore a finished snapshot.`);
  }

  const wanted =
    options.collections && options.collections.length > 0
      ? new Set(options.collections)
      : null;

  const groups = new Map<string, Map<string, Record<string, unknown>>>();
  const chunks = await ref.collection("chunks").orderBy("index").get();
  if (chunks.empty) throw new Error(`Backup ${options.id} has no chunks.`);

  let parsed = 0;
  for (const chunk of chunks.docs) {
    const data = chunk.data() as { data?: unknown };
    if (typeof data.data !== "string") throw new Error(`Chunk ${chunk.id} has no data.`);
    for (const text of data.data.split("\n")) {
      if (!text.trim()) continue;
      const line = parseLine(text, db);
      parsed += 1;
      if (wanted && !wanted.has(line.collection)) continue;
      let docs = groups.get(line.collection);
      if (!docs) {
        docs = new Map();
        groups.set(line.collection, docs);
      }
      docs.set(line.id, line.data);
    }
  }

  if (wanted) {
    const missing = [...wanted].filter((collection) => !groups.has(collection));
    if (missing.length > 0) {
      throw new Error(`Backup ${options.id} has no documents for: ${missing.join(", ")}.`);
    }
  }

  const batchSize = Math.max(1, Math.min(options.batchSize ?? 400, 400));
  const pauseMs = options.pauseMs ?? 100;
  const results: CollectionRestore[] = [];

  for (const [collection, docs] of groups) {
    const collectionRef = db.collection(collection);
    const existingSnapshot = await collectionRef.count().get();
    const existing = existingSnapshot.data().count;

    if (!options.dryRun && existing > 0 && !options.replace) {
      throw new Error(
        `${collection} already holds ${existing} document(s); pass --replace to overwrite them.`,
      );
    }

    let written = 0;
    if (!options.dryRun) {
      const entries = [...docs.entries()];
      for (let index = 0; index < entries.length; index += batchSize) {
        const batch = db.batch();
        for (const [id, data] of entries.slice(index, index + batchSize)) {
          batch.set(collectionRef.doc(id), data);
        }
        await batch.commit();
        written += Math.min(batchSize, entries.length - index);
        options.onProgress?.(`${collection}: ${written} / ${docs.size}`);
        if (pauseMs > 0 && index + batchSize < entries.length) {
          await new Promise((resolve) => setTimeout(resolve, pauseMs));
        }
      }
    }

    results.push({ collection, found: docs.size, existing, written });
  }

  return {
    id: options.id,
    dryRun: options.dryRun ?? false,
    status: backup.status,
    collections: results,
    totalDocs: parsed,
  };
}
