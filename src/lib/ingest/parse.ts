import type { Direction, ParseStatus, PaymentMode } from "@/lib/types";
import { spaceGluedMerchant } from "@/lib/word-break";

/**
 * Bank SMS and email alerts are the only source of truth for an ingested row.
 * Everything here is deterministic: no LLM, no network, no guessing in a
 * branch. A message that cannot be read is stored with `parseStatus` set and
 * surfaced for a human, never silently dropped.
 */

export interface ParsedAlert {
  amountPaise: number | null;
  direction: Direction | null;
  merchantRaw: string | null;
  last4: string | null;
  paymentMode: PaymentMode;
  referenceId: string | null;
  occurredAt: Date | null;
  isCardBillPayment: boolean;
  isSelfTransfer: boolean;
  parseStatus: ParseStatus;
  confidence: number;
  templateId: string;
  templateVersion: number;
}

export interface AlertText {
  from: string | null;
  subject: string | null;
  body: string;
  receivedAt: Date;
}

/** Tier order from the plan: bank domains first, then wallets/UPI apps. */
const SENDERS: Array<{ id: string; pattern: RegExp; institution: string | null }> = [
  { id: "hdfc", pattern: /hdfcbank|hdfc/i, institution: "HDFC" },
  { id: "icici", pattern: /icicibank|icici/i, institution: "ICICI" },
  { id: "axis", pattern: /axisbank|axis/i, institution: "Axis" },
  { id: "rbl", pattern: /rblbank|rbl/i, institution: "RBL" },
  { id: "indusind", pattern: /indusind/i, institution: "IndusInd" },
  { id: "kotak", pattern: /kotak/i, institution: "Kotak" },
  { id: "au", pattern: /aubank|au small/i, institution: "AU" },
  { id: "sbi", pattern: /sbicard|onlinesbi|sbi/i, institution: "SBI" },
  { id: "niyo", pattern: /niyo/i, institution: "Niyo" },
  { id: "gpay", pattern: /googlepay|google pay|gpay/i, institution: null },
  { id: "phonepe", pattern: /phonepe/i, institution: null },
  { id: "cred", pattern: /cred\.club|credclub|cred /i, institution: null },
  { id: "samsung", pattern: /samsung/i, institution: null },
  { id: "amazonpay", pattern: /amazonpay|amazon pay/i, institution: "Amazon" },
  { id: "idfc", pattern: /idfc/i, institution: "IDFC" },
  { id: "yes", pattern: /yesbank|yes bank/i, institution: "Yes" },
  { id: "amex", pattern: /americanexpress|amex/i, institution: "Amex" },
  { id: "paytm", pattern: /paytm/i, institution: null },
  // Not held today; listed so a new card or account is recognised on its
  // first alert instead of landing under `generic`.
  { id: "sbm", pattern: /sbm/i, institution: "SBM" },
  { id: "federal", pattern: /federalbank|federal bank/i, institution: "Federal" },
  { id: "idbi", pattern: /idbi/i, institution: "IDBI" },
  { id: "bob", pattern: /bankofbaroda|bank of baroda/i, institution: "Bank of Baroda" },
  { id: "union", pattern: /unionbank|union bank/i, institution: "Union" },
  { id: "canara", pattern: /canarabank|canara bank/i, institution: "Canara" },
  { id: "hsbc", pattern: /hsbc/i, institution: "HSBC" },
  {
    id: "scb",
    pattern: /standardchartered|standard chartered|scb/i,
    institution: "Standard Chartered",
  },
  { id: "dbs", pattern: /dbsbank|dbs bank/i, institution: "DBS" },
  { id: "bandhan", pattern: /bandhan/i, institution: "Bandhan" },
];

export function senderTemplate(from: string | null): { id: string; institution: string | null } {
  if (!from) return { id: "generic", institution: null };
  const hit = SENDERS.find((sender) => sender.pattern.test(from));
  return hit ? { id: hit.id, institution: hit.institution } : { id: "generic", institution: null };
}

/** Retailer/marketing senders that never carry a bank-money alert. */
const PROMO_ONLY_SENDERS = new Set(["samsung"]);

/**
 * A bank announcing a debit that has not happened yet has not moved money:
 * RBL's "is scheduled for debit", IndusInd's "e-Mandate Pre-Debit
 * Notification" and "will be auto debited". The owner can still cancel these,
 * so they never become a ledger row; the real debit arrives as its own alert.
 */
const SCHEDULED_ALERT =
  /\b(?:is|are|has\s+been|was)\s+scheduled\s+(?:for|to)\s+(?:debit|payment|be\s+debited)\b|\bscheduled\s+for\s+(?:debit|payment)\b|\bwill\s+(?:be|get)\s+(?:auto\s*)?debited\b|\bpre[- ]?debit\s+(?:notification|alert|intimation)\b|\bupcoming\s+(?:auto\s*)?(?:debit|payment)\b/i;

