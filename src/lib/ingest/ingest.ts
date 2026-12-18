import "server-only";
import {
  FieldValue,
  Timestamp,
  type DocumentSnapshot,
  type Query,
} from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firestore/collections";
import { applyStats, categoryKindLookup, contributionOf, type CategoryKindLookup } from "@/lib/firestore/stats";
import { istDayParts, yearMonthInIst } from "@/lib/dates";
import { applyMerchantAlias, merchantRuleKey, merchantTokens, normalizeMerchant, pickBetterMerchant } from "@/lib/merchant";
import { alertDocId, type Account, type AccountKind, type Category, type Direction, type MerchantRule, type PaymentMode, type RawAlert, type Source, type Txn } from "@/lib/types";
import { parseAlert, senderTemplate, type ParsedAlert } from "@/lib/ingest/parse";
import { ignoredSenderKeys, matchRecurringDebit, type RecurringRule } from "@/lib/ingest/recurring";
import type { IgnoredSender, RecurringDebit } from "@/lib/types";
import {
  dayIndex,
  dedupeKeysFor,
  merchantsCompatible,
  sameDedupeEvent,
  type DedupeDoc,
} from "@/lib/dedupe";

export const CARD_BILL_CATEGORY = "card-bill";
export const SELF_TRANSFER_CATEGORY = "self-transfer";
export const SMS_SOURCE_ID = "sms-phone";

export type IngestOutcome = "created" | "merged" | "review" | "ignored" | "duplicate";
export type IngestKind = "gmail" | "sms";

export interface IngestInput {
  sourceId: string;
  kind: IngestKind;
  externalId: string;
  from: string | null;
  subject: string | null;
  body: string;
  receivedAt: Date;
}

export interface IngestResult {
  outcome: IngestOutcome;
  txnId: string | null;
}

export interface IngestContext {
  accounts: Array<Account & { id: string }>;
  categories: Map<string, Category>;
  rules: Array<MerchantRule & { id: string }>;
  /** Standing NACH mandates: an email that names no payee still gets a name. */
  recurring: RecurringRule[];
  /** Senders the owner has told us never to surface again. */
  ignoredSenders: Set<string>;
  kindOf: CategoryKindLookup;
}

export async function loadIngestContext(): Promise<IngestContext> {
  const db = adminDb();
  const [accountSnapshot, categorySnapshot, ruleSnapshot, recurringSnapshot, ignoredSnapshot] =
    await Promise.all([
      db.collection("accounts").where("isActive", "==", true).get(),
      collections.categories().get(),
      collections.merchantRules().limit(500).get(),
      collections.recurringDebits().get(),
      collections.ignoredSenders().limit(500).get(),
    ]);

  const categories = new Map<string, Category>();
  for (const doc of categorySnapshot.docs) categories.set(doc.id, doc.data());

  const rules = ruleSnapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
  const recurring = recurringSnapshot.docs.map(
    (doc) => ({ ...(doc.data() as RecurringDebit), id: doc.id }) as RecurringRule,
  );
  const ignoredSenders = new Set(
    ignoredSnapshot.docs.map((doc) => (doc.data() as IgnoredSender).sender),
  );

  return {
    accounts: accountSnapshot.docs.map((doc) => ({ ...(doc.data() as Account), id: doc.id })),
    categories,
    rules,
    recurring,
    ignoredSenders,
    kindOf: await categoryKindLookup(),
  };
}

/** The parts of an alert that choose an account; stored rows carry both too. */
export interface AccountHint {
  last4: string | null;
  paymentMode: PaymentMode;
}

/**
 * A card spend and a card settlement both name a card, and a debit card shares
 * its number with the account behind it, so the mode decides which record it is.
 */
function kindFitsMode(kind: AccountKind, mode: PaymentMode): boolean {
  if (mode === "credit_card") return kind === "credit_card";
  if (mode === "debit_card") return kind === "debit_card";
  return kind !== "credit_card" && kind !== "debit_card";
}

/**
 * The card/bank that moved the money. A last-4 match wins; otherwise the
 * sender's institution plus the payment mode picks the account of that kind.
 */
