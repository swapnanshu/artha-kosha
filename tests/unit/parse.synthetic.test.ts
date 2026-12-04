import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedAlert } from "@/lib/ingest/parse";
import { parseAlert } from "@/lib/ingest/parse";
import type { SyntheticCase } from "../fixtures/synthetic/cases";
import { SYNTHETIC_CASES } from "../fixtures/synthetic/cases";

type Serialized = Omit<ParsedAlert, "occurredAt"> & { occurredAt: string | null };

const EXPECTED = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "synthetic", "expected.json"), "utf8"),
) as Record<string, Serialized>;

function parse(entry: SyntheticCase): Serialized {
  const parsed = parseAlert({
    from: entry.from,
    subject: entry.subject,
    body: entry.body,
    receivedAt: new Date(entry.receivedAt),
  });
  return { ...parsed, occurredAt: parsed.occurredAt ? parsed.occurredAt.toISOString() : null };
}

const ideals = SYNTHETIC_CASES.filter((entry) => entry.kind === "ideal");
const failures = SYNTHETIC_CASES.filter((entry) => entry.kind === "failure");

describe("synthetic family fixtures", () => {
  test("covers every known family with an ideal and a failure case", () => {
    expect(ideals.length).toBeGreaterThanOrEqual(30);
    expect(failures.length).toBeGreaterThanOrEqual(15);

    const senders = new Set(SYNTHETIC_CASES.map((entry) => entry.from));
    for (const sender of ["hdfc", "icici", "axis", "rbl", "indusind", "kotak", "aubank", "sbi"]) {
      expect(senders.has(sender)).toBe(true);
    }

    // A failure without a written gap is an undocumented regression.
    for (const entry of failures) expect(entry.gap?.length ?? 0).toBeGreaterThan(0);
  });

  test("every ideal body parses with an amount and a direction", () => {
    for (const entry of ideals) {
      const parsed = parse(entry);
      expect(`${entry.name}:${parsed.parseStatus}`).toBe(`${entry.name}:parsed`);
      expect(parsed.amountPaise).not.toBeNull();
      expect(parsed.direction).not.toBeNull();
    }
  });

  test("every body is free of addresses and long digit runs", () => {
    for (const entry of SYNTHETIC_CASES) {
      expect(entry.body.includes("@")).toBe(false);
      expect(/\d{12,}/.test(entry.body)).toBe(false);
    }
  });

  for (const entry of SYNTHETIC_CASES) {
    test(entry.name, () => {
      const pinned = EXPECTED[entry.name];
      if (!pinned) throw new Error(`no expected output for ${entry.name}; run bun run fixtures:write`);
      const first = parse(entry);
      expect(first).toEqual(pinned);
      // A parse must not depend on call order or accumulated state.
      expect(parse(entry)).toEqual(first);
    });
  }
});
