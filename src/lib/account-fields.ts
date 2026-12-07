import type { AccountKind } from "@/lib/types";

/**
 * What each kind of account can actually carry. A credit limit and a statement
 * window belong to a credit card; a wallet has no number to mask; cash has no
 * institution. One matrix keeps the form, the save action and every surface in
 * agreement, instead of each of them guessing with `kind === "credit_card"`.
 */
export interface AccountFieldSet {
  /** The bank or provider the account belongs to. */
  institution: boolean;
  /** The last four digits printed on the instrument. */
  last4: boolean;
  /** Drives utilisation on Accounts and the dashboard Cards panel. */
  creditLimit: boolean;
  /** Statement day and days-to-pay: the card's payment window. */
  statement: boolean;
}

const FIELDS: Record<AccountKind, AccountFieldSet> = {
  bank: { institution: true, last4: true, creditLimit: false, statement: false },
  debit_card: { institution: true, last4: true, creditLimit: false, statement: false },
  credit_card: { institution: true, last4: true, creditLimit: true, statement: true },
  wallet: { institution: true, last4: false, creditLimit: false, statement: false },
  cash: { institution: false, last4: false, creditLimit: false, statement: false },
};

export function accountFields(kind: AccountKind): AccountFieldSet {
  return FIELDS[kind] ?? FIELDS.bank;
}
