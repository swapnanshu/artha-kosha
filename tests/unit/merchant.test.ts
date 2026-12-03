import { describe, expect, test } from "bun:test";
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

describe("merchantRuleKey", () => {
  test("is stable and Firestore-safe", () => {
    // Callers pass an already-normalised (lowercase) merchant, as `merchantNorm`.
    expect(merchantRuleKey("amazon pay india")).toBe("amazon-pay-india");
    expect(merchantRuleKey("amazon-pay-india")).toBe("amazon-pay-india");
  });
});
