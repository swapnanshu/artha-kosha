import "server-only";
import type { CollectionReference, Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import type {
  Account,
  AuditEntry,
  Backup,
  BalanceAnchor,
  CardPayment,
  Category,
  DedupeKey,
  IngestRun,
  MerchantRule,
  MonthStats,
  RawAlert,
  Source,
  Txn,
  IgnoredSender,
  RecurringDebit,
} from "@/lib/types";

function col<T>(db: Firestore, path: string): CollectionReference<T> {
  return db.collection(path) as CollectionReference<T>;
}

export const collections = {
  sources: () => col<Source>(adminDb(), "sources"),
  accounts: () => col<Account>(adminDb(), "accounts"),
  categories: () => col<Category>(adminDb(), "categories"),
  merchantRules: () => col<MerchantRule>(adminDb(), "merchantRules"),
  txn: () => col<Txn>(adminDb(), "txn"),
  rawAlerts: () => col<RawAlert>(adminDb(), "rawAlerts"),
  dedupeKeys: () => col<DedupeKey>(adminDb(), "dedupeKeys"),
  statsMonths: () => col<MonthStats>(adminDb(), "stats_months"),
  ingestRuns: () => col<IngestRun>(adminDb(), "ingestRuns"),
  audit: () => col<AuditEntry>(adminDb(), "audit"),
  cardPayments: () => col<CardPayment>(adminDb(), "cardPayments"),
  recurringDebits: () => col<RecurringDebit>(adminDb(), "recurringDebits"),
  ignoredSenders: () => col<IgnoredSender>(adminDb(), "ignoredSenders"),
  backups: () => col<Backup>(adminDb(), "backups"),
  balanceAnchors: () => col<BalanceAnchor>(adminDb(), "balanceAnchors"),
} as const;
