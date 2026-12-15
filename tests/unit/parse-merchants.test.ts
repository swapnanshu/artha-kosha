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

describe("other banks' card mail formats", () => {
  test("an ICICI card spend is a debit even when the mail quotes the credit limit", () => {
    const parsed = parse(
      "ICICI Bank Online Dear Customer, Your ICICI Bank Credit Card XX1011 has been used for a transaction of INR 168.00 on Dec 14, 2026 at 03:10:53. Info: NMCWWD. The Available Credit Limit on your card is INR 5,95,865.15 and Total Credit Limit is INR 6,00,000.00. The above limits are a total of the limits of all the Credit Cards issued to the primary card holder.",
      "ICICI Bank Credit Cards <credit_cards@icici.bank.in>",
      "Transaction alert for your ICICI Bank Credit Card",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(16800);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("NMCWWD");
    expect(parsed.last4).toBe("1011");
  });

  test("an ICICI payment receipt reads the masked card's last group as last4", () => {
    const parsed = parse(
      "Dear Customer, Nov 19,2026 Greetings from ICICI Bank! We have received payment of INR 4,531.68 on your ICICI Bank Credit Card account 4315 XXXX XXXX 1011 on 19-Nov-2026. Looking forward to more opportunities to be of service to you. Thank you.",
      "ICICI Bank Credit Cards <credit_cards@icici.bank.in>",
      "Payment received on your ICICI Bank Credit Card.",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(453168);
    expect(parsed.direction).toBe("credit");
    expect(parsed.last4).toBe("1011");
    expect(parsed.isCardBillPayment).toBe(true);
  });

  test("an ICICI standing-instruction success is a card debit, not a credit", () => {
    const parsed = parse(
      "ICICI Bank Online Dear Customer, We have successfully processed your payment of INR 650.00 towards Google Play, with Standing Instruction YTCNmMgYBi, on 11/08/2026, through your ICICI Bank Credit Card 4000. Click here to manage your Standing Instructions.",
      "ICICI Bank <cards@icici.bank.in>",
      "Transaction Success notification for Standing Instruction on your ICICI Bank Credit Card",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(65000);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("Google Play");
    expect(parsed.last4).toBe("4000");
  });

  test("an Axis card spend is a debit and drops the card name printed after the payee", () => {
    const parsed = parse(
      [
        "12-12-2026 Dear Swapnanshu Milind Borkar,",
        "Here's the summary of your Axis Bank Credit Card Transaction:",
        "Transaction Amount:",
        "INR 4014",
        "Merchant Name:",
        "PAY*FLIPKAR",
        "Axis Bank Credit Card No.",
        "XX6798",
        "Date & Time:",
        "12-12-2026, 00:23:53 IST",
        "Available Limit*: INR 378425.5",
        "Total Credit Limit*: INR 385000",
        "*The information above includes the available and total credit limit across all of your Axis Bank credit cards.",
      ].join("\n"),
      "Axis Bank <alerts@axis.bank.in>",
      "INR 4014 spent on credit card no. XX6798",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(401400);
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("PAY*FLIPKAR");
    expect(parsed.last4).toBe("6798");
  });

  test("Axis's 'Flipkart In Axis Bank' payee is Flipkart", () => {
    const parsed = parse(
      "12-12-2026 Dear Swapnanshu Milind Borkar, Here's the summary of your Axis Bank Credit Card Transaction: Transaction Amount: INR 3526 Merchant Name: Flipkart In Axis Bank Credit Card No. XX6798 Date & Time: 12-12-2026, 00:13:03 IST",
      "Axis Bank <alerts@axis.bank.in>",
      "INR 3526 spent on credit card no. XX6798",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.direction).toBe("debit");
    expect(parsed.merchantRaw).toBe("Flipkart");
  });

  test("an Axis reversal is a credit with its card and payee from the body", () => {
    const parsed = parse(
      "26-02-2026 Dear Swapnanshu Milind Borkar , Here's the summary of the reversal of your transaction: Transaction Amount: INR 891 Merchant Name: MYNTRA DESI Axis Bank Credit Card No. XX6798 Date & Time: 26-02-26, 09:23:35 IST Transaction Status: REVERSED",
      "Axis Bank <alerts@axis.bank.in>",
      "INR 891 txn. reversed at MYNTRA DESI",
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(89100);
    expect(parsed.direction).toBe("credit");
    expect(parsed.merchantRaw).toBe("MYNTRA DESI");
    expect(parsed.last4).toBe("6798");
  });

  test("a declined Axis transaction and a query acknowledgement are not movements", () => {
    const declined = parse(
      "14-03-2026 Dear Swapnanshu Milind Borkar, Thank you for banking with us. We wish to inform you that the transaction of INR 2 on your Card no. XX6798 has declined due to incorrect expiry date. Please retry by entering the correct expiry date.",
      "Axis Bank <alerts@axis.bank.in>",
      "Transaction declined for Axis Bank Credit Card no. XX6798",
    );
    expect(declined.parseStatus).toBe("ignored");
    const query = parse(
      "Dear Customer, This is to inform you that your query reference no. 1234567890 has been registered.",
      "Axis Bank <alerts@axis.bank.in>",
      "Your query reference no. 1234567890 has been registered",
    );
    expect(query.parseStatus).toBe("ignored");
  });

  test("an ICICI tokenisation notice is not a movement", () => {
    const parsed = parse(
      "Dear Customer, Your ICICI Bank Credit Card has been successfully tokenised. Your card is now added to CRED Wallet.",
      "ICICI Bank <credit_cards@icici.bank.in>",
      "Tokenisation successful",
    );
    expect(parsed.parseStatus).toBe("ignored");
  });

  test("AU's 'spent ... is credited back' notice is a refund, not a spend", () => {
    const parsed = parse(
      "Dear Swapnanshu, INR 938.25 spent on your AU Bank Credit Card XX7774 is credited back to your Card. Your available credit limit is INR 216,419.82. For assistance, call us on 180012001500.",
      "AU Bank Credit Card Alerts <aucreditcards.alerts@aubank.in>",
      undefined,
    );
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.amountPaise).toBe(93825);
    expect(parsed.direction).toBe("credit");
    expect(parsed.last4).toBe("7774");
  });

  test("Axis's null* prefix is dropped from a payee", () => {
    const parsed = parse(
      "28-01-2026 Dear Swapnanshu Milind Borkar, Here's the summary of your Axis Bank Credit Card Transaction: Transaction Amount: INR 139 Merchant Name: null*FLIPKA Axis Bank Credit Card No. XX6798 Date & Time: 28-01-2026, 19:51:00 IST",
      "Axis Bank <alerts@axis.bank.in>",
      "INR 139 spent on credit card no. XX6798",
    );
    expect(parsed.merchantRaw).toBe("FLIPKA");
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
