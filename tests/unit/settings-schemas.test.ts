import { describe, expect, test } from "bun:test";
import {
  CATEGORY_COLORS,
  categoryCreateSchema,
  categoryUpdateSchema,
  merchantRuleInputSchema,
  recurringDebitInputSchema,
} from "../../src/lib/schemas";

describe("merchantRuleInputSchema", () => {
  test("lowercases, collapses whitespace and defaults autoApply to true", () => {
    const parsed = merchantRuleInputSchema.parse({
      token: "  AMAZON   PAY  ",
      categoryId: "shopping",
    });
    expect(parsed.token).toBe("amazon pay");
    expect(parsed.autoApply).toBe(true);
    expect(parsed.accountId).toBeNull();
  });

  test("rejects a blank token", () => {
    const parsed = merchantRuleInputSchema.safeParse({ token: "   ", categoryId: "dining" });
    expect(parsed.success).toBe(false);
  });

  test("rejects a stop word the parser already owns", () => {
    const parsed = merchantRuleInputSchema.safeParse({ token: "the", categoryId: "dining" });
    expect(parsed.success).toBe(false);
  });

  test("rejects a token over 40 characters", () => {
    const parsed = merchantRuleInputSchema.safeParse({
      token: "a".repeat(41),
      categoryId: "dining",
    });
    expect(parsed.success).toBe(false);
  });

  test("rejects characters a bank alert never prints", () => {
    const parsed = merchantRuleInputSchema.safeParse({ token: "swiggy#1", categoryId: "dining" });
    expect(parsed.success).toBe(false);
  });
});

describe("recurringDebitInputSchema", () => {
  const valid = {
    label: "IDBI home loan EMI",
    categoryId: "loan",
    accountId: null,
    direction: "debit",
    amountPaise: 108400,
    tolerancePercent: 30,
    dayOfMonth: 10,
    dayTolerance: 6,
    senderPattern: "cbsalerts.sbi@",
    paymentMode: "auto_debit",
  };

  test("accepts a full mandate", () => {
    const parsed = recurringDebitInputSchema.parse(valid);
    expect(parsed.amountPaise).toBe(108400);
    expect(parsed.dayTolerance).toBe(6);
  });

  test("accepts a mandate with no day and no sender", () => {
    const parsed = recurringDebitInputSchema.parse({
      ...valid,
      dayOfMonth: null,
      senderPattern: null,
      paymentMode: null,
    });
    expect(parsed.dayOfMonth).toBeNull();
    expect(parsed.senderPattern).toBeNull();
  });

  test("rejects a non-positive amount", () => {
    expect(recurringDebitInputSchema.safeParse({ ...valid, amountPaise: 0 }).success).toBe(false);
  });

  test("rejects a tolerance over 100 percent", () => {
    expect(
      recurringDebitInputSchema.safeParse({ ...valid, tolerancePercent: 101 }).success,
    ).toBe(false);
  });

  test("rejects a day tolerance over 15 and a day of month outside 1-31", () => {
    expect(recurringDebitInputSchema.safeParse({ ...valid, dayTolerance: 16 }).success).toBe(false);
    expect(recurringDebitInputSchema.safeParse({ ...valid, dayOfMonth: 0 }).success).toBe(false);
  });
});

describe("category schemas", () => {
  test("create accepts a name, kind and palette colour", () => {
    const parsed = categoryCreateSchema.parse({
      name: "Pets",
      kind: "expense",
      color: CATEGORY_COLORS[0],
    });
    expect(parsed.kind).toBe("expense");
  });

  test("create rejects uncategorised as a kind", () => {
    expect(
      categoryCreateSchema.safeParse({ name: "Pets", kind: "uncategorised", color: CATEGORY_COLORS[0] })
        .success,
    ).toBe(false);
  });

  test("create rejects a colour outside the palette", () => {
    expect(
      categoryCreateSchema.safeParse({ name: "Pets", kind: "expense", color: "#000000" }).success,
    ).toBe(false);
  });

  test("create rejects an empty name", () => {
    expect(
      categoryCreateSchema.safeParse({ name: " ", kind: "expense", color: CATEGORY_COLORS[0] }).success,
    ).toBe(false);
  });

  test("update carries no kind field at all, even when one is posted", () => {
    const parsed = categoryUpdateSchema.parse({
      name: "Pets & Vet",
      color: CATEGORY_COLORS[1],
      sortOrder: 9,
      kind: "income",
    } as Record<string, unknown>);
    expect(parsed).toEqual({ name: "Pets & Vet", color: CATEGORY_COLORS[1], sortOrder: 9 });
    expect("kind" in parsed).toBe(false);
  });

  test("update rejects a negative sort order and a one-character name", () => {
    expect(
      categoryUpdateSchema.safeParse({ name: "Pets", color: CATEGORY_COLORS[0], sortOrder: -1 }).success,
    ).toBe(false);
    expect(
      categoryUpdateSchema.safeParse({ name: "P", color: CATEGORY_COLORS[0], sortOrder: 1 }).success,
    ).toBe(false);
  });
});
