import { describe, expect, test } from "bun:test";
import { parseAlert } from "@/lib/ingest/parse";
import { isGluedMerchantName, spaceGluedMerchant } from "@/lib/word-break";

describe("spaceGluedMerchant", () => {
  test("splits a payee the bank glued together", () => {
    expect(spaceGluedMerchant("SPTRAVELGOOGOO")).toBe("SP TRAVEL GOOGOO");
    expect(spaceGluedMerchant("YESMADAM")).toBe("YES MADAM");
    expect(spaceGluedMerchant("URBANCLAPTECHNOLOGIES")).toBe("URBAN CLAP TECHNOLOGIES");
  });

  test("keeps the spelling of a mixed-case name", () => {
    expect(spaceGluedMerchant("RelianceRetailLtd")).toBe("Reliance Retail Ltd");
    expect(spaceGluedMerchant("AirportLounge")).toBe("Airport Lounge");
  });

  test("leaves a name that already has spaces exactly as it is", () => {
    expect(spaceGluedMerchant("AMAZON PAY INDIA")).toBe("AMAZON PAY INDIA");
    expect(spaceGluedMerchant("SP TRAVEL GOOGOO")).toBe("SP TRAVEL GOOGOO");
    expect(spaceGluedMerchant("Zomato Limited")).toBe("Zomato Limited");
  });

  test("leaves a one-word shop or brand alone", () => {
    for (const name of [
      "SWIGGY",
      "ZOMATO",
      "FLIPKART",
      "BLINKIT",
      "NETFLIX",
      "PAYTM",
      "MYNTRA",
      "SPOTIFY",
      "GOOGLE",
    ]) {
      expect(spaceGluedMerchant(name)).toBe(name);
    }
  });

  test("splits a name the bank cut short and drops the cut letters", () => {
    // A bank field is fixed width, so the last one or two letters are the cut.
    // "URBAN CLAP TECH NOLOGIESI" would invent a word: the whole tail goes.
    expect(spaceGluedMerchant("URBANCLAPTECHNOLOGIESI")).toBe("URBAN CLAP TECHNOLOGIES");
    expect(spaceGluedMerchant("CTRLXTECHNOLOGIESP")).toBe("CTRLX TECHNOLOGIES");
    expect(spaceGluedMerchant("MSDEMIFINEFASHIONPR")).toBe("MS DEMI FINE FASHION");
    expect(spaceGluedMerchant("SEMOLINAKITCHENPRIVAT")).toBe("SEMOLINA KITCHEN PRIVATE");
    // HDFC glues its order number on; the shop is already a whole brand.
    expect(spaceGluedMerchant("GROFERSC")).toBe("GROFERS");
    expect(spaceGluedMerchant("ZOMATOL")).toBe("ZOMATO");
    expect(spaceGluedMerchant("SWIGGYP")).toBe("SWIGGY");
    expect(spaceGluedMerchant("AMAZONIN")).toBe("AMAZON");
    // A spelling the bank itself prints is corrected, so the row files once.
    expect(spaceGluedMerchant("RELIANCERETAILLIMITIED")).toBe("RELIANCE RETAIL LIMITED");
    // A tail that is a real word stays a word.
    expect(spaceGluedMerchant("LOUNGEONEAI")).toBe("LOUNGE ONE AI");
  });

  test("splits the WWW prefix off a web payee", () => {
    expect(spaceGluedMerchant("WWWYESM")).toBe("WWW YESM");
    expect(spaceGluedMerchant("WWWIXIGOCOM")).toBe("WWW IXIGO COM");
  });

  test("leaves a word with no second word exactly as it is", () => {
    expect(spaceGluedMerchant("SPENCER")).toBe("SPENCER");
    expect(spaceGluedMerchant("DONAPAULA")).toBe("DONAPAULA");
  });

  test("leaves anything with punctuation, digits or a space alone", () => {
    expect(spaceGluedMerchant("PAY*BLINKIT")).toBe("PAY*BLINKIT");
    expect(spaceGluedMerchant("CAS*CTRLX TECHN")).toBe("CAS*CTRLX TECHN");
    expect(spaceGluedMerchant("SWIGGY1234")).toBe("SWIGGY1234");
    expect(spaceGluedMerchant("")).toBe("");
    expect(spaceGluedMerchant(null)).toBeNull();
  });

  test("is idempotent", () => {
    const once = spaceGluedMerchant("YESMADAM");
    expect(spaceGluedMerchant(once)).toBe(once);
  });
});

describe("isGluedMerchantName", () => {
  test("flags only a single run of letters", () => {
    expect(isGluedMerchantName("YESMADAM")).toBe(true);
    expect(isGluedMerchantName("YES MADAM")).toBe(false);
    expect(isGluedMerchantName("SWIGGY")).toBe(false);
    expect(isGluedMerchantName(null)).toBe(false);
  });
});

describe("parseAlert merchant cleanup", () => {
  test("a promo SMS is not a spend and names no shop", () => {
    const parsed = parseAlert({
      from: "TX-KOTAKB-P",
      subject: null,
      body: "Still spending without rewards? Apply & link your Kotak UPI Rupay Credit Card to UPI & get 3 pts per Rs.100 spent. https://1.kotak.bank.in/KOTAKB/biHY6a T&C",
      receivedAt: new Date("2026-12-12T05:13:28.610Z"),
    });
    expect(parsed.parseStatus).toBe("ignored");
    expect(parsed.merchantRaw).not.toBe("UPI & get 3 pts per Rs");
  });

  test("the counterparty account is not part of the name", () => {
    const parsed = parseAlert({
      from: "yonosbi@alerts.sbi.bank.in",
      subject: null,
      body: "Dear Customer, SBI Ac x9711 debited Rs.2,36,740.00 for transfer to SOLARSQUARE ENERGY PRIV Ac x0736 dt 31.01.26 Ref SBIN326031218152. Not done by you? Call 1800111109.",
      receivedAt: new Date("2026-01-31T12:00:00.000Z"),
    });
    expect(parsed.merchantRaw).toBe("SOLARSQUARE ENERGY PRIV");
  });

  test("an SBI UPI reversal names no shop", () => {
    const parsed = parseAlert({
      from: "cbsalerts.sbi@alerts.sbi.bank.in",
      subject: null,
      body: "Greetings from SBI ! Your A/C XXXXX579711 has credit for UPI/REVERSAL/612986825539/0905 of Rs 826.00 on 25/05/26. Avl Bal Rs 2,21,941.76.-SBI",
      receivedAt: new Date("2026-05-25T12:00:00.000Z"),
    });
    expect(parsed.merchantRaw).toBeNull();
  });
});

describe("parseAlert merchant spacing", () => {
  test("a glued payee is split before it reaches the row", () => {
    const parsed = parseAlert({
      from: "hdfc",
      subject: "",
      body: "INR 500.00 debited from A/c XX1234 on 04-12-26 to YESMADAM. Ref 123456789",
      receivedAt: new Date("2026-12-04T12:00:00.000Z"),
    });
    expect(parsed.parseStatus).toBe("parsed");
    expect(parsed.merchantRaw).toBe("YES MADAM");
  });
});
