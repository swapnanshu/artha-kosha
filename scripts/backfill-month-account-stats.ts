/**
 * Fill `stats_months.byAccount` for every month that predates it.
 *
 *   bun run backfill:account-stats --dry-run   # list months and row counts
 *   bun run backfill:account-stats --apply     # recompute each month
 *   ... --emulator                             # the local emulator
 *
 * The write is a full recompute of the month, so it is idempotent: running it
 * twice produces the same document. Inflow, outflow, byCategory and byMode are
 * rebuilt from the same rows, so a correct month does not change.
 */
import type { Query, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { loadLocalEnv } from "./lib/local-env";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dryRun = args.includes("--dry-run") || !apply;

if (!apply && !args.includes("--dry-run")) {
  console.log("Nothing to do: pass --dry-run to inspect or --apply to write.");
  process.exit(0);
}

loadLocalEnv({ emulator: args.includes("--emulator") });

const { adminDb } = await import("@/lib/firebase/admin");
const { collections } = await import("@/lib/firestore/collections");
const { recomputeMonth } = await import("@/lib/firestore/stats");

/** A month larger than this is a data error; report it instead of guessing. */
const ROW_CAP = 20_000;
const PAGE = 1_000;
const MONTH = /^\d{4}-\d{2}$/;

type MonthRow = { yearMonth: string };

async function monthsInTxn(): Promise<Set<string>> {
  const months = new Set<string>();
  // `select` keeps each read to one field: the backfill only needs the months,
  // not the rows themselves.
  const base = adminDb()
    .collection("txn")
    .orderBy("yearMonth")
    .select("yearMonth") as unknown as Query<MonthRow>;

  let cursor: QueryDocumentSnapshot<MonthRow> | null = null;
  for (;;) {
    const query: Query<MonthRow> = cursor
      ? base.startAfter(cursor).limit(PAGE)
      : base.limit(PAGE);
    const snapshot = await query.get();
    for (const doc of snapshot.docs) {
      const value = doc.get("yearMonth");
      if (typeof value === "string" && MONTH.test(value)) months.add(value);
    }
    if (snapshot.size < PAGE) break;
    cursor = snapshot.docs.at(-1) ?? null;
    if (!cursor) break;
  }
  return months;
}

async function main() {
  const months = new Set<string>();

  for (const doc of (await collections.statsMonths().get()).docs) {
    if (MONTH.test(doc.id)) months.add(doc.id);
  }
  for (const month of await monthsInTxn()) months.add(month);

  if (months.size === 0) {
    console.log("No months found in stats_months or txn.");
    return;
  }

  const ordered = [...months].sort();
  const rows = new Map<string, number>();
  for (const month of ordered) {
    const snapshot = await collections.txn().where("yearMonth", "==", month).count().get();
    rows.set(month, snapshot.data().count);
  }

  const oversized = ordered.filter((month) => (rows.get(month) ?? 0) > ROW_CAP);
  for (const month of ordered) {
    console.log(`  ${month}  ${String(rows.get(month) ?? 0).padStart(6)} rows`);
  }

  if (oversized.length > 0) {
    console.error(
      `Refusing to run: ${oversized.join(", ")} exceed${oversized.length === 1 ? "s" : ""} ${ROW_CAP} rows.`,
    );
    process.exitCode = 1;
    return;
  }

  if (dryRun) {
    console.log(`Dry run: ${ordered.length} month(s) would be recomputed. Re-run with --apply.`);
    return;
  }

  for (const month of ordered) {
    const stats = await recomputeMonth(month);
    const accounts = Object.keys(stats.byAccount).length;
    console.log(`  ${month}  recomputed · ${accounts} account key(s)`);
  }
  console.log(`Recomputed ${ordered.length} month(s).`);
}

await main();
