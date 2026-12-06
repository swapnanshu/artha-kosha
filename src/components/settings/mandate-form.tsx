"use client";

import { useActionState } from "react";
import { previewMandateAction, saveMandateAction } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { idleForm, type FormState } from "@/lib/form-state";
import { PAYMENT_MODES } from "@/lib/labels";
import {
  AccountOptions,
  CategoryOptions,
  inputClass,
  labelClass,
  type AccountOption,
  type CategoryOption,
} from "./fields";

export interface MandateDefaults {
  id: string;
  label: string;
  categoryId: string;
  accountId: string | null;
  direction: "debit" | "credit";
  amount: string;
  tolerancePercent: number;
  dayOfMonth: number | null;
  dayTolerance: number;
  senderPattern: string | null;
  paymentMode: string | null;
}

/**
 * One form, two paths: Save writes through the action, Preview posts the same
 * fields to a read-only action that redirects with the draft in the URL.
 */
export function MandateForm({
  categories,
  accounts,
  defaults,
}: {
  categories: CategoryOption[];
  accounts: AccountOption[];
  defaults?: MandateDefaults;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(saveMandateAction, idleForm);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {defaults ? <input type="hidden" name="id" value={defaults.id} /> : null}
      <label className={labelClass}>
        Label
        <input
          name="label"
          required
          defaultValue={defaults?.label ?? ""}
          placeholder="IDBI home loan EMI"
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Category
        <select name="categoryId" required defaultValue={defaults?.categoryId ?? ""} className={inputClass}>
          <option value="" disabled>
            Choose a category
          </option>
          <CategoryOptions categories={categories} />
        </select>
      </label>
      <label className={labelClass}>
        Account
        <select name="accountId" defaultValue={defaults?.accountId ?? ""} className={inputClass}>
          <AccountOptions accounts={accounts} emptyLabel="Any account" />
        </select>
      </label>
      <label className={labelClass}>
        Direction
        <select name="direction" defaultValue={defaults?.direction ?? "debit"} className={inputClass}>
          <option value="debit">Debit</option>
          <option value="credit">Credit</option>
        </select>
      </label>

      <label className={labelClass}>
        Amount (₹)
        <input
          name="amount"
          required
          inputMode="decimal"
          defaultValue={defaults?.amount ?? ""}
          placeholder="1084.00"
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Tolerance (%)
        <input
          name="tolerancePercent"
          type="number"
          min={0}
          max={100}
          defaultValue={defaults?.tolerancePercent ?? 0}
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Day of month
        <input
          name="dayOfMonth"
          type="number"
          min={1}
          max={31}
          defaultValue={defaults?.dayOfMonth ?? ""}
          placeholder="Any day"
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Day tolerance
        <input
          name="dayTolerance"
          type="number"
          min={0}
          max={15}
          defaultValue={defaults?.dayTolerance ?? 5}
          className={inputClass}
        />
      </label>

      <label className={labelClass}>
        Sender pattern
        <input
          name="senderPattern"
          defaultValue={defaults?.senderPattern ?? ""}
          placeholder="cbsalerts.sbi@"
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Payment mode
        <select name="paymentMode" defaultValue={defaults?.paymentMode ?? ""} className={inputClass}>
          <option value="">Any mode</option>
          {PAYMENT_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </select>
      </label>

      <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : defaults ? "Save mandate" : "Add mandate"}
        </Button>
        <Button type="submit" formAction={previewMandateAction} variant="outline">
          Preview matches
        </Button>
      </div>

      {state.status === "error" ? (
        <p role="alert" className="text-sm text-danger sm:col-span-2 lg:col-span-4">
          {state.message}
        </p>
      ) : null}
      {state.status === "ok" ? (
        <p className="text-sm text-primary sm:col-span-2 lg:col-span-4">{state.message}</p>
      ) : null}
    </form>
  );
}
