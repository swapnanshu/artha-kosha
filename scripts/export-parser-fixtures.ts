/**
 * Freezes today's parser behaviour on real bank mail without committing
 * personal data.
 *
 *   bun --conditions=react-server scripts/export-parser-fixtures.ts           # write fixtures
 *   bun --conditions=react-server scripts/export-parser-fixtures.ts --check   # verify, no writes
 *
 * One positive sample per sender template (plus a card/bank pair for ICICI and
 * SBI, whose mailboxes carry both), and one negative sample per noise family:
 * OTP, promotion, retailer marketing and bank correspondence.
 *
 * Redaction happens before anything is written:
 *   - amounts and dates are protected first, so masking digits cannot eat the
 *     figures the parser is supposed to read;
 *   - UPI handles and email addresses are replaced with `EMAIL`;
 *   - merchant names become MERCHANT_ONE, MERCHANT_TWO, ... in order of first
 *     appearance;
 *   - card/account/UTR runs become XXXX or REF0000000001;
 *   - salutations lose the name.
 *
 * The expected JSON is generated from the redacted body, never the original:
 * masking a reference or a merchant changes what the parser sees, and the
 * fixture has to describe the text that is actually committed.
 */
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedAlert } from "@/lib/ingest/parse";
import { parseAlert, senderTemplate } from "@/lib/ingest/parse";
import type { RawAlert } from "@/lib/types";

const CHECK = process.argv.includes("--check");
const FIXTURES = join(process.cwd(), "tests", "fixtures", "alerts");

type Serialized = Omit<ParsedAlert, "occurredAt"> & { occurredAt: string | null };

interface FixtureMeta {
  from: string;
  subject: string;
  receivedAt: string;
  expected: Serialized;
}

function serialize(parsed: ParsedAlert): Serialized {
  return {
    ...parsed,
    occurredAt: parsed.occurredAt ? parsed.occurredAt.toISOString() : null,
  };
}

/**
 * `from` is stored as a synthetic token, not an address: fixtures must contain
 * no `@`. Each token still resolves to the same sender template.
 */
const SYNTHETIC_FROM: Record<string, string> = {
  hdfc: "hdfc",
  icici: "icici",
  axis: "axis",
  rbl: "rbl",
  indusind: "indusind",
  kotak: "kotak",
  au: "aubank",
  sbi: "sbi",
  niyo: "niyo",
  gpay: "gpay",
  phonepe: "phonepe",
  cred: "cred club",
  samsung: "samsung",
  amazonpay: "amazonpay",
  idfc: "idfc",
  yes: "yesbank",
  amex: "amex",
  paytm: "paytm",
  generic: "unknown",
};

const MERCHANT_WORDS = [
  "ONE",
  "TWO",
  "THREE",
  "FOUR",
  "FIVE",
  "SIX",
  "SEVEN",
  "EIGHT",
  "NINE",
  "TEN",
  "ELEVEN",
  "TWELVE",
  "THIRTEEN",
  "FOURTEEN",
  "FIFTEEN",
  "SIXTEEN",
  "SEVENTEEN",
  "EIGHTEEN",
  "NINETEEN",
  "TWENTY",
];

interface State {
  merchants: Map<string, string>;
  count: number;
}

