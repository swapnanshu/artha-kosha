/**
 * Split payees the bank glued into one word.
 *
 *   bun run fix:merchant-spacing --dry-run    # list what would change
 *   bun run fix:merchant-spacing --apply      # write the changes
 *   ... --emulator                            # the local emulator
 *
 * "URBANCLAPTECHNOLOGIES" is stored as one merchant name because the alert
 * carried it as one token. This re-derives the spacing with `spaceGluedMerchant`
 * and rewrites only the rows where the name actually changes, together with the
 * search tokens and the normalised key that depend on it.
 *
 * The split is conservative: a name that is already spaced, that is a brand, or
 * that has no two dictionary words in it is left byte for byte as it was. The
 * dry run is the review step; `--apply` writes one audit entry per row.
 *
 * Each alert-sourced row is also cross-checked against every alert it came from.
 * One payment often reaches the ledger twice: the SMS names a cut-down
 * "WWWYESM" and the mail names "YES MADAM". The row keeps the clearest name
 * its sources give, so a mail that arrives after the SMS still repairs it.
 *
 * A merchant rule learnt under the glued key is copied to the spaced key, so a
 * category the owner taught us still applies after the rename. Nothing is
 * deleted: the old rule stays for rows that still carry the old spelling.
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
const { applyMerchantAlias, merchantRuleKey, merchantTokens, normalizeMerchant, pickBetterMerchant } = await import(
  "@/lib/merchant"
);
const { spaceGluedMerchant } = await import("@/lib/word-break");
const { cleanMerchant, parseAlert } = await import("@/lib/ingest/parse");
const { merchantsCompatible } = await import("@/lib/dedupe");
const { Timestamp } = await import("firebase-admin/firestore");
import type { MerchantRule, RawAlert, Txn } from "@/lib/types";

const db = adminDb();
const ACTOR = "fix:merchant-spacing";
const PAGE = 300;
const WRITE_BATCH = 200;
const READ_CHUNK = 250;

interface Row extends Txn {
  id: string;
}

interface Change {
  row: Row;
  before: string | null;
  /** null means the name was never a payee (a promo tail, "nil", a reference). */
  after: string | null;
  beforeNorm: string | null;
  afterNorm: string | null;
  /** True when another source named the shop more fully than the stored name. */
  upgraded: boolean;
}

async function loadRows(): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  for (;;) {
    let query = collections.txn().orderBy("__name__").limit(PAGE);
    if (cursor) query = query.startAfter(collections.txn().doc(cursor));
    const snapshot = await query.get();
    for (const doc of snapshot.docs) rows.push({ ...(doc.data() as Txn), id: doc.id });
    if (snapshot.size < PAGE) break;
    cursor = snapshot.docs[snapshot.docs.length - 1]?.id ?? null;
    if (!cursor) break;
  }
  return rows;
}

async function loadAlerts(rows: Row[]): Promise<Map<string, RawAlert>> {
  const ids = [...new Set(rows.flatMap((row) => row.alertIds ?? []))];
  const byId = new Map<string, RawAlert>();
  for (let index = 0; index < ids.length; index += READ_CHUNK) {
    const chunk = ids.slice(index, index + READ_CHUNK);
    const docs = await db.getAll(...chunk.map((id) => collections.rawAlerts().doc(id)));
    for (const doc of docs) {
      if (doc.exists) byId.set(doc.id, doc.data() as RawAlert);
    }
  }
  return byId;
}

