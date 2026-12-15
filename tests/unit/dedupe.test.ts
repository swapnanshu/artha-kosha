import { describe, expect, test } from "bun:test";
import {
  dayIndex,
  dedupeIdsFor,
  dedupeKeysFor,
  merchantsCompatible,
  sameDedupeEvent,
} from "../../src/lib/dedupe";

const day = new Date("2026-11-10T10:00:00Z");

describe("dedupeIdsFor", () => {
  test("writes twelve keys: three days, token/null, last4/null", () => {
    const ids = dedupeIdsFor(100_000, "debit", day, "swiggy order", "1234");
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
  });

  test("two channels with different merchant text still share the null-token key", () => {
    // Rule: the mutex must collide even when one alert names no merchant.
    const a = dedupeIdsFor(100_000, "debit", day, "swiggy order", null);
    const b = dedupeIdsFor(100_000, "debit", day, "zomato", null);
    const shared = a.filter((id) => b.includes(id));
    expect(shared.some((id) => id.endsWith("-none-none"))).toBe(true);
  });

  test("each key carries the day it belongs to", () => {
    const keys = dedupeKeysFor(100_000, "debit", day, "swiggy order", "1234");
    expect(keys).toHaveLength(12);
    const today = keys.filter((key) => key.day === dayIndex(day));
    expect(today).toHaveLength(4);
  });

  test("amount, direction and day all separate the keys", () => {
    const base = dedupeIdsFor(100_000, "debit", day, null, null);
    expect(dedupeIdsFor(100_001, "debit", day, null, null)).not.toEqual(base);
    expect(dedupeIdsFor(100_000, "credit", day, null, null)).not.toEqual(base);
    expect(dedupeIdsFor(100_000, "debit", new Date("2026-11-11T10:00:00Z"), null, null)).not.toEqual(
      base,
    );
  });
});

describe("sameDedupeEvent", () => {
  const existing = {
    txnId: "a",
    amountPaise: 100_000,
    direction: "debit" as const,
    last4: "1234",
    merchantNorm: "swiggy order",
  };

  test("a different amount or direction is a different payment", () => {
    expect(sameDedupeEvent(existing, { ...existing, amountPaise: 1 })).toBe(false);
    expect(sameDedupeEvent(existing, { ...existing, direction: "credit" })).toBe(false);
  });

  test("two known and different card numbers are different events", () => {
    expect(sameDedupeEvent(existing, { ...existing, last4: "5678" })).toBe(false);
  });

  test("same amount with an unknown last4 still matches", () => {
    expect(sameDedupeEvent(existing, { ...existing, last4: null })).toBe(true);
  });

  test("merchant word overlap decides when both sides name a merchant", () => {
    expect(sameDedupeEvent(existing, { ...existing, merchantNorm: "order swiggy" })).toBe(true);
    expect(sameDedupeEvent(existing, { ...existing, merchantNorm: "zomato" })).toBe(false);
  });
});

describe("merchantsCompatible", () => {
  test("a name the other channel cut short is the same shop", () => {
    expect(merchantsCompatible("www yesm", "yes madam")).toBe(true);
    expect(merchantsCompatible("urbanclaptechnologiesi", "urban clap technologies")).toBe(true);
  });

  test("spaces alone do not make a different shop", () => {
    expect(merchantsCompatible("yesmadam", "yes madam")).toBe(true);
  });

  test("two different shops stay apart", () => {
    expect(merchantsCompatible("tea post", "tea time")).toBe(false);
    expect(merchantsCompatible("swiggy", "zomato")).toBe(false);
  });

  test("HDFC's two names for Blinkit are the same shop", () => {
    expect(merchantsCompatible("grofers", "blinkit")).toBe(true);
  });

  test("a missing name never blocks a match", () => {
    expect(merchantsCompatible(null, "yes madam")).toBe(true);
  });
});

describe("dayIndex", () => {
  test("is stable within a UTC day", () => {
    expect(dayIndex(new Date("2026-11-10T00:00:00Z"))).toBe(
      dayIndex(new Date("2026-11-10T23:59:59Z")),
    );
  });
});
