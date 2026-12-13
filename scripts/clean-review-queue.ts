/**
 * Clear the obvious rows out of the review queue, in bulk.
 *
 *   bun run clean:queue --dry-run   # show what each rule would dismiss
 *   bun run clean:queue --apply     # mark those rows ignored
 *
 * A rule is a sender match plus a subject match. The KEEP rules (statements,
 * bill notices, real money movement) are reported but never dismissed. Rows
 * from a rule you do not pass are left exactly as they are.
 */
import type { Query, QuerySnapshot } from "firebase-admin/firestore";
import { loadLocalEnv } from "./lib/local-env";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dryRun = args.includes("--dry-run") || !apply;
const only = args.filter((arg) => /^--rule=/.test(arg)).map((arg) => arg.slice("--rule=".length));

type Rule = {
  name: string;
  why: string;
  from: RegExp;
  subject?: RegExp;
};

const RULES: Rule[] = [
  {
    name: "offers-senders",
    why: "Offers mailboxes (offers@ and offers-… at any domain)",
    from: /(^|[<"\s])"?offers[-.+a-z0-9]*@/i,
  },
  {
    name: "amazonpay-reminder",
    why: "Amazon Pay payment reminders",
    from: /amazonpay\.in/i,
    subject: /payment reminder/i,
  },
  {
    name: "cred-bill-due",
    why: "CRED credit card due-date reminders",
    from: /@cred\.club/i,
    subject: /bill is due|pay now|minimum due|due date/i,
  },
  {
    name: "cred-statements",
    why: "CRED statement and bill mails (the bank sends the real statement)",
    from: /@cred\.club/i,
    subject: /statement|new bill|bill for your|bill generated/i,
  },
  {
    name: "cred-marketing",
    why: "CRED marketing mail",
    from: /@cred\.club/i,
    subject: /payback|benefits attached|worth less|family tradition|financial discipline|creditworthy|unlocked|perks are changing/i,
  },
  {
    name: "google-alerts",
    why: "Google Alerts digests (no money)",
    from: /googlealerts-noreply@google\.com/i,
  },
  {
    name: "icici-marketing",
    why: "ICICI Bank offers (no money)",
    from: /@custcomm\.icicibank\.com|@customercomm\.icicibank\.com/i,
  },
  {
    name: "indusind-marketing",
    why: "IndusInd card offers (no money)",
    from: /creditcards@indusind\.com|cmdnoreply@indusind\.com/i,
  },
  {
    name: "indusind-notice",
    why: "IndusInd net banking notice",
    from: /indusind_bank@indusind\.com/i,
    subject: /net banking platform/i,
  },
  {
    name: "amazonpay-news",
    why: "Amazon Pay news",
    from: /pay-news@amazonpay\.in/i,
  },
  {
    name: "axis-statements",
    why: "Axis Bank statements (kept: statement reader)",
    from: /statements@axisbank\.com/i,
  },
  {
    name: "axis-payment-advice",
    why: "Axis Bank payment advice (kept: real money movement)",
    from: /straight2axis@axisbank\.com/i,
  },
  {
    name: "indusind-transaction",
    why: "IndusInd transaction alerts (kept: real card spends)",
    from: /transactionalert@indusind\.com/i,
  },
  {
    name: "bank-replies",
    why: "Bank support thread replies",
    from: /noreply@rbl\.bank\.in|customercare@sbicard\.com/i,
  },
];

loadLocalEnv();

const { FieldPath, Timestamp } = await import("firebase-admin/firestore");
const { collections } = await import("@/lib/firestore/collections");
const { adminDb } = await import("@/lib/firebase/admin");

const STATUSES = ["parsed_incomplete", "unparsed"];
const SOURCE = "gmail-secondary";
/** Rules whose rows stay: statements, bill notices and real money movement. */
const KEEP = new Set(["axis-statements", "axis-payment-advice", "indusind-transaction"]);

interface Row {
  id: string;
  from: string;
  subject: string;
}

const rows: Row[] = [];
let cursor: { ms: number; id: string } | null = null;

for (let page = 0; page < 60; page += 1) {
  const ordered: Query = collections
    .rawAlerts()
    .where("parseStatus", "in", STATUSES)
    .where("sourceId", "==", SOURCE)
    .orderBy("receivedAt", "desc")
    .orderBy(FieldPath.documentId(), "desc")
    .limit(100);
  const paged: Query = cursor ? ordered.startAfter(Timestamp.fromMillis(cursor.ms), cursor.id) : ordered;
  const snapshot: QuerySnapshot = await paged.get();
  for (const doc of snapshot.docs) {
    const data = doc.data() as { from?: string | null; subject?: string | null };
    rows.push({
      id: doc.id,
      from: (data.from ?? "").trim(),
      subject: (data.subject ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  const last = snapshot.docs[snapshot.docs.length - 1];
  if (!last || snapshot.docs.length < 100) break;
  cursor = { ms: (last.get("receivedAt") as { toMillis(): number }).toMillis(), id: last.id };
}

const buckets = new Map<string, Row[]>();
for (const rule of RULES) {
  const matched = rows.filter(
    (row) => rule.from.test(row.from) && (!rule.subject || rule.subject.test(row.subject)),
  );
  buckets.set(rule.name, matched);
}

const claimed = new Set<string>();
for (const rule of RULES.filter((entry) => !KEEP.has(entry.name))) {
  for (const row of buckets.get(rule.name) ?? []) claimed.add(row.id);
}

console.log(`pending rows in ${SOURCE}: ${rows.length}\n`);
for (const rule of RULES) {
  const matched = buckets.get(rule.name) ?? [];
  const mark = KEEP.has(rule.name) ? "KEEP  " : "DISMISS";
  const selected = only.length === 0 || only.includes(rule.name);
  console.log(`${mark} ${rule.name} (${matched.length}) ${selected ? "" : "[not selected] "}- ${rule.why}`);
  for (const sample of matched.slice(0, 3)) {
    console.log(`         ${sample.from.slice(0, 40)} | ${sample.subject.slice(0, 80)}`);
  }
}

const unmatched = rows.filter((row) => !claimed.has(row.id));
const matchedKept = new Set(
  RULES.filter((rule) => KEEP.has(rule.name)).flatMap((rule) => (buckets.get(rule.name) ?? []).map((row) => row.id)),
);
const leftovers = unmatched.filter((row) => !matchedKept.has(row.id));
console.log(`\nleft without a rule: ${leftovers.length}`);
for (const row of leftovers.slice(0, 20)) {
  console.log(`         ${row.from.slice(0, 40)} | ${row.subject.slice(0, 80)}`);
}

const targets = [...claimed].filter((id) => {
  if (only.length === 0) return true;
  return RULES.filter((rule) => only.includes(rule.name)).some((rule) =>
    (buckets.get(rule.name) ?? []).some((row) => row.id === id),
  );
});

console.log(`\nto dismiss: ${targets.length}`);

if (dryRun) {
  console.log("dry run: nothing written. Add --apply to dismiss these rows.");
  process.exit(0);
}

const now = Timestamp.now();
for (let index = 0; index < targets.length; index += 400) {
  const batch = adminDb().batch();
  for (const id of targets.slice(index, index + 400)) {
    batch.set(
      collections.rawAlerts().doc(id),
      { parseStatus: "ignored", reviewedAt: now },
      { merge: true },
    );
  }
  await batch.commit();
}

await collections.audit().doc().set({
  actor: process.env.OWNER_EMAIL ?? "owner",
  action: "alert.queue_clean",
  txnId: null,
  before: null,
  after: { source: SOURCE, dismissed: targets.length },
  at: now,
});

console.log(`dismissed ${targets.length} rows.`);
process.exit(0);
