import { existsSync, readFileSync } from "node:fs";

/**
 * `.env.local` values are commonly written in quotes. Next.js (and Bun) strip
 * them; this loader must too, or FIREBASE_SERVICE_ACCOUNT_JSON arrives with a
 * stray quote and the Admin SDK cannot sign in.
 */
function envValue(raw: string): string {
  const trimmed = raw.trim();
  const quoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length > 1) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length > 1);
  return quoted ? trimmed.slice(1, -1) : trimmed;
}

/**
 * Call this before importing anything that reads env or initialises the Admin
 * SDK. Default target is the live project; `--emulator` points at 127.0.0.1.
 */
export function loadLocalEnv(options: { emulator?: boolean } = {}): void {
  if (existsSync(".env.local")) {
    const text = readFileSync(".env.local", "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (match?.[1] && match[2] !== undefined && !process.env[match[1]]) {
        process.env[match[1]] = envValue(match[2]);
      }
    }
  }

  if (options.emulator) {
    process.env.NEXT_PUBLIC_USE_EMULATORS = "true";
    process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8080";
    process.env.FIREBASE_AUTH_EMULATOR_HOST ??= "127.0.0.1:9099";
    // The emulator namespaces by project id, and .env.local usually names the
    // live project; the local suite and `bun run seed` use this one.
    process.env.FIREBASE_PROJECT_ID = "artha-kosha-dev";
    return;
  }

  // Either emulator variable being present still routes the Admin SDK to the
  // emulator, even with NEXT_PUBLIC_USE_EMULATORS=false.
  process.env.NEXT_PUBLIC_USE_EMULATORS = "false";
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
}