export function resolveAccount(parsed: AccountHint, from: string | null, ctx: IngestContext) {
  const institution = senderTemplate(from).institution;

  if (parsed.last4) {
    const matches = ctx.accounts.filter((account) => account.last4 === parsed.last4);
    if (matches.length === 1) return matches[0] ?? null;
    if (matches.length > 1) {
      const byKind = matches.find((account) => kindFitsMode(account.kind, parsed.paymentMode));
      return byKind ?? matches[0] ?? null;
    }
    // The alert names a card/account we do not track. Guessing another account
    // at the same bank would file the spend under the wrong card (an Axis
    // savings debit landing on the Axis credit card), so leave it unassigned.
    return null;
  }

  if (institution) {
    const sameInstitution = ctx.accounts.filter((account) =>
      account.institution?.toLowerCase().includes(institution.toLowerCase()),
    );
    const byInstitution = sameInstitution.filter((account) =>
      kindFitsMode(account.kind, parsed.paymentMode),
    );
    if (byInstitution.length === 1) return byInstitution[0] ?? null;
    if (byInstitution.length > 1) {
      // Two accounts at one bank and no last-4: only an exact kind match is
      // safe, because guessing would misattribute someone's spending.
      const exact = byInstitution.filter((account) => account.kind === parsed.paymentMode);
      return exact.length === 1 ? (exact[0] ?? null) : null;
    }
    // Nothing fits the mode, but the sender names one institution and only one
    // account lives there: an RBL "payment received" prints neither a card nor
    // an account, and that card is the only thing the alert can refer to.
    if (sameInstitution.length === 1) return sameInstitution[0] ?? null;
  }

  return null;
}

const KEYWORDS: Array<[RegExp, string]> = [
  [/swiggy|zomato|dominos|pizza|restaurant|cafe|bakery|eatery|food/i, "dining"],
  [/bigbasket|blinkit|zepto|dmart|grofers|instamart|kirana|supermarket|grocer/i, "groceries"],
  [/uber|ola|rapido|irctc|makemytrip|goibibo|redbus|indigo|airindia|hotel|travel/i, "travel"],
  [/petrol|fuel|hpcl|iocl|bpcl|indianoil|shell/i, "fuel"],
  [/electricity|water bill|broadband|airtel|jio|vodafone|act fiber|gas bill|recharge|dth/i, "utilities"],
  [/amazon|flipkart|myntra|ajio|meesho|nykaa|decathlon|croma|reliance digital/i, "shopping"],
  [/apollo|pharmacy|hospital|clinic|medplus|diagnostic|1mg|pharmeasy|doctor/i, "healthcare"],
  [/rent|landlord|housing society|maintenance/i, "rent"],
  // A payee that names the product beats the generic "loan" rule below.
  [/home loan|housing loan|loan emi|idbi loan/i, "loan"],
  [/insurance|premium|policy renewal/i, "insurance"],
  [/emi|loan|bajaj finance|hdb financial/i, "emis"],
  [/salary|payroll|stipend/i, "salary"],
  [/refund|cashback|reversal/i, "cashback"],
  [/zerodha|groww|upstox|mutual fund|\bsip\b|smallcase|kuvera|indmoney/i, "investments"],
];

export interface CategoryChoice {
  categoryId: string | null;
  source: "rule" | "default";
}

/**
 * Order matters: a transfer is structural, not a spending choice, so it wins
 * over any merchant rule. Then a rule the owner taught us, then keywords.
 */
