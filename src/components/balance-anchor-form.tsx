"use client";

import { useActionState } from "react";
import { saveAccountAction } from "@/app/actions/account";
import { Button } from "@/components/ui/button";
import { idleForm, type FormState } from "@/lib/form-state";

export interface BalanceAccountFields {
  id: string;
  name: string;
  kind: string;
  institution: string;
  last4: string;
  creditLimit: string;
  statementDay: string;
  paymentDays: string;
}

const input =
  "mt-1 h-9 rounded-md border bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";

/**
 * A balance is set without re-entering the account: every other field travels
 * as a hidden input, so the save is an ordinary `account.update` carrying the
 * new anchor in the same batch.
 */
export function BalanceAnchorForm({
  account,
  defaultDate,
}: {
  account: BalanceAccountFields;
  defaultDate: string;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(saveAccountAction, idleForm);
  const isCard = account.kind === "credit_card";

  return (
    <form action={formAction} className="mt-2 space-y-2">
      <input type="hidden" name="id" value={account.id} />
      <input type="hidden" name="name" value={account.name} />
      <input type="hidden" name="kind" value={account.kind} />
      <input type="hidden" name="institution" value={account.institution} />
      <input type="hidden" name="last4" value={account.last4} />
      <input type="hidden" name="creditLimit" value={account.creditLimit} />
      <input type="hidden" name="statementDay" value={account.statementDay} />
      <input type="hidden" name="paymentDays" value={account.paymentDays} />

      <div className="flex flex-wrap items-end gap-2">
        <label className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {isCard ? "Outstanding on card (₹)" : "Opening balance (₹)"}
          <input
            name="openingBalance"
            required
            inputMode="decimal"
            placeholder={isCard ? "12400.00" : "25000.00"}
            className={input}
          />
        </label>
        <label className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">
          At the start of
          <input
            name="openingBalanceAt"
            type="date"
            required
            defaultValue={defaultDate}
            className={input}
          />
        </label>
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save balance"}
        </Button>
      </div>

      {state.status === "error" ? (
        <p role="alert" className="text-xs text-danger">
          {state.message}
        </p>
      ) : null}
      {state.status === "ok" ? <p className="text-xs text-primary">{state.message}</p> : null}
    </form>
  );
}