function placeholderFor(key: string, state: State): string {
  const existing = state.merchants.get(key.toLowerCase());
  if (existing) return existing;
  state.count += 1;
  const word = MERCHANT_WORDS[state.count - 1] ?? String(state.count);
  const token = `MERCHANT_${word}`;
  state.merchants.set(key.toLowerCase(), token);
  return token;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function maskLiteral(text: string, value: string, state: State, tokenOverride?: string): string {
  const token = tokenOverride ?? placeholderFor(value, state);
  const pattern = new RegExp(
    `(?<![A-Za-z0-9])${escapeRegExp(value).replace(/\s+/g, "\\s+")}(?![A-Za-z0-9])`,
    "gi",
  );
  return text.replace(pattern, token);
}

const VPA =
  /\b[A-Za-z0-9][A-Za-z0-9._-]{2,30}@(?:ok(?:hdfcbank|icici|axis|sbi)?|ybl|paytm|axl|ibl|apl|upi|sbi|hdfcbank|icicibank|axisbank|yesbank|kotak|indusind|airtel)(?![a-z0-9.])/gi;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const BANK_STOP = new Set([
  "CREDIT",
  "DEBIT",
  "CARD",
  "CARDS",
  "ACCOUNT",
  "BANK",
  "INSTRUCTION",
  "INSTRUCTIONS",
  "STANDING",
  "PAYMENT",
  "PAYMENTS",
  "TRANSACTION",
  "TRANSACTIONS",
  "TOTAL",
  "AMOUNT",
  "DUE",
  "DATE",
  "BALANCE",
  "AVAILABLE",
  "LIMIT",
  "CUSTOMER",
  "NAME",
  "SMS",
  "OTP",
  "CVV",
  "PIN",
  "EMI",
  "INR",
  "UPI",
  "IMPS",
  "NEFT",
  "RTGS",
  "ATM",
  "NACH",
  "PAY",
  "MODE",
  "STATEMENT",
  "MINIMUM",
  "FEE",
  "FEES",
  "CHARGES",
  "INTEREST",
  "OFFER",
  "OFFERS",
  "TERMS",
  "CONDITIONS",
  "APPLY",
  "CLICK",
  "HERE",
  "SAFE",
  "BANKING",
  "TIPS",
  "ALERT",
  "NOTIFICATION",
  "SUCCESS",
  "SUCCESSFUL",
  "FAILED",
  "REVERSAL",
  "REFUND",
]);

const DATE_PATTERNS: RegExp[] = [
  /\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}(?:[ T,]\d{1,2}:\d{2})?\b/g,
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/g,
  /\b\d{1,2}(?:st|nd|rd|th)?[\s-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]+\d{2,4}(?:[ T,]\d{1,2}:\d{2})?\b/gi,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{2,4}(?:[ T,]+\d{1,2}:\d{2})?\b/gi,
];

const AMOUNT_PATTERNS: RegExp[] = [
  /(?:₹|rs\.?|inr)\s*\)?\s*[:#]?\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?/gi,
  /\b[0-9][0-9,]*\.[0-9]{2}\b/g,
];

