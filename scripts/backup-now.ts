/**
 * A snapshot from the laptop, no Vercel involved. The nightly cron writes one
 * too, but this is the command for "I am about to do something risky".
 *
 *   bun run backup                          # manual snapshot, then prune
 *   bun run backup --weekly                 # tag it weekly
 *   bun run backup --monthly                # tag it monthly
 *   bun run backup --no-prune               # keep every snapshot as it is
 *   bun run backup --emulator               # the local emulator, not the project
 */
import { loadLocalEnv } from "./lib/local-env";

const args = process.argv.slice(2);
const kind = args.includes("--monthly") ? "monthly" : args.includes("--weekly") ? "weekly" : "manual";
const noPrune = args.includes("--no-prune");

loadLocalEnv({ emulator: args.includes("--emulator") });

const { createBackup } = await import("@/lib/backup/writer");
const { pruneBackups } = await import("@/lib/backup/prune");
const { formatBytes } = await import("@/lib/backup/format");

const { id, backup } = await createBackup({ kind });

console.log(`Backup ${id} — ${backup.status}`);
console.log(`  ${backup.docCount} documents in ${backup.chunkCount} chunk(s), ${formatBytes(backup.bytes)}`);
for (const [collection, count] of Object.entries(backup.docCounts)) {
  console.log(`  ${collection.padEnd(16)} ${count}`);
}
if (backup.error) console.error(`  error: ${backup.error}`);

if (backup.status !== "complete") process.exitCode = 1;

if (!noPrune) {
  const plan = await pruneBackups();
  console.log(
    plan.deleted.length > 0
      ? `Pruned ${plan.deleted.length} snapshot(s); ${plan.keep.length} kept.`
      : `Nothing to prune; ${plan.keep.length} snapshot(s) kept.`,
  );
}
