import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { FieldPath, Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { serverEnv } from "@/lib/env";
import { disconnectSourceAction } from "@/app/actions/sources";
import { ReviewQueue, type ReviewChannel, type ReviewItem } from "@/components/review-queue";
import { SyncNowButton } from "@/components/sync-button";
import { Button } from "@/components/ui/button";
import { formatDateInIst, formatDateTimeInIst } from "@/lib/dates";
import { describeBackupAge } from "@/lib/backup/format";
import { formatPaise } from "@/lib/money";
import type { Backup, RawAlert, Source } from "@/lib/types";

export const metadata: Metadata = { title: "Sources" };
export const dynamic = "force-dynamic";

const SLOTS = [
  { id: "gmail-primary", label: "Gmail inbox 1" },
  { id: "gmail-secondary", label: "Gmail inbox 2" },
];

const SMS_SOURCE = { id: "sms-phone", label: "Phone SMS" };

/** The two statuses still waiting for a human decision. */
const REVIEW_STATUSES = ["parsed_incomplete", "unparsed"] as const;
const REVIEW_PAGE = 20;
/**
 * Fallback only. When the composite index is missing, Firestore refuses the
 * filtered query and the queue walks `receivedAt` instead; that walk reads every
 * row in the range, so it is capped hard here. The indexed query is the path
 * that must run: it reads 21 rows whatever the size of the backlog.
 */
const REVIEW_SCAN_CHUNK = 100;
const REVIEW_SCAN_CAP = 200;

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function statusLabel(status: string): string {
  return status === "parsed_incomplete" ? "amount read, purpose unclear" : "no amount read";
}

interface ReviewRow {
  id: string;
  alert: RawAlert;
}

interface ReviewPage {
  rows: ReviewRow[];
  nextCursor: string | null;
}

/** `receivedAt` in ms plus the document id: a page boundary no two rows share. */
interface ReviewCursor {
  ms: number;
  id: string;
}

function parseCursor(raw: string): ReviewCursor | null {
  const index = raw.indexOf(":");
  if (index < 1) return null;
  const ms = Number(raw.slice(0, index));
  const id = raw.slice(index + 1);
  if (!Number.isFinite(ms) || ms <= 0 || !id) return null;
  return { ms, id };
}

function encodeCursor(row: ReviewRow): string {
  return `${row.alert.receivedAt.toMillis()}:${row.id}`;
}

/**
 * Firestore answers FAILED_PRECONDITION and names the index when a query needs a
 * composite index that is not deployed. That one case falls back to the walk, so
 * a stale index set cannot turn the page into a 500.
 */
function needsIndex(error: unknown): boolean {
  const code = (error as { code?: number | string }).code;
  const message = error instanceof Error ? error.message : "";
  return (code === 9 || code === "failed-precondition") && /index/i.test(message);
}

function pendingQuery(sourceId: string) {
  let query = collections.rawAlerts().where("parseStatus", "in", [...REVIEW_STATUSES]);
  if (sourceId) query = query.where("sourceId", "==", sourceId);
  return query;
}

/**
 * The queue as one indexed query: newest pending alert first, 21 rows read per
 * page. The status filter runs in Firestore, so a dismiss cannot turn the next
 * render into a scan of every alert ever received.
 *
 * Null when the composite index is missing, so the caller can walk instead.
 */
async function loadReviewIndexed(
  sourceId: string,
  cursor: ReviewCursor | null,
): Promise<ReviewPage | null> {
  let filtered = collections.rawAlerts().where("parseStatus", "in", [...REVIEW_STATUSES]);
  if (sourceId) filtered = filtered.where("sourceId", "==", sourceId);
  const ordered = filtered
    .orderBy("receivedAt", "desc")
    .orderBy(FieldPath.documentId(), "desc")
    .limit(REVIEW_PAGE + 1);
  const paged = cursor ? ordered.startAfter(Timestamp.fromMillis(cursor.ms), cursor.id) : ordered;

  try {
    const snapshot = await paged.get();
    const rows: ReviewRow[] = snapshot.docs
      .slice(0, REVIEW_PAGE)
      .map((doc) => ({ id: doc.id, alert: doc.data() }));
    const last = rows[rows.length - 1];
    return {
      rows,
      nextCursor: snapshot.docs.length > REVIEW_PAGE && last ? encodeCursor(last) : null,
    };
  } catch (error) {
    if (!needsIndex(error)) throw error;
    console.warn(
      "[sources] the rawAlerts review index is not deployed, so the queue is walking the collection. Run: firebase deploy --only firestore:indexes",
    );
    return null;
  }
}

/** Newest first, walking the collection until the page is full. Bounded. */
async function scanReview(sourceId: string, cursorMs: number | null): Promise<ReviewPage> {
  const ordered = sourceId
    ? collections.rawAlerts().where("sourceId", "==", sourceId).orderBy("receivedAt", "desc")
    : collections.rawAlerts().orderBy("receivedAt", "desc");

  const rows: ReviewRow[] = [];
  let after = cursorMs;
  let scanned = 0;
  let exhausted = false;

  while (rows.length < REVIEW_PAGE && scanned < REVIEW_SCAN_CAP) {
    let query = ordered;
    if (after) query = query.startAfter(Timestamp.fromMillis(after));
    const snapshot = await query.limit(REVIEW_SCAN_CHUNK).get();
    if (snapshot.empty) {
      exhausted = true;
      break;
    }

    for (const doc of snapshot.docs) {
      const alert = doc.data();
      scanned += 1;
      after = alert.receivedAt.toMillis();
      if (!REVIEW_STATUSES.includes(alert.parseStatus as (typeof REVIEW_STATUSES)[number])) continue;
      rows.push({ id: doc.id, alert });
      if (rows.length === REVIEW_PAGE) break;
    }

    if (snapshot.size < REVIEW_SCAN_CHUNK) {
      exhausted = true;
      break;
    }
  }

  const lastRow = rows[rows.length - 1];
  return { rows, nextCursor: exhausted || !lastRow ? null : encodeCursor(lastRow) };
}

async function loadReview(sourceId: string, cursor: ReviewCursor | null): Promise<ReviewPage> {
  const indexed = await loadReviewIndexed(sourceId, cursor);
  if (indexed) return indexed;
  return scanReview(sourceId, cursor?.ms ?? null);
}

/** A true total, not the length of the page. Null when the count cannot run. */
async function countPending(sourceId: string): Promise<number | null> {
  try {
    const snapshot = await pendingQuery(sourceId).count().get();
    return snapshot.data().count;
  } catch (error) {
    console.error("[sources] review count failed", error);
    return null;
  }
}

function reviewHref(source: string, after: string | null): string {
  const query = new URLSearchParams();
  if (source) query.set("source", source);
  if (after) query.set("after", String(after));
  const text = query.toString();
  return text ? `/sources?${text}` : "/sources";
}

export default async function SourcesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const connected = first(params.connected);
  const error = first(params.error);
  const reviewed = first(params.reviewed) === "1";
  const sourceFilter = first(params.source);
  const cursor = parseCursor(first(params.after));

  const [sourcesSnap, review, total, runsSnap, backupsSnap, headerList] = await Promise.all([
    collections.sources().get(),
    loadReview(sourceFilter, cursor),
    countPending(sourceFilter),
    collections.ingestRuns().orderBy("startedAt", "desc").limit(6).get(),
    collections.backups().orderBy("createdAt", "desc").limit(6).get(),
    headers(),
  ]);

  const channels = [{ id: "", label: "All" }, ...SLOTS, SMS_SOURCE];
  const channelCounts = new Map(
    await Promise.all(
      channels.map(async (channel) => [channel.id, await countPending(channel.id)] as const),
    ),
  );

  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "localhost:3100";
  const proto = headerList.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  const origin = `${proto}://${host}`;
  const env = serverEnv();

  const sources = new Map<string, Source>(sourcesSnap.docs.map((doc) => [doc.id, doc.data() as Source]));
  const sourceLabel = (id: string): string => sources.get(id)?.label ?? SLOTS.find((slot) => slot.id === id)?.label ?? (id === SMS_SOURCE.id ? SMS_SOURCE.label : id);

  const reviewItems: ReviewItem[] = review.rows.map(({ id, alert }) => ({
    id,
    sourceId: alert.sourceId,
    sourceLabel: sourceLabel(alert.sourceId),
    receivedLabel: formatDateInIst(alert.receivedAt.toDate()),
    statusLabel: statusLabel(alert.parseStatus),
    from: alert.from,
    subject: alert.subject ?? null,
    body: alert.body,
    amountLabel: alert.candidate?.amountPaise
      ? `${formatPaise(alert.candidate.amountPaise)}${alert.candidate.direction ? ` ${alert.candidate.direction}` : ""}`
      : null,
  }));
  const reviewChannels: ReviewChannel[] = channels.map((channel) => ({
    id: channel.id,
    label: channel.label,
    count: channelCounts.get(channel.id) ?? null,
    href: reviewHref(channel.id, null),
  }));

  const runs = runsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  const backups = backupsSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as Backup) }));
  const lastComplete = backups.find((backup) => backup.status === "complete") ?? null;
  const backupAgeHours = lastComplete
    ? (Date.now() - lastComplete.createdAt.toMillis()) / 3_600_000
    : null;
  const backupIsStale = backupAgeHours === null || backupAgeHours > 36;
  const recentRuns = runs.slice(0, 3);
  const recentFailures = recentRuns.filter((run) => run.failed > 0 || run.error).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Sources</h1>
          <p className="text-sm text-muted-foreground">
            Two Gmail inboxes and one phone, parsed into the same ledger.
          </p>
        </div>
        <SyncNowButton />
      </div>

      {reviewed ? (
        <p className="rounded-md border border-primary/40 bg-accent px-3 py-2 text-sm">
          Saved to the ledger and cleared from the queue.
        </p>
      ) : null}
      {connected ? (
        <p className="rounded-md border border-primary/40 bg-accent px-3 py-2 text-sm">
          Connected {connected}. Sync now pulls the first page of the 12-month backfill.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}

      <section className="space-y-3">
        <ReviewQueue
          total={total}
          channels={reviewChannels}
          activeSource={sourceFilter}
          items={reviewItems}
          nextHref={review.nextCursor ? reviewHref(sourceFilter, review.nextCursor) : null}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">Gmail</h2>
        {SLOTS.map((slot) => {
          const source = sources.get(slot.id);
          const active = Boolean(source?.gmail);
          const backfill = source?.backfill;

          return (
            <div key={slot.id} className="rounded-[var(--radius)] border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium">{source?.label ?? slot.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {active ? (
                      <>
                        Read-only ·{" "}
                        {source?.lastSyncedAt
                          ? `last synced ${formatDateTimeInIst(source.lastSyncedAt.toDate())}`
                          : "not synced yet"}
                        {backfill && !backfill.done
                          ? ` · backfill ${backfill.messagesSeen} messages so far`
                          : backfill?.done
                            ? " · backfill complete"
                            : ""}
                      </>
                    ) : (
                      "Not connected"
                    )}
                  </p>
                  {source?.lastError ? (
                    <p className="mt-1 text-xs text-danger">{source.lastError}</p>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {active ? (
                    <form action={disconnectSourceAction}>
                      <input type="hidden" name="id" value={slot.id} />
                      <Button type="submit" variant="outline" size="sm">
                        Disconnect
                      </Button>
                    </form>
                  ) : (
                    <Button asChild size="sm" disabled={!env.GOOGLE_OAUTH_CLIENT_ID}>
                      <a href={`/api/ingest/gmail/connect?source=${slot.id}`}>Connect Gmail</a>
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET ? (
          <p className="text-xs text-muted-foreground">
            Gmail needs GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in the server env. Register this
            redirect URI in Google Cloud: <code className="break-all">{origin}/api/ingest/gmail/callback</code>
          </p>
        ) : null}
      </section>

      <section className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
        <h2 className="text-sm font-medium">Phone SMS</h2>
        <p className="text-xs text-muted-foreground">
          Use <strong>SMS to URL Forwarder</strong> (F-Droid, MIT, free, no account). POST URL{" "}
          <code>{origin}/api/ingest/sms</code>, sender <code>(?i)hdfc|icici|axis|sbi|kotak|rbl|idfc|indusind|niyo|cred|paytm|phonepe|gpay|aubank|yes</code>{" "}
          with <em>Sender is a regular expression</em> ticked, and the default payload. Add the header{" "}
          <code>{`{"x-webhook-secret":"<SMS_WEBHOOK_SECRET>"}`}</code>. The app&apos;s own payload and this app&apos;s{" "}
          <code>{`{"from","body","receivedAt"}`}</code> are both accepted.
        </p>
        <p className="text-xs text-muted-foreground">
          {env.SMS_WEBHOOK_SECRET
            ? "Webhook secret is set on the server (never shown here)."
            : "SMS_WEBHOOK_SECRET is not set, so the endpoint returns 503."}
        </p>
      </section>

      <section className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
        <h2 className="text-sm font-medium">Backups</h2>
        {backupIsStale ? (
          <p role="alert" className="text-sm text-danger">
            {lastComplete
              ? `Last good backup was ${describeBackupAge(backupAgeHours ?? 0)}.`
              : "No backup yet."}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Snapshots, retention and the download live in{" "}
          <Link href="/settings?tab=data" className="underline">
            Settings → Data
          </Link>
          .
        </p>
      </section>

      <section className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
        <h2 className="text-sm font-medium">Scheduled sync</h2>
        <p className="text-xs text-muted-foreground">
          Vercel runs this once a day (<code>vercel.json</code>, 07:30 IST) with{" "}
          <code>Authorization: Bearer $CRON_SECRET</code>, sent automatically from the project env. SMS is
          pushed by the phone the moment it arrives, so it is never polled.
        </p>
        <p className="break-all text-xs">
          <code>{origin}/api/cron/sync</code>
        </p>
        <p className="text-xs text-muted-foreground">
          {env.CRON_SECRET ? "CRON_SECRET is set." : "CRON_SECRET is not set, so the route returns 503."}
        </p>
      </section>

      <p className="text-xs text-muted-foreground">
        Ignored senders and undo live in{" "}
        <Link href="/settings?tab=senders" className="underline">
          Settings → Senders
        </Link>
        .
      </p>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Recent runs</h2>
        {recentFailures > 0 ? (
          <p className="text-xs text-danger">
            {recentFailures} of the last {recentRuns.length} runs reported a failure.
          </p>
        ) : null}
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No sync has run yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-[var(--radius)] border bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2 font-medium">When</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 text-right font-medium">Fetched</th>
                  <th className="px-3 py-2 text-right font-medium">New</th>
                  <th className="px-3 py-2 text-right font-medium">Merged</th>
                  <th className="px-3 py-2 text-right font-medium">Failed</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {formatDateTimeInIst(run.startedAt.toDate())}
                    </td>
                    <td className="px-3 py-2">
                      {run.sourceId ?? run.kind}
                      {run.error ? <span className="ml-2 text-xs text-danger">{run.error}</span> : null}
                    </td>
                    <td className="px-3 py-2 text-right">{run.fetched}</td>
                    <td className="px-3 py-2 text-right">{run.created}</td>
                    <td className="px-3 py-2 text-right">{run.merged}</td>
                    <td className="px-3 py-2 text-right">{run.failed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