export function resolveCategory(parsed: ParsedAlert, ctx: IngestContext): CategoryChoice {
  if (parsed.isCardBillPayment && ctx.categories.has(CARD_BILL_CATEGORY)) {
    return { categoryId: CARD_BILL_CATEGORY, source: "rule" };
  }
  if (parsed.isSelfTransfer && ctx.categories.has(SELF_TRANSFER_CATEGORY)) {
    return { categoryId: SELF_TRANSFER_CATEGORY, source: "rule" };
  }

  const normalised = normalizeMerchant(parsed.merchantRaw);
  if (normalised) {
    const ruleKey = merchantRuleKey(normalised);
    const exact = ctx.rules.find((rule) => rule.id === ruleKey);
    if (exact?.categoryId && exact.autoApply) {
      return { categoryId: exact.categoryId, source: "rule" };
    }

    // Longest matching learnt token: "amazon pay" beats "amazon".
    const learnt = ctx.rules
      .filter(
        (rule) =>
          rule.autoApply &&
          rule.categoryId &&
          rule.token.length >= 3 &&
          normalised.includes(rule.token),
      )
      .sort((a, b) => b.token.length - a.token.length)[0];
    if (learnt?.categoryId) return { categoryId: learnt.categoryId, source: "rule" };
  }

  if (parsed.merchantRaw) {
    for (const [pattern, slug] of KEYWORDS) {
      if (pattern.test(parsed.merchantRaw) && ctx.categories.has(slug)) {
        return { categoryId: slug, source: "default" };
      }
    }
  }

  return { categoryId: null, source: "default" };
}

function serverNow(): Timestamp {
  return FieldValue.serverTimestamp() as unknown as Timestamp;
}

function alertCandidate(parsed: ParsedAlert) {
  return {
    amountPaise: parsed.amountPaise,
    direction: parsed.direction,
    merchantRaw: parsed.merchantRaw,
    last4: parsed.last4,
  };
}

/** The alert fields that are a pure function of the parse. */
function parsedFields(parsed: ParsedAlert): Partial<RawAlert> {
  return {
    parseStatus: parsed.parseStatus,
    confidence: parsed.confidence,
    templateId: parsed.templateId,
    templateVersion: parsed.templateVersion,
    candidate: alertCandidate(parsed),
  };
}

function sameCandidate(a: RawAlert["candidate"], b: RawAlert["candidate"]): boolean {
  if (!a || !b) return a === b;
  return (
    a.amountPaise === b.amountPaise &&
    a.direction === b.direction &&
    (a.merchantRaw ?? null) === (b.merchantRaw ?? null) &&
    (a.last4 ?? null) === (b.last4 ?? null)
  );
}

/** Two instants on the same IST calendar day, whatever their exact time. */
function sameIstDay(a: Date, b: Date): boolean {
  const left = istDayParts(a);
  const right = istDayParts(b);
  return left.year === right.year && left.month === right.month && left.day === right.day;
}

/**
 * A shared UTR/RRN names the payment itself, so it identifies the row even
 * when the two channels disagree on the amount (a card fee) or arrive a day
 * apart. Index 7 (`referenceId`, `direction`) serves this query.
 */
async function findReferenceMatch(referenceId: string, direction: Direction): Promise<string | null> {
  const snapshot = await collections
    .txn()
    .where("referenceId", "==", referenceId)
    .where("direction", "==", direction)
    .limit(2)
    .get();
  const live = snapshot.docs.find((doc) => !(doc.data() as Txn).deletedAt);
  return live?.id ?? null;
}

export interface IngestOptions {
  /**
   * A reparse owns the alert document it is re-reading: an alert that already
   * exists is refreshed instead of being reported as a duplicate.
   */
  existingAlert?: boolean;
}

/**
 * One alert becomes one ledger row, or joins the row the other channel already
 * created. The whole decision runs in a transaction keyed by a deterministic
 * dedupe document, so a Gmail sync and an SMS arriving together cannot produce
 * two rows for one payment.
 */
