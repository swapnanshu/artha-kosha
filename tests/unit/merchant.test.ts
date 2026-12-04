import { describe, expect, test } from "bun:test";
import { cleanMerchant, parseAlert } from "../../src/lib/ingest/parse";
import { merchantRuleKey, merchantTokens, normalizeMerchant } from "../../src/lib/merchant";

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

describe("merchantRuleKey", () => {
  test("is stable and Firestore-safe", () => {
    // Callers pass an already-normalised (lowercase) merchant, as `merchantNorm`.
    expect(merchantRuleKey("amazon pay india")).toBe("amazon-pay-india");
    expect(merchantRuleKey("amazon-pay-india")).toBe("amazon-pay-india");
  });
});
