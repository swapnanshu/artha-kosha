import type { Timestamp } from "firebase-admin/firestore";

/** Money is always integer paise: ₹1,249.50 -> 124950. */
export type Paise = number;

export type Direction = "debit" | "credit";

export type PaymentMode =
  | "upi"
  | "credit_card"
  | "debit_card"
  | "netbanking"
  | "imps_neft"
  | "cash"
  | "wallet"
  | "auto_debit"
  | "other";

export type CategorySource = "rule" | "manual" | "default";

/**
 * One card cycle settled by a payment whose alert named no card. A bill paid
 * through an aggregator arrives as a bare bank debit, so the link has to be
 * recorded rather than re-derived: only the owner knows which statement it
 * cleared. The document id is `${accountId}_${cycleStart}`, which makes a cycle
 * payable exactly once.
 */
export interface CardPayment {
  accountId: string;
  /** The statement date that opened the cycle, 'YYYY-MM-DD' in IST. */
  cycleStart: string;
  amountPaise: Paise;
  paidOn: Timestamp;
  /** The bank row that carried the money, when the ledger saw it. */
  paymentTxnId: string | null;
  /** What that row was before it became a card-bill transfer. */
  previous: {
    categoryId: string | null;
    categorySource: CategorySource;
  } | null;
  source: "assigned" | "matched";
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type ParseStatus = "parsed" | "parsed_incomplete" | "unparsed" | "manual" | "ignored";

export type SourceKind = "gmail" | "sms";

export interface Txn {
  occurredAt: Timestamp;
  /** '2026-11', computed in Asia/Kolkata on the server only. */
  yearMonth: string;
  amountPaise: Paise;
  direction: Direction;
  categoryId: string | null;
  accountId: string | null;
  merchantRaw: string | null;
  merchantNorm: string | null;
  merchantTokens: string[];
  /** True when the owner typed the name; missing means a bank alert named it. */
  merchantManual?: boolean;
  paymentMode: PaymentMode;
  last4: string | null;
  referenceId: string | null;
  isInternalTransfer: boolean;
  transferGroupId: string | null;
  isInvestment: boolean;
  categorySource: CategorySource;
  notes: string | null;
  /** Empty for a normal row; 2+ lines once split. They sum to amountPaise. */
  splits: TxnSplitLine[];
  alertIds: string[];
  alertCount: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  deletedAt: Timestamp | null;
}

/**
 * Split lines live inside the txn document, not in a subcollection, so the row
 * and its category breakdown are written in one atomic operation.
 */
export interface TxnSplitLine {
  amountPaise: Paise;
  categoryId: string;
  notes: string | null;
}

export interface MonthStats {
  inflowPaise: Paise;
  /** Debit that is not an investment. */
  outflowLivingPaise: Paise;
  outflowInvestmentPaise: Paise;
  /** Keyed by categoryId; 'uncategorised' is a real key, never a null case. */
  byCategory: Record<string, Paise>;
  byMode: Record<string, Paise>;
  /**
   * Signed paise per account: credits − debits. Includes internal transfers
   * (both sides, so one account goes positive and the other negative) and
   * excludes deleted rows. A row with no account lands under 'unassigned'.
   */
  byAccount: Record<string, Paise>;
  txnCount: number;
  /** null means the counters are known to be stale; run Recalculate. */
  recomputedAt: Timestamp | null;
}

export interface Source {
  kind: SourceKind;
  label: string;
  identifier: string;
  isActive: boolean;
  cursor: { internalDateMs: number; messageId: string | null } | null;
  backfill: {
    /** Frozen at first connect: 'after:<ms> from:(<sender allowlist>)'. */
    query: string;
    /** A Gmail nextPageToken is only valid together with `query`. */
    pageToken: string | null;
    done: boolean;
    startedAt: Timestamp;
    completedAt: Timestamp | null;
    messagesSeen: number;
  } | null;
  gmail: {
    refreshTokenEnc: string;
    iv: string;
    tag: string;
    scope: string;
    connectedAt: Timestamp;
  } | null;
  lastSyncedAt: Timestamp | null;
  lastError: string | null;
}

export interface RawAlert {
  sourceId: string;
  externalId: string;
  from: string | null;
  /** Kept so a reparse sees exactly what the first parse saw. */
  subject?: string | null;
  receivedAt: Timestamp;
  /** Immutable, capped at 4 KB. */
  body: string;
  parseStatus: ParseStatus;
  confidence: number;
  templateId: string | null;
  templateVersion: number | null;
  candidate: {
    amountPaise: number | null;
    direction: Direction | null;
    merchantRaw: string | null;
    last4: string | null;
  } | null;
  txnId: string | null;
  reviewedAt: Timestamp | null;
}

export type AccountKind = "bank" | "wallet" | "credit_card" | "debit_card" | "cash";

export interface Account {
  name: string;
  kind: AccountKind;
  institution: string | null;
  last4: string | null;
  /** Drives the utilisation gauge on Accounts and the dashboard cards panel. */
  creditLimitPaise: Paise | null;
  statementDay: number | null;
  /**
   * Days the issuer allows to pay after the statement (a length, never a day of
   * the month): statement on the 3rd with 20 days to pay is due on the 23rd.
   */
  paymentDays: number | null;
  isActive: boolean;
  /**
   * The newest stated balance, mirrored from `balanceAnchors` so a page can read
   * it without a second query. Null means the account has never been reconciled.
   */
  openingBalancePaise: Paise | null;
  openingBalanceAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * "The balance was X at this instant." Anchors are a log, never edited: a new
 * statement or a reconcile adds one and the newest per account wins. The
 * instant is the start of an IST month, and the anchor month's own movements
 * count towards the derived balance because they all happened after it.
 */
export interface BalanceAnchor {
  accountId: string;
  balancePaise: Paise;
  /** Start of the IST month the anchor is effective from. */
  at: Timestamp;
  source: "statement" | "manual";
  note: string | null;
  createdAt: Timestamp;
}

export type CategoryKind = "expense" | "income" | "transfer" | "investment" | "uncategorised";

export interface Category {
  name: string;
  slug: string;
  kind: CategoryKind;
  color: string;
  sortOrder: number;
  isSystem: boolean;
  /**
   * Archived categories disappear from pickers but still resolve their name on
   * old rows and still count in the monthly totals. Absent means active.
   */
  isArchived?: boolean;
}

export interface MerchantRule {
  /** Normalized token, e.g. 'swiggy'. */
  token: string;
  categoryId: string | null;
  accountId: string | null;
  autoApply: boolean;
  hitCount: number;
  lastUsedAt: Timestamp | null;
}

export interface IngestRun {
  kind: "gmail" | "sms" | "backup" | "reparse";
  sourceId: string | null;
  fetched: number;
  created: number;
  merged: number;
  failed: number;
  messagesSeen: number;
  error: string | null;
  durationMs: number;
  startedAt: Timestamp;
}

/**
 * One Firestore-native snapshot. `running` is written before the first doc and
 * replaced at the end, so an interrupted run is visible rather than invisible.
 */
export type BackupKind = "daily" | "weekly" | "monthly" | "manual";
export type BackupStatus = "running" | "complete" | "partial";

export interface Backup {
  kind: BackupKind;
  status: BackupStatus;
  createdAt: Timestamp;
  finishedAt: Timestamp | null;
  docCount: number;
  docCounts: Record<string, number>;
  chunkCount: number;
  bytes: number;
  includesRawAlerts: boolean;
  error: string | null;
  durationMs: number;
}

export interface AuditEntry {
  actor: string;
  action: string;
  txnId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  at: Timestamp;
}

/**
 * One document per (amount, direction, IST day). The transaction reads the
 * neighbouring days, so a Gmail alert and an SMS about the same payment merge
 * into one ledger row instead of double counting.
 */
export interface DedupeKey {
  txnId: string;
  amountPaise: number;
  direction: Direction;
  last4: string | null;
  merchantNorm: string | null;
  createdAt?: Timestamp;
}

/**
 * A standing mandate such as a NACH home-loan EMI. The bank email names no
 * payee, so the label, category and expected amount live here and are matched
 * on every later debit. `tolerancePercent` absorbs a floating-rate revision,
 * and ingest adopts each matched amount as the new expectation.
 */
export interface RecurringDebit {
  label: string;
  categoryId: string;
  accountId: string | null;
  direction: Direction;
  amountPaise: Paise;
  tolerancePercent: number;
  /** Expected debit day in IST; null matches any day. */
  dayOfMonth: number | null;
  dayTolerance: number;
  /** Lowercase fragment of the sender, e.g. "sbi". */
  senderPattern: string | null;
  /** Restrict to one payment channel, e.g. a NACH auto debit. */
  paymentMode: PaymentMode | null;
  isActive: boolean;
  hitCount: number;
  lastMatchedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** A sender the owner never wants in the review queue again. */
export interface IgnoredSender {
  /** Normalised sender identity, also the document id. */
  sender: string;
  label: string;
  hitCount: number;
  createdAt: Timestamp;
  lastUsedAt: Timestamp;
}

/** The doc id for an alert: deterministic, so `create()` is the idempotency lock. */
export function alertDocId(sourceId: string, externalId: string): string {
  return `${sourceId}_${externalId}`;
}