export async function ingestAlert(
  input: IngestInput,
  ctx: IngestContext,
  options: IngestOptions = {},
): Promise<IngestResult> {
  const db = adminDb();
  const alertId = alertDocId(input.sourceId, input.externalId);
  const alertRef = collections.rawAlerts().doc(alertId);

  const parsed = parseAlert({
    from: input.from,
    subject: input.subject,
    body: input.body,
    receivedAt: input.receivedAt,
  });

  const ignoredSender = ignoredSenderKeys(input.from).some((key) => ctx.ignoredSenders.has(key));

  const rawAlert: RawAlert = {
    sourceId: input.sourceId,
    externalId: input.externalId,
    from: input.from,
    subject: input.subject,
    receivedAt: Timestamp.fromDate(input.receivedAt),
    body: input.body.slice(0, 4096),
    parseStatus: parsed.parseStatus,
    confidence: parsed.confidence,
    templateId: parsed.templateId,
    templateVersion: parsed.templateVersion,
    candidate: alertCandidate(parsed),
    txnId: null,
    reviewedAt: null,
  };

  // A sender the owner has muted never reaches the queue again, even when a
  // new message from it arrives after the mute was set.
  if (ignoredSender) rawAlert.parseStatus = "ignored";

  // `create()` is the idempotency lock: a re-synced Gmail message is a no-op.
  try {
    await alertRef.create(rawAlert);
  } catch (error) {
    const code = (error as { code?: number | string }).code;
    if (code !== 6 && code !== "6" && code !== "already-exists") throw error;
    if (!options.existingAlert) return { outcome: "duplicate", txnId: null };

    // A reparse re-reads an alert it already owns. A human decision, or a row
    // the alert has already paid for, is never ingested a second time.
    const stored = (await alertRef.get()).data() as RawAlert | undefined;
    if (!stored || stored.txnId) {
      return { outcome: "duplicate", txnId: stored?.txnId ?? null };
    }
    if (stored.parseStatus === "manual" || stored.parseStatus === "ignored") {
      return { outcome: "duplicate", txnId: null };
    }
  }

  if (rawAlert.parseStatus === "ignored") return { outcome: "ignored", txnId: null };
  if (parsed.parseStatus === "unparsed") return { outcome: "review", txnId: null };
  if (parsed.amountPaise === null || parsed.direction === null) {
    return { outcome: "review", txnId: null };
  }

  const occurredAt = parsed.occurredAt ?? input.receivedAt;
  // A NACH debit names neither a payee nor a purpose, so no keyword can tell a
  // home-loan EMI from an insurance premium. A stored mandate can, and it
  // carries the amount window that survives a floating-rate revision.
  const recurring = matchRecurringDebit(
    {
      amountPaise: parsed.amountPaise,
      direction: parsed.direction,
      paymentMode: parsed.paymentMode,
      merchantRaw: parsed.merchantRaw,
    },
    input.from,
    occurredAt,
    ctx.recurring,
  );
  const merchantRaw = applyMerchantAlias(recurring?.label ?? parsed.merchantRaw);
  const account = recurring
    ? (ctx.accounts.find((entry) => entry.id === recurring.accountId) ??
      resolveAccount(parsed, input.from, ctx))
    : resolveAccount(parsed, input.from, ctx);
  const category = recurring
    ? { categoryId: recurring.categoryId, source: "rule" as const }
    : resolveCategory(parsed, ctx);

  const merchantNorm = normalizeMerchant(merchantRaw);
  const candidateDoc: DedupeDoc = {
    txnId: "",
    amountPaise: parsed.amountPaise,
    direction: parsed.direction,
    last4: parsed.last4,
    merchantNorm,
  };

  const lookupKeys = dedupeKeysFor(parsed.amountPaise!, parsed.direction!, occurredAt, merchantNorm, parsed.last4);
  const lookupIds = lookupKeys.map((key) => key.id);
  const eventDay = dayIndex(occurredAt);

  const referenceMatch = parsed.referenceId
    ? await findReferenceMatch(parsed.referenceId, parsed.direction!)
    : null;

  const actor = `ingest:${input.kind}`;
  const newRef = collections.txn().doc();

  return db.runTransaction(async (transaction) => {
    const dedupeRefs = lookupIds.map((id) => collections.dedupeKeys().doc(id));
    const dedupeDocs = await transaction.getAll(...dedupeRefs);

    const softMatches: string[] = [];
    // A key on the event's own day that points to another row is a candidate
    // even when its stored name does not match: a dedupe row keeps the name it
    // was written with, and a name corrected since then (or the bank's two
    // names for one shop) is checked against the live row below.
    const cutNameMatches = new Set<string>();
    for (const [index, snapshot] of dedupeDocs.entries()) {
      if (!snapshot.exists) continue;
      const data = snapshot.data() as DedupeDoc | undefined;
      if (!data?.txnId) continue;
      if (sameDedupeEvent(data, candidateDoc)) {
        if (!softMatches.includes(data.txnId)) softMatches.push(data.txnId);
        continue;
      }
      // The bank cuts an SMS payee to a fixed width, so "WWWYESM" and the
      // mail's "YES MADAM" are one payment. Only a key for the event's own day
      // may offer that, so a repeated amount tomorrow stays separate.
      if (lookupKeys[index]?.day !== eventDay) continue;
      cutNameMatches.add(data.txnId);
    }

    // A hard reference match is considered first, then the soft amount/time
    // candidates, and every candidate is re-read inside the transaction so a
    // decision is never based on a stale row.
    const candidateIds = [
      ...new Set([...(referenceMatch ? [referenceMatch] : []), ...softMatches, ...cutNameMatches]),
    ];
    const matchedSnaps =
      candidateIds.length > 0
        ? await transaction.getAll(...candidateIds.map((id) => collections.txn().doc(id)))
        : [];

    let matchId: string | null = null;
    let before: Txn | null = null;
    for (const snapshot of matchedSnaps) {
      const row = snapshot.data() as Txn | undefined;
      if (!snapshot.exists || !row || row.deletedAt) continue;
      // Two different hard references are two different payments, however
      // close together and whatever the amount says.
      if (row.referenceId && parsed.referenceId && row.referenceId !== parsed.referenceId) continue;
      // A cut name is stronger evidence than the first pass admits, so it also
      // has to be the same IST day on both rows and the same shop as the row's
      // current name: otherwise the same amount on another day, or for another
      // payee, is a second payment that must keep its own row.
      if (!softMatches.includes(snapshot.id) && cutNameMatches.has(snapshot.id)) {
        if (!sameIstDay(row.occurredAt.toDate(), occurredAt)) continue;
        if (!merchantsCompatible(row.merchantNorm, candidateDoc.merchantNorm)) continue;
      }
      matchId = snapshot.id;
      before = row;
      break;
    }

    if (matchId) {
      const mergedInto = matchId;
      const matchedRef = collections.txn().doc(mergedInto);

      if (before && !before.deletedAt) {
        // The two channels name one payment, but not equally well: an SMS says
        // "WWWYESM" where the next day's mail says "YES MADAM". The clearer
        // name wins only when both names are the same shop cut differently, so
        // a name from another payee can never take the row over. A name the
        // owner typed is never replaced.
        // Only a name the owner typed is protected. categorySource turns
        // manual on a category-only edit too, so an alert-backed row stays
        // open to a clearer name from another source.
        const ownerNamed =
          before.merchantManual === true ||
          ((before.alertIds?.length ?? 0) === 0 && before.categorySource === "manual");
        const sameShop = merchantsCompatible(before.merchantNorm, merchantNorm);
        const mergedMerchant = ownerNamed
          ? before.merchantRaw ?? merchantRaw
          : sameShop
            ? pickBetterMerchant(before.merchantRaw, merchantRaw)
            : before.merchantRaw ?? merchantRaw;
        const merchantUpgraded = mergedMerchant !== before.merchantRaw;

        const after: Txn = {
          ...before,
          // Fill gaps from the second channel without overwriting the first.
          accountId: before.accountId ?? account?.id ?? null,
          last4: before.last4 ?? parsed.last4,
          referenceId: before.referenceId ?? parsed.referenceId,
          merchantRaw: mergedMerchant,
          merchantNorm:
            merchantUpgraded || !before.merchantNorm
              ? normalizeMerchant(mergedMerchant)
              : before.merchantNorm,
          merchantTokens:
            merchantUpgraded || !before.merchantTokens?.length
              ? merchantTokens(mergedMerchant)
              : before.merchantTokens,
          alertIds: [...(before.alertIds ?? []), alertId],
          alertCount: (before.alertCount ?? 0) + 1,
          updatedAt: serverNow(),
        };

        // A second channel may teach us the category the first one lacked.
        if (!before.categoryId && category.categoryId) {
          after.categoryId = category.categoryId;
          after.categorySource = category.source;
          after.isInternalTransfer = ctx.kindOf(category.categoryId) === "transfer";
        }

        applyStats(transaction, before.yearMonth, contributionOf(before, ctx.kindOf), -1);
        applyStats(transaction, after.yearMonth, contributionOf(after, ctx.kindOf), 1);

        transaction.set(matchedRef, after);
        transaction.set(
          collections.audit().doc(),
          {
            actor,
            action: "txn.merge",
            txnId: matchId,
            before: {
              amountPaise: before.amountPaise,
              alertCount: before.alertCount ?? 0,
              merchantRaw: before.merchantRaw,
            },
            after: {
              amountPaise: after.amountPaise,
              alertCount: after.alertCount,
              merchantRaw: after.merchantRaw,
            },
            at: serverNow(),
          },
        );
        transaction.set(
          alertRef,
          { txnId: mergedInto, parseStatus: parsed.parseStatus } as unknown as RawAlert,
          { merge: true },
        );

        // The merged row takes over this alert's key slots, so a later copy of
        // the same payment lands on it instead of opening a second row. A key
        // that already belongs to a different row is left untouched.
        dedupeRefs.forEach((ref, index) => {
          const data = dedupeDocs[index]?.data() as DedupeDoc | undefined;
          if (data?.txnId && data.txnId !== mergedInto) return;
          transaction.set(ref, { ...candidateDoc, txnId: mergedInto });
        });

        return { outcome: "merged" as IngestOutcome, txnId: mergedInto };
      }
    }

    const kind = ctx.kindOf(category.categoryId);
    const txn: Txn = {
      occurredAt: Timestamp.fromDate(occurredAt),
      yearMonth: yearMonthInIst(occurredAt),
      amountPaise: parsed.amountPaise!,
      direction: parsed.direction!,
      categoryId: category.categoryId,
      accountId: account?.id ?? null,
      merchantRaw,
      merchantNorm,
      merchantTokens: merchantTokens(merchantRaw),
      merchantManual: false,
      paymentMode: parsed.paymentMode,
      last4: parsed.last4,
      referenceId: parsed.referenceId,
      isInternalTransfer: kind === "transfer",
      transferGroupId: null,
      isInvestment: kind === "investment",
      categorySource: category.source,
      notes: null,
      splits: [],
      alertIds: [alertId],
      alertCount: 1,
      createdAt: serverNow(),
      updatedAt: serverNow(),
      deletedAt: null,
    };

    transaction.set(newRef, txn);
    if (recurring) {
      // Adopt the amount that just matched: next month's revised EMI is the
      // current expectation, and the window moves with it.
      transaction.set(
        collections.recurringDebits().doc(recurring.id),
        {
          amountPaise: txn.amountPaise,
          hitCount: FieldValue.increment(1),
          lastMatchedAt: serverNow(),
          updatedAt: serverNow(),
        },
        { merge: true },
      );
    }
    applyStats(transaction, txn.yearMonth, contributionOf(txn, ctx.kindOf), 1);
    transaction.set(
      collections.audit().doc(),
      {
        actor,
        action: "txn.ingest",
        txnId: newRef.id,
        before: null,
        after: { amountPaise: txn.amountPaise, direction: txn.direction, month: txn.yearMonth },
        at: serverNow(),
      },
    );
    transaction.set(alertRef, { txnId: newRef.id } as unknown as RawAlert, { merge: true });

    for (const ref of dedupeRefs) {
      transaction.set(ref, { ...candidateDoc, txnId: newRef.id });
    }

    return { outcome: "created" as IngestOutcome, txnId: newRef.id };
  }).then(async (result) => {
    // Pairing is an enrichment: a missing index or a slow query must never
    // fail an ingest that already committed its row and counters.
    if (result.txnId) {
      try {
        await tryPairTransfer(result.txnId, ctx, actor);
      } catch (error) {
        console.error("[ingest] transfer pairing deferred", error);
      }
    }
    return result;
  });
}

