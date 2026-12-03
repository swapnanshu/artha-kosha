import { describe, expect, test } from "bun:test";
import {
  parseRupeesToPaise,
  paiseToInput,
  round2,
  toPaise,
} from "../../src/lib/money";

describe("round2", () => {
  test("caps a rupee value at two decimals", () => {
    // Rule: two decimals is what the owner sees; more is rounded, not refused.
    expect(round2(1249.505)).toBe(1249.51);
    expect(round2(0.005)).toBe(0.01);
    expect(round2(-1.005)).toBe(-1);
    expect(round2(1249.5)).toBe(1249.5);
  });
});

describe("parseRupeesToPaise", () => {
  test("accepts grouped, plain and decimal rupee text", () => {
    expect(parseRupeesToPaise("1,249.50")).toBe(124_950);
    expect(parseRupeesToPaise("1249")).toBe(124_900);
    expect(parseRupeesToPaise("0.01")).toBe(1);
    expect(parseRupeesToPaise("1,00,000")).toBe(1_00_00_000);
    expect(parseRupeesToPaise("₹ 1200")).toBe(120_000);
  });

  test("rounds a third decimal instead of rejecting it", () => {
    expect(parseRupeesToPaise("1249.505")).toBe(124_951);
    expect(parseRupeesToPaise("1249.999")).toBe(125_000);
  });

  test("refuses non-money input", () => {
    expect(parseRupeesToPaise("-10")).toBeNull();
    expect(parseRupeesToPaise("abc")).toBeNull();
    expect(parseRupeesToPaise("")).toBeNull();
    expect(parseRupeesToPaise("0")).toBeNull();
    expect(parseRupeesToPaise("0.00")).toBeNull();
  });

  test("paise survives a round trip through the form field", () => {
    const paise = parseRupeesToPaise("1,249.50");
    expect(paise).not.toBeNull();
    expect(parseRupeesToPaise(paiseToInput(paise ?? 0))).toBe(paise);
  });
});

describe("toPaise", () => {
  test("rounds to the nearest paisa", () => {
    expect(toPaise(1249.505)).toBe(124_951);
    expect(toPaise(1249.5)).toBe(124_950);
  });
});
