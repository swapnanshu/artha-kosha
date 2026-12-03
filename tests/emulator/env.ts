/**
 * The emulator suite must never touch the real project, so the target is set
 * before any module that reads the environment is evaluated. Every test file
 * imports this first. `bun run test:emulator` also runs Bun with the
 * `react-server` condition, which resolves `server-only` to its no-op build.
 */
process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8080";
process.env.FIREBASE_PROJECT_ID ??= "artha-kosha-dev";
process.env.NEXT_PUBLIC_USE_EMULATORS ??= "true";
process.env.OWNER_EMAIL ??= "owner@example.com";
