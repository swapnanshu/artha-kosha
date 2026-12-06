"use client";

import { useActionState } from "react";
import { reconcileBalanceAction } from "@/app/actions/balance";
import { Button } from "@/components/ui/button";
import { idleForm, type FormState } from "@/lib/form-state";

const input =
  "mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";

/**
 * The anchor date is already decided by the action (the start of this month),
 * so the form states it instead of asking for it. Asking would invite a date
 * the arithmetic cannot honour without a partial-month term.
 */
export function ReconcileForm({
  accountId,
  isCard,
  anchorDate,
}: {
  accountId: string;
  isCard: boolean;
  anchorDate: string;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    reconcileBalanceAction,
    idleForm,
  );

  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground">Reconcile with a statement</summary>
      <form action={formAction} className="mt-2 max-w-sm space-y-2">
        <input type="hidden" name="accountId" value={accountId} />
        <input type="hidden" name="intent" value="manual" />

        <label className="block font-medium uppercase tracking-wide text-muted-foreground">
          {isCard ? "Outstanding on card (₹)" : "Balance in the account (₹)"}
          <input
            name="observed"
            required
            inputMode="decimal"
            placeholder={isCard ? "12400.00" : "25000.00"}
            className={input}
          />
        </label>
        <label className="block font-medium uppercase tracking-wide text-muted-foreground">
          Note (optional)
          <input name="note" maxLength={200} placeholder="Bank app today" className={input} />
        </label>

        <p className="text-muted-foreground">
          Recorded from {anchorDate}, the start of this month. This month&apos;s recorded movements are
          already applied, so the balance shows what you just entered.
        </p>

        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Reconciling…" : "Reconcile"}
        </Button>

        {state.status === "error" ? (
          <p role="alert" className="text-danger">
            {state.message}
          </p>
        ) : null}
        {state.status === "ok" ? <p className="text-primary">{state.message}</p> : null}
      </form>
    </details>
  );
}
