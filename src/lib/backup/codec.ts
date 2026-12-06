/**
 * A backup is NDJSON: one Firestore document per line, and nothing else.
 *
 * Plain JSON is not a faithful copy. A Firestore `Timestamp` would become an
 * ISO string (or, with `JSON.stringify`, an object of two integers plus a
 * prototype), a `GeoPoint` a bare pair of numbers, and `NaN` a `null` — so the
 * restore would write different data back than it read. Every value Firestore
 * can hold is therefore tagged here, and the pair below is an exact round trip.
 * The tags are deliberately verbose (`__type`) so a real field is unlikely to
 * collide; if one does, the whole object is escaped instead of corrupted.
 */
import {
  DocumentReference,
  GeoPoint,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";

const TAG = "__type";

export interface BackupLine {
  collection: string;
  id: string;
  data: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serialiseDocument(data: Record<string, unknown>): Record<string, unknown> {
  const encoded: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    // Firestore already drops undefined; dropping it here keeps the line stable
    // whatever the source object looked like.
    if (value === undefined) continue;
    encoded[key] = serialiseValue(value);
  }
  return encoded;
}

function serialiseValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;

  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      // JSON turns these three into null, which would restore as data loss.
      return Number.isFinite(value) ? value : { [TAG]: "number", value: String(value) };
    default:
      break;
  }

  if (value instanceof Timestamp) {
    return { [TAG]: "timestamp", seconds: value.seconds, nanoseconds: value.nanoseconds };
  }
  if (value instanceof Date) {
    return { [TAG]: "date", iso: value.toISOString() };
  }
  if (value instanceof GeoPoint) {
    return { [TAG]: "geopoint", latitude: value.latitude, longitude: value.longitude };
  }
  if (value instanceof DocumentReference) {
    return { [TAG]: "reference", path: value.path };
  }
  if (value instanceof Uint8Array) {
    return { [TAG]: "bytes", base64: Buffer.from(value).toString("base64") };
  }
  if (Array.isArray(value)) {
    return value.map((item) => serialiseValue(item));
  }
  if (isRecord(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error(`Cannot back up a value of type ${value.constructor?.name ?? "unknown"}.`);
    }
    const encoded = serialiseDocument(value);
    return TAG in value ? { [TAG]: "object", value: encoded } : encoded;
  }

  throw new Error(`Cannot back up a value of type ${typeof value}.`);
}

function deserialiseDocument(
  data: Record<string, unknown>,
  db: Firestore | undefined,
): Record<string, unknown> {
  const decoded: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    decoded[key] = deserialiseValue(value, db);
  }
  return decoded;
}

function deserialiseValue(value: unknown, db: Firestore | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((item) => deserialiseValue(item, db));
  if (!isRecord(value)) return value;

  const tag = value[TAG];
  if (typeof tag !== "string") return deserialiseDocument(value, db);

  switch (tag) {
    case "timestamp": {
      const seconds = Number(value.seconds);
      const nanoseconds = Number(value.nanoseconds);
      if (!Number.isInteger(seconds) || !Number.isInteger(nanoseconds)) {
        throw new Error("A backup timestamp is not a pair of integers.");
      }
      return new Timestamp(seconds, nanoseconds);
    }
    case "date": {
      const date = new Date(String(value.iso));
      if (Number.isNaN(date.getTime())) throw new Error("A backup date is not a valid ISO string.");
      return date;
    }
    case "geopoint":
      return new GeoPoint(Number(value.latitude), Number(value.longitude));
    case "reference": {
      if (!db) throw new Error("A Firestore handle is needed to restore a document reference.");
      return db.doc(String(value.path));
    }
    case "bytes":
      return Buffer.from(String(value.base64), "base64");
    case "number": {
      switch (value.value) {
        case "NaN":
          return Number.NaN;
        case "Infinity":
          return Number.POSITIVE_INFINITY;
        case "-Infinity":
          return Number.NEGATIVE_INFINITY;
        default:
          throw new Error(`A backup number is not finite: ${String(value.value)}.`);
      }
    }
    case "object": {
      if (!isRecord(value.value)) throw new Error("An escaped backup object has no body.");
      return deserialiseDocument(value.value, db);
    }
    default:
      throw new Error(`Unknown backup tag: ${tag}.`);
  }
}

/** One document's data, ready for JSON. */
export function serialiseDoc(data: Record<string, unknown>): Record<string, unknown> {
  return serialiseDocument(data);
}

/** The inverse; `db` is only needed when the document holds a reference. */
export function deserialiseDoc(
  data: Record<string, unknown>,
  db?: Firestore,
): Record<string, unknown> {
  return deserialiseDocument(data, db);
}

export function toLine(line: BackupLine): string {
  return JSON.stringify({
    collection: line.collection,
    id: line.id,
    data: serialiseDoc(line.data),
  });
}

export function parseLine(text: string, db?: Firestore): BackupLine {
  const parsed: unknown = JSON.parse(text);
  if (
    !isRecord(parsed) ||
    typeof parsed.collection !== "string" ||
    typeof parsed.id !== "string" ||
    !isRecord(parsed.data)
  ) {
    throw new Error("Not a backup line: expected {collection, id, data}.");
  }
  return {
    collection: parsed.collection,
    id: parsed.id,
    data: deserialiseDoc(parsed.data, db),
  };
}