/**
 * Internal move or card-bill settlement: two rows, opposite directions, same
 * amount, different accounts. Both are re-categorised as transfers, which
 * removes them from inflow/outflow and from the category breakdown.
 */
export async function tryPairTransfer(
  txnId: string,
  ctx: IngestContext,
  actor: string,
): Promise<string | null> {
  const db = adminDb();
  const ref = collections.txn().doc(txnId);

  const snapshot = await ref.get();
  const txn = snapshot.data() as Txn | undefined;
  if (!snapshot.exists || !txn || txn.deletedAt || txn.transferGroupId) return null;
  if (!txn.accountId || txn.amountPaise <= 0) return null;

  const account = ctx.accounts.find((entry) => entry.id === txn.accountId);
  const windowMs = 5 * 24 * 60 * 60 * 1000;
  const start = Timestamp.fromMillis(txn.occurredAt.toMillis() - windowMs);
  const end = Timestamp.fromMillis(txn.occurredAt.toMillis() + windowMs);

  const candidates = await collections
    .txn()
    .where("amountPaise", "==", txn.amountPaise)
    .where("direction", "==", txn.direction === "debit" ? "credit" : "debit")
    .where("occurredAt", ">=", start)
    .where("occurredAt", "<=", end)
    .limit(20)
    .get();

  const counterpart = candidates.docs
    .map((doc) => ({ ...(doc.data() as Txn), id: doc.id }))
    .find((row) => {
      if (row.deletedAt || row.transferGroupId) return false;
      if (!row.accountId || row.accountId === txn.accountId) return false;
      const other = ctx.accounts.find((entry) => entry.id === row.accountId);
      if (!other) return false;
      // A pair is only safe when a card is involved or the alert itself said
      // "bill payment"/"self transfer". Two unrelated ₹500 rows must not merge.
      const cardInvolved = account?.kind === "credit_card" || other.kind === "credit_card";
      // Two cards cannot settle each other: a bill is a bank debit against a
      // card credit. Without this, any two equal amounts where one side was a
      // card became a "bill payment", which is how two unrelated ₹2 token
      // charges got paired.
      const bothCards = account?.kind === "credit_card" && other.kind === "credit_card";
      if (bothCards) return false;
      const signal = txn.isInternalTransfer || row.isInternalTransfer;
      return cardInvolved || signal;
    });

  if (!counterpart) return null;

  const counterpartAccount = ctx.accounts.find((entry) => entry.id === counterpart.accountId);
  const bothCards = account?.kind === "credit_card" && counterpartAccount?.kind === "credit_card";
  const targetCategory =
    account?.kind === "credit_card" || counterpartAccount?.kind === "credit_card" || bothCards
      ? CARD_BILL_CATEGORY
      : SELF_TRANSFER_CATEGORY;
  const categoryId = ctx.categories.has(targetCategory) ? targetCategory : null;
  if (!categoryId) return null;

  const groupId = `tg_${txnId}`;
  const counterpartRef = collections.txn().doc(counterpart.id);

  return db.runTransaction(async (transaction) => {
    const [aSnap, bSnap] = await transaction.getAll(ref, counterpartRef);
    if (!aSnap || !bSnap) return null;
    const a = aSnap.data() as Txn | undefined;
    const b = bSnap.data() as Txn | undefined;
    if (!a || !b || a.transferGroupId || b.transferGroupId) return null;

    const aAfter: Txn = {
      ...a,
      categoryId,
      categorySource: "rule",
      isInternalTransfer: true,
      transferGroupId: groupId,
      updatedAt: serverNow(),
    };
    const bAfter: Txn = {
      ...b,
      categoryId,
      categorySource: "rule",
      isInternalTransfer: true,
      transferGroupId: groupId,
      updatedAt: serverNow(),
    };

    applyStats(transaction, a.yearMonth, contributionOf(a, ctx.kindOf), -1);
    applyStats(transaction, aAfter.yearMonth, contributionOf(aAfter, ctx.kindOf), 1);
    applyStats(transaction, b.yearMonth, contributionOf(b, ctx.kindOf), -1);
    applyStats(transaction, bAfter.yearMonth, contributionOf(bAfter, ctx.kindOf), 1);

    transaction.set(ref, aAfter);
    transaction.set(counterpartRef, bAfter);
    transaction.set(collections.audit().doc(), {
      actor,
      action: "txn.transfer_pair",
      txnId,
      before: null,
      after: { groupId, counterpartId: counterpart.id, categoryId },
      at: serverNow(),
    });

    return groupId;
  });
}

