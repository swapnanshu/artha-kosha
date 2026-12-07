/**
 * One-off repair for the rows the old parser built badly.
 *
 *   bun run repair:merchants --dry-run   # list what would change
 *   bun run repair:merchants --apply     # write the changes
 *   ... --emulator                       # the local emulator
 *
 * Two classes only:
 *
 *   1. A row whose every linked alert is a scheduled / pre-debit notice is not
 *      a payment. It is soft-deleted through `softDeleteTxn`, so the month
 *      counters, the audit trail and the row history stay correct, and the
 *      alerts are marked ignored so a reparse cannot bring the row back.
 *   2. A row with no payee (or the parser's old "an email address that c")
 *      is re-parsed from its own alerts and takes the payee the message names.
 *      A row the owner already named is never touched.
 */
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
const { auditWrite } = await import("@/lib/firestore/audit");
const { softDeleteTxn } = await import("@/lib/firestore/txnWrite");
const { isScheduledAlert, parseAlert } = await import("@/lib/ingest/parse");
const { merchantTokens, normalizeMerchant } = await import("@/lib/merchant");
const { Timestamp } = await import("firebase-admin/firestore");
import type { RawAlert, Txn } from "@/lib/types";

const db = adminDb();
const ACTOR = "repair:scheduled-and-merchants";
/** The old parser captured this from a wallet's "email was sent from" footer. */
const JUNK_MERCHANT = /^an email address|email address that|this email\b/i;

interface Row extends Txn {
  id: string;
}

async function loadRows(): Promise<Row[]> {
  const snapshot = await collections.txn().get();
  return snapshot.docs.map((doc) => ({ ...(doc.data() as Txn), id: doc.id }));
}

interface LoadedAlert {
  id: string;
  alert: RawAlert;
}

async function alertsFor(row: Row): Promise<LoadedAlert[]> {
  const ids = row.alertIds ?? [];
  if (ids.length === 0) return [];
  const docs = await db.getAll(...ids.map((id) => collections.rawAlerts().doc(id)));
  return docs
    .filter((doc) => doc.exists)
    .map((doc) => ({ id: doc.id, alert: doc.data() as RawAlert }));
}

function merchantFrom(alerts: LoadedAlert[]): string | null {
  for (const { alert } of alerts) {
    const parsed = parseAlert({
      from: alert.from,
      subject: alert.subject ?? null,
      body: alert.body,
      receivedAt: alert.receivedAt.toDate(),
    });
    if (parsed.merchantRaw) return parsed.merchantRaw;
  }
  return null;
}

async function main() {
  const rows = await loadRows();
  const deletions: Row[] = [];
  const repairs: Array<{ row: Row; merchant: string; alerts: LoadedAlert[] }> = [];

  for (const row of rows) {
    if (row.deletedAt) continue;
    const alerts = await alertsFor(row);
    if (alerts.length === 0) continue;

    if (alerts.every(({ alert }) => isScheduledAlert(alert.body))) {
      deletions.push(row);
      continue;
    }

    const missing = row.merchantRaw === null || JUNK_MERCHANT.test(row.merchantRaw);
    if (!missing) continue;
    const merchant = merchantFrom(alerts);
    if (merchant) repairs.push({ row, merchant, alerts });
  }

  for (const row of deletions) {
    const alerts = await alertsFor(row);
    const first = alerts[0]?.alert;
    const head = (first?.subject || first?.body || "").replace(/\s+/g, " ").slice(0, 100);
    console.log(
      `delete  ${row.id}  ${row.yearMonth}  ₹${(row.amountPaise / 100).toFixed(2)}  ` +
        `merchant=${JSON.stringify(row.merchantRaw)}  alert=${JSON.stringify(head)}`,
    );
  }
  for (const { row, merchant } of repairs) {
    console.log(
      `repair  ${row.id}  ${row.yearMonth}  ₹${(row.amountPaise / 100).toFixed(2)}  ` +
        `${JSON.stringify(row.merchantRaw)} -> ${JSON.stringify(merchant)}`,
    );
  }
  console.log(`\n${deletions.length} scheduled row(s), ${repairs.length} merchant repair(s).`);

  if (dryRun) {
    console.log("Dry run: nothing written. Re-run with --apply.");
    return;
  }

  for (const row of deletions) {
    await softDeleteTxn(row.id, ACTOR);
    const alerts = await alertsFor(row);
    for (const { id } of alerts) {
      await collections
        .rawAlerts()
        .doc(id)
        .set({ txnId: null, parseStatus: "ignored", reviewedAt: Timestamp.now() }, { merge: true });
    }
  }

  for (const { row, merchant } of repairs) {
    const after: Txn = {
      ...row,
      merchantRaw: merchant,
      merchantNorm: normalizeMerchant(merchant),
      merchantTokens: merchantTokens(merchant),
      updatedAt: Timestamp.now(),
    };
    const document = Object.fromEntries(
      Object.entries(after).filter(([key]) => key !== "id"),
    ) as unknown as Txn;
    const batch = db.batch();
    batch.set(collections.txn().doc(row.id), document);
    auditWrite(batch, {
      actor: ACTOR,
      action: "txn.merchant_repair",
      txnId: row.id,
      before: { merchantRaw: row.merchantRaw },
      after: { merchantRaw: merchant },
    });
    await batch.commit();
  }

  console.log(`Applied: ${deletions.length} soft-deleted, ${repairs.length} repaired.`);
}

await main();
