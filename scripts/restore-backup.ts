/**
 * Restore one Firestore-native snapshot. Dry run unless --apply is given, and
 * --apply refuses to write without --yes.
 *
 *   bun run restore --id <id>                                  # dry run: what is in it
 *   bun run restore --id <id> --collections txn,stats_months    # dry run, two collections
 *   bun run restore --id <id> --apply --yes --replace \
 *       --collections txn,stats_months                         # the 2 a.m. command
 *   bun run restore --id <id> --apply --yes --replace --emulator
 *
 * A collection that already holds documents refuses to be overwritten unless
 * --replace is passed. Nothing is ever deleted: documents the snapshot does not
 * contain stay where they are.
 *
 * After restoring txn, rebuild the month counters so the dashboard agrees with
 * the ledger. The restore cannot do it for you without knowing your timezone
 * conventions, so it prints the months it saw instead.
 */
import { loadLocalEnv } from "./lib/local-env";

function flag(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  return process.argv[index + 1] ?? "";
}

const id = flag("--id");
if (!id) {
  console.error("Usage: bun run restore --id <backup-id> [--apply --yes] [--replace] [--collections a,b]");
  process.exit(1);
}

const apply = process.argv.includes("--apply");
const confirmed = process.argv.includes("--yes");
const replace = process.argv.includes("--replace");
const collectionsArg = flag("--collections");
const only = collectionsArg
  ? collectionsArg.split(",").map((entry) => entry.trim()).filter(Boolean)
  : null;

if (apply && !confirmed) {
  console.error("Refusing to write: add --yes to confirm.");
  process.exit(1);
}

loadLocalEnv({ emulator: process.argv.includes("--emulator") });

const { restoreBackup } = await import("@/lib/backup/restore");

const result = await restoreBackup({
  id,
  collections: only,
  replace,
  dryRun: !apply,
  onProgress: (message) => console.log(`  ${message}`),
});

console.log(`${apply ? "Restored" : "Dry run for"} backup ${result.id} (${result.status})`);
for (const collection of result.collections) {
  console.log(
    `  ${collection.collection.padEnd(16)} ${String(collection.found).padStart(6)} in snapshot, ${String(collection.existing).padStart(6)} already there, ${String(collection.written).padStart(6)} written`,
  );
}
console.log(`  ${String(result.totalDocs).padStart(6)} documents in the file`);

if (!apply) {
  console.log("\nNothing was written. Re-run with --apply --yes (and --replace if a collection is not empty).");
} else {
  console.log("\nDone. If txn was restored, the month counters must be rebuilt for every restored");
  console.log("yearMonth before the dashboard can agree with the ledger (recomputeMonth).");
}
