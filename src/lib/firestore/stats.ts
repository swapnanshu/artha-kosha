import "server-only";
import {
  FieldValue,
  Timestamp,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Transaction,
  type WriteBatch,
} from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import {
  UNCATEGORISED,
  addDelta,
  contributionOf,
  deltaFields,
  emptyDelta,
  isEmptyDelta,
  type CategoryKindLookup,
  type StatsDelta,
} from "@/lib/stats-math";
import type { CategoryKind, MonthStats, Txn } from "@/lib/types";

// The arithmetic lives in a pure module so `bun test` can cover it without
// Firestore; these re-exports keep every existing import working.
export { UNCATEGORISED, addDelta, contributionOf, deltaFields, emptyDelta, isEmptyDelta };
export type { CategoryKindLookup, StatsDelta };

/** One read of the 12 system categories per request; no cache to invalidate. */
export async function categoryKindLookup(): Promise<CategoryKindLookup> {
  const snapshot = await collections.categories().get();
  const kinds = new Map<string, CategoryKind>();
  for (const doc of snapshot.docs) {
    kinds.set(doc.id, (doc.data().kind ?? "expense") as CategoryKind);
  }
  return (categoryId) => (categoryId ? (kinds.get(categoryId) ?? "expense") : "uncategorised");
}

/**
 * Field-path increments for one month document. Every write stamps
 * `recomputedAt`, so the counters are always known-current; a document that
 * does not exist yet is a different case (see `getMonthStats`).
 */
function incrementFields(delta: StatsDelta, sign: 1 | -1): Record<string, unknown> {
  const plain = deltaFields(delta, sign);
  const fields: Record<string, unknown> = { recomputedAt: FieldValue.serverTimestamp() };
  if (plain.inflowPaise !== undefined) fields.inflowPaise = FieldValue.increment(plain.inflowPaise);
  if (plain.outflowLivingPaise !== undefined) {
    fields.outflowLivingPaise = FieldValue.increment(plain.outflowLivingPaise);
  }
  if (plain.outflowInvestmentPaise !== undefined) {
    fields.outflowInvestmentPaise = FieldValue.increment(plain.outflowInvestmentPaise);
  }
  if (plain.txnCount !== undefined) fields.txnCount = FieldValue.increment(plain.txnCount);

  // Nested maps, not dotted keys: `set()` treats "a.b" as one literal field
  // name, while a nested object merges recursively under { merge: true }.
  if (plain.byCategory) {
    const byCategory: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(plain.byCategory)) {
      byCategory[key] = FieldValue.increment(value);
    }
    fields.byCategory = byCategory;
  }

  if (plain.byMode) {
    const byMode: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(plain.byMode)) {
      byMode[key] = FieldValue.increment(value);
    }
    fields.byMode = byMode;
  }

  // Nested exactly like byCategory: a dotted key would become one literal
  // field named "hdfc-savings", not an entry in the map.
  if (plain.byAccount) {
    const byAccount: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(plain.byAccount)) {
      byAccount[key] = FieldValue.increment(value);
    }
    fields.byAccount = byAccount;
  }

  return fields;
}

/** Apply one delta inside the same atomic write as the txn it describes. */
export function applyStats(
  writer: Transaction | WriteBatch,
  yearMonth: string,
  delta: StatsDelta,
  sign: 1 | -1,
): void {
  if (isEmptyDelta(delta)) return;

  const ref = collections.statsMonths().doc(yearMonth);
  const fields = incrementFields(delta, sign);

  // Transaction.set and WriteBatch.set are separate overload sets that TS will
  // not unify through a union, so the call is made through one shared shape.
  const set = writer.set.bind(writer) as (
    documentRef: typeof ref,
    data: Record<string, unknown>,
    options: { merge: true },
  ) => unknown;
  set(ref, fields, { merge: true });
}