export function isScheduledAlert(text: string): boolean {
  return SCHEDULED_ALERT.test(text);
}

const DEBIT_WORDS =
  /\b(?:debited|debit|spent|withdrawn|withdrawal|purchase|paid|sent|transferred to|dr|used\s+for\s+a\s+transaction|successfully\s+processed\s+your\s+payment)\b/gi;
const CREDIT_WORDS =
  /\b(credited|credit|received|refund|refunded|cashback|reversed|reversal|deposited|cr)\b/gi;

const OTP = /\b(otp|one[- ]time password|verification code|do not share|never share)\b/i;
const PROMO =
  /\b(offer|discount|cashback offer|apply now|click here|limited period|win |congratulations)\b/i;

const CARD_BILL =
  /\b(?:credit card bill|cc bill|card bill|bill payment|payment received|payment successful|thank you for your payment)\b|(?:credit\s*card|card\s*bill)[^.\n]{0,60}payment(?:\s+was)?\s+successful|payment\s+of\s+(?:rs\.?|inr|₹)\s*[\d.,]+\s+was\s+credited\s+to\s+your\s+card/i;
const SELF_TRANSFER =
  /\b(self transfer|own account|own a\/c|between your accounts|to your own|transfer to self)\b/i;

/**
 * "Multi Option Dep (FD) of Rs 3,50,000.00 created on 30/10/26 by Auto Sweep
 * out of your SB A/c" moves the owner's own money into a deposit: a transfer,
 * not a spend, but still a movement that must not vanish from the ledger.
 */
const FD_SWEEP = /\b(auto\s*sweep|multi\s*option\s*dep(?:osit)?)\b/i;

/**
 * Bank complaint desks answer with the amount quoted back to the owner ("the
 * ₹199 EMI processing fee ... transaction of ₹35,780.39"): that is
 * correspondence about a past row, never a new movement.
 */
const CORRESPONDENCE =
  /\b(?:acknowledge\s+receipt\s+of\s+your\s+e-?mail|writing\s+with\s+reference\s+to\s+your\s+(?:concern|query|complaint)|reference\s+to\s+your\s+(?:e-?mail|concern|query|complaint)\s+regarding|escalate\s+your\s+(?:concern|complaint|grievance)|nodal\s+officer|non-resolution\s+of\s+your\s+(?:complaint|concern|grievance)|your\s+query\s+(?:reference|ref)\b)\b/i;

/** A declined attempt moves no money, and a tokenisation notice moves none either. */
const DECLINED = /\b(?:transaction|txn|payment)\b[^.\n]{0,160}\bdeclined\b/i;
const TOKEN_NOTICE = /\btokenis(?:ation|ed|ing)\b/i;

/**
 * An outgoing NEFT mail that confirms the beneficiary's bank credited the money
 * is the same payment as the debit alert: recording it as a credit would show
 * the owner's own account receiving the amount it just sent.
 */
const BENEFICIARY_CREDIT =
  /\btransaction\s+originated\s+by\s+you\s+has\s+been\s+credited\s+to\s+beneficiary\b|\bcredited\s+to\s+beneficiary\b/i;

/** A failed or newly registered mandate moves no money; only a real debit does. */
const MANDATE_NOTICE =
  /\brecurring\s+debit\s+failure\b|\bauto\s*pay\s+request\b[^.\n]{0,120}\bcould\s+not\s+be\s+processed\b|\be-?mandate\s+registration\s+success\b|\bauto\s*pay\s+facility\s+has\s+been\s+successfully\s+activated\b/i;

/**
 * Promotional mail quotes rupee figures ("save up to ₹3,000", "bonus offers of
 * ₹250") and spend verbs ("every ₹200 spent"), so one keyword proves nothing.
 * Several markers together are conclusive: a real alert carries none of them.
 */
const PROMO_MARKERS: RegExp[] = [
  /\bunsubscribe\b/i,
  /to view this message in html/i,
  /\bt\s*&\s*c\s+apply\b|\bterms\s*(?:&|and)\s*conditions apply\b/i,
  /\ball brand names and logos\b/i,
  /\bfor illustration purposes?\b/i,
  /\b(?:shop|buy|book)\s+now\b/i,
  /\bfollow us\b/i,
  // An invitation to enrol reads like a spend: "Apply & link your Kotak UPI
  // Rupay Credit Card to UPI & get 3 pts per Rs.100 spent".
  /\bapply\s*(?:&|and)\s*link\b/i,
  /\bget\s+\d+\s*pts?\b/i,
  // "earn 3 reward points on every INR100 spent" sells a card or an upgrade.
  /\bearn\b[^.\n]{0,50}\breward\s+points?\b/i,
  /\bscan\s*\.?\s*pay\s*\.?\s*win\b/i,
  /\bupgrade\s+your\b[^.\n]{0,40}\bcredit\s*card\b/i,
  /\breward\s+point\s+feature\b/i,
  /\b(?:deliverylabel|campaignname)\b/i,
];

