/**
 * Repairs the two standing NACH mandates whose bank emails name no payee:
 *
 *   ₹56,259 debited on the 10th  ->  IDBI Home Loan EMI          (category: loan)
 *   ₹1,084  debited on the 10th  ->  IDBI Loan Insurance Premium (category: insurance)
 *
 * It does three things, in this order:
 *   1. creates the `loan` and `insurance` categories if they are missing,
 *   2. stores the two recurring-debit rules that `ingest` matches from now on,
 *   3. relabels every existing row those rules explain (merchant + category)
 *      and moves the month counters with it, in the same transaction.
 *
 * Amounts are never exact: a floating home-loan rate moves the EMI. The rules
 * carry a percentage window instead of a fixed figure, and ingest adopts the
 * matched amount so the next revision is recognised too.
 *
 *   bun --conditions react-server scripts/sync-recurring-debits.ts          # dry run
 *   bun --conditions react-server scripts/sync-recurring-debits.ts --apply  # write
 *
 * Safe to run twice: a row that already carries the label and category is left
 * alone, and an existing rule keeps its (possibly updated) amount.
 */
import { readFileSync } from "node:fs";
import type { Account, RecurringDebit, Txn } from "@/lib/types";
import type { RecurringRule } from "@/lib/ingest/recurring";

const apply = process.argv.includes("--apply");

/** .env.local values are often quoted; Next.js strips them and so must this. */
function envValue(raw: string): string {
  const trimmed = raw.trim();
  const quoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 1) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length > 1);
  return quoted ? trimmed.slice(1, -1) : trimmed;
}

const env = readFileSync(".env.local", "utf8");
for (const line of env.split(/\r?\n/)) {
  const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (match?.[1] && match[2] !== undefined && !process.env[match[1]]) {
    process.env[match[1]] = envValue(match[2]);
  }
}
process.env.NEXT_PUBLIC_USE_EMULATORS = "false";
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.FIREBASE_AUTH_EMULATOR_HOST;

const { Timestamp } = await import("firebase-admin/firestore");
const { adminDb } = await import("@/lib/firebase/admin");
const { collections } = await import("@/lib/firestore/collections");
const { applyStats, categoryKindLookup, contributionOf } = await import("@/lib/firestore/stats");
const { recomputeMonth } = await import("@/lib/firestore/stats");
const { yearMonthInIst } = await import("@/lib/dates");
const { merchantTokens, normalizeMerchant } = await import("@/lib/merchant");
const { amountFits, matchRecurringDebit } = await import("@/lib/ingest/recurring");

const db = adminDb();

const NEW_CATEGORIES = [
  { slug: "loan", name: "Loan", kind: "expense", color: "#b45309", sortOrder: 15 },
  { slug: "insurance", name: "Insurance", kind: "expense", color: "#0891b2", sortOrder: 16 },
] as const;

const MANDATES = [
  {
    id: "idbi-home-loan-emi",
    label: "IDBI Home Loan EMI",
    categoryId: "loan",
    amountPaise: 56_25_900,
    tolerancePercent: 25,
    dayOfMonth: 10,
    dayTolerance: 6,
    // The CBS alert mailbox, not "sbi": a card alert from sbicard.com also
    // contains "sbi" and must never be read as the loan EMI.
    senderPattern: "cbsalerts.sbi@",
    // Threshold rows were stored before "NACH" was recognised as an auto
    // debit, so the mandate must not insist on a payment mode.
    paymentMode: null,
  },
  {
    id: "idbi-loan-insurance",
    label: "IDBI Loan Insurance Premium",
    categoryId: "insurance",
    amountPaise: 1_08_400,
    tolerancePercent: 30,
    dayOfMonth: 10,
    dayTolerance: 6,
    senderPattern: "cbsalerts.sbi@",
    paymentMode: null,
  },
] as const;

function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
}

function lastMonths(count: number): string[] {
  const [year, month] = yearMonthInIst(new Date()).split("-").map(Number);
  const months: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const date = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1 - index, 1));
    months.push(
      `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`,
    );
  }
  return months;
}

