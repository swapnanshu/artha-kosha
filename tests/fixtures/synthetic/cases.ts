/**
 * Hand-written alert bodies for the banks, cards and wallets this owner holds
 * (or may add later). Every body here is invented: no real message, name,
 * account or reference is copied, so this layer needs no redaction pass.
 *
 * Each family carries two cases:
 *
 *   - `ideal`   — the shape the bank actually sends when everything is present.
 *                 It must parse: amount, direction, payee and instrument.
 *   - `failure` — a real variant the parser cannot read correctly today. It is
 *                 pinned with a `gap` so the miss is visible and a future fix
 *                 shows up as a deliberate diff rather than silence.
 *
 * Expected output lives in `expected.json` and is regenerated with
 * `bun run fixtures:write`; `fixtures:check` diffs against it.
 */
export type SyntheticKind = "ideal" | "failure";

export interface SyntheticCase {
  /** File/table name; also the key in expected.json. */
  name: string;
  kind: SyntheticKind;
  /** Synthetic sender token, never an address, so no fixture carries a mailbox. */
  from: string;
  subject: string;
  receivedAt: string;
  body: string;
  /** Required on `failure`: what the parser misses or gets wrong. */
  gap?: string;
}

const SMS = "";

export const SYNTHETIC_CASES: SyntheticCase[] = [
  // ── HDFC ────────────────────────────────────────────────────────────────
  {
    name: "hdfc-card-ideal",
    kind: "ideal",
    from: "hdfc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Spent Rs.1,299.00 On HDFC Bank Credit Card Ending 4412 At AMAZON INDIA On 03-12-26 20:44:36. Avl Limit: Rs.78,701.00.",
  },
  {
    name: "hdfc-card-failure-balance-first",
    kind: "failure",
    from: "hdfc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Avl Bal Rs.1,54,320.55 as on 03-12-26. Txn Rs.899.00 debited on HDFC Bank Credit Card Ending 4412 at FLIPKART.",
    gap: "The available balance is quoted before the transaction, so the first rupee figure wins and the row records the balance instead of the spend.",
  },
  {
    name: "hdfc-self-transfer-ideal",
    kind: "ideal",
    from: "hdfc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Sent Rs.5,000.00 from HDFC Bank A/c XX4412 to your own HDFC Bank A/c XX8899 on 03-12-26. Ref 441209886.",
  },
  {
    name: "hdfc-card-bill-ideal",
    kind: "ideal",
    from: "hdfc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Payment of Rs.12,500.00 received on your HDFC Bank Credit Card ending 4412 on 03-12-26. Thank you for your payment.",
  },

  // ── ICICI (Amazon Pay card, Platinum card) ──────────────────────────────
  {
    name: "icici-card-ideal",
    kind: "ideal",
    from: "icici",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "ICICI Bank Credit Card XX9012 was debited with INR 2,450.00 on 03-Dec-26 at SWIGGY. Avl Limit: INR 48,000.00.",
  },
  {
    name: "icici-card-failure-placeholder-payee",
    kind: "failure",
    from: "icici",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "ICICI Bank Credit Card XX9012 debited INR 640.00 on 03-Dec-26 towards merchant settlement. Ref 445120983.",
    gap: "The alert never names the payee, so the generic phrase after \"towards\" is stored as the merchant.",
  },

  // ── Axis (Flipkart card) ────────────────────────────────────────────────
  {
    name: "axis-card-ideal",
    kind: "ideal",
    from: "axis",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Your Axis Bank Credit Card ending 7788 has been debited for Rs.1,499.00 at FLIPKART on 03-12-26. Avl Limit: Rs.56,501.00.",
  },
  {
    name: "axis-card-failure-no-payee",
    kind: "failure",
    from: "axis",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Axis Bank: INR 250.00 debited on 03-12-26 for UPI transaction. Ref 416782390.",
    gap: "No payee is printed, so the row lands uncategorised instead of being held for a merchant name.",
  },

  // ── RBL (BMS Play card) ─────────────────────────────────────────────────
  {
    name: "rbl-card-ideal",
    kind: "ideal",
    from: "rbl",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "RBL Bank Credit Card XX3344 debited Rs.350.00 on 03-12-26 at BOOKMYSHOW. Ref 887120934.",
  },
  {
    name: "rbl-card-failure-merchant-label",
    kind: "failure",
    from: "rbl",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "INR 1,200.00 spent on your RBL Bank Credit Card XX3344. Merchant: PVR CINEMAS. Date 03-12-26.",
    gap: "Only the \"Merchant name\" label is recognised; a bare \"Merchant:\" field is ignored and the payee is lost.",
  },

  // ── IndusInd (Legend card) ─────────────────────────────────────────────
  {
    name: "indusind-card-ideal",
    kind: "ideal",
    from: "indusind",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "IndusInd Bank Credit Card XX5566 debited for Rs.2,199.00 at CROMA on 03-12-26. Avl Limit: Rs.63,801.00.",
  },
  {
    name: "indusind-card-failure-emi-conversion",
    kind: "failure",
    from: "indusind",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "IndusInd Bank Credit Card XX5566: Rs.2,199.00 converted to EMI on 03-12-26. Ref 771209345.",
    gap: "An EMI conversion has no debit or credit verb, so the row is left incomplete even though money moved.",
  },

  // ── Kotak (PVR card) ───────────────────────────────────────────────────
  {
    name: "kotak-card-ideal",
    kind: "ideal",
    from: "kotak",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Kotak Bank Credit Card XX7788 debited Rs.899.00 at SWIGGY on 03-12-26. Avl Limit: Rs.41,101.00.",
  },
  {
    name: "kotak-card-failure-payee-withheld",
    kind: "failure",
    from: "kotak",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Rs.899.00 was debited from your Kotak Bank Credit Card XX7788 on 03-12-26. Merchant name not available.",
    gap: "Kotak's anonymised variant carries no payee; it parses with a null merchant and must be reviewed.",
  },

  // ── AU (ixigo card) ────────────────────────────────────────────────────
  {
    name: "au-card-ideal",
    kind: "ideal",
    from: "aubank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "AU Bank Credit Card XX9900 spent Rs.549.00 at UPI/FEELING COMPUTERS on 03-12-26. Ref 551203498.",
  },
  {
    name: "au-card-failure-generic-payee",
    kind: "failure",
    from: "aubank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "AU Bank Credit Card XX9900: Rs.549.00 debited on 03-12-26. Txn at UPI merchant. Ref 551203498.",
    gap: "With no merchant component after the UPI prefix, the literal words \"UPI merchant\" become the payee.",
  },

  // ── SBI (Pulse card, Rupay Select debit, savings account) ──────────────
  {
    name: "sbi-card-ideal",
    kind: "ideal",
    from: "sbi",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Your SBI Credit Card ending 4412 has a debit of Rs.7,550.00 on Dec 03, 2026 at AMAZON PAY INDIA.",
  },
  {
    name: "sbi-card-failure-tabular-no-verb",
    kind: "failure",
    from: "sbi",
    subject: "SBI Card transaction",
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Amount (INR) 7,550.00\nDate & Time Dec 03, 2026\nCard Ending 4412",
    gap: "The tabular mail quotes an amount and a card but no verb or reference, so the row stays incomplete.",
  },
  {
    name: "sbi-debitcard-ideal",
    kind: "ideal",
    from: "sbi",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBI: Rs.1,250.00 debited from A/c XX4412 on 03-12-26 at BIGBAZAAR via Debit Card. Ref 661209341.",
  },
  {
    name: "sbi-debitcard-failure-pos-no-payee",
    kind: "failure",
    from: "sbi",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBI: Rs.1,250.00 debited from A/c XX4412 on 03-12-26 via POS. Ref 661209341.",
    gap: "A POS alert without the terminal name parses with a null merchant.",
  },
  {
    name: "sbi-bank-ideal",
    kind: "ideal",
    from: "sbi",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBI: INR 25,000.00 credited to your A/c XX4412 on 03-12-26 by NEFT. Ref 991203456.",
  },
  {
    name: "sbi-bank-failure-txn-abbreviation",
    kind: "failure",
    from: "sbi",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBI: Txn of INR 25,000.00 on 03-12-26 in A/c XX4412. Avl Bal INR 1,02,500.00.",
    gap: "The \"Txn of\" abbreviation is not an anchor and carries no direction, so the credit is not recorded.",
  },
  {
    name: "sbi-fd-sweep-ideal",
    kind: "ideal",
    from: "sbi",
    subject: SMS,
    receivedAt: "2026-10-30T10:00:00.000Z",
    body: "Multi Option Dep (FD) of Rs 3,50,000.00 created on 30-10-26 by Auto Sweep out of your SB A/c XX4412.",
  },

  // ── SBM / Niyo ─────────────────────────────────────────────────────────
  {
    name: "niyo-card-ideal",
    kind: "ideal",
    from: "niyo",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Niyo: Your SBM Credit Card XX8899 was debited INR 12.50 at NETFLIX on 03-12-26. Ref 331209877.",
  },
  {
    name: "niyo-card-failure-foreign-currency",
    kind: "failure",
    from: "niyo",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Niyo: USD 4.99 debited from your card ending 8899 at NETFLIX on 03-12-26. Ref 331209877.",
    gap: "A foreign-currency alert without the INR figure has no readable amount and is dropped.",
  },
  {
    name: "sbm-card-ideal",
    kind: "ideal",
    from: "sbm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBM Bank: Your Credit Card XX2233 was debited INR 3,499.00 at MYNTRA on 03-12-26. Avl Limit INR 26,501.00.",
  },
  {
    name: "sbm-card-failure-no-payee",
    kind: "failure",
    from: "sbm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBM Bank Credit Card XX2233: INR 3,499.00 spent on 03-12-26. Payee details not available.",
    gap: "A bare \"Payee\" label with no value captures the following prose (\"details not available\") as the merchant.",
  },
  {
    name: "sbm-bank-ideal",
    kind: "ideal",
    from: "sbm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBM Bank: INR 50,000.00 credited to A/c XX7788 on 03-12-26 by IMPS. Ref 441209876.",
  },
  {
    name: "sbm-bank-failure-received-verb",
    kind: "failure",
    from: "sbm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBM Bank: INR 50,000.00 received in A/c XX7788 on 03-12-26 via IMPS.",
    gap: "\"Received\" sets the direction but is not a transaction verb or a reference, so the credit is left unparsed.",
  },
  {
    name: "sbm-debitcard-ideal",
    kind: "ideal",
    from: "sbm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBM Bank: Rs.780.00 debited from A/c XX7788 on 03-12-26 at DMART via Debit Card. Ref 441209877.",
  },
  {
    name: "sbm-debitcard-failure-pos-placeholder",
    kind: "failure",
    from: "sbm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "SBM Bank: Rs.780.00 debited from A/c XX7788 on 03-12-26. Txn at POS terminal.",
    gap: "The POS placeholder is stored as the payee because no terminal name is printed.",
  },

  // ── Wallets and UPI apps ───────────────────────────────────────────────
  {
    name: "amazonpay-wallet-ideal",
    kind: "ideal",
    from: "amazonpay",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Amazon Pay: Rs.450.00 paid to CAFE COFFEE DAY using Amazon Pay Balance on 03-12-26. Txn ID 441209871.",
  },
  {
    name: "amazonpay-wallet-failure-no-payee",
    kind: "failure",
    from: "amazonpay",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Amazon Pay: Rs.450.00 paid using Amazon Pay Balance on 03-12-26. Txn ID 441209871.",
    gap: "Wallet spends often omit the payee; the row parses with a null merchant.",
  },
  {
    name: "paytm-wallet-ideal",
    kind: "ideal",
    from: "paytm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Paytm: Rs.120.00 paid to METRO CABS from your Paytm Wallet on 03-12-26. Txn ID 441209872.",
  },
  {
    name: "paytm-wallet-failure-no-payee",
    kind: "failure",
    from: "paytm",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Paytm: Rs.120.00 paid from Paytm Wallet on 03-12-26. Order 441209872.",
    gap: "An Order id is not recognised as a reference and no payee is printed, so the alert has no anchor and is dropped.",
  },
  {
    name: "cred-pay-ideal",
    kind: "ideal",
    from: "cred club",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "CRED: Rs.4,200.00 paid to your HDFC Bank Credit Card on 03-12-26. Ref 441209873.",
  },
  {
    name: "cred-pay-failure-marketing-amount",
    kind: "failure",
    from: "cred club",
    subject: "your savings could be doing more",
    receivedAt: "2026-06-06T14:12:26.000Z",
    body: "CRED: Get up to Rs.4 lakh* on your credit card bill payments. Apply now on the CRED app.",
    gap: "Marketing copy reads \"Rs.4 lakh\" as a ₹4.00 figure; only the promotion filter stops it, and the longer variant in the real-alert suite is recorded as a ₹4.00 credit.",
  },
  {
    name: "gpay-ideal",
    kind: "ideal",
    from: "gpay",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Google Pay: Rs.250.00 sent to RAMESH KIRANA on 03-12-26 via UPI. UPI Ref 441209874.",
  },
  {
    name: "gpay-failure-no-payee",
    kind: "failure",
    from: "gpay",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Google Pay: Rs.250.00 sent via UPI on 03-12-26. UPI Ref 441209874.",
    gap: "The payee is omitted, so the row is stored without a merchant.",
  },
  {
    name: "phonepe-ideal",
    kind: "ideal",
    from: "phonepe",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "PhonePe: Rs.1,100.00 paid to ELECTRICITY BOARD on 03-12-26 via UPI. Transaction ID 441209875.",
  },
  {
    name: "phonepe-failure-no-payee",
    kind: "failure",
    from: "phonepe",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "PhonePe: Rs.1,100.00 paid on 03-12-26. Transaction ID 441209875.",
    gap: "PhonePe's short variant names no payee, so the row is stored uncategorised.",
  },

  // ── Banks and issuers the owner does not hold yet ──────────────────────
  // These are the "add a card later" cases: the format is here before the
  // first alert arrives, so a new sender needs no parser change to be read.
  {
    name: "idfc-card-ideal",
    kind: "ideal",
    from: "idfc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "IDFC FIRST Bank Credit Card XX6677 debited Rs.1,899.00 at TATA CLIQ on 03-12-26. Ref 441209876.",
  },
  {
    name: "idfc-card-failure-merchant-category",
    kind: "failure",
    from: "idfc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "IDFC FIRST Bank: Rs.1,899.00 debited from Credit Card XX6677 on 03-12-26. Merchant category: E-COMMERCE.",
    gap: "Only a merchant category is printed, so the instrument text becomes the payee.",
  },
  {
    name: "yes-card-ideal",
    kind: "ideal",
    from: "yesbank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Yes Bank Credit Card XX8899 debited Rs.2,600.00 at CROMA on 03-12-26. Avl Limit Rs.37,400.00.",
  },
  {
    name: "amex-card-ideal",
    kind: "ideal",
    from: "amex",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "American Express: Rs.5,600.00 spent on your American Express Credit Card ending 3005 at TAJ HOTELS on 03-12-26. Ref 441209878.",
  },
  {
    name: "amex-card-failure-charge-verb",
    kind: "failure",
    from: "amex",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "American Express: A charge of Rs.5,600.00 was made on your Card ending 3005 on 03-12-26 at TAJ HOTELS.",
    gap: "\"A charge of\" is Amex's standard debit verb and is not recognised, so the row is incomplete.",
  },
  {
    name: "federal-card-ideal",
    kind: "ideal",
    from: "federal bank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Federal Bank Credit Card XX1122 debited Rs.999.00 at ZOMATO on 03-12-26. Ref 441209879.",
  },
  {
    name: "idbi-card-ideal",
    kind: "ideal",
    from: "idbi",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "IDBI Bank Credit Card XX3344 debited Rs.1,450.00 at RELIANCE DIGITAL on 03-12-26. Ref 441209880.",
  },
  {
    name: "bob-bank-ideal",
    kind: "ideal",
    from: "bank of baroda",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Bank of Baroda: INR 15,000.00 debited from A/c XX5566 on 03-12-26 to HDFC LIFE INSURANCE via NEFT. Ref 441209881.",
  },
  {
    name: "union-bank-ideal",
    kind: "ideal",
    from: "union bank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Union Bank: Rs.3,200.00 debited from A/c XX7788 on 03-12-26 at RELIANCE FRESH. Ref 441209882.",
  },
  {
    name: "canara-bank-ideal",
    kind: "ideal",
    from: "canara bank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Canara Bank: Rs.750.00 debited from A/c XX9900 on 03-12-26 via UPI to TEA STALL. Ref 441209883.",
  },
  {
    name: "hsbc-card-ideal",
    kind: "ideal",
    from: "hsbc",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "HSBC Credit Card XX2244 debited Rs.3,750.00 at IKEA on 03-12-26. Ref 441209884.",
  },
  {
    name: "scb-card-ideal",
    kind: "ideal",
    from: "standard chartered",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Standard Chartered Credit Card XX4466 debited Rs.8,900.00 at CROMA on 03-12-26. Ref 441209885.",
  },
  {
    name: "dbs-card-ideal",
    kind: "ideal",
    from: "dbs bank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "DBS Bank Credit Card XX6688 debited Rs.1,275.00 at DECATHLON on 03-12-26. Ref 441209886.",
  },
  {
    name: "bandhan-bank-ideal",
    kind: "ideal",
    from: "bandhan bank",
    subject: SMS,
    receivedAt: "2026-12-03T15:20:00.000Z",
    body: "Bandhan Bank: INR 6,000.00 credited to A/c XX8800 on 03-12-26 by NEFT. Ref 441209887.",
  },
];
