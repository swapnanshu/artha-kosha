/**
 * Locks the parser against the hand-written family cases in
 * `tests/fixtures/synthetic/cases.ts`.
 *
 *   bun --conditions=react-server scripts/synthetic-fixtures.ts          # write expected.json
 *   bun --conditions=react-server scripts/synthetic-fixtures.ts --check  # verify, no writes
 *
 * The bodies carry no personal data, so unlike the real-alert exporter this
 * script has no redaction pass. `--check` fails on an ideal case that stops
 * parsing as well as on any field diff, and prints the family's `gap` for a
 * failure case so the known miss stays visible.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedAlert } from "@/lib/ingest/parse";
import { parseAlert } from "@/lib/ingest/parse";
import type { SyntheticCase } from "../tests/fixtures/synthetic/cases";
import { SYNTHETIC_CASES } from "../tests/fixtures/synthetic/cases";

const CHECK = process.argv.includes("--check");
const EXPECTED = join(process.cwd(), "tests", "fixtures", "synthetic", "expected.json");

type Serialized = Omit<ParsedAlert, "occurredAt"> & { occurredAt: string | null };
type Expected = Record<string, Serialized>;

function serialize(parsed: ParsedAlert): Serialized {
  return {
    ...parsed,
    occurredAt: parsed.occurredAt ? parsed.occurredAt.toISOString() : null,
  };
}

function parseCase(entry: SyntheticCase): Serialized {
  return serialize(
    parseAlert({
      from: entry.from,
      subject: entry.subject,
      body: entry.body,
      receivedAt: new Date(entry.receivedAt),
    }),
  );
}

function diff(expected: Serialized, actual: Serialized): string[] {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)] as Array<keyof Serialized>);
  const lines: string[] = [];
  for (const key of keys) {
    const before = JSON.stringify(expected[key]);
    const after = JSON.stringify(actual[key]);
    if (before !== after) lines.push(`${String(key)}: expected ${before}, parsed ${after}`);
  }
  return lines;
}

function build(): Expected {
  const out: Expected = {};
  for (const entry of SYNTHETIC_CASES) out[entry.name] = parseCase(entry);
  return out;
}

function runWrite(): void {
  const expected = build();
  writeFileSync(EXPECTED, `${JSON.stringify(expected, null, 2)}\n`, "utf8");
  for (const entry of SYNTHETIC_CASES) {
    const parsed = parseCase(entry);
    const amount = parsed.amountPaise === null ? "—" : `₹${(parsed.amountPaise / 100).toFixed(2)}`;
    console.log(
      `${entry.name.padEnd(42)} ${entry.kind.padEnd(8)} ${parsed.parseStatus.padEnd(18)} ` +
        `${amount.padStart(12)} ${(parsed.direction ?? "—").padEnd(6)} ${parsed.merchantRaw ?? "—"}`,
    );
  }
}

function runCheck(): void {
  const expected = JSON.parse(readFileSync(EXPECTED, "utf8")) as Expected;
  let failures = 0;

  for (const entry of SYNTHETIC_CASES) {
    const actual = parseCase(entry);
    const pinned = expected[entry.name];
    if (!pinned) {
      failures += 1;
      console.log(`FAIL ${entry.name} / missing from expected.json`);
      continue;
    }
    const lines = diff(pinned, actual);
    if (entry.kind === "ideal" && actual.parseStatus !== "parsed") {
      lines.unshift(`parseStatus: ideal case must parse, got ${actual.parseStatus}`);
    }
    if (entry.kind === "failure" && !entry.gap) {
      lines.unshift("gap: failure case must document what the parser misses");
    }
    if (lines.length > 0) {
      failures += 1;
      console.log(`FAIL ${entry.name}`);
      for (const line of lines) console.log(`  ${line}`);
      if (entry.gap) console.log(`  known gap: ${entry.gap}`);
    } else if (entry.kind === "failure") {
      console.log(`ok   ${entry.name} (known gap: ${entry.gap})`);
    } else {
      console.log(`ok   ${entry.name}`);
    }
  }

  console.log(`\n${SYNTHETIC_CASES.length - failures}/${SYNTHETIC_CASES.length} synthetic cases match.`);
  if (failures > 0) process.exitCode = 1;
}

if (CHECK) runCheck();
else runWrite();