/**
 * A real alert names the instrument that moved: "credit card (5278)", "A/c
 * XX9711", "card ending 78". Promotional footers put "unsubscribe" and "T&C
 * apply" under a genuine alert, so the markers alone cannot condemn a message
 * that names its account.
 */
const ACCOUNT_MENTION =
  /\b(?:a\/c|account|acct)\b|\b(?:credit|debit)?\s*card\b[^.\n]{0,30}\b\d{4}\b|\bending\s+(?:with|in)?\s*\d{2,}|\b(?:x{2,}|\*{2,})\s*\d{2,}/i;

function isPromotional(text: string): boolean {
  let hits = 0;
  for (const marker of PROMO_MARKERS) {
    if (marker.test(text)) hits += 1;
    if (hits >= 2) return true;
  }
  return false;
}

/** Mail that can never be a transaction, whatever amount it quotes. */
export function isNonTransactionalNoise(text: string): boolean {
  return (
    CORRESPONDENCE.test(text) ||
    DECLINED.test(text) ||
    TOKEN_NOTICE.test(text) ||
    BENEFICIARY_CREDIT.test(text) ||
    MANDATE_NOTICE.test(text) ||
    (isPromotional(text) && !ACCOUNT_MENTION.test(text))
  );
}

/** A deposit sweep the ledger should record as a transfer. */
export function isDepositSweep(text: string): boolean {
  return FD_SWEEP.test(text) && /\b(?:out of|from)\s+your\b/i.test(text);
}

/** Direction words after removing "credit card", which is not a credit. */
function detectDirection(text: string): Direction | null {
  // Money swept out of the savings account into the owner's own deposit.
  if (isDepositSweep(text)) return "debit";

  // AU words a card refund as "INR 80.00 spent on your AU Bank Credit Card
  // XX7774 is credited back to your Card": the spend verb recalls the original
  // charge, while "credited back" is the movement that happened.
  if (/\bcredited\s+back\b/i.test(text)) return "credit";

  // "Payment of Rs 15,000 received on your credit card" is money coming back
  // to the owner's card account, not a purchase, even if "payment" reads as a
  // debit word.
  const billReceived =
    /credit\s*card|card bill/i.test(text) &&
    /(?:payment[^.]{0,60}received|thank you for your payment|payment(?:\s+was)?\s+successful|bill paid)/i.test(
      text,
    );
  if (billReceived && !/\b(debited|spent|withdrawn)\b/i.test(text)) return "credit";

  // "The transaction on your IndusInd Bank Credit Card ending 1854 for INR
  // 1,930.00 ... at Le Travenues Technolog is Approved": an approved card
  // transaction is a spend, even though the mail never says "debited".
  if (
    /\bcredit\s*card\b/i.test(text) &&
    /\btransaction\b[^\n]{0,160}\bat\b[^\n]{0,160}\bis\s+approved\b/i.test(text) &&
    !/\b(?:refund|reversal|cashback)\b/i.test(text)
  ) {
    return "debit";
  }

  // AU's "E-mandate Processed on AU Credit Card 7774. POLICYBAZAAR" is a real
  // card debit; a due or pre-debit notice never says "Processed".
  if (/\be-?mandate\s+(?:was\s+)?processed\b/i.test(text)) return "debit";

  // Money added to the owner's own wallet is a credit to that wallet.
  if (/\badded\s+to\s+your\b[^.\n]{0,40}\bwallet\b/i.test(text)) return "credit";

  const cleaned = text
    .replace(/credit\s*cards?/gi, "card")
    // "Available Credit Limit: INR 5,95,865" is the card's headroom, not a credit.
    .replace(/\b(?:available\s+|total\s+)?credit\s+limits?\b/gi, " limit ");
  const debits = (cleaned.match(DEBIT_WORDS) ?? []).length;
  const credits = (cleaned.match(CREDIT_WORDS) ?? []).length;
  if (debits === 0 && credits === 0) return null;
  return debits >= credits ? "debit" : "credit";
}

function detectMode(text: string, isCardBill: boolean): PaymentMode {
  if (isCardBill) return "auto_debit";
  if (/\b(upi|vpa)\b/i.test(text) || VPA.test(text)) return "upi";
  if (/\bcredit\s*card\b|\bcc\b/i.test(text)) return "credit_card";
  if (/\bdebit\s*card\b|\batm\b/i.test(text)) return "debit_card";
  if (/\b(neft|imps|rtgs)\b/i.test(text)) return "imps_neft";
  if (/\b(autopay|auto[- ]debit|mandate|e-?nach|nach|standing instruction)\b/i.test(text)) {
    return "auto_debit";
  }
  if (/\b(netbanking|net banking|internet banking)\b/i.test(text)) return "netbanking";
  if (/\b(wallet|amazon pay balance|paytm balance)\b/i.test(text)) return "wallet";
  return "other";
}

