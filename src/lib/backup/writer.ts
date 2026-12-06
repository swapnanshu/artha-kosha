import "server-only";
import {
  FieldPath,
  Timestamp,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firestore/collections";
import type { Backup } from "@/lib/types";
import { toLine } from "./codec";

/**
 * A Firestore document is capped at 1 MiB, and the JSON string inside it grows
 * with every escaped quote and newline. 800 KB of NDJSON leaves room for that.
 */
const CHUNK_BYTES = 800 * 1024;
const PAGE = 500;

const CORE_COLLECTIONS = [
  "sources",
  "accounts",
  "categories",
  "merchantRules",
  "txn",
  "dedupeKeys",
  "stats_months",
  "ingestRuns",
  "audit",
  "cardPayments",
  "recurringDebits",
  "ignoredSenders",
] as const;

const RAW_ALERTS = "rawAlerts";

export interface CreateBackupInput {
  kind?: Backup["kind"];
  /** Raw message bodies are the bulk of a snapshot; a caller may leave them out. */
  includeRawAlerts?: boolean;
}

export interface CreateBackupResult {
  id: string;
  backup: Backup;
}

/**
 * Every collection in one NDJSON stream, split into chunk documents, with the
 * metadata doc written first as `running` and updated last. That order matters:
 * an interrupted run leaves a `running` doc that retention can find and clean,
 * instead of orphaned chunks nothing knows about.
 */
export async function createBackup(input: CreateBackupInput = {}): Promise<CreateBackupResult> {
  const kind = input.kind ?? "manual";
  const includeRawAlerts = input.includeRawAlerts ?? true;
  const startedAt = new Date();
  const ref = collections.backups().doc();
  const chunks = ref.collection("chunks");

  const createdAt = Timestamp.fromDate(startedAt);
  await ref.set({
    kind,
    status: "running",
    createdAt,
    finishedAt: null,
    docCount: 0,
    docCounts: {},
    chunkCount: 0,
    bytes: 0,
    includesRawAlerts: includeRawAlerts,
    error: null,
    durationMs: 0,
  } satisfies Backup);

  const docCounts: Record<string, number> = {};
  let docCount = 0;
  let chunkCount = 0;
  let bytes = 0;
  let pending: string[] = [];
  let pendingBytes = 0;

  const flush = async (): Promise<void> => {
    if (pending.length === 0) return;
    const data = pending.join("");
    const size = Buffer.byteLength(data);
    await chunks.doc(String(chunkCount)).set({ index: chunkCount, data, bytes: size });
    chunkCount += 1;
    bytes += size;
    pending = [];
    pendingBytes = 0;
  };

  const push = async (line: string): Promise<void> => {
    const size = Buffer.byteLength(line) + 1;
    if (pendingBytes + size > CHUNK_BYTES) await flush();
    pending.push(`${line}\n`);
    pendingBytes += size;
  };

  const finish = async (
    status: Backup["status"],
    error: string | null,
  ): Promise<CreateBackupResult> => {
    const backup: Backup = {
      kind,
      status,
      createdAt,
      finishedAt: Timestamp.now(),
      docCount,
      docCounts,
      chunkCount,
      bytes,
      includesRawAlerts: includeRawAlerts,
      error,
      durationMs: Date.now() - startedAt.getTime(),
    };
    await ref.set(backup, { merge: true });
    return { id: ref.id, backup };
  };

  const db = adminDb();
  const paths: string[] = [...CORE_COLLECTIONS, ...(includeRawAlerts ? [RAW_ALERTS] : [])];

  try {
    for (const path of paths) {
      let count = 0;
      let last: QueryDocumentSnapshot | null = null;

      for (;;) {
        const page = db.collection(path).orderBy(FieldPath.documentId()).limit(PAGE);
        const snapshot: QuerySnapshot = await (last ? page.startAfter(last) : page).get();
        if (snapshot.empty) break;

        for (const doc of snapshot.docs) {
          await push(toLine({ collection: path, id: doc.id, data: doc.data() }));
          count += 1;
        }

        last = snapshot.docs[snapshot.docs.length - 1] ?? null;
        if (snapshot.size < PAGE) break;
      }

      docCounts[path] = count;
      docCount += count;
    }

    await flush();
    return await finish("complete", null);
  } catch (error) {
    // Keep what was written and say where it stopped: a partial snapshot that
    // names its error is still restorable, a silent one is not.
    await flush().catch(() => undefined);
    return await finish("partial", error instanceof Error ? error.message : String(error));
  }
}