/** The SMS source is created lazily so the webhook works before any UI visit. */
export async function ensureSmsSource(): Promise<Source> {
  const ref = collections.sources().doc(SMS_SOURCE_ID);
  const snapshot = await ref.get();
  if (snapshot.exists) return snapshot.data() as Source;

  const source: Source = {
    kind: "sms",
    label: "Phone SMS",
    identifier: SMS_SOURCE_ID,
    isActive: true,
    cursor: null,
    backfill: null,
    gmail: null,
    lastSyncedAt: null,
    lastError: null,
  };
  await ref.set(source, { merge: true });
  return source;
}

export interface ReparseSummary {
  scanned: number;
  changed: number;
  created: number;
  failed: number;
  /** True once the scan reached the end of the queue; false means call again. */
  complete: boolean;
}

/** Bounded work per call: the route has 60 s, and one call may not finish. */
const REPARSE_PAGE = 100;
const REPARSE_SCAN_CAP = 1000;
const REPARSE_BUDGET_MS = 45_000;

/**
 * Replays the stored alert bodies through the current parser. Only messages the
 * owner has not decided on and that carry no ledger row are touched, so a
 * reparse can add money to the ledger but never rewrite a posted row.
 *
 * An alert whose parse does not change stays in the queue. A single page would
 * therefore hand back the same first `limit` messages on every call and never
 * reach what sits behind them, so the scan walks past unchanged alerts and stops
 * only when it has changed `limit` of them, has looked at REPARSE_SCAN_CAP
 * messages, or is close to the route's timeout.
 */