/**
 * A UPI handle, not an email address: `ramesh@ybl` is a handle, while
 * `unauthorisedtransaction@sbi.co.in` is a mailbox the alert merely mentions.
 */
const VPA =
  /\b[a-z0-9][a-z0-9._-]{2,30}@(?:ok(?:hdfcbank|icici|axis|sbi)?|ybl|paytm|axl|ibl|apl|upi|sbi|hdfcbank|icicibank|axisbank|yesbank|kotak|indusind|airtel)(?![a-z0-9.])/i;

const AMOUNT_PATTERNS: RegExp[] = [
  // AU prints the rupee mark with a dot: "INR.2328.50 E-mandate Processed".
  /(?:₹|rs\.?|inr\.?)\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)(?![0-9])/i,
  /\b(?:debited|credited|spent|paid|received|withdrawn)(?:\s+(?:by|for|with))?\s+(?:rs\.?\s*|inr\s*)?([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)(?![0-9])/i,
  // Label-first templates, e.g. SBI's flattened table: "Amount (INR) 7550.00".
  /\bamount\s*(?:\(\s*(?:inr|₹)\s*\)|(?:inr|₹))?\s*[:#]?\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)(?![0-9])/i,
];

interface AmountMatch {
  paise: number;
  index: number;
}

function findAmount(text: string): AmountMatch | null {
  for (const pattern of AMOUNT_PATTERNS) {
    const match = text.match(pattern);
    const raw = match?.[1];
    if (!raw || match?.index === undefined) continue;
    const rupees = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(rupees) || rupees <= 0) continue;
    const paise = Math.round(rupees * 100);
    // A bank alert above one crore is far more likely a misread reference.
    if (paise > 1_00_00_00_000_00) continue;
    return { paise, index: match.index };
  }
  return null;
}

export function detectAmountPaise(text: string): number | null {
  return findAmount(text)?.paise ?? null;
}

