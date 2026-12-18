/**
 * Merchant names arrive as "UPI/SWIGGY/1234@ybl" or "AMAZON PAY INDIA". The
 * ledger groups by a normalised key and searches by tokens, never by the raw
 * string, so a rule learnt once keeps matching noisy variants.
 */

const NOISE = new Set([
  "upi",
  "vpa",
  "pay",
  "payment",
  "payments",
  "pos",
  "ach",
  "neft",
  "imps",
  "ref",
  "refno",
  "txn",
  "transaction",
  "the",
  "and",
  "pvt",
  "ltd",
  "limited",
  "india",
  "in",
  "com",
  "www",
]);

/** Lowercase, collapse everything that is not a letter or digit. */
export function normalizeMerchant(raw: string | null): string | null {
  if (!raw) return null;
  const normalised = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return normalised.length > 0 ? normalised : null;
}

/**
 * Tokens used for `array-contains` search. `array-contains` matches the whole
 * element, so each token is a standalone word, never a prefix.
 */
export function merchantTokens(raw: string | null): string[] {
  const normalised = normalizeMerchant(raw);
  if (!normalised) return [];
  const seen = new Set<string>();
  for (const token of normalised.split(" ")) {
    if (token.length < 3 || NOISE.has(token)) continue;
    seen.add(token);
    if (seen.size === 8) break;
  }
  return [...seen];
}

/**
 * How much a merchant name tells the owner. One payment can reach the ledger
 * twice: an SMS names a cut-down "WWWYESM" and the next day's mail names
 * "YES MADAM". Both are one shop, so the fuller spelling wins.
 *
 * The score only compares two spellings of the same payment, never two shops.
 * Spacing is information ("YES MADAM" beats "YESMADAM"), and a `WWW` prefix is
 * the web gateway in front of a name the bank cut short, so it earns nothing.
 */
export function merchantQuality(raw: string | null): number {
  const normalised = normalizeMerchant(raw);
  if (!normalised) return 0;

  const tokens = normalised.split(" ").filter((token) => !NOISE.has(token));
  if (tokens.length === 0) return 0;

  let score = 0;
  for (const token of tokens) {
    // A digit run is a reference or an order number, not the shop's name.
    if (/^\d+$/.test(token)) {
      score -= 6;
      continue;
    }
    score += Math.min(token.length, 10);
    // One-letter crumbs are the wreckage of a cut name.
    if (token.length < 3) score -= 2;
  }
  score += (tokens.length - 1) * 5;
  if (/\bwww\b/.test(normalised)) score -= 4;
  return score;
}

/** A second source must be this much clearer before it replaces a stored name. */
export const MERCHANT_UPGRADE_MARGIN = 3;

/**
 * True when `incoming` names the shop more fully than `current`. Equal or
 * merely different spellings keep the stored name, so a source that arrives
 * later can never make a good name worse.
 */
export function isBetterMerchant(current: string | null, incoming: string | null): boolean {
  if (!incoming) return false;
  if (!current) return true;
  return merchantQuality(incoming) >= merchantQuality(current) + MERCHANT_UPGRADE_MARGIN;
}

/**
 * One shop that the two channels name differently. Grofers renamed itself
 * Blinkit, and HDFC's card SMS still prints the old name while its mail prints
 * the new one. The key is the old name; the value is the current name.
 */
export const MERCHANT_ALIASES: Record<string, string> = {
  grofers: "blinkit",
};

/** The best name the sources offer, with the stored name as the default. */
export function pickBetterMerchant(current: string | null, incoming: string | null): string | null {
  if (isBetterMerchant(current, incoming)) return incoming;
  if (current && incoming) {
    // A bank's old name for a shop that has since renamed itself yields to the
    // current name even when both names are about equally informative.
    const cur = normalizeMerchant(current);
    const inc = normalizeMerchant(incoming);
    if (cur && inc && MERCHANT_ALIASES[cur] === inc) return incoming;
  }
  return current;
}

/**
 * Replace a bank's old name for a shop with the current one, even when only
 * one source names the payment. HDFC's card SMS still says GROFERS while the
 * shop is Blinkit, so a lone SMS row must not keep the old name.
 */
export function applyMerchantAlias(raw: string | null): string | null {
  if (!raw) return raw;
  const normalised = normalizeMerchant(raw);
  const target = normalised ? MERCHANT_ALIASES[normalised] : undefined;
  if (!target) return raw;
  if (raw === raw.toUpperCase()) return target.toUpperCase();
  if (/^[A-Z]/.test(raw)) return target.charAt(0).toUpperCase() + target.slice(1);
  return target;
}

/** A Firestore-safe document id for a merchant rule. */
export function merchantRuleKey(normalised: string): string {
  return normalised.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120);
}
