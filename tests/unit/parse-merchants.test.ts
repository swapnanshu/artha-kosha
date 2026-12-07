import { describe, expect, test } from "bun:test";
import { parseAlert } from "@/lib/ingest/parse";

/**
 * Real message shapes that used to lose their payee or invent a row. Amounts,
 * card numbers and references here are invented; the wording is the bank's.
 */
function parse(body: string, from: string, subject = "") {
  return parseAlert({
    from,
    subject,
    body,
    receivedAt: new Date("2026-12-04T12:00:00.000Z"),
  });
}

describe("merchant extraction", () => {
  test("HDFC's glued order number does not hide the shop", () => {
    const parsed = parse(
      "Spent Rs.343 On HDFC Bank Card 2911 At GROFERSC4747829 On 2026-12-03:20:44:36.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 2911 to 7308080808",
      "hdfc",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(34300);
    expect(parsed.merchantRaw).toBe("GROFERSC");
  });

  test("ICICI names the payee after the date, not only after 'at'", () => {
    const parsed = parse(
      "INR 239.39 spent using ICICI Bank Card XX1011 on 04-Dec-26 on CAS*CTRLX TECHN. Avl Limit: INR 5,97,610.79. If not you, call 1800 2662/SMS BLOCK 1011 to 9215676766.",
      "icici",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(23939);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("CAS*CTRLX TECHN");
  });

  test("SBI's 'trf to X Refno N' keeps the payee and drops the reference", () => {
    const parsed = parse(
      "Dear UPI user A/C X9711 debited by 2000.00 on date 05Dec26 trf to FAMILY PLANNING Refno 670501240709 If not u? call-1800111109 for other services-18001234-SBI",
      "sbi",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(200000);
    expect(parsed.merchantRaw).toBe("FAMILY PLANNING");
  });

  test("a wallet refund names the merchant, not the mailing footer", () => {
    const body = [
      "Hi Customer,",
      "",
      "Your refund of ₹28.0 for SWIGGY BUSINESS is Completed",
      "",
      "Amount:    ₹28.0",
      "Payment date:    Sunday, 04 October, 2026 15:27:58 PM IST",
      "",
      "This email was sent from an email address that can't receive emails. Please don't reply to this email.",
    ].join("\r\n");
    const parsed = parse(
      body,
      "amazonpay",
      "Your refund of ₹28.0 for SWIGGY BUSINESS is Completed",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.direction).toBe("credit");
    expect(parsed.merchantRaw).toBe("SWIGGY BUSINESS");
  });
});

describe("scheduled and pre-debit notices", () => {
  test("RBL's scheduled debit is not a payment", () => {
    const parsed = parse(
      "Payment to Rentomojo Limited for Rs. 7550.00 is scheduled for debit on 04-12-26 on RBL Bank Credit Card 5278 for Mandate Ref no : RBvXnyrGRS. To stop, login at the bank website",
      "rbl",
    );
    expect(parsed.parseStatus).toBe("ignored");
    expect(parsed.confidence).toBe(0.05);
  });

  test("an IndusInd e-mandate pre-debit notification is not a payment", () => {
    const parsed = parse(
      "e-Mandate Pre-Debit Notification\r\nDear Customer,The payment of INR 7550.00 for nil will be auto debited via your IndusInd Bank Credit Card 1854 by nil.If you wish to deactivate the AutoPay facility against ID ABC123, please login.",
      "indusind",
    );
    expect(parsed.parseStatus).toBe("ignored");
  });

  test("a completed debit is still a payment", () => {
    const parsed = parse(
      "INR 500.00 debited from A/c XX1234 on 04-12-26 to SWIGGY. Ref 123456789",
      "hdfc",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.merchantRaw).toBe("SWIGGY");
  });
});