const LAST4_PATTERNS: RegExp[] = [
  // Cards print the mask as "XX8812", "x7449" or just "ending 8812".
  /\bending(?:\s+(?:with|in))?\.?\s*[:#]?\s*(?:x{1,2}|\*+)?\s*(\d{4})\b/i,
  // CRED prints the mask with bullets: "Kotak Mahindra Bank •••• 7449".
  /•{2,}\s*(\d{4})\b/,
  // A fully masked card prints "XXXX XXXX 1011"; the last group is the card.
  /\b(?:x{2,}|\*{2,})(?:\s+(?:x{2,}|\*{2,}))?\s*(\d{4})\b/i,
  /\b(?:a\/c|account|card|ac)\s*(?:no\.?|number)?\s*[:#]?\s*(?:xx|x{1,4}|\*+)?(\d{4})\b/i,
  /\b(?:xx|\*{2,})(\d{4})\b/i,
];

function detectLast4(text: string): string | null {
  for (const pattern of LAST4_PATTERNS) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

const MERCHANT_PATTERNS: RegExp[] = [
  // AU's e-mandate debit names the payee after the card: "E-mandate Processed
  // on AU Credit Card 7774. POLICYBAZAAR Ref. ID: ...".
  /\be-?mandate\s+(?:was\s+)?processed\s+on\b[^.\n]*?\bcard\s+\d{4}\.?\s*([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{2,40}?)(?=\s+ref\b|[.,;\n]|$)/i,
  // UPI/IMPS/P2M/<ref>/MERCHANT style tokens used by several bank templates.
  // The payee is the last segment and starts with a letter: an SBI reversal
  // reads "UPI/REVERSAL/612986825539/0905 of Rs 826.00", where the tail is the
  // reference and the amount, not a shop.
  /\b(?:upi|imps|neft|p2m|p2a)\/[^/\s]*\/[^/\s]*\/([A-Za-z][A-Za-z0-9 .&_-]{2,40})/i,
  // Axis card mail labels the shop, then prints the card on the same line:
  // "Merchant Name: Flipkart In Axis Bank Credit Card No. XX6798".
  /\bmerchant\s+name\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{1,48}?)(?=\s+(?:in\s+)?axis\b|\s+(?:bank|credit|card)\b|[.,;\n]|$)/i,
  // HDFC's reversal mail: "From Merchant: SWIGGY FOOD Date Time: ...".
  /\bmerchant\s*[:#]\s*([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{1,48}?)(?=\s+(?:on|via|using|from|ref|for|dt\.?|dated|date|time|was|is)\b|[.,;\n]|$)/i,
  // Labelled fields from tabular templates, e.g. SBI's "Terminal Owner Name".
  /\b(?:terminal owner name|merchant name|payee name|payee|terminal)\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{2,48}?)(?=\s+(?:terminal|date|transaction|amount|last|channel|city|location|if not|you may)\b|[.,;\n]|$)/i,
  // A VPA handle is the most reliable merchant identity when present.
  VPA,
  // Wallets phrase a refund as "refund of ₹28.0 for SWIGGY BUSINESS is
  // Completed". Without this the only later match is the footer's "from an
  // email address that can't receive emails", which is prose, not a payee.
  /\b(?:refund|payment|cashback|order)\s+of\s+(?:₹|rs\.?|inr)\s*[\d.,]+\s+for\s+([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{2,48}?)(?=\s+(?:is|was|are|were|has|have|had|completed|successful|processed|initiated|credited|debited)\b|[.,;\n]|$)/i,
  // ICICI puts the date between the card and the payee: "spent using ICICI
  // Bank Card XX1011 on 04-Dec-26 on CAS*CTRLX TECHN".
  /\bon\s+\d{1,2}[-/][A-Za-z0-9]{2,9}[-/]\d{2,4}(?:[ ,T]+\d{1,2}:?\d{2}(?::\d{2})?(?:\s*[AP]M)?)?\s+on\s+([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{2,48}?)(?=\s+(?:avl|available|if|not|call|sms|for\s+any)\b|[.,;\n]|$)/i,
  // One slash, not three: AU writes "spent on your AU Credit Card xx7774 at
  // UPI/FEELING COMPUTERS", which the three-segment pattern above never sees.
  /\b(?:at|to|from)\s+(?:upi|imps|neft|p2m|p2a)\/([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{2,48}?)(?=\s+(?:on|via|using|ref|for|dt\.?|dated|successful|success|has been)\b|[.,;\n]|$)/i,
  // Bare "merchant" is prose ("merchant credit refund of INR 1330"); only the
  // labelled form and real prepositional phrases name a payee. `*` is part of
  // the payee on card alerts ("at PAY*BLINKIT", "from PAY*ZOMATO").
  /\b(?:at|towards|paid to|paid on|sent to|to merchant|merchant name)\s+([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{1,48}?)(?=\s+(?:on|via|using|from|ref|for|dt\.?|dated|successful|success|has been|was|is|were|approved|completed|processed|declined|failed|pending|initiated|confirmed)\b|[.,;\n]|$)/i,
  // `refno`/`rrn`/`utr` close a transfer's description: "trf to FAMILY
  // PLANNING Refno 670501240709" names the payee, not the reference.
  /\bto\s+([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{1,40}?)(?=\s+(?:on|via|using|ref|refno|rrn|utr|from|for|was|is|were|has been|approved|completed|processed|declined|failed|pending|initiated|confirmed)\b|[.,;\n]|$)/i,
  /\bfrom\s+([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{1,40}?)(?=\s+(?:on|via|using|ref|for)\b|[.,;\n]|$)/i,
  // ICICI files the spend category after the payee: "Info: AMAZON PAY IN
  // UTILITY". Nothing else in that template names who was paid.
  /\binfo\s*:\s*([A-Za-z0-9][A-Za-z0-9&.'_\-* ]{2,48}?)(?=[.,;\n]|\s+(?:the\s+available|available|avl|total)\b|$)/i,
  // SBI's NEFT mail names the counterparty in a labelled field, never after a
  // preposition: "Sent by: MUNDRA SOLAR PV LIMITED Sender Bank IFSC: ...".
  /\bsent by\s*:\s*([A-Za-z0-9][A-Za-z0-9&.,'()_\- /]{2,60}?)(?=\s+(?:sender|beneficiary|ifsc|date|utr|amount)\b|[.,;\n]|$)/i,
  /\bbeneficiary name\s*:\s*([A-Za-z0-9][A-Za-z0-9&.,'()_\- ]{2,60}?)(?=\s+(?:beneficiary|sender|ifsc|date|utr|amount|a\/c)\b|[.,;\n]|$)/i,
  // A fee debit closes with a dash label: "Debited INR 59.00 on 04/09/26 -ACH
  // CHARGES". A lowercase tail ("-dUPLICATE STATE") is a truncated fragment,
  // not a payee, so the label has to open with a capital.
  /\bon\s+\d{1,2}\/\d{1,2}\/\d{2,4}\s*-\s*([A-Z][A-Za-z ]{2,40})(?=[.-]|$)/,
];

/**
 * Marketing mail is allowed through the sender filter and often carries a rupee
 * figure ("save up to ₹7,000"), but it never names the account it debited or a
 * transaction reference, so it must stay out of the ledger.
 */
const TRANSACTION_VERB =
  /\b(?:debited|credited|spent|withdrawn|refund(?:ed)?|reversed|reversal|has\s+(?:a\s+)?(?:debit|credit)|has\s+been\s+(?:debited|credited|processed)|transaction\s+of|payment\s+of|payment\s+received|payment\s+was\s+successful|was\s+paid)\b/i;

const JUNK_MERCHANT =
  /html\s*format|click\s*here|unsubscribe|terms\s*(?:and|&)\s*conditions|privacy\s*policy|discretion|warranty|password|kyc|additional\s+cost|toll\s*free|auto\s*generated|do\s+not\s+reply|customer\s*care|contact\s+us|report\s+fraud|available\s+credit|capping|https?:|www\.|@[a-z0-9-]+\.|email\s+address|\bthis\s+email\b|automated\s+message|raise\s+(?:a\s+)?dispute|\bdispute\b|beneficiary\s+bank|open\s+the\s+attachment|mobile\s+banking|\bupi\s+card\b|\d+\s*pts?\s*per\s*rs|apply\s*(?:&|and)\s*link|^\d+\s+of\s+(?:rs|inr|₹)/i;

/**
 * A candidate that opens with a function word came from prose, not a payee.
 * The word must end where the word ends: card alerts carry payees such as
 * "PAY*BLINKIT", where `*` closes the token but the name continues, and a
 * plain `\b` there threw the shop away.
 */
const PROSE_START =
  /^(?:the|their|this|that|these|and|all|some|any|no|not|be|is|are|was|were|will|would|can|could|should|may|might|must|it|its|if|for|to|at|in|on|of|or|as|by|from|with|view|receive|exercise|report|click|please|your|you|we|our|us|contact|download|update|ensure|know|get|see|read|track|manage|activate|apply|verify|pay|make|continue|check|avail|join|explore|discover|shop|buy|order|book|register|subscribe|call|visit|write|send|reply|qualify|location|raise|login|log|access|study|incorrect|open|beneficiary|inform)(?=[\s,;.:]|$)/i;

export const MERCHANT_STOP = new Set([
  "rs",
  "inr",
  "upi",
  "neft",
  "imps",
  "your",
  "the",
  "account",
  "card",
  "bank",
  "ac",
  "a/c",
  "ending",
  "ref",
  "refno",
  "vpa",
  "payment",
  "transaction",
  "successful",
  "success",
  "creditcard",
  "credit card",
  "debit card",
  "credit refund",
  // A bank writes "the payment of INR 7550.00 for nil" when the merchant is
  // unknown; the literal word is never a payee.
  "nil",
  "na",
]);

/**
 * Amazon Pay and some banks close the sentence with a status clause: "payment to
 * Zomato Limited was successful", "payment to X is approved". The payee is what
 * comes before the verb; without this cut the clause is stored as part of the
 * name and the same shop is filed under two spellings.
 */
const STATUS_PHRASE =
  /\s+(?:was|is|are|were|has|have|had|been|being|got)\s+(?:successful(?:ly)?|success|approved|completed|processed|declined|failed|done|credited|debited|received|initiated|confirmed|pending|reversed|refunded)\b.*$/i;

/** A status word left dangling at the end, with no verb in front of it. */
const TRAILING_STATUS =
  /[\s,:-]+(?:was|is|are|were|has|have|had|been|being|successful(?:ly)?|success|approved|completed|processed|declined|failed|done|initiated|confirmed|pending|reversed|refunded)$/i;

export function cleanMerchant(value: string | null): string | null {
  if (!value) return null;
  let cleaned = value
    .replace(/\s+/g, " ")
    .replace(/^[-:.\s]+|[-:.,;\s]+$/g, "")
    // Axis prints "null*" in front of a card payee whose prefix it lost.
    .replace(/^null\*+\s*/i, "")
    .replace(/\b(?:on|via|ref|dt|dated)\b.*$/i, "")
    // "trf to FAMILY PLANNING Refno 670501240709": the reference is not part
    // of the payee, and leaving it in makes the digit guard throw the name away.
    .replace(/\b(?:refno|ref\.?\s*no|rrn|utr|order\s*id)\b.*$/i, "")
    // SBI prints the counterparty account after the name: "transfer to
    // SOLARSQUARE ENERGY PRIV Ac x0736". The masked account is not the shop.
    .replace(/\s+(?:a\/c|ac|account)\s+(?:x|\*){1,4}\d{2,4}\b.*$/i, "")
    .replace(STATUS_PHRASE, "")
    .trim();
  // Repeat: "Zomato Limited successful was" can shed one word at a time.
  while (TRAILING_STATUS.test(cleaned)) cleaned = cleaned.replace(TRAILING_STATUS, "").trim();
  cleaned = cleaned.replace(/[-:.,;\s]+$/g, "");
  // HDFC glues the order number to the payee ("GROFERSC4747829"): a trailing
  // digit run of five or more is a reference, never part of the name.
  // The name must open with a letter: "022-REF0000000001" is a helpline, not a
  // payee whose reference happened to be trimmed away.
  const withoutReference = cleaned.replace(/\s*\d{5,}$/, "");
  if (
    withoutReference !== cleaned &&
    /^[A-Za-z]/.test(withoutReference) &&
    /[A-Za-z]{3}/.test(withoutReference)
  ) {
    cleaned = withoutReference;
  }
  if (cleaned.length < 3 || cleaned.length > 60) return null;
  if (MERCHANT_STOP.has(cleaned.toLowerCase())) return null;
  // Digit groups with spaces are phone/toll-free numbers, never payees.
  if (/^[\d\s()+./-]{3,}$/.test(cleaned)) return null;
  // A long digit run is a phone number, OTP or account id, not a payee.
  if (/\d{5,}/.test(cleaned)) return null;
  // A shop may open with a capitalised "The" ("THE CHENNAI SHOPPING M"); the
  // word is prose only when it opens a filler phrase like "the payment of".
  const theShop =
    /^[Tt][Hh][Ee]\s+[A-Z]/.test(cleaned) &&
    !/^the\s+(?:payment|transaction|amount|card|account|bank|merchant|beneficiary|customer|available|total|following|above|said)\b/i.test(
      cleaned,
    );
  if ((PROSE_START.test(cleaned) && !theShop) || JUNK_MERCHANT.test(cleaned)) return null;
  // Some banks send the payee as one run of letters: "URBANCLAPTECHNOLOGIES"
  // is three words. The split happens here, before the row is written, so the
  // ledger, the search tokens and a learnt merchant rule all see the same name.
  return spaceGluedMerchant(cleaned);
}

function detectMerchant(text: string): string | null {
  for (const pattern of MERCHANT_PATTERNS) {
    const match = text.match(pattern);
    const candidate = cleanMerchant(match?.[1] ?? null);
    if (candidate) return candidate;
  }
  return null;
}

/**
 * `ref` needs a boundary of its own: "refreshed every day" and "preferred"
 * are prose, and a captured fragment there anchors a marketing mail.
 */
const REFERENCE =
  /\b(?:rrn|utr|ref(?:erence)?|txn\s*id|transaction\s*(?:no|number|id))\b\.?\s*(?:(?:no|id|number)\b\.?)?\s*[:#]?\s*([A-Za-z0-9]{6,24})\b/i;

function detectReference(text: string): string | null {
  return text.match(REFERENCE)?.[1] ?? null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A body date is only trusted when it is plausible for the message: up to two
 * days ahead (clock skew, timezone) and up to 400 days back (12-month
 * backfill). A stray "2026" in a marketing footer must never become a txn date.
 */
function plausible(parsed: Date, fallback: Date): boolean {
  const delta = parsed.getTime() - fallback.getTime();
  return delta <= 2 * 24 * 60 * 60 * 1000 && delta >= -400 * 24 * 60 * 60 * 1000;
}

/** dd-mm-yy, dd/mm/yyyy or 12-Nov-26 with an optional HH:MM, read as IST. */
export function detectOccurredAt(text: string, fallback: Date): Date | null {
  const numeric = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[ T,](\d{1,2}):(\d{2}))?/);
  if (numeric) {
    const [, day, month, year, hour, minute] = numeric;
    const fullYear = Number(year) < 100 ? 2000 + Number(year) : Number(year);
    const iso = `${fullYear}-${String(Number(month)).padStart(2, "0")}-${String(Number(day)).padStart(2, "0")}T${String(Number(hour ?? "0")).padStart(2, "0")}:${String(Number(minute ?? "0")).padStart(2, "0")}`;
    const parsed = istWallClock(iso);
    if (parsed && plausible(parsed, fallback)) return parsed;
  }

  const named = text.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?[\s-](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]+(\d{2,4})(?:[ T,](\d{1,2}):(\d{2}))?/i,
  );
  if (named) {
    const [, day, monthName, year, hour, minute] = named;
    const month = (MONTHS.indexOf((monthName ?? "").toLowerCase()) + 1).toString().padStart(2, "0");
    const fullYear = Number(year) < 100 ? 2000 + Number(year) : Number(year);
    const iso = `${fullYear}-${month}-${String(Number(day)).padStart(2, "0")}T${String(Number(hour ?? "0")).padStart(2, "0")}:${String(Number(minute ?? "0")).padStart(2, "0")}`;
    const parsed = istWallClock(iso);
    if (parsed && plausible(parsed, fallback)) return parsed;
  }

  // Month-first templates, e.g. SBI's "Date & Time Nov 23, 2026, 13:06".
  const monthFirst = text.match(
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2}),?\s+(\d{2,4})(?:[ T,]+(\d{1,2}):(\d{2}))?/i,
  );
  if (monthFirst) {
    const [, monthName, day, year, hour, minute] = monthFirst;
    const month = (MONTHS.indexOf((monthName ?? "").toLowerCase()) + 1).toString().padStart(2, "0");
    const fullYear = Number(year) < 100 ? 2000 + Number(year) : Number(year);
    const iso = `${fullYear}-${month}-${String(Number(day)).padStart(2, "0")}T${String(Number(hour ?? "0")).padStart(2, "0")}:${String(Number(minute ?? "0")).padStart(2, "0")}`;
    const parsed = istWallClock(iso);
    if (parsed && plausible(parsed, fallback)) return parsed;
  }

  return null;
}

/** Local copy so the parser has no Next.js-only imports and stays testable. */
function istWallClock(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number);
  if (!y || !mo || !d) return null;
  return new Date(Date.UTC(y, mo - 1, d, h ?? 0, mi ?? 0) - 5.5 * 60 * 60 * 1000);
}

export function parseAlert(alert: AlertText): ParsedAlert {
  // Mail arrives with CRLF from a Windows client or SMTP, and LF from a
  // Linux/CI checkout. Patterns below treat `\n` as a phrase terminator, so a
  // leftover `\r` silently changes what they can match: the same message then
  // parsed one way on the owner's machine and another way in CI. Normalise
  // once, so the parse depends on the words and never on the line endings.
  // Collapse table-layout padding once here too: mail stored before the fetch
  // compactor still carries runs of spaces that push a payee or card number
  // out of the window around the amount.
  const text = `${alert.subject ?? ""}\n${alert.body}`
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n+/g, "\n")
    .trim();
  const sender = senderTemplate(alert.from);
  // CRED sends editorial mail that quotes rupee amounts and spend words. Only
  // its bill-payment confirmation is a real movement.
  const credPromo =
    sender.id === "cred" &&
    !/payment\s+details|payment\s+was\s+successful|bill\s+payment\s+was\s+successful|paid\s+to\s+your\s+[^.\n]{0,40}\bcard\b|payment\s+of\s+(?:rs\.?|inr|₹)/i.test(
      text,
    );
  // A scheduled or pre-debit notice is a promise, not a payment.
  const scheduled = isScheduledAlert(text);

  const amount = findAmount(text);
  const amountPaise = amount?.paise ?? null;
  // Money is described next to its amount. A payee, card number or verb only
  // counts when it sits in that neighbourhood; footers talk about "offers that
  // may be withdrawn" and toll-free numbers, and must not fake a transaction.
  const focus = amount ? text.slice(Math.max(0, amount.index - 260), amount.index + 320) : text;

  const direction = detectDirection(text);
  const approvedSpend =
    /\bcredit\s*card\b/i.test(text) &&
    /\btransaction\b[^\n]{0,160}\bat\b[^\n]{0,160}\bis\s+approved\b/i.test(text) &&
    !/\b(?:refund|reversal|cashback)\b/i.test(text);
  const mandateSpend = /\be-?mandate\s+(?:was\s+)?processed\b/i.test(text);
  const isCardBill = CARD_BILL.test(text) && Boolean(direction);
  const isSelfTransfer = SELF_TRANSFER.test(text) || isDepositSweep(text);
  const paymentMode = detectMode(text, isCardBill);
  let merchantRaw = detectMerchant(focus);

  // A card-bill alert is a move between the owner's own accounts: the "merchant"
  // is the card issuer and is misleading in the ledger.
  if (isCardBill) merchantRaw = null;

  const last4 = detectLast4(focus);
  const referenceId = detectReference(focus);
  const occurredAt = detectOccurredAt(text, alert.receivedAt);

  // A card number alone is not money moving: "Credit Limit: ₹1,12,000 on your
  // card ending 6419" and "Min. Cumulative Spend: Rs.5,000" both name a card.
  // Only a reference or a verb that says what happened can anchor a row.
  const anchor =
    Boolean(referenceId) ||
    TRANSACTION_VERB.test(focus) ||
    isDepositSweep(text) ||
    approvedSpend ||
    mandateSpend;
  const transactional = amountPaise !== null && direction !== null && anchor;

  // Money-shaped prose without an account, a reference or a transaction verb is
  // a promotion, not a payment: it goes to the review queue, never the ledger.
  // A missing merchant never blocks the row: an amount, a direction and an
  // anchor are what make a movement real. The row lands with no category and
  // shows as Uncategorised, which is what the plan asks for; the old rule made
  // it `parsed_incomplete` and wrote nothing, hiding real spends such as SBI's
  // "has a debit by NACH of Rs 56,259.00".
  let parseStatus: ParseStatus = scheduled
    ? "ignored"
    : isNonTransactionalNoise(text) || credPromo
      ? "ignored"
      : transactional
        ? "parsed"
        : OTP.test(text) || PROMO.test(text)
          ? "ignored"
          : amountPaise !== null && direction === null
            ? "parsed_incomplete"
            : "unparsed";

  // Retailer marketing (Samsung) names an "account" and a rupee figure, so it
  // slips past the promotion filter; it is still never a bank transaction.
  if (PROMO_ONLY_SENDERS.has(sender.id) && isPromotional(text)) parseStatus = "ignored";

  const confidence =
    parseStatus === "parsed"
      ? 0.9
      : parseStatus === "parsed_incomplete"
        ? direction !== null
          ? 0.55
          : 0.4
        : parseStatus === "ignored"
          ? 0.05
          : 0.1;

  return {
    amountPaise,
    direction,
    merchantRaw,
    last4,
    paymentMode,
    referenceId,
    occurredAt,
    isCardBillPayment: isCardBill,
    isSelfTransfer,
    parseStatus,
    confidence,
    templateId: sender.id,
    templateVersion: 1,
  };
}
