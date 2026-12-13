"use client";

import Link from "next/link";
import { useState } from "react";
import { dismissQueueAlertAction, ignoreSenderAction } from "@/app/actions/sources";
import { Button } from "@/components/ui/button";

/** One formatted row. Built on the server so a Timestamp never crosses over. */
export interface ReviewItem {
  id: string;
  sourceId: string;
  sourceLabel: string;
  receivedLabel: string;
  statusLabel: string;
  from: string | null;
  subject: string | null;
  body: string;
  amountLabel: string | null;
}

export interface ReviewChannel {
  id: string;
  label: string;
  count: number | null;
  href: string;
}

interface ReviewQueueProps {
  /** The pending total for the active channel, from a server count. */
  total: number | null;
  channels: ReviewChannel[];
  activeSource: string;
  items: ReviewItem[];
  nextHref: string | null;
}

/**
 * Dismiss removes the row here and nowhere else: the action writes one document
 * and revalidates nothing, so clearing the queue costs one read per message
 * instead of one full page render per message.
 */
export function ReviewQueue({
  total: initialTotal,
  channels,
  activeSource,
  items,
  nextHref,
}: ReviewQueueProps) {
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const visible = items.filter((item) => !dismissed.includes(item.id));
  const total = initialTotal === null ? null : Math.max(0, initialTotal - dismissed.length);

  // The counts are server totals, so each one drops by the rows dismissed from
  // that channel. "All" drops by every dismissal.
  const dismissedBySource = new Map<string, number>();
  for (const item of items) {
    if (!dismissed.includes(item.id)) continue;
    dismissedBySource.set(item.sourceId, (dismissedBySource.get(item.sourceId) ?? 0) + 1);
  }
  const countFor = (channel: ReviewChannel): number | null => {
    if (channel.count === null) return null;
    const removed =
      channel.id === "" ? dismissed.length : (dismissedBySource.get(channel.id) ?? 0);
    return Math.max(0, channel.count - removed);
  };

  async function dismiss(id: string): Promise<void> {
    if (busy.includes(id)) return;
    setBusy((current) => [...current, id]);
    setError(null);
    try {
      const result = await dismissQueueAlertAction(id);
      if (!result.ok) {
        setError(result.error ?? "Could not dismiss that message.");
        return;
      }
      setDismissed((current) => [...current, id]);
    } finally {
      setBusy((current) => current.filter((entry) => entry !== id));
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">
            Needs review ({total ?? visible.length}
            {total === null ? "+" : ""})
          </h2>
          <p className="text-xs text-muted-foreground">
            Every message the parser could not turn into a ledger row waits here until you decide.
            Dismiss takes one click; adding it to the ledger only asks for what the message could
            not tell us.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {channels.map((channel) => {
            const count = countFor(channel);
            const active = activeSource === channel.id;
            return (
              <Link
                key={channel.id || "all"}
                href={channel.href}
                className={
                  active
                    ? "rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground"
                    : "rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground hover:bg-muted"
                }
              >
                {channel.label}
                {typeof count === "number" ? ` · ${count}` : ""}
              </Link>
            );
          })}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {nextHref
            ? "Every message on this page is decided. Next 20 has the older ones."
            : "Nothing waiting. Messages that never parsed are listed here instead of being silently dropped."}
        </p>
      ) : (
        <div className="divide-y rounded-[var(--radius)] border bg-card">
          {visible.map((item) => (
            <div key={item.id} className="space-y-2 p-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">
                    {item.sourceLabel} · {item.receivedLabel} · {item.statusLabel}
                    {item.from ? ` · ${item.from}` : ""}
                  </p>
                  {item.subject ? (
                    <p className="mt-1 font-medium break-words">{item.subject}</p>
                  ) : null}
                </div>
                {item.amountLabel ? (
                  <p className="shrink-0 rounded-md bg-accent px-2 py-1 text-xs font-medium text-primary">
                    {item.amountLabel}
                  </p>
                ) : null}
              </div>

              <details className="group">
                <summary className="cursor-pointer text-xs text-muted-foreground group-open:hidden">
                  Show message
                </summary>
                <p className="mt-1 whitespace-pre-line break-words text-xs text-muted-foreground">
                  {item.body}
                </p>
              </details>

              <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm">
                  <Link href={`/ledger?alert=${encodeURIComponent(item.id)}`}>Add to ledger</Link>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy.includes(item.id)}
                  onClick={() => void dismiss(item.id)}
                >
                  {busy.includes(item.id) ? "Dismissing…" : "Dismiss"}
                </Button>
                <form action={ignoreSenderAction}>
                  <input type="hidden" name="id" value={item.id} />
                  <Button
                    type="submit"
                    variant="ghost"
                    size="sm"
                    className="text-xs text-muted-foreground"
                  >
                    Ignore this sender
                  </Button>
                </form>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>
          {visible.length > 0
            ? `${visible.length} on this page${total !== null ? ` of ${total}` : ""}`
            : ""}
        </span>
        {nextHref ? (
          <Button asChild variant="outline" size="sm">
            <Link href={nextHref}>Next 20 →</Link>
          </Button>
        ) : null}
      </div>
    </>
  );
}