export function normalizeStats(data: Partial<MonthStats> | undefined): MonthStats {
  return {
    inflowPaise: data?.inflowPaise ?? 0,
    outflowLivingPaise: data?.outflowLivingPaise ?? 0,
    outflowInvestmentPaise: data?.outflowInvestmentPaise ?? 0,
    byCategory: data?.byCategory ?? {},
    byMode: data?.byMode ?? {},
    byAccount: data?.byAccount ?? {},
    txnCount: data?.txnCount ?? 0,
    recomputedAt: data?.recomputedAt ?? null,
  };
}

/**
 * A month with no document has never been written; rebuild it from the ledger
 * instead of showing zeros.
 */
export async function getMonthStats(yearMonth: string): Promise<MonthStats> {
  const snapshot = await collections.statsMonths().doc(yearMonth).get();
  if (!snapshot.exists) return recomputeMonth(yearMonth);
  return normalizeStats(snapshot.data());
}

const RECOMPUTE_PAGE = 500;
/** A month larger than this is a data error, not something to aggregate quietly. */
const RECOMPUTE_CAP = 20_000;

/**
 * The repair path: sum the month's live txns from scratch, page by page.
 *
 * A single `limit(5000)` would silently truncate a large month and then write
 * the short total as if it were the truth. This walks the existing
 * `yearMonth + occurredAt` index with a cursor, sums in the same pass, and
 * refuses to write anything if the month is larger than the cap.
 */
export async function recomputeMonth(yearMonth: string): Promise<MonthStats> {
  const kindOf = await categoryKindLookup();
  const page: Query<Txn> = collections
    .txn()
    .where("yearMonth", "==", yearMonth)
    .orderBy("occurredAt")
    .limit(RECOMPUTE_PAGE);

  const total = emptyDelta();
  let scanned = 0;
  let lastDoc: QueryDocumentSnapshot<Txn> | null = null;

  for (;;) {
    const query: Query<Txn> = lastDoc ? page.startAfter(lastDoc) : page;
    const snapshot: QuerySnapshot<Txn> = await query.get();

    for (const doc of snapshot.docs) {
      addDelta(total, contributionOf(doc.data(), kindOf), 1);
    }
    scanned += snapshot.docs.length;
    if (scanned > RECOMPUTE_CAP) {
      throw new Error(
        `Month ${yearMonth} has more than ${RECOMPUTE_CAP} transactions; refusing to write a truncated total.`,
      );
    }

    const last: QueryDocumentSnapshot<Txn> | undefined = snapshot.docs.at(-1);
    if (snapshot.docs.length < RECOMPUTE_PAGE || !last) break;
    lastDoc = last;
  }

  const stats: MonthStats = { ...total, recomputedAt: Timestamp.now() };
  await collections.statsMonths().doc(yearMonth).set(stats);
  return stats;
}

/** '2026-11' shifted by whole months; document ids sort as dates. */
function shiftMonthId(yearMonth: string, delta: number): string {
  const [year, month] = yearMonth.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * The stats documents for the `limit` calendar months ending at `until`,
 * newest first. A month the ledger never wrote has no document and is simply
 * absent, which a caller reading a fixed window must treat as zero.
 *
 * Point reads, not a query: ordering the collection by document id descending
 * while filtering on document id needs a composite index that an existing
 * project does not have, and the app must not 500 waiting for one. Twelve ids
 * are also cheaper to read than the collection is to scan.
 */
export async function recentMonths(
  limit: number,
  until: string,
): Promise<Array<{ yearMonth: string; stats: MonthStats }>> {
  const collection = collections.statsMonths();
  const ids = Array.from({ length: limit }, (_, index) => shiftMonthId(until, -index));
  const snapshots = await collection.firestore.getAll(...ids.map((id) => collection.doc(id)));
  return snapshots
    .filter((snapshot) => snapshot.exists)
    .map((snapshot) => ({ yearMonth: snapshot.id, stats: normalizeStats(snapshot.data()) }));
}
