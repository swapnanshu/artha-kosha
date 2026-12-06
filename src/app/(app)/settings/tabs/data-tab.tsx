import Link from "next/link";
import { collections } from "@/lib/firestore/collections";
import { healthSnapshot } from "@/lib/health";
import { createBackupAction } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { yearMonthInIst } from "@/lib/dates";
import { formatDateTimeInIst } from "@/lib/dates";
import { describeBackupAge, formatBytes } from "@/lib/backup/format";
import type { Backup } from "@/lib/types";

const SECRET_LABELS: Array<{ key: "TOKEN_ENC_KEY" | "CRON_SECRET" | "SMS_WEBHOOK_SECRET"; label: string }> = [
  { key: "TOKEN_ENC_KEY", label: "TOKEN_ENC_KEY (Gmail token encryption)" },
  { key: "CRON_SECRET", label: "CRON_SECRET (cron authorization)" },
  { key: "SMS_WEBHOOK_SECRET", label: "SMS_WEBHOOK_SECRET (SMS webhook)" },
];

/** Backups, health and export: "is my data safe, and what is the app's state?". */
export async function DataTab() {
  const [backupsSnap, health] = await Promise.all([
    collections.backups().orderBy("createdAt", "desc").limit(6).get(),
    healthSnapshot(),
  ]);

  const backups = backupsSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as Backup) }));
  const latest = backups[0] ?? null;
  const lastComplete = backups.find((backup) => backup.status === "complete") ?? null;
  const ageHours = lastComplete
    ? (Date.now() - lastComplete.createdAt.toMillis()) / 3_600_000
    : null;
  const stale = ageHours === null || ageHours > 36;
  const month = yearMonthInIst(new Date());

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-medium">Data</h2>
        <p className="text-xs text-muted-foreground">
          Where the ledger lives: snapshots and their retention, the state of the ingest keys, and
          the monthly export.
        </p>
      </div>

      <div className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="text-sm font-medium">Backups</h3>
          <form action={createBackupAction}>
            <Button type="submit" variant="outline" size="sm">
              Run backup now
            </Button>
          </form>
        </div>

        {stale ? (
          <p role="alert" className="text-sm text-danger">
            {lastComplete
              ? `Last good backup was ${describeBackupAge(ageHours ?? 0)}.`
              : "No backup yet."}
          </p>
        ) : null}

        {latest ? (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm">
                Last snapshot {formatDateTimeInIst(latest.createdAt.toDate())} ·{" "}
                <span
                  className={
                    latest.status === "complete"
                      ? "text-primary"
                      : latest.status === "running"
                        ? "text-muted-foreground"
                        : "text-danger"
                  }
                >
                  {latest.status}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {latest.docCount} documents · {formatBytes(latest.bytes)} · {latest.chunkCount} chunk(s)
                {latest.error ? ` · ${latest.error}` : ""}
              </p>
            </div>
            {latest.status !== "running" ? (
              <Button asChild variant="outline" size="sm">
                <a href={`/api/backups/${latest.id}/download`}>Download</a>
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No backup yet. The nightly cron writes one at 08:00 IST.
          </p>
        )}

        <p className="text-xs text-muted-foreground">
          One snapshot a day at 08:00 IST, kept in Firestore: seven dailies, four Sundays and six
          first-of-months survive; older snapshots and their chunks are deleted. The download is the
          off-site copy — keep one in Google Drive.
        </p>
      </div>

      <div className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
        <h3 className="text-sm font-medium">Deployment fingerprints</h3>
        <p className="text-xs text-muted-foreground">
          The same values <code>/api/health</code> reports. They identify a secret without revealing
          it: after a rotation this must match the hash of the value in <code>.env.local</code>.
        </p>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th className="py-2 font-medium">Secret</th>
              <th className="py-2 font-medium">Fingerprint</th>
            </tr>
          </thead>
          <tbody>
            {SECRET_LABELS.map(({ key, label }) => (
              <tr key={key} className="border-b last:border-0">
                <td className="py-2">{label}</td>
                <td className="py-2">
                  {health.secrets[key] ? (
                    <code>{health.secrets[key]}</code>
                  ) : (
                    <span className="text-muted-foreground">not set</span>
                  )}
                </td>
              </tr>
            ))}
            <tr>
              <td className="py-2">Backup age</td>
              <td className="py-2">
                {health.backup.ageHours === null ? (
                  <span className="text-muted-foreground">no complete snapshot</span>
                ) : (
                  `${health.backup.ageHours} hours · ${health.backup.chunks} chunk(s)`
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
        <h3 className="text-sm font-medium">Monthly export</h3>
        <p className="text-xs text-muted-foreground">
          A CSV of the current IST month, opened by any spreadsheet. Use the Ledger filters for a
          different month or category.
        </p>
        <Button asChild variant="outline" size="sm">
          <a href={`/api/export?month=${month}`}>Download {month} CSV</a>
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        Backups, scheduled sync and connection status stay on{" "}
        <Link href="/sources" className="underline">
          Sources
        </Link>
        .
      </p>
    </section>
  );
}
