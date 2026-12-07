"use client";

import Link from "next/link";
import { useActionState } from "react";
import { pairTxnAction, unpairTxnAction } from "@/app/actions/txn";
import { Button } from "@/components/ui/button";
import { idleForm, type FormState } from "@/lib/form-state";
import { formatDateInIst } from "@/lib/dates";
import { formatPaise } from "@/lib/money";

export interface PairCandidateView {
  id: string;
  merchantRaw: string | null;
  occurredAt: Date;
  accountName: string;
}

function Feedback({ state }: { state: FormState }) {
  if (state.status === "error") {
    return (
      <p role="alert" className="mt-2 text-xs text-danger">
        {state.message}
      </p>
    );
  }
  if (state.status === "ok") return <p className="mt-2 text-xs text-primary">{state.message}</p>;
  return null;
}

/**
 * The heuristic matches what it can see; this is the owner's override. Each
 * candidate is its own form so a click names exactly one counterpart, and the
 * disclosure says what the pair does to the month's totals before it happens.
 */
export function PairWithTransfer({ id, candidates }: { id: string; candidates: PairCandidateView[] }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(pairTxnAction, idleForm);

  return (
    <details className="rounded-md border bg-background/60 px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
        Link to a matching transfer
      </summary>
      <p className="mt-2 text-xs text-muted-foreground">
        Same amount, opposite direction, different account, within 10 days. Linking marks both rows as an
        internal transfer: they stay in the ledger but leave inflow, outflow and category totals.
      </p>
      {candidates.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          No matching row within 10 days. Nothing is paired automatically from here.
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <form action={formAction} className="flex flex-wrap items-center justify-between gap-2">
                <input type="hidden" name="id" value={id} />
                <input type="hidden" name="counterpartId" value={candidate.id} />
                <span className="min-w-0 flex-1 text-xs">
                  {candidate.merchantRaw ?? "No payee"} · {formatDateInIst(candidate.occurredAt)} ·{" "}
                  {candidate.accountName}
                </span>
                <Button type="submit" variant="outline" size="sm" disabled={pending}>
                  Link
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <Feedback state={state} />
    </details>
  );
}

export function UnlinkTransfer({
  id,
  counterpart,
}: {
  id: string;
  counterpart: { id: string; amountPaise: number; merchantRaw: string | null } | null;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(unpairTxnAction, idleForm);

  return (
    <details className="rounded-md border bg-background/60 px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Unlink this transfer</summary>
      <p className="mt-2 text-xs text-muted-foreground">
        {counterpart ? (
          <>
            Paired with{" "}
            <Link href={`/ledger/${counterpart.id}`} className="underline">
              {counterpart.merchantRaw ?? "the other row"} · {formatPaise(counterpart.amountPaise)}
            </Link>
            .{" "}
          </>
        ) : null}
        Unlinking returns both rows to Uncategorised, so they count as inflow and outflow again.
      </p>
      <form action={formAction} className="mt-2">
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Unlinking…" : "Unlink"}
        </Button>
      </form>
      <Feedback state={state} />
    </details>
  );
}
