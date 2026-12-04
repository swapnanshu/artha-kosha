import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedAlert } from "@/lib/ingest/parse";
import { parseAlert } from "@/lib/ingest/parse";

type Serialized = Omit<ParsedAlert, "occurredAt"> & { occurredAt: string | null };

interface FixtureMeta {
  from: string;
  subject: string;
  receivedAt: string;
  expected: Serialized;
}

const FIXTURES = join(import.meta.dir, "..", "fixtures", "alerts");

function serialize(parsed: ParsedAlert): Serialized {
  return {
    ...parsed,
    occurredAt: parsed.occurredAt ? parsed.occurredAt.toISOString() : null,
  };
}

function fixtureFiles(): string[] {
  try {
    return readdirSync(FIXTURES)
      .filter((file) => file.endsWith(".expected.json"))
      .sort();
  } catch {
    return [];
  }
}

function load(file: string): { meta: FixtureMeta; body: string } {
  return {
    meta: JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as FixtureMeta,
    body: readFileSync(join(FIXTURES, file.replace(/\.expected\.json$/, ".txt")), "utf8"),
  };
}

function parse(meta: FixtureMeta, body: string): Serialized {
  return serialize(
    parseAlert({
      from: meta.from,
      subject: meta.subject,
      body,
      receivedAt: new Date(meta.receivedAt),
    }),
  );
}

const files = fixtureFiles();

describe("parser golden fixtures", () => {
  test("covers the required families and noise cases", () => {
    expect(files.length).toBeGreaterThan(0);
    const positives = files.filter((file) => !file.includes("-negative-"));
    const negatives = files.filter((file) => file.includes("-negative-"));
    expect(positives.length).toBeGreaterThanOrEqual(15);
    expect(negatives.length).toBeGreaterThanOrEqual(4);
  });

  for (const file of files) {
    test(file, () => {
      const { meta, body } = load(file);
      const first = parse(meta, body);
      expect(first).toEqual(meta.expected);

      // A parse must not depend on call order or accumulated state.
      expect(parse(meta, body)).toEqual(first);
    });
  }
});
