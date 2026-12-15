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

export interface DedupeKeyRef {
  id: string;
  /** IST-independent day index of the key, so a caller knows its distance. */
  day: number;
}

/**
 * A key is written for every known/unknown combination of merchant word and
 * last-4 around the day, so two different merchants with the same amount can
 * never overwrite each other's key and cross-match later. Each key carries the
 * day it belongs to: "next day" and "same day" are not the same evidence.
 */
export function dedupeKeysFor(
  amountPaise: number,
  direction: Direction,
  occurredAt: Date,
  merchantNorm: string | null,
  last4: string | null,
): DedupeKeyRef[] {
  const day = dayIndex(occurredAt);
  const token = dedupeToken(merchantNorm);
  const keys = new Map<string, number>();
  for (const d of [day - 1, day, day + 1]) {
    for (const t of [token, null]) {
      for (const l of [last4, null]) {
        const id = dedupeId(amountPaise, direction, d, t, l);
        if (!keys.has(id)) keys.set(id, d);
      }
    }
  }
  return [...keys].map(([id, keyDay]) => ({ id, day: keyDay }));
}

export function dedupeIdsFor(
  amountPaise: number,
  direction: Direction,
  occurredAt: Date,
  merchantNorm: string | null,
  last4: string | null,
): string[] {
  return dedupeKeysFor(amountPaise, direction, occurredAt, merchantNorm, last4).map(
    (key) => key.id,
  );
}

/** Words that are not the shop's identity when two sources are compared. */
const FINGERPRINT_NOISE = new Set([
  "www",
  "com",
  "co",
  "in",
  "pvt",
  "ltd",
  "limited",
  "india",
  "the",
  "and",
]);

/**
 * One shop that the two channels name differently. Grofers renamed itself
 * Blinkit, and HDFC's card SMS still prints the old name while its mail prints
 * the new one; without this the same payment would open a second row.
 */
const MERCHANT_ALIASES: Record<string, string> = {
  grofers: "blinkit",
};

/** The name with its spaces and gateway words removed: "www yesm" -> "yesm". */
export function merchantFingerprint(merchantNorm: string | null): string {
  if (!merchantNorm) return "";
  const fingerprint = merchantNorm
    .split(" ")
    .filter((token) => token.length > 0 && !FINGERPRINT_NOISE.has(token))
    .join("");
  return MERCHANT_ALIASES[fingerprint] ?? fingerprint;
}

/**
 * True when one name is the other with its tail or its spaces missing. A bank
 * cuts a payee to a fixed width, so "YESMADAM" from an SMS and "YES MADAM"
 * from the mail are one shop, while "TEA POST" and "TEA TIME" are two.
 */
export function merchantsCompatible(a: string | null, b: string | null): boolean {
  if (!a || !b) return true;
  const left = merchantFingerprint(a);
  const right = merchantFingerprint(b);
  if (!left || !right) return true;
  if (left === right) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short.length >= 4 && long.startsWith(short);
}

/**
 * Both last-4 values known and different: not the same event. When both sides
 * name a merchant, one shared word is needed. A cut or unspaced name is weaker
 * evidence, so `merchantsCompatible` is offered to the caller instead of being
 * accepted here: only a caller that can also prove the same day may use it.
 */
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