async function main() {
  const rows = await loadRows();
  const alertsById = await loadAlerts(rows);
  const changes: Change[] = [];

  for (const row of rows) {
    if (row.deletedAt) continue;
    // An alert-sourced row is re-read with the rules the parser uses now, so a
    // name the bank glued, cut short or never printed is corrected exactly as a
    // fresh alert would be. A row the owner typed is only respaced, never
    // rewritten: the owner's spelling is a decision, not a parse. A row that
    // has no name yet can take the name its own alert carries.
    let after = row.merchantRaw
      ? row.alertIds?.length
        ? cleanMerchant(row.merchantRaw)
        : spaceGluedMerchant(row.merchantRaw)
      : null;

    // Every channel that produced the row is a source. The SMS is often cut to
    // a fixed width while the mail names the shop in full, so the row keeps the
    // clearest name any of its alerts gives. The same rules as a live merge
    // apply: a name is only replaced by a clearly better one.
    let upgraded = false;
    // A name the owner typed is never replaced. categorySource is manual after
    // a category-only edit too, so an alert-backed row still gets the clearer
    // name its other source gives.
    const ownerNamed =
      row.merchantManual === true ||
      ((row.alertIds?.length ?? 0) === 0 && row.categorySource === "manual");
    if (!ownerNamed) {
      const canonical = applyMerchantAlias(after);
      if (canonical !== after) {
        after = canonical;
        upgraded = true;
      }
      for (const id of row.alertIds ?? []) {
        const alert = alertsById.get(id);
        if (!alert) continue;
        const parsed = parseAlert({
          from: alert.from,
          subject: alert.subject ?? null,
          body: alert.body,
          receivedAt: alert.receivedAt.toDate(),
        });
        // Only the same shop counts. A merged row can also carry an alert for
        // another payee (a refund pair), and a name from it is not an upgrade.
        if (!merchantsCompatible(normalizeMerchant(after), normalizeMerchant(parsed.merchantRaw))) {
          continue;
        }
        const better = applyMerchantAlias(pickBetterMerchant(after, parsed.merchantRaw));
        if (better !== after) {
          after = better;
          upgraded = true;
        }
      }
    }

    if (after === row.merchantRaw) continue;
    changes.push({
      row,
      before: row.merchantRaw,
      after,
      beforeNorm: normalizeMerchant(row.merchantRaw),
      afterNorm: normalizeMerchant(after),
      upgraded,
    });
  }

  for (const change of changes) {
    const label = change.after === null ? "clear  " : change.upgraded ? "source " : "respace";
    console.log(
      `${label} ${change.row.id}  ${change.row.yearMonth}  ₹${(change.row.amountPaise / 100).toFixed(2)}  ` +
        `${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)}`,
    );
  }

  const touched = new Set(changes.map((change) => change.row.id)).size;
  const cleared = changes.filter((change) => change.after === null).length;
  console.log(
    `\n${rows.length} row(s) read: ${changes.length} name(s) would change across ${touched} row(s) ` +
      `(${cleared} cleared).`,
  );

  if (dryRun) {
    console.log("Dry run: nothing written. Re-run with --apply.");
    return;
  }

  for (let index = 0; index < changes.length; index += WRITE_BATCH) {
    const batch = db.batch();
    for (const change of changes.slice(index, index + WRITE_BATCH)) {
      batch.update(collections.txn().doc(change.row.id), {
        merchantRaw: change.after,
        merchantNorm: change.afterNorm,
        merchantTokens: change.after ? merchantTokens(change.after) : [],
        updatedAt: Timestamp.now(),
      });
      auditWrite(batch, {
        actor: ACTOR,
        action:
          change.after === null
            ? "txn.merchant_cleared"
            : change.upgraded
              ? "txn.merchant_upgraded"
              : "txn.merchant_spacing",
        txnId: change.row.id,
        before: { merchantRaw: change.before, merchantNorm: change.beforeNorm },
        after: { merchantRaw: change.after, merchantNorm: change.afterNorm },
      });
    }
    await batch.commit();
  }
  const upgraded = changes.filter((change) => change.upgraded).length;
  console.log(`Applied: ${changes.length} row(s) renamed (${upgraded} from a clearer source).`);

  // A learnt rule is keyed by the normalised name, so the spaced spelling needs
  // its own copy. Only a missing target is written: an existing rule is the
  // owner's newer choice and is never replaced.
  const migrated = new Set<string>();
  let rules = 0;
  for (const change of changes) {
    if (!change.beforeNorm || !change.afterNorm) continue;
    const from = merchantRuleKey(change.beforeNorm);
    const to = merchantRuleKey(change.afterNorm);
    if (!from || !to || from === to || migrated.has(`${from}>${to}`)) continue;
    migrated.add(`${from}>${to}`);

    const source = await collections.merchantRules().doc(from).get();
    if (!source.exists) continue;
    const target = await collections.merchantRules().doc(to).get();
    if (target.exists) continue;

    const rule = source.data() as MerchantRule;
    const batch = db.batch();
    batch.set(collections.merchantRules().doc(to), { ...rule, token: change.afterNorm });
    auditWrite(batch, {
      actor: ACTOR,
      action: "rule.respace",
      before: { token: rule.token, id: from },
      after: { token: change.afterNorm, id: to },
    });
    await batch.commit();
    rules += 1;
  }
  console.log(`Rules copied to the spaced key: ${rules}.`);
}

await main();
