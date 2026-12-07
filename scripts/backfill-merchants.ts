/**
 * Fill the payee on every ledger row whose message names one.
 *
 *   bun run backfill:merchants --dry-run        # list what would change
 *   bun run backfill:merchants --apply          # write the changes
 *   ... --emulator                              # the local emulator
 *
 * Only rows with no payee are touched; a name the owner typed is never
 * overwritten. Each row is re-parsed from its own alerts with the current
 * parser, so this is also the way to re-read history after a parser fix.
 *
 * It reads the alerts linked to blank rows, never the whole collection: a full
 * scan costs more reads than a single day of the free Firestore quota.
 *
 * A row whose message names no counterparty is left alone and reported: a card
 * bill payment is a move between the owner's own accounts, and the issuer is
 * not a shop.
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
const { parseAlert } = await import("@/lib/ingest/parse");
const { merchantTokens, normalizeMerchant } = await import("@/lib/merchant");
const { Timestamp } = await import("firebase-admin/firestore");
import type { RawAlert, Txn } from "@/lib/types";

const db = adminDb();
const ACTOR = "backfill:merchants";
const READ_CHUNK = 250;

/** The old parser captured this from a wallet's "email was sent from" footer. */
const JUNK_MERCHANT = /^an email address|email address that|this email\b/i;

/** Messages that name no counterparty, so a blank payee is the correct state. */
const NO_PAYEE =
  /credit\s*card\s*bill|payment received|thank you for your payment|payment successful|payment of (?:rs|inr)[^.]*towards your|payment confirmation|credited to your (?:card|credit card)/i;

interface Row extends Txn {
  id: string;
}

function isBlank(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (value.trim().length === 0) return true;
  return JUNK_MERCHANT.test(value);
}

function parse(raw: RawAlert) {
  return parseAlert({
    from: raw.from,
    subject: raw.subject ?? null,
    body: raw.body,
    receivedAt: raw.receivedAt.toDate(),
  });
}

async function main() {
  const snapshot = await collections.txn().get();
  const rows = snapshot.docs.map((doc) => ({ ...(doc.data() as Txn), id: doc.id }));
  const blank = rows.filter((row) => !row.deletedAt && isBlank(row.merchantRaw));

  // Only the alerts the blank rows point at, and `getAll` for those, so the
  // cost is bounded by the size of the repair, not the size of the ledger.
  const wanted = new Set<string>();
  for (const row of blank) for (const id of row.alertIds ?? []) wanted.add(id);
  const alertsById = new Map<string, RawAlert>();
  const ids = [...wanted];
  for (let index = 0; index < ids.length; index += READ_CHUNK) {
    const chunk = ids.slice(index, index + READ_CHUNK);
    const docs = await db.getAll(...chunk.map((id) => collections.rawAlerts().doc(id)));
    for (const doc of docs) {
      if (doc.exists) alertsById.set(doc.id, doc.data() as RawAlert);
    }
  }

  const repairs: Array<{ row: Row; merchant: string }> = [];
  const noPayee: Array<{ row: Row; reason: string }> = [];

  for (const row of blank) {
    const seen = new Set<string>();
    const alerts: RawAlert[] = [];
    for (const id of row.alertIds ?? []) {
      const alert = alertsById.get(id);
      if (!alert || seen.has(id)) continue;
      seen.add(id);
      alerts.push(alert);
    }
    // An old row may have lost its `alertIds` while the alert still points home.
    if (alerts.length === 0) {
      const linked = await collections.rawAlerts().where("txnId", "==", row.id).get();
      for (const doc of linked.docs) alerts.push(doc.data() as RawAlert);
    }

    let merchant: string | null = null;
    for (const alert of alerts) {
      const parsed = parse(alert);
      if (parsed.merchantRaw) {
        merchant = parsed.merchantRaw;
        break;
      }
    }

    if (merchant) {
      repairs.push({ row, merchant });
      continue;
    }
    const text = alerts.map((alert) => `${alert.subject ?? ""} ${alert.body}`).join(" ");
    noPayee.push({
      row,
      reason:
        row.categoryId === "card-bill" || NO_PAYEE.test(text)
          ? "card bill payment (own-account transfer)"
          : "message names no payee",
    });
  }

  for (const { row, merchant } of repairs) {
    console.log(
      `repair  ${row.id}  ${row.yearMonth}  ₹${(row.amountPaise / 100).toFixed(2)}  ` +
        `${JSON.stringify(row.merchantRaw)} -> ${JSON.stringify(merchant)}`,
    );
  }
  for (const { row, reason } of noPayee) {
    console.log(
      `skip    ${row.id}  ${row.yearMonth}  ₹${(row.amountPaise / 100).toFixed(2)}  ${reason}`,
    );
  }

  const skippedByReason = new Map<string, number>();
  for (const { reason } of noPayee) skippedByReason.set(reason, (skippedByReason.get(reason) ?? 0) + 1);
  const breakdown = [...skippedByReason].map(([reason, count]) => `${count} ${reason}`).join(", ");
  console.log(
    `\n${blank.length} blank row(s): ${repairs.length} repair(s)` +
      (breakdown ? `, ${noPayee.length} left blank (${breakdown})` : "") +
      ".",
  );

  if (dryRun) {
    console.log("Dry run: nothing written. Re-run with --apply.");
    return;
  }

  let written = 0;
  for (const { row, merchant } of repairs) {
    const batch = db.batch();
    batch.update(collections.txn().doc(row.id), {
      merchantRaw: merchant,
      merchantNorm: normalizeMerchant(merchant),
      merchantTokens: merchantTokens(merchant),
      updatedAt: Timestamp.now(),
    });
    auditWrite(batch, {
      actor: ACTOR,
      action: "txn.merchant_repair",
      txnId: row.id,
      before: { merchantRaw: row.merchantRaw },
      after: { merchantRaw: merchant },
    });
    await batch.commit();
    written += 1;
  }

  console.log(`Applied: ${written} row(s) repaired.`);
}

await main();