function redactBasics(
  text: string,
  state: State,
  merchantRaw: string | null,
  referenceId: string | null,
): string {
  const protectedValues: string[] = [];
  const protect = (value: string): string => {
    const token = `\u0001P${protectedValues.length}\u0001`;
    protectedValues.push(value);
    return token;
  };

  let out = text;
  for (const pattern of AMOUNT_PATTERNS) out = out.replace(pattern, (match) => protect(match));
  for (const pattern of DATE_PATTERNS) out = out.replace(pattern, (match) => protect(match));

  // The parser's own answers are masked first, while the words are still
  // intact: masking digits first turns "GROFERSC4747829" into "GROFERSCXXXX",
  // which the parser can no longer recognise as a merchant.
  if (merchantRaw) out = maskLiteral(out, merchantRaw, state);
  if (referenceId) out = maskLiteral(out, referenceId, state, "REF0000000001");

  // Tracking links carry ids too, and they are never useful in a fixture.
  // "the bank website" is prose the merchant detector rejects, so a masked
  // link cannot become the payee of the row.
  out = out.replace(/(?:https?:\/\/|www\.)[^\s<>"']+/gi, "the bank website");
  out = out.replace(VPA, (match) => placeholderFor(match, state));
  out = out.replace(EMAIL, "EMAIL");

  // Payees the parser did not recognise still must not reach the commit:
  // "SWIGGY BUSINESS" survived because the merchant detector returned null.
  // Skip runs made only of banking vocabulary, which the parser needs intact.
  out = out.replace(/\b[A-Z][A-Z0-9&.'-]{2,}(?:\s+[A-Z][A-Z0-9&.'-]{2,})+\b/g, (match) => {
    const words = match.split(/\s+/);
    if (words.some((word) => BANK_STOP.has(word))) return match;
    return placeholderFor(match, state);
  });

  // Alphanumeric identifiers: an 8+ character token with both letters and
  // digits (SBIN2026, Y5pC4E2jyM) is a reference, never prose.
  out = out.replace(/\b(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{8,}\b/g, "REF0000000001");
  out = out.replace(/\b[xX*]\s*\d{2,}/g, "XXXX");
  out = out.replace(/(?:x{2,}|\*{2,})\s*\d{2,}/gi, "XXXX");
  out = out.replace(/\b\d{6,}\b/g, (match, offset: number) => {
    const before = out.slice(Math.max(0, offset - 48), offset);
    return /(?:a\/c|account|acct|card|ending|x{2,}|\*{2,})/i.test(before)
      ? "XXXX"
      : "REF0000000001";
  });
  out = out.replace(/\b\d{4}\b/g, (match) => {
    const value = Number(match);
    return value >= 1900 && value <= 2099 ? match : "XXXX";
  });

  // A salutation swallows the whole name, including titles ("Dear Mr. Borkar")
  // and surnames printed in capitals.
  out = out.replace(/\b(?:Dear|Hi|Hello)\s+[^\n,]{1,60}/g, (match) => {
    const word = match.split(/\s+/)[0] ?? "Dear";
    return `${word} NAME`;
  });
  out = out.replace(
    /\b(?:Customer Name|Account Holder(?: Name)?|Card Holder(?: Name)?|Cardmember Name)\s*[:\-]\s*[A-Za-z][A-Za-z.' -]{2,40}/gi,
    (match) => {
      const label = match.split(/[:\-]/)[0]?.trim() ?? "Name";
      return `${label}: NAME`;
    },
  );
  // Sign-offs name a real support agent; keep the greeting, drop the person.
  out = out.replace(
    /\b(Yours sincerely|Sincerely|Warm regards|Best regards|Regards|Thanks(?: and regards)?)[,\s]*\n?\s*[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}/g,
    (_match, greeting: string) => `${greeting},\nNAME`,
  );

  // Belt and braces: a handle that did not match the known suffixes still must
  // not reach the commit.
  out = out.replace(/[^\s<>()]+@[^\s<>()]+/g, "EMAIL");

  out = out.replace(/\u0001P(\d+)\u0001/g, (_, index: string) => protectedValues[Number(index)] ?? "");
  // A protected amount and an adjacent digit group can meet after restore.
  // Anything that long is an identifier, never a rupee figure.
  return out.replace(/\d{12,}/g, "XXXX");
}

interface Candidate {
  id: string;
  alert: RawAlert;
  parsed: ParsedAlert;
  score: number;
}

function candidateOf(id: string, alert: RawAlert, parsed: ParsedAlert, score: number): Candidate {
  return { id, alert, parsed, score };
}

const CARD = /\bcredit\s*card\b|\bcc\b/i;

function scoreOf(parsed: ParsedAlert, alert: RawAlert): number {
  return (
    (parsed.parseStatus === "parsed" ? 100 : 0) +
    (parsed.merchantRaw ? 10 : 0) +
    (parsed.referenceId ? 3 : 0) +
    (parsed.last4 ? 2 : 0) +
    Math.min(alert.body.length, 600) / 1000
  );
}

function byScore(a: Candidate, b: Candidate): number {
  return b.score - a.score || a.id.localeCompare(b.id);
}

function readEnvLocal(): void {
  const env = readFileSync(".env.local", "utf8");
  for (const line of env.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match?.[1] && match[2] !== undefined && !process.env[match[1]]) {
      const trimmed = match[2].trim();
      const quoted =
        (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 1) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length > 1);
      process.env[match[1]] = quoted ? trimmed.slice(1, -1) : trimmed;
    }
  }
  process.env.NEXT_PUBLIC_USE_EMULATORS = "false";
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
}

function diff(expected: Serialized, actual: Serialized): string[] {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)] as Array<keyof Serialized>);
  const lines: string[] = [];
  for (const key of keys) {
    const before = JSON.stringify(expected[key]);
    const after = JSON.stringify(actual[key]);
    if (before !== after) lines.push(`${String(key)}: expected ${before}, parsed ${after}`);
  }
  return lines;
}