async function main(): Promise<void> {
  console.log(`project  ${process.env.FIREBASE_PROJECT_ID}`);
  console.log(`mode     ${apply ? "APPLY (writing)" : "dry run (nothing written)"}\n`);

  const accountSnapshot = await collections.accounts().get();
  const accounts = accountSnapshot.docs.map(
    (doc) => ({ id: doc.id, ...(doc.data() as Account) }) as Account & { id: string },
  );
  const salary = accounts.find(
    (account) => account.kind === "bank" && /sbi/i.test(`${account.institution ?? ""} ${account.name}`),
  );
  console.log(
    `account  ${salary ? `${salary.name} (…${salary.last4 ?? "?"})` : "no SBI bank account found; rules stay unbound"}\n`,
  );

  console.log("categories");
  for (const category of NEW_CATEGORIES) {
    const ref = collections.categories().doc(category.slug);
    const existing = await ref.get();
    const state = existing.exists ? "present" : apply ? "created" : "would create";
    if (!existing.exists && apply) {
      await ref.set({ ...category, isSystem: true }, { merge: true });
    }
    console.log(`  ${category.slug.padEnd(10)} ${state}`);
  }
  console.log("");

  console.log("recurring debit rules");
  const rules: RecurringRule[] = [];
  for (const mandate of MANDATES) {
    const ref = collections.recurringDebits().doc(mandate.id);
    const existing = await ref.get();
    const previous = existing.data() as RecurringDebit | undefined;

    const rule: RecurringRule = {
      ...mandate,
      direction: "debit",
      accountId: salary?.id ?? null,
      amountPaise: previous?.amountPaise ?? mandate.amountPaise,
      isActive: true,
      hitCount: previous?.hitCount ?? 0,
      lastMatchedAt: previous?.lastMatchedAt ?? null,
      createdAt: previous?.createdAt ?? Timestamp.now(),
      updatedAt: Timestamp.now(),
    };
    rules.push(rule);

    console.log(
      `  ${mandate.id.padEnd(22)} ${rule.label.padEnd(28)} ${rupees(rule.amountPaise)} ` +
        `±${rule.tolerancePercent}% on day ${rule.dayOfMonth} -> ${rule.categoryId}`,
    );

    if (apply) {
      const { id, ...data } = rule;
      void id;
      await ref.set(data, { merge: true });
    }
  }
  console.log("");

  // The alert body is the only place the sender lives, and it decides whether a
  // row of this amount is the mandate at all.
  const senderOf = new Map<string, string | null>();
  async function fromOf(alertIds: string[] | undefined): Promise<string | null> {
    for (const id of alertIds ?? []) {
      if (!senderOf.has(id)) {
        const snapshot = await collections.rawAlerts().doc(id).get();
        senderOf.set(id, (snapshot.data()?.from as string | null | undefined) ?? null);
      }
      const from = senderOf.get(id) ?? null;
      if (from) return from;
    }
    return null;
  }

  interface Hit {
    id: string;
    txn: Txn;
    rule: RecurringRule;
  }

  const hits: Hit[] = [];
  const already = new Map<string, number>();

  for (const month of lastMonths(14)) {
    const snapshot = await collections.txn().where("yearMonth", "==", month).get();
    for (const doc of snapshot.docs) {
      const txn = doc.data() as Txn;
      if (txn.deletedAt || txn.direction !== "debit") continue;
      if (!rules.some((rule) => amountFits(rule, txn.amountPaise))) continue;

      const from = await fromOf(txn.alertIds);
      const rule = matchRecurringDebit(
        {
          amountPaise: txn.amountPaise,
          direction: txn.direction,
          paymentMode: txn.paymentMode,
          merchantRaw: txn.merchantRaw,
        },
        from,
        txn.occurredAt.toDate(),
        rules,
      );
      if (!rule) continue;

      if (txn.categoryId === rule.categoryId && txn.merchantRaw === rule.label) {
        already.set(rule.id, (already.get(rule.id) ?? 0) + 1);
        continue;
      }
      hits.push({ id: doc.id, txn, rule });
    }
  }

  console.log(`rows to relabel  ${hits.length}`);
  for (const hit of hits) {
    console.log(
      `  ${hit.txn.yearMonth}  ${rupees(hit.txn.amountPaise).padStart(13)}  ` +
        `${(hit.txn.merchantRaw ?? "—").padEnd(6)} ${(hit.txn.categoryId ?? "uncategorised").padEnd(14)}` +
        ` -> ${hit.rule.label} (${hit.rule.categoryId})`,
    );
  }
  for (const [id, count] of already) {
    const rule = rules.find((entry) => entry.id === id);
    console.log(`  ${String(count).padStart(3)} rows already correct  ${rule?.label ?? id}`);
  }
  if (hits.length === 0 && already.size === 0) {
    console.log("  none: no debit in the last 14 months matches either mandate");
  }
  console.log("");

  if (!apply) {
    console.log("Dry run only. Re-run with --apply to write the categories, rules and labels.");
    return;
  }
  if (hits.length === 0) {
    console.log("Nothing to write.");
    return;
  }

  const kindOf = await categoryKindLookup();
  const months = new Set<string>();

  for (const hit of hits) {
    const ref = collections.txn().doc(hit.id);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const before = snapshot.data() as Txn | undefined;
      if (!snapshot.exists || !before || before.deletedAt) return;

      const merchantRaw = hit.rule.label;
      const after: Txn = {
        ...before,
        merchantRaw,
        merchantNorm: normalizeMerchant(merchantRaw),
        merchantTokens: merchantTokens(merchantRaw),
        categoryId: hit.rule.categoryId,
        categorySource: "rule",
        updatedAt: Timestamp.now(),
      };

      applyStats(transaction, before.yearMonth, contributionOf(before, kindOf), -1);
      applyStats(transaction, after.yearMonth, contributionOf(after, kindOf), 1);
      transaction.set(ref, after);
      transaction.set(collections.audit().doc(), {
        actor: "script:recurring-debits",
        action: "txn.relabel",
        txnId: hit.id,
        before: { categoryId: before.categoryId, merchantRaw: before.merchantRaw },
        after: { categoryId: after.categoryId, merchantRaw: after.merchantRaw },
        at: Timestamp.now(),
      });
    });
    months.add(hit.txn.yearMonth);
  }

  console.log(`relabelled ${hits.length} rows`);
  console.log("recomputing the affected months from the ledger");
  for (const month of [...months].sort()) {
    const stats = await recomputeMonth(month);
    console.log(
      `  ${month}  ${String(stats.txnCount).padStart(4)} txns  ` +
        `loan ${rupees(stats.byCategory.loan ?? 0).padStart(13)}  ` +
        `insurance ${rupees(stats.byCategory.insurance ?? 0)}`,
    );
  }
}

main().catch((error) => {
  console.error("Recurring debit sync failed:", error);
  process.exitCode = 1;
});
