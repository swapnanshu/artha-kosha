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
    // The glued digits came off, and the cut "C" of "GROFERS…" with them.
    expect(parsed.merchantRaw).toBe("GROFERS");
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

  test("a card swipe keeps a starred payee such as PAY*BLINKIT", () => {
    const parsed = parse(
      "Card swipe INR358.00 spent at PAY*BLINKIT on RBL Bank credit card (5278) on 27-11-2026.AVL limit- INR441,405.47. Not you? Call 022-62327777",
      "rbl",
      "Alert: Your RBL Bank Credit Card has just been swiped",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(35800);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("PAY*BLINKIT");
  });

  test("ICICI's Info field is the payee when nothing else names it", () => {
    const parsed = parse(
      "ICICI Bank Online Dear Customer, Your ICICI Bank Credit Card XX1011 has been used for a transaction of INR 750.00 on Feb 09, 2026 at 01:05:47. Info: AMAZON PAY IN UTILITY. The Available Credit Limit on your card is INR 1,36,946.52",
      "credit_cards@icicibank.com",
      "Transaction alert for your ICICI Bank Credit Card",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.merchantRaw).toBe("AMAZON PAY IN UTILITY");
  });

  test("SBI's NEFT mail names the sender in a labelled field", () => {
    const parsed = parse(
      "Dear Customer, Thank you for banking with State Bank of India. Your account has been credited for NEFT received as per the details given below Credited to Your A/c: XX9711 Amount: INR 2,53,404.00 UTR No.: AXNH261200041179 Date: 30/04/2026 Sent by: MUNDRA SOLAR PV LIMITED Sender Bank IFSC: UTIB0001530",
      "neftinfo.itps@alerts.sbi.bank.in",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.merchantRaw).toBe("MUNDRA SOLAR PV LIMITED");
  });

  test("a dash label after the date names a bank charge", () => {
    const parsed = parse(
      "Greetings from SBI ! Your AC XXXXX579711 Debited INR 59.00 on 04/09/26 -ACH CHARGES. Avl Bal INR 1,83,779.43.-SBI",
      "cbsalerts.sbi@alerts.sbi.bank.in",
    );
    expect(parsed.merchantRaw).toBe("ACH CHARGES");
  });

  test("line endings never change what the parser reads", () => {
    // A CRLF checkout and an LF one must produce the same parse: a leftover
    // `\r` used to hide a phrase terminator, so CI and the owner's Windows
    // machine disagreed about the same marketing mail.
    const lf = [
      "Exciting rewards on spending",
      "at your favourite international destinations",
      "Now earn rewards on every transaction using your ICICI Bank Visa Credit Card XXXX.",
      "Tap to pay with Visa payment partners",
      "By clicking Know More you will be redirected to a third-party app. Verify the app before proceeding to",
      "MERCHANT_EIGHT.",
    ].join("\n");
    expect(parse(lf.replace(/\n/g, "\r\n"), "icici")).toEqual(parse(lf, "icici"));
  });

  test("HDFC's card mail parses although its footer says system-generated email", () => {
    const body = [
      "Dear Customer,",
      "Greetings from HDFC Bank.",
      "We would like to inform you that Rs. 8095.00 has been debited from your HDFC Bank Credit Card ending 2911 towards YESMADAM on 13 Dec, 2026 at 15:42:57 .",
      "To check your available balance, outstanding amount, or view recent transactions, you may use:",
      "Mycards: https://mycards.hdfc.bank.in",
      "What You Can Do: Report Unauthorised Transaction Submit the Online Dispute Form: Click Here Email us at: cc.disputes@hdfc.bank.in",
      "(This is a system-generated email.Please do not reply)",
      "© HDFC Bank",
    ].join("\r\n");
    const parsed = parse(
      body,
      "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>",
      "A payment was made using your Credit Card",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(809500);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("YES MADAM");
    expect(parsed.last4).toBe("2911");
  });

  test("a shop named The … keeps its name and does not fall back to prose", () => {
    const body =
      "Dear Customer, Greetings from HDFC Bank. We would like to inform you that Rs. 6538.00 has been debited from your HDFC Bank Credit Card ending 2911 towards THE CHENNAI SHOPPING M on 31 Oct, 2026 at 19:40:48 . To check your available balance, you may use Mycards: https://mycards.hdfc.bank.in (This is a system-generated email.Please do not reply)";
    const parsed = parse(
      body,
      "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>",
      "A payment was made using your Credit Card",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(653800);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("THE CHENNAI SHOPPING M");
  });

  test("a truncated lowercase dash tail is not a payee", () => {
    const parsed = parse(
      "Greetings from SBI ! Your AC XXXXX579711 Debited INR 118.00 on 13/02/26 -dUPLICATE STATE. Avl Bal INR 1,30,951.61.-SBI",
      "cbsalerts.sbi@alerts.sbi.bank.in",
    );
    expect(parsed.merchantRaw).toBeNull();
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