function runCheck(): void {
  let files: string[];
  try {
    files = readdirSync(FIXTURES).filter((file) => file.endsWith(".expected.json")).sort();
  } catch {
    console.error(`No fixtures at ${FIXTURES}. Run fixtures:export first.`);
    process.exitCode = 1;
    return;
  }
  if (files.length === 0) {
    console.error(`No fixtures at ${FIXTURES}. Run fixtures:export first.`);
    process.exitCode = 1;
    return;
  }

  let failures = 0;
  for (const file of files) {
    const meta = JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as FixtureMeta;
    const body = readFileSync(join(FIXTURES, file.replace(/\.expected\.json$/, ".txt")), "utf8");
    const actual = serialize(
      parseAlert({
        from: meta.from,
        subject: meta.subject,
        body,
        receivedAt: new Date(meta.receivedAt),
      }),
    );
    const lines = diff(meta.expected, actual);
    if (lines.length > 0) {
      failures += 1;
      console.log(`FAIL ${file}`);
      for (const line of lines) console.log(`  ${line}`);
    } else {
      console.log(`ok   ${file}`);
    }
  }

  console.log(`\n${files.length - failures}/${files.length} fixtures match.`);
  if (failures > 0) process.exitCode = 1;
}

async function runExport(): Promise<void> {
  readEnvLocal();

  const { collections } = await import("@/lib/firestore/collections");

  console.log(`project  ${process.env.FIREBASE_PROJECT_ID}`);
  const snapshot = await collections.rawAlerts().orderBy("receivedAt", "desc").get();
  console.log(`alerts   ${snapshot.size}\n`);

  const positives = new Map<string, { card: Candidate[]; bank: Candidate[] }>();
  const negatives = new Map<string, Candidate[]>();
  const used = new Set<string>();

  for (const doc of snapshot.docs) {
    const alert = doc.data() as RawAlert;
    if (!alert.body || alert.body.length < 40) continue;
    const templateId = senderTemplate(alert.from ?? null).id;
    const parsed = parseAlert({
      from: alert.from,
      subject: alert.subject ?? "",
      body: alert.body,
      receivedAt: alert.receivedAt.toDate(),
    });
    const candidate = candidateOf(doc.id, alert, parsed, scoreOf(parsed, alert));

    // Retailer marketing is never a transaction; it belongs with the negatives.
    const promotional = parsed.parseStatus !== "parsed" && /unsubscribe/i.test(alert.body);
    if (
      templateId !== "samsung" &&
      !promotional &&
      parsed.amountPaise !== null &&
      parsed.direction !== null
    ) {
      const bucket = positives.get(templateId) ?? { card: [], bank: [] };
      (CARD.test(alert.body) ? bucket.card : bucket.bank).push(candidate);
      positives.set(templateId, bucket);
    }

    for (const [key, pattern] of NEGATIVES) {
      if (!pattern.test(`${alert.subject ?? ""}\n${alert.body}`)) continue;
      if (parsed.amountPaise !== null) continue;
      const bucket = negatives.get(key) ?? [];
      bucket.push(candidate);
      negatives.set(key, bucket);
    }
  }

  interface Selected {
    name: string;
    candidate: Candidate;
    kind: "positive" | "negative";
  }

  const selected: Selected[] = [];
  const SPLIT = new Set(["icici", "sbi"]);

  for (const templateId of [...positives.keys()].sort()) {
    const bucket = positives.get(templateId);
    if (!bucket) continue;
    if (SPLIT.has(templateId)) {
      const card = [...bucket.card].sort(byScore)[0];
      const bank = [...bucket.bank].sort(byScore)[0];
      if (card && bank && card.id !== bank.id) {
        selected.push({ name: `${templateId}-card`, candidate: card, kind: "positive" });
        selected.push({ name: `${templateId}-bank`, candidate: bank, kind: "positive" });
        used.add(card.id);
        used.add(bank.id);
        continue;
      }
    }
    const best = [...bucket.card, ...bucket.bank].sort(byScore)[0];
    if (best) {
      selected.push({ name: `${templateId}-alert`, candidate: best, kind: "positive" });
      used.add(best.id);
    }
  }

  // A family may only carry incomplete parses; top up from the strongest
  // runners-up so the suite always covers at least 15 positives.
  if (selected.length < 15) {
    const runners = [...positives.values()]
      .flatMap((bucket) => [...bucket.card, ...bucket.bank])
      .filter((candidate) => !used.has(candidate.id))
      .sort(byScore);
    for (const candidate of runners) {
      if (selected.length >= 15) break;
      const templateId = candidate.parsed.templateId;
      selected.push({
        name: `${templateId}-extra-${selected.length + 1}`,
        candidate,
        kind: "positive",
      });
      used.add(candidate.id);
    }
  }

  for (const [key] of NEGATIVES) {
    const best = [...(negatives.get(key) ?? [])]
      .filter((candidate) => !used.has(candidate.id))
      .sort(byScore)[0];
    if (!best) {
      console.warn(`no ${key} sample found`);
      continue;
    }
    selected.push({ name: `${best.parsed.templateId}-negative-${key}`, candidate: best, kind: "negative" });
    used.add(best.id);
  }

  const state: State = { merchants: new Map(), count: 0 };
  mkdirSync(FIXTURES, { recursive: true });
  // A re-export must not leave a previous run's fixtures behind: they would be
  // tested but no longer describe any alert in the chosen set.
  for (const file of readdirSync(FIXTURES)) {
    if (file.endsWith(".txt") || file.endsWith(".expected.json")) unlinkSync(join(FIXTURES, file));
  }

  const written: Array<{ file: string; parsed: ParsedAlert; body: string }> = [];
  for (const entry of selected.sort((a, b) => a.name.localeCompare(b.name))) {
    const raw = entry.candidate.alert;
    const receivedAt = raw.receivedAt.toDate();
    const templateId = senderTemplate(raw.from ?? null).id;
    const syntheticFrom = SYNTHETIC_FROM[templateId] ?? "unknown";

    const original = parseAlert({
      from: syntheticFrom,
      subject: raw.subject ?? "",
      body: raw.body,
      receivedAt,
    });
    const subject = redactBasics(raw.subject ?? "", state, original.merchantRaw, original.referenceId);
    const body = redactBasics(raw.body, state, original.merchantRaw, original.referenceId);
    const parsed = parseAlert({ from: syntheticFrom, subject, body, receivedAt });

    if (body.includes("@")) throw new Error(`redaction left an @ in ${entry.name}`);
    if (/\d{12,}/.test(body)) throw new Error(`redaction left a long digit run in ${entry.name}`);
    if (/\u0001P\d+\u0001/.test(body)) throw new Error(`unrestored placeholder in ${entry.name}`);

    writeFileSync(join(FIXTURES, `${entry.name}.txt`), body, "utf8");
    writeFileSync(
      join(FIXTURES, `${entry.name}.expected.json`),
      `${JSON.stringify(
        {
          from: syntheticFrom,
          subject,
          receivedAt: receivedAt.toISOString(),
          expected: serialize(parsed),
        } satisfies FixtureMeta,
        null,
        2,
      )}\n`,
      "utf8",
    );
    written.push({ file: entry.name, parsed, body });
  }

  for (const entry of written) {
    const { parsed } = entry;
    const amount = parsed.amountPaise === null ? "—" : `₹${(parsed.amountPaise / 100).toFixed(2)}`;
    console.log(
      `${entry.file.padEnd(32)} ${parsed.parseStatus.padEnd(18)} ${amount.padStart(12)} ` +
        `${(parsed.direction ?? "—").padEnd(6)} ${parsed.merchantRaw ?? "—"}  [${parsed.templateId}]`,
    );
  }

  const positivesWritten = written.filter((entry) => !entry.file.includes("-negative-")).length;
  const negativesWritten = written.length - positivesWritten;
  console.log(`\n${written.length} fixtures (${positivesWritten} positive, ${negativesWritten} negative) in ${FIXTURES}`);
  if (positivesWritten < 15 || negativesWritten < 4) {
    console.error("Below the required 15 positive / 4 negative fixtures.");
    process.exitCode = 1;
  }
}

const NEGATIVES: Array<[string, RegExp]> = [
  ["otp", /\b(?:otp|one[-\s]?time password|verification code)\b/i],
  ["promo", /\b(?:unsubscribe|limited period|apply now|cashback offer|congratulations)\b/i],
  ["marketing", /\b(?:campaignname|deliverylabel|shop now|follow us|terms\s*(?:&|and)\s*conditions)\b/i],
  ["correspondence", /\b(?:grievance|nodal officer|complaint|reference to your e-?mail|writing with reference)\b/i],
];

if (CHECK) {
  runCheck();
} else {
  runExport().catch((error) => {
    console.error("Fixture export failed:", error);
    process.exitCode = 1;
  });
}
