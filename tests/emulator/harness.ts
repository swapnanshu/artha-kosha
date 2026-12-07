import "./env";

import { adminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firestore/collections";
import { normalizeStats } from "@/lib/firestore/stats";
import type { CategoryKind, MonthStats } from "@/lib/types";

export const db = adminDb();
export const ACTOR = "owner@example.com";

/**
 * Only the categories the emulator tests need: one of each kind, because the
 * month counters branch on the category's kind, not on its name.
 */
export const CATEGORY_KINDS: Record<string, CategoryKind> = {
  groceries: "expense",
  dining: "expense",
  salary: "income",
  investments: "investment",
  "self-transfer": "transfer",
  "card-bill": "transfer",
};

export async function resetDb(): Promise<void> {
  const listed = await db.listCollections();
  for (const collection of listed) {
    for (;;) {
      const page = await collection.limit(400).get();
      if (page.empty) break;
      const batch = db.batch();
      for (const doc of page.docs) batch.delete(doc.ref);
      await batch.commit();
    }
  }
}

export async function seedCategories(): Promise<void> {
  const batch = db.batch();
  for (const [id, kind] of Object.entries(CATEGORY_KINDS)) {
    batch.set(collections.categories().doc(id), {
      name: id,
      slug: id,
      kind,
      color: "#000000",
      sortOrder: 1,
      isSystem: true,
    });
  }
  await batch.commit();
}

export async function resetAndSeed(): Promise<void> {
  await resetDb();
  await seedCategories();
}

export async function readMonth(yearMonth: string): Promise<MonthStats> {
  const snapshot = await collections.statsMonths().doc(yearMonth).get();
  return normalizeStats(snapshot.data());
}

/**
 * The four counters plus the maps, with keys that reached zero dropped:
 * `FieldValue.increment` leaves a zero behind, and a zero is the same as no
 * spend under that category.
 */
export function monthCounters(stats: MonthStats) {
  const withoutZeros = (map: Record<string, number>) =>
    Object.fromEntries(Object.entries(map).filter(([, value]) => value !== 0));
  return {
    inflowPaise: stats.inflowPaise,
    outflowLivingPaise: stats.outflowLivingPaise,
    outflowInvestmentPaise: stats.outflowInvestmentPaise,
    txnCount: stats.txnCount,
    byCategory: withoutZeros(stats.byCategory),
    byMode: withoutZeros(stats.byMode),
    byAccount: withoutZeros(stats.byAccount),
  };
}

export async function auditActions(): Promise<string[]> {
  const snapshot = await collections.audit().orderBy("at").get();
  return snapshot.docs.map((doc) => doc.data().action);
}
