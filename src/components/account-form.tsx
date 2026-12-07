"use client";

import { useActionState, useState } from "react";
import { saveAccountAction } from "@/app/actions/account";
import { Button } from "@/components/ui/button";
import { accountFields } from "@/lib/account-fields";
import { idleForm, type FormState } from "@/lib/form-state";
import { ACCOUNT_KINDS } from "@/lib/labels";
import type { AccountKind } from "@/lib/types";

export interface AccountDefaults {
  id: string;
  name: string;
  kind: AccountKind;
  institution: string;
  last4: string;
  creditLimit: string;
  statementDay: string;
  paymentDays: string;
}

const input =
  "mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";
const label = "block text-xs font-medium uppercase tracking-wide text-muted-foreground";

export function AccountForm({ defaults }: { defaults?: AccountDefaults }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    saveAccountAction,
    idleForm,
  );
  const [kind, setKind] = useState<AccountKind>(defaults?.kind ?? "bank");
  // A bank account has no limit or statement window; a wallet has no number to
  // mask. Only the fields this kind can carry are rendered, so the form never
  // asks for something the ledger would then have to ignore.
  const fields = accountFields(kind);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2">
      {defaults ? <input type="hidden" name="id" value={defaults.id} /> : null}

      <label className={label}>
        Name
        <input
          name="name"
          required
          defaultValue={defaults?.name ?? ""}
          placeholder="HDFC Savings"
          className={input}
        />
      </label>
      <label className={label}>
        Kind
        <select
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as AccountKind)}
          className={input}
        >
          {ACCOUNT_KINDS.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>
      {fields.institution ? (
        <label className={label}>
          Institution
          <input
            name="institution"
            defaultValue={defaults?.institution ?? ""}
            placeholder="HDFC"
            className={input}
          />
        </label>
      ) : null}
      {fields.last4 ? (
        <label className={label}>
          Last 4
          <input
            name="last4"
            defaultValue={defaults?.last4 ?? ""}
            inputMode="numeric"
            pattern="\d{4}"
            maxLength={4}
            placeholder="1234"
            className={input}
          />
        </label>
      ) : null}
      {fields.creditLimit ? (
        <label className={label}>
          Credit limit (₹)
          <input
            name="creditLimit"
            defaultValue={defaults?.creditLimit ?? ""}
            inputMode="decimal"
            placeholder="50000"
            className={input}
          />
        </label>
      ) : null}
      {fields.statement ? (
        <div className="grid grid-cols-2 gap-3">
          <label className={label}>
            Statement day
            <input
              name="statementDay"
              type="number"
              min={1}
              max={31}
              defaultValue={defaults?.statementDay ?? ""}
              placeholder="20"
              className={input}
            />
          </label>
          <label className={label}>
            Days to pay (after statement)
            <input
              name="paymentDays"
              type="number"
              min={1}
              max={90}
              defaultValue={defaults?.paymentDays ?? ""}
              placeholder="20"
              className={input}
            />
          </label>
        </div>
      ) : null}
      {!fields.institution && !fields.last4 && !fields.creditLimit ? (
        <p className="self-end text-xs text-muted-foreground sm:col-span-2">
          A cash account is just a name and a balance; there is no institution, number or statement.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : defaults ? "Save changes" : "Add account"}
        </Button>
        {state.status === "error" ? (
          <p role="alert" className="text-sm text-danger">
            {state.message}
          </p>
        ) : null}
        {state.status === "ok" ? <p className="text-sm text-primary">{state.message}</p> : null}
      </div>
    </form>
  );
}
