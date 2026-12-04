import { describe, expect, test } from "bun:test";
import {
  CARD_BILL_CATEGORY,
  cardCycleKey,
  cycleKeyForPayment,
  isCardBillChannel,
  paymentWindow,
  settles,
} from "@/lib/card-payments";
import { istDate } from "@/lib/dates";

describe("recognising a card-bill payment", () => {
  test("an aggregator's debit is a bill payment", () => {
    for (const merchant of [
      "SAVESAGE SOLUTIONS",
      "SAVESAGE SOLUTIONS PRI",
      "CRED",
      "BILLPAY",
      "Credit Card Bill Pay",
      "BILLDESK",
      "BBPS PAYMENT",
      "CC BILL PAYMENT",
    ]) {
      expect(isCardBillChannel(merchant)).toBe(true);
    }
  });

  test("a shop is not", () => {
    for (const merchant of ["SWIGGY", "BLINKIT", "AVENUE SUPERMARTS", "CREDENZA CAFE", null, ""]) {
      expect(isCardBillChannel(merchant)).toBe(false);
    }
  });

  test("the category keeps the id ingest already uses", () => {
    expect(CARD_BILL_CATEGORY).toBe("card-bill");
  });
});

describe("which statement a payment settles", () => {
  // A payment on 29 Nov clears the bill raised by a 15th statement on 15 Nov.
  test("a payment belongs to the cycle it was made in", () => {
    const { start, key } = cycleKeyForPayment(15, new Date("2026-11-29T12:00:00+05:30"));
    expect(key).toBe("2026-11-15");
    expect(start.getTime()).toBe(istDate(2026, 11, 15).getTime());
  });

  test("a payment before the statement day clears the previous cycle", () => {
    const { key } = cycleKeyForPayment(15, new Date("2026-11-05T12:00:00+05:30"));
    expect(key).toBe("2026-10-15");
  });

  test("the key is an IST date, not a UTC one", () => {
    // 00:30 IST on the 15th is still the 14th in UTC.
    const { key } = cycleKeyForPayment(15, new Date("2026-11-15T00:30:00+05:30"));
    expect(key).toBe("2026-11-15");
    expect(cardCycleKey(istDate(2026, 1, 5))).toBe("2026-01-05");
  });
});

describe("the window a bill can be paid in", () => {
  test("it opens on the statement and closes a week after the due date", () => {
    const { start, end } = paymentWindow(20, istDate(2026, 11, 15));
    expect(start.getTime()).toBe(istDate(2026, 11, 15).getTime());
    // A 15th statement with 20 days to pay is due on 5 Dec, so the window
    // closes a week later on 12 Dec.
    expect(end.getTime()).toBe(istDate(2026, 12, 12).getTime());
  });
});

describe("a payment only clears what it covers", () => {
  test("a bill the ledger cannot see is cleared by any recorded payment", () => {
    expect(settles(1_030_200, 0)).toBe(true);
  });

  test("a short payment leaves the bill open", () => {
    expect(settles(500_000, 2_912_017)).toBe(false);
  });

  test("paying at least the bill clears it", () => {
    expect(settles(2_912_017, 2_912_017)).toBe(true);
    expect(settles(3_004_200, 2_912_017)).toBe(true);
  });

  test("no payment recorded is never a cleared bill", () => {
    expect(settles(0, 0)).toBe(false);
  });
});
