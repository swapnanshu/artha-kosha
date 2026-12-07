import "./env";
import { beforeEach, describe, expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { createBackup } from "@/lib/backup/writer";
import { pruneBackups } from "@/lib/backup/prune";
import { restoreBackup } from "@/lib/backup/restore";
import { parseLine } from "@/lib/backup/codec";
import { recomputeMonth } from "@/lib/firestore/stats";
import type { Backup, Txn } from "@/lib/types";
import { db, resetAndSeed } from "./harness";

const NOW = Timestamp.fromDate(new Date("2026-11-15T06:00:00Z"));

function txn(id: string, amountPaise: number, day: number): Txn {
  return {
    occurredAt: Timestamp.fromDate(new Date(Date.UTC(2026, 10, day, 6))),
    yearMonth: "2026-11",
    amountPaise,
    direction: "debit",
    categoryId: "groceries",
    accountId: "hdfc-savings",
    merchantRaw: "TEST SHOP",
    merchantNorm: "test shop",
    merchantTokens: ["TEST", "SHOP"],
    paymentMode: "upi",
    last4: null,
    referenceId: null,
    isInternalTransfer: false,
    transferGroupId: null,
    isInvestment: false,
    categorySource: "manual",
    notes: null,
    splits: [],
    alertIds: [],
    alertCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

async function seedTxns(count: number): Promise<void> {
  const batch = db.batch();
  for (let index = 0; index < count; index += 1) {
    batch.set(collections.txn().doc(`txn-${index}`), txn(`txn-${index}`, 10_000 * (index + 1), index + 1));
  }
  await batch.commit();
}

async function wipe(paths: string[]): Promise<void> {
  for (const path of paths) {
    for (;;) {
      const page = await db.collection(path).limit(400).get();
      if (page.empty) break;
      const batch = db.batch();
      for (const doc of page.docs) batch.delete(doc.ref);
      await batch.commit();
    }
  }
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("createBackup", () => {
  test("writes a complete snapshot whose chunks hold every document", async () => {
    await seedTxns(3);

    const { id, backup } = await createBackup({ kind: "manual" });

    expect(backup.status).toBe("complete");
    expect(backup.docCounts.txn).toBe(3);
    expect(backup.docCounts.categories).toBe(6);
    expect(backup.docCount).toBe(9);
    expect(backup.bytes).toBeGreaterThan(0);
    expect(backup.chunkCount).toBeGreaterThan(0);

    const stored = await collections.backups().doc(id).get();
    expect((stored.data() as Backup).status).toBe("complete");

    const chunks = await collections.backups().doc(id).collection("chunks").orderBy("index").get();
    const lines = chunks.docs
      .flatMap((chunk) => String((chunk.data() as { data: string }).data).split("\n"))
      .filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(backup.docCount);

    const parsed = lines.map((line) => parseLine(line));
    expect(parsed.filter((line) => line.collection === "txn")).toHaveLength(3);
    expect(parsed.find((line) => line.collection === "txn")?.data.merchantRaw).toBe("TEST SHOP");
  });

  test("raw alerts can be left out", async () => {
    const { backup } = await createBackup({ kind: "manual", includeRawAlerts: false });
    expect(backup.includesRawAlerts).toBe(false);
    expect("rawAlerts" in backup.docCounts).toBe(false);
  });
});

describe("restore drill", () => {
  test("restores the snapshot and recomputes the same month counters", async () => {
    await seedTxns(2);
    await recomputeMonth("2026-11");

    const { id } = await createBackup({ kind: "manual" });
    const snapshot = (await collections.statsMonths().doc("2026-11").get()).data();

    // The disaster: the ledger rows and their counters are gone.
    await wipe(["txn", "stats_months"]);
    expect((await collections.txn().get()).empty).toBe(true);

    const applied = await restoreBackup({
      id,
      replace: true,
      collections: ["txn", "stats_months"],
      pauseMs: 0,
    });

    expect(applied.totalDocs).toBeGreaterThan(0);
    expect(applied.collections.find((entry) => entry.collection === "txn")?.found).toBe(2);
    expect(applied.collections.find((entry) => entry.collection === "stats_months")?.found).toBe(1);

    const restored = (await collections.statsMonths().doc("2026-11").get()).data();
    expect(restored).toEqual(snapshot);

    const recomputed = await recomputeMonth("2026-11");
    expect(recomputed.inflowPaise).toBe(snapshot?.inflowPaise as number);
    expect(recomputed.outflowLivingPaise).toBe(snapshot?.outflowLivingPaise as number);
    expect(recomputed.txnCount).toBe(snapshot?.txnCount as number);
    expect(recomputed.byCategory.groceries).toBe(
      (snapshot?.byCategory as Record<string, number>).groceries,
    );
  });

  test("a dry run reports what would be restored without writing", async () => {
    await seedTxns(1);
    const { id } = await createBackup({ kind: "manual" });
    await wipe(["txn"]);

    const dry = await restoreBackup({ id, collections: ["txn"], dryRun: true, pauseMs: 0 });

    expect(dry.dryRun).toBe(true);
    expect((await collections.txn().get()).empty).toBe(true);
    expect(dry.collections[0]?.found).toBe(1);
  });

  test("refuses to overwrite a non-empty collection without --replace", async () => {
    await seedTxns(1);
    const { id } = await createBackup({ kind: "manual" });

    await expect(
      restoreBackup({ id, collections: ["txn"], pauseMs: 0 }),
    ).rejects.toThrow(/already holds/);
  });
});

describe("pruneBackups", () => {
  test("keeps seven dailies and deletes the oldest with its chunks", async () => {
    const batches: Backup[] = [];
    for (let index = 0; index < 8; index += 1) {
      const createdAt = Timestamp.fromDate(new Date(Date.UTC(2026, 10, 12 - index, 6)));
      const backup: Backup = {
        kind: "daily",
        status: "complete",
        createdAt,
        finishedAt: createdAt,
        docCount: 1,
        docCounts: {},
        chunkCount: 0,
        bytes: 1024,
        includesRawAlerts: false,
        error: null,
        durationMs: 1,
      };
      batches.push(backup);
      await collections.backups().doc(`b${index}`).set(backup);
    }

    await collections.backups().doc("b7").collection("chunks").doc("0").set({ index: 0, data: "" });

    const plan = await pruneBackups();

    expect(plan.keep).toHaveLength(7);
    expect(plan.deleted).toEqual(["b7"]);

    const remaining = await collections.backups().get();
    expect(remaining.size).toBe(7);
    expect(remaining.docs.map((doc) => doc.id)).toContain("b0");
    expect((await collections.backups().doc("b7").collection("chunks").get()).empty).toBe(true);
    expect(batches).toHaveLength(8);
  });

  test("a lone snapshot is never pruned", async () => {
    const createdAt = Timestamp.fromDate(new Date("2026-11-12T06:00:00Z"));
    await collections.backups().doc("only").set({
      kind: "daily",
      status: "complete",
      createdAt,
      finishedAt: createdAt,
      docCount: 1,
      docCounts: {},
      chunkCount: 0,
      bytes: 10,
      includesRawAlerts: false,
      error: null,
      durationMs: 1,
    } satisfies Backup);

    const plan = await pruneBackups();
    expect(plan.deleted).toEqual([]);
    expect(plan.keep).toEqual(["only"]);
  });
});
