/**
 * Which snapshots survive. Pure, so the rules can be tested without Firestore.
 *
 * The shape is the same one a home NAS would use: a week of dailies, a month of
 * Sundays, half a year of firsts. The newest snapshot is never removed, even
 * when it is the only one over the byte cap — a policy that deletes today's
 * backup to save space is worse than a full disk.
 */
import { istDayParts } from "@/lib/dates";

export type SnapshotStatus = "running" | "complete" | "partial";

export interface SnapshotFacts {
  id: string;
  createdAt: Date;
  status: SnapshotStatus;
  bytes: number;
}

export interface RetentionOptions {
  daily?: number;
  weekly?: number;
  monthly?: number;
  maxBytes?: number;
  /** Only for tests: the knob that decides which `running` doc is stale. */
  now?: Date;
}

export const RETENTION_DEFAULTS = {
  daily: 7,
  weekly: 4,
  monthly: 6,
  maxBytes: 400 * 1024 * 1024,
} as const;

/** A `running` snapshot older than this was interrupted and is garbage. */
const STALE_RUNNING_MS = 24 * 60 * 60 * 1000;

export interface RetentionPlan {
  /** Newest first, as the plan saw them. */
  keep: string[];
  remove: string[];
}

/** IST calendar identity of an instant: the key and the weekday/day of month. */
function istCalendar(date: Date): { key: string; weekday: number; day: number } {
  const { year, month, day } = istDayParts(date);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { key: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, weekday, day };
}

export function planRetention(
  snapshots: readonly SnapshotFacts[],
  options: RetentionOptions = {},
): RetentionPlan {
  const daily = options.daily ?? RETENTION_DEFAULTS.daily;
  const weekly = options.weekly ?? RETENTION_DEFAULTS.weekly;
  const monthly = options.monthly ?? RETENTION_DEFAULTS.monthly;
  const maxBytes = options.maxBytes ?? RETENTION_DEFAULTS.maxBytes;
  const nowMs = (options.now ?? new Date()).getTime();

  const ordered = [...snapshots].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const newest = ordered[0];
  const keep = new Set<string>();
  if (newest) keep.add(newest.id);

  for (const snapshot of ordered) {
    const age = nowMs - snapshot.createdAt.getTime();
    // An unfinished run from this morning may still be writing; yesterday's is dead.
    if (snapshot.status === "running" && age < STALE_RUNNING_MS) keep.add(snapshot.id);
  }

  const usable = ordered.filter((snapshot) => snapshot.status !== "running");

  for (const snapshot of usable.slice(0, daily)) keep.add(snapshot.id);

  // One per Sunday: the first snapshot met for a day is the newest that day.
  const sundays = new Set<string>();
  for (const snapshot of usable) {
    if (sundays.size >= weekly) break;
    const calendar = istCalendar(snapshot.createdAt);
    if (calendar.weekday !== 0 || sundays.has(calendar.key)) continue;
    sundays.add(calendar.key);
    keep.add(snapshot.id);
  }

  // One per first-of-month.
  const firsts = new Set<string>();
  for (const snapshot of usable) {
    if (firsts.size >= monthly) break;
    const calendar = istCalendar(snapshot.createdAt);
    if (calendar.day !== 1 || firsts.has(calendar.key)) continue;
    firsts.add(calendar.key);
    keep.add(snapshot.id);
  }

  let bytes = usable
    .filter((snapshot) => keep.has(snapshot.id))
    .reduce((total, snapshot) => total + snapshot.bytes, 0);
  for (const snapshot of [...usable].reverse()) {
    if (bytes <= maxBytes) break;
    if (!keep.has(snapshot.id) || snapshot.id === newest?.id) continue;
    keep.delete(snapshot.id);
    bytes -= snapshot.bytes;
  }

  return {
    keep: ordered.filter((snapshot) => keep.has(snapshot.id)).map((snapshot) => snapshot.id),
    remove: ordered.filter((snapshot) => !keep.has(snapshot.id)).map((snapshot) => snapshot.id),
  };
}
