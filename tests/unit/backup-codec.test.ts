import { describe, expect, test } from "bun:test";
import { GeoPoint, Timestamp } from "firebase-admin/firestore";
import { deserialiseDoc, parseLine, serialiseDoc, toLine } from "@/lib/backup/codec";

describe("backup codec", () => {
  test("a timestamp comes back as the same instant", () => {
    const at = Timestamp.fromMillis(1_765_000_000_123);
    const encoded = serialiseDoc({ at });

    expect(encoded).toEqual({
      at: { __type: "timestamp", seconds: at.seconds, nanoseconds: at.nanoseconds },
    });

    const value = deserialiseDoc(encoded).at as Timestamp;
    expect(value).toBeInstanceOf(Timestamp);
    expect(value.toMillis()).toBe(at.toMillis());
  });

  test("nested arrays, null and the numbers JSON cannot hold survive", () => {
    const encoded = serialiseDoc({
      list: [1, "two", null, { deep: Number.NaN }, Number.POSITIVE_INFINITY],
      empty: [],
    });

    expect(encoded.list).toEqual([
      1,
      "two",
      null,
      { deep: { __type: "number", value: "NaN" } },
      { __type: "number", value: "Infinity" },
    ]);

    const decoded = deserialiseDoc(encoded) as { list: unknown[] };
    expect(Number.isNaN((decoded.list[3] as { deep: number }).deep)).toBe(true);
    expect(decoded.list[4]).toBe(Number.POSITIVE_INFINITY);
    expect(decoded.list[2]).toBeNull();
  });

  test("undefined is dropped, never written as a tag", () => {
    const encoded = serialiseDoc({ gone: undefined, kept: 1 });
    expect("gone" in encoded).toBe(false);
    expect(encoded.kept).toBe(1);
  });

  test("a real field called __type is escaped rather than read back as a tag", () => {
    const original = { weird: { __type: "timestamp", note: "not a date" } };
    const encoded = serialiseDoc(original);

    expect(encoded.weird).toEqual({
      __type: "object",
      value: { __type: "timestamp", note: "not a date" },
    });
    expect(deserialiseDoc(encoded)).toEqual(original);
  });

  test("a geopoint and binary bytes survive", () => {
    const encoded = serialiseDoc({ point: new GeoPoint(19.07, 72.87), blob: Buffer.from("hello") });
    const decoded = deserialiseDoc(encoded);

    expect((decoded.point as GeoPoint).latitude).toBe(19.07);
    expect((decoded.point as GeoPoint).longitude).toBe(72.87);
    expect((decoded.blob as Buffer).toString()).toBe("hello");
  });

  test("one line is one document and parses back", () => {
    const line = toLine({
      collection: "txn",
      id: "abc",
      data: { merchantRaw: "SWIGGY", amountPaise: 42_000, occurredAt: Timestamp.fromMillis(1) },
    });

    expect(line.includes("\n")).toBe(false);

    const back = parseLine(line);
    expect(back.collection).toBe("txn");
    expect(back.id).toBe("abc");
    expect(back.data.merchantRaw).toBe("SWIGGY");
    expect((back.data.occurredAt as Timestamp).toMillis()).toBe(1);
  });

  test("a value Firestore could not have written is refused, not silently lost", () => {
    expect(() => serialiseDoc({ fn: () => 1 })).toThrow();
  });

  test("a bare number is not mistaken for a tagged object", () => {
    const encoded = serialiseDoc({ count: 3, nested: { count: 4 } });
    expect(encoded).toEqual({ count: 3, nested: { count: 4 } });
    expect(deserialiseDoc(encoded)).toEqual({ count: 3, nested: { count: 4 } });
  });
});
