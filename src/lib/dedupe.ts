import type { Direction } from "@/lib/types";

/**
 * The dedupe mutex is a deterministic document id: same amount, direction, day,
 * merchant word and last-4 always resolve to the same `dedupeKeys` document, so
 * two concurrent ingests cannot both create a row for one payment.
 */
export interface DedupeDoc {
  txnId: string;
  amountPaise: number;
  direction: Direction;
  last4: string | null;
  merchantNorm: string | null;
}

export function dayIndex(date: Date): number {
  return Math.floor(date.getTime() / 86_400_000);
}

/** First meaningful merchant word, short enough for a document id. */
export function dedupeToken(merchantNorm: string | null): string | null {
  const token = merchantNorm?.split(" ").find((word) => word.length >= 3);
  return token ? token.slice(0, 24) : null;
}

export function dedupeId(
  amountPaise: number,
  direction: Direction,
  day: number,
  token: string | null,
  last4: string | null,
): string {
  return `amt-${amountPaise}-${direction}-${day}-${token ?? "none"}-${last4 ?? "none"}`;
}

/**
 * A key is written for every known/unknown combination of merchant word and
 * last-4 around the day, so two different merchants with the same amount can
 * never overwrite each other's key and cross-match later.
 */
export function dedupeIdsFor(
  amountPaise: number,
  direction: Direction,
  occurredAt: Date,
  merchantNorm: string | null,
  last4: string | null,
): string[] {
  const day = dayIndex(occurredAt);
  const token = dedupeToken(merchantNorm);
  return [
    ...new Set(
      [day - 1, day, day + 1].flatMap((d) =>
        [token, null].flatMap((t) =>
          [last4, null].map((l) => dedupeId(amountPaise, direction, d, t, l)),
        ),
      ),
    ),
  ];
}

/** Both last-4 values known and different: not the same event. */
export function sameDedupeEvent(existing: DedupeDoc, candidate: DedupeDoc): boolean {
  if (existing.amountPaise !== candidate.amountPaise) return false;
  if (existing.direction !== candidate.direction) return false;
  if (existing.last4 && candidate.last4 && existing.last4 !== candidate.last4) return false;

  if (existing.merchantNorm && candidate.merchantNorm) {
    const a = new Set(existing.merchantNorm.split(" "));
    const b = candidate.merchantNorm.split(" ");
    if (!b.some((token) => token.length >= 3 && a.has(token))) return false;
  }
  return true;
}
