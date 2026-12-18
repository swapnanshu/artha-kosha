import { describe, expect, test } from "bun:test";
import { cleanMerchant, parseAlert } from "../../src/lib/ingest/parse";
import {
  applyMerchantAlias,
  merchantQuality,
  merchantRuleKey,
  merchantTokens,
  normalizeMerchant,
  pickBetterMerchant,
} from "../../src/lib/merchant";

describe("normalizeMerchant", () => {
  test("lowercases and collapses punctuation, keeping digits", () => {
    expect(normalizeMerchant("UPI/SWIGGY/1234@ybl")).toBe("upi swiggy 1234 ybl");
  });

  test("empty input has no key at all", () => {
    expect(normalizeMerchant(null)).toBeNull();
    expect(normalizeMerchant("  ///  ")).toBeNull();
  });
});

describe("merchantTokens", () => {
  test("drops stop words and legal suffixes", () => {
    // Rule: search uses standalone words, never prefixes of the raw string.
    expect(merchantTokens("AMAZON PAY INDIA PVT LTD")).toEqual(["amazon"]);
  });

  test("caps at eight tokens", () => {
    const long = "alpha bravo charlie delta echo foxtrot golf hotel india juliet";
    expect(merchantTokens(long)).toHaveLength(8);
  });

  test("no merchant means no tokens", () => {
    expect(merchantTokens(null)).toEqual([]);
  });
});

describe("cleanMerchant", () => {
  test("cuts the status clause Amazon Pay appends to the payee", () => {
    expect(cleanMerchant("Zomato Limited was successful")).toBe("Zomato Limited");
    expect(cleanMerchant("Uber India is approved")).toBe("Uber India");
    expect(cleanMerchant("SWIGGY was successfully processed")).toBe("SWIGGY");
  });

  test("keeps a real name that merely starts with a status word", () => {
    expect(cleanMerchant("SUCCESS ENTERPRISES")).toBe("SUCCESS ENTERPRISES");
    expect(cleanMerchant("APPROVED CASH & CARRY")).toBe("APPROVED CASH & CARRY");
  });
});

describe("parseAlert merchant", () => {
  test("an Amazon Pay payment names the shop, not its status", () => {
    const parsed = parseAlert({
      from: "payment-updates@amazonpay.in",
      subject: "Your payment to Zomato Limited was successful",
      body: "Your payment to Zomato Limited was successful.\n\nAmount:    ₹253.94",
      receivedAt: new Date("2026-12-03T10:40:00Z"),
    });
    expect(parsed.merchantRaw).toBe("Zomato Limited");
  });
});

describe("merchantQuality", () => {
  test("a full name scores above a cut one", () => {
    expect(merchantQuality("YES MADAM")).toBeGreaterThan(merchantQuality("WWW YESM"));
    // A web gateway in front of a cut name says nothing about the shop.
    expect(merchantQuality("WWW YESM")).toBe(0);
  });

  test("spacing is information", () => {
    expect(merchantQuality("YES MADAM")).toBeGreaterThan(merchantQuality("YESMADAM"));
  });

  test("no name scores zero", () => {
    expect(merchantQuality(null)).toBe(0);
    expect(merchantQuality("www")).toBe(0);
  });
});

describe("pickBetterMerchant", () => {
  test("the clearer name wins", () => {
    expect(pickBetterMerchant("WWW YESM", "YES MADAM")).toBe("YES MADAM");
  });

  test("a later, worse spelling never downgrades", () => {
    expect(pickBetterMerchant("YES MADAM", "WWWYESM")).toBe("YES MADAM");
  });

  test("a missing name is filled", () => {
    expect(pickBetterMerchant(null, "YES MADAM")).toBe("YES MADAM");
  });

  test("an equal spelling keeps the stored name", () => {
    expect(pickBetterMerchant("SWIGGY", "swiggy")).toBe("SWIGGY");
  });

  test("the shop's current name replaces the bank's old name", () => {
    expect(pickBetterMerchant("GROFERS", "BLINKIT")).toBe("BLINKIT");
    expect(pickBetterMerchant("BLINKIT", "GROFERS")).toBe("BLINKIT");
  });

  test("an alias rewrites a lone old name and keeps its case style", () => {
    expect(applyMerchantAlias("GROFERS")).toBe("BLINKIT");
    expect(applyMerchantAlias("Grofers")).toBe("Blinkit");
    expect(applyMerchantAlias("grofers")).toBe("blinkit");
    expect(applyMerchantAlias("BLINKIT")).toBe("BLINKIT");
    expect(applyMerchantAlias(null)).toBeNull();
  });
});

describe("merchantRuleKey", () => {
  test("is stable and Firestore-safe", () => {
    // Callers pass an already-normalised (lowercase) merchant, as `merchantNorm`.
    expect(merchantRuleKey("amazon pay india")).toBe("amazon-pay-india");
    expect(merchantRuleKey("amazon-pay-india")).toBe("amazon-pay-india");
  });
});
