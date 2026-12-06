import { z } from "zod";
import { MERCHANT_STOP } from "@/lib/ingest/parse";
import { MAX_PAISE } from "@/lib/money";

export const directionSchema = z.enum(["debit", "credit"]);

export const paymentModeSchema = z.enum([
  "upi",
  "credit_card",
  "debit_card",
  "netbanking",
  "imps_neft",
  "cash",
  "wallet",
  "auto_debit",
  "other",
]);

export const accountKindSchema = z.enum(["bank", "wallet", "credit_card", "debit_card", "cash"]);

/**
 * Quick-add input. Amounts are normalized to integer paise before this schema
 * sees them; it checks finiteness and range only, never integrality, because
 * two decimals is the owner's rule and paise is the encoding.
 */
export const txnInputSchema = z.object({
  amountPaise: z.number().finite().positive().max(1_00_00_00_000_00),
  direction: directionSchema,
  categoryId: z.string().min(1).nullable(),
  accountId: z.string().min(1).nullable(),
  occurredAt: z.coerce.date(),
  paymentMode: paymentModeSchema.default("upi"),
  merchantRaw: z.string().max(200).nullable().default(null),
  last4: z
    .string()
    .regex(/^\d{4}$/)
    .nullable()
    .default(null),
  referenceId: z.string().max(64).nullable().default(null),
  notes: z.string().max(500).nullable().default(null),
});

export type TxnInput = z.infer<typeof txnInputSchema>;

export const accountInputSchema = z
  .object({
    name: z.string().min(1).max(80),
    kind: accountKindSchema,
    institution: z.string().max(80).nullable().default(null),
    last4: z
      .string()
      .regex(/^\d{4}$/)
      .nullable()
      .default(null),
    creditLimitPaise: z.number().finite().nonnegative().nullable().default(null),
    statementDay: z.number().int().min(1).max(31).nullable().default(null),
    paymentDays: z.number().int().min(1).max(90).nullable().default(null),
    /** A stated balance creates a `balanceAnchors` row; null keeps the old one. */
    openingBalancePaise: z.number().finite().nullable().default(null),
    openingBalanceAt: z.coerce.date().nullable().default(null),
  })
  .refine((value) => value.openingBalancePaise === null || value.openingBalanceAt !== null, {
    message: "Add the date the balance was stated.",
    path: ["openingBalanceAt"],
  });

export type AccountInput = z.infer<typeof accountInputSchema>;

export const sessionRequestSchema = z.object({ idToken: z.string().min(20) });

/* ------------------------------------------------------------------ *
 * Settings (M2). Every form posts through one of these before a value
 * reaches Firestore: the actions never trust a raw form field.
 * ------------------------------------------------------------------ */

/** The three categories the engine relies on; they are never archived or deleted. */
export const STRUCTURAL_CATEGORY_IDS = ["uncategorised", "card-bill", "self-transfer"] as const;

/** The fixed eight-token palette offered instead of a colour picker. */
export const CATEGORY_COLORS = [
  "#16a34a",
  "#f97316",
  "#0ea5e9",
  "#6366f1",
  "#ec4899",
  "#14b8a6",
  "#ef4444",
  "#a855f7",
] as const;

/**
 * A merchant token: lowercase, whitespace collapsed, and only the characters a
 * bank alert actually prints. The stop-word list is the parser's own, so a rule
 * can never be "the" or "upi": those words describe the channel, not a payee.
 */
export const merchantTokenSchema = z
  .string()
  .transform((value) => value.toLowerCase().replace(/\s+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(2, "A merchant token needs at least 2 characters.")
      .max(40, "A merchant token can be at most 40 characters.")
      .regex(/^[a-z0-9 .&-]+$/, "Use lowercase letters, digits, spaces and . & - only."),
  )
  .refine((value) => !MERCHANT_STOP.has(value), {
    message: "That word is too common to identify a merchant.",
  });

export const merchantRuleInputSchema = z.object({
  token: merchantTokenSchema,
  categoryId: z.string().min(1).max(120),
  accountId: z.string().min(1).max(120).nullable().default(null),
  autoApply: z.boolean().default(true),
});

export type MerchantRuleInput = z.infer<typeof merchantRuleInputSchema>;

export const recurringDebitInputSchema = z.object({
  label: z.string().trim().min(2, "Give the mandate a label.").max(80),
  categoryId: z.string().min(1, "Choose a category."),
  accountId: z.string().min(1).max(120).nullable().default(null),
  direction: directionSchema,
  amountPaise: z
    .number()
    .finite()
    .positive("Enter a positive amount.")
    .max(MAX_PAISE),
  tolerancePercent: z.number().min(0).max(100),
  dayOfMonth: z.number().int().min(1).max(31).nullable().default(null),
  dayTolerance: z.number().int().min(0).max(15),
  senderPattern: z.string().trim().toLowerCase().min(2).max(80).nullable().default(null),
  paymentMode: paymentModeSchema.nullable().default(null),
});

export type RecurringDebitInput = z.infer<typeof recurringDebitInputSchema>;

/** `uncategorised` is a real ledger key, never a category the owner creates. */
export const categoryKindInputSchema = z.enum(["expense", "income", "transfer", "investment"]);

export const categoryCreateSchema = z.object({
  name: z.string().trim().min(2, "Give the category a name.").max(60),
  kind: categoryKindInputSchema,
  color: z.enum(CATEGORY_COLORS),
});

export type CategoryCreateInput = z.infer<typeof categoryCreateSchema>;

/**
 * Editing never carries `kind`: the monthly counters are built from it (ADR-05),
 * so the field is absent from the schema rather than merely ignored.
 */
export const categoryUpdateSchema = z.object({
  name: z.string().trim().min(2, "Give the category a name.").max(60),
  color: z.enum(CATEGORY_COLORS),
  sortOrder: z.number().int().min(0).max(9999),
});

export type CategoryUpdateInput = z.infer<typeof categoryUpdateSchema>;