export async function reparseAlerts(limit = 100): Promise<ReparseSummary> {
  const summary: ReparseSummary = { scanned: 0, changed: 0, created: 0, failed: 0, complete: false };
  const ctx = await loadIngestContext();
  const startedAt = Date.now();
  let cursor: DocumentSnapshot | null = null;

  while (
    summary.changed < limit &&
    summary.scanned < REPARSE_SCAN_CAP &&
    Date.now() - startedAt < REPARSE_BUDGET_MS
  ) {
    let query: Query = collections
      .rawAlerts()
      .where("parseStatus", "in", ["parsed_incomplete", "unparsed"])
      .orderBy("receivedAt", "asc")
      .limit(REPARSE_PAGE);
    if (cursor) query = query.startAfter(cursor);

    const snapshot = await query.get();
    if (snapshot.empty) {
      summary.complete = true;
      break;
    }

    for (const doc of snapshot.docs) {
      summary.scanned += 1;
      const alert = doc.data();
      const receivedAt = alert.receivedAt.toDate();
      const parsed = parseAlert({
        from: alert.from,
        subject: alert.subject ?? null,
        body: alert.body,
        receivedAt,
      });

      const unchanged =
        parsed.parseStatus === alert.parseStatus &&
        parsed.templateVersion === (alert.templateVersion ?? 0) &&
        sameCandidate(alertCandidate(parsed), alert.candidate);
      if (unchanged) continue;

      try {
        const result = await ingestAlert(
          {
            sourceId: alert.sourceId,
            kind: alert.sourceId === SMS_SOURCE_ID ? "sms" : "gmail",
            externalId: alert.externalId,
            from: alert.from,
            subject: alert.subject ?? null,
            body: alert.body,
            receivedAt,
          },
          ctx,
          { existingAlert: true },
        );
        await doc.ref.set(parsedFields(parsed), { merge: true });
        summary.changed += 1;
        if (result.outcome === "created") summary.created += 1;
      } catch (error) {
        summary.failed += 1;
        console.error(`[reparse] alert ${doc.id} failed`, error);
      }
    }

    cursor = snapshot.docs[snapshot.docs.length - 1] ?? cursor;
    if (snapshot.size < REPARSE_PAGE) {
      summary.complete = true;
      break;
    }
  }

  return summary;
}
