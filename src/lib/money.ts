/**
 * Money is an integer number of paise everywhere: ₹1,249.50 -> 124950.
 * Floating point rupees never touch Firestore or arithmetic.
 *
 * Two decimals is the rule the owner sees; integer paise is only how it is
 * stored. A value with more decimals is rounded, never refused: ₹1,249.505 is
 * a valid entry and becomes ₹1,249.51.
 */

/** The largest amount the app accepts: ₹10,00,00,00,000 (1000 crore). */
export const MAX_PAISE = 1_00_00_00_000_00;

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** ₹1,24,950.00 style, with the rupee symbol and Indian digit grouping. */
export function formatPaise(paise: number): string {
  return inr.format(paise / 100);
}

/** Compact form for summary cards: ₹1.2L / ₹24.5K. */
export function formatPaiseCompact(paise: number): string {
  const abs = Math.abs(paise);
  const sign = paise < 0 ? "-" : "";
  if (abs >= 1_00_00_000) return `${sign}₹${(abs / 1_00_00_000).toFixed(2)}Cr`;
  if (abs >= 1_00_000) return `${sign}₹${(abs / 1_00_000).toFixed(2)}L`;
  if (abs >= 1_000) return `${sign}₹${(abs / 1_000).toFixed(1)}K`;
  return formatPaise(paise);
}

/**
 * Cap a rupee value at two decimals, rounding half away from zero the way a
 * person reads it. The string exponent avoids the binary artefact that makes
 * `Math.round(1249.505 * 100)` land on 124950 instead of 124951.
 */
export function round2(value: number): number {
  if (!Number.isFinite(value)) return value;
  const shifted = Number(`${value}e2`);
  return Math.round(Number.isFinite(shifted) ? shifted : value * 100) / 100;
}

/** Rupees (from a form input) to integer paise, rounded to the nearest paisa. */
export function toPaise(rupees: number): number {
  const shifted = Number(`${rupees}e2`);
  return Math.round(Number.isFinite(shifted) ? shifted : rupees * 100);
}

/**
 * A form field to integer paise. Accepts "1,249.50", "₹1249.5", " 1200 ".
 * A third decimal or more is rounded to the nearest paisa (1249.505 -> 124951)
 * rather than rejected. Returns null only for input that is not a positive
 * amount (letters, negatives, zero, more than the cap), so the action can
 * refuse instead of silently recording a zero.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, "");
  if (!/^\d+(\.\d{1,6})?$/.test(cleaned)) return null;
  const rupees = Number(cleaned);
  if (!Number.isFinite(rupees) || rupees <= 0) return null;
  const paise = toPaise(rupees);
  if (paise <= 0 || paise > MAX_PAISE) return null;
  return paise;
}

/** Paise for display inside a plain form field: 124950 -> "1249.50". */
export function paiseToInput(paise: number): string {
  return (paise / 100).toFixed(2);
}

/** Paise to a plain decimal string for CSV export (Excel-friendly). */
export function paiseToCsv(paise: number): string {
  return (paise / 100).toFixed(2);
}
