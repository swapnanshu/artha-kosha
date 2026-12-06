# Artha-Kosha V2 — MAD Plan

**M**ilestones · **A**rchitecture · **D**eliverables

| | |
| --- | --- |
| **Document type** | Executable build plan (agent-facing spec) |
| **System** | Artha-Kosha — private, single-owner income & cash-flow ledger |
| **Baseline** | `main` @ `d4414f8` (v1, in production, working) |
| **Inputs** | `HLD.md` (current-state design), the code in this repository |
| **Date** | 2 December 2026 |
| **Cost ceiling** | **₹0 net new spend. Every milestone must qualify under §2.** |
| **Audience** | AI coding agents executing the tasks, and the owner reviewing them |

---

## 0. How agents must use this document

This is not a wish list. It is a work order. Read it in this order:

1. **§1 Constitution** — the rules you may never break. If a task appears to require breaking one, stop and report instead of proceeding.
2. **§2 ₹0 envelope** — the budget. Any solution that adds a paid tier, a paid SaaS, or growth beyond a free-tier quota is rejected, however elegant.
3. **§4 Locked decisions** — already argued and settled. Do not re-litigate them in code review or in a PR description.
4. **§7 Milestones** — the only place work is defined. Each task has an ID (`M2-T3`), a scope, a file list and machine-checkable acceptance criteria.
5. **§17–§20** — engineering standards, testing playbook, migration rules, and the exact protocol for committing.

### 0.1 Rules of engagement

| Rule | Detail |
| --- | --- |
| **One task, one commit** | A task card is the unit of work. Do not bundle two tasks, and do not leave a task half-done across commits. |
| **Stay inside the task's file list** | The `Files` line names what you may touch. If the correct fix needs a file outside it, add the file and say why in the commit body — do not silently widen scope. |
| **No speculative refactors** | Do not restructure working code to make a future milestone easier. Milestones are ordered so that is unnecessary. |
| **Acceptance is executable** | Every task ends with commands or observations that must be true. "Looks good" is not acceptance. |
| **Fail closed on money** | When uncertain about a financial value, refuse the write and show the owner an actionable message. Never guess an amount, a month or an account. |
| **No silent schema change** | New Firestore fields must be optional, defaulted in code, and backfilled by a script with `--dry-run` (§13). |
| **No new composite index** | The service account 403s on index creation (§1.6). Compute ids → `getAll()`, or reuse the 11 deployed indexes. |
| **No new paid dependency** | `bun` already gives you a test runner, a script host and a lockfile. Use it. |
| **Never weaken a check to pass** | Do not skip tests, loosen assertions, add `any`, or disable lint rules to reach green. |
| **Report, don't invent** | If a live check cannot be run (no credentials, Google popup sign-in), say so in the commit body and in your final message. |

### 0.2 Definition of Done (applies to every task, in addition to its own criteria)

```bash
bun run verify   # typecheck + lint + test + build, added in M0-T1
```

- [ ] `bun run verify` exits 0.
- [ ] Every new user-visible string is in English, sentence case, no jargon, no exclamation marks.
- [ ] Every new mutation calls `requireOwner()` first and writes an `audit` row in the same batch/transaction.
- [ ] Money carries at most **2 decimal places**: every amount is normalized with `round2()` where it enters (form, parser, split, stats delta). No `parseFloat` on a rupee string, no third decimal, no unrounded accumulation (§1.1).
- [ ] All date/month math goes through `src/lib/dates.ts` (`Asia/Kolkata`).
- [ ] New reads respect the free-tier read budget (§2.3): no unbounded `get()` on `txn` or `rawAlerts`.
- [ ] The page/feature has a defined empty state and a defined error state (§11.5).
- [ ] `HLD.md` is updated if behaviour described there changed (one paragraph, not a rewrite).
- [ ] Commit message follows §14.2.

---

## 1. Constitution (non-negotiable invariants)

These hold today and must still hold at the end of M6. They are listed with the failure they prevent, because agents tend to "improve" them.

### 1.1 Money

- **Two decimals is the rule; integer paise is only the encoding.** An amount is a number with **at most 2 decimal places**. `round2(value)` = `Math.round(value * 100) / 100` is applied once, at the boundary where the amount enters: form input, alert parser, split line, budget cap, stats delta.
- **Nothing is refused for having decimals.** A 2-decimal rupee amount is always accepted (`₹1,249.50`). Input with more than 2 decimals is **rounded, not rejected** (`1249.505` → `1249.51`). Only `NaN`, `Infinity`, a non-numeric string, `≤ 0` where a positive amount is required, or a value above the sanity cap is refused — never `"amount must be a whole number"`.
- **Storage keeps integer paise** (`amountPaise`, ₹52,259.00 → `5225900`) because that integer *is* the 2-decimal cap: one paisa is the smallest 2-dp rupee value. A float rupee column would reintroduce drift (`0.1 + 0.2`), so the integer is the mechanism, not an extra validation rule.
- **Single formatting boundary.** Rupees appear only when rendering (`src/lib/money.ts`) and when parsing owner input (`parseRupeesToPaise`). Anything in between is the stored unit.
- **Why:** the failure being prevented is a *third* decimal appearing — a percentage of a total, a pro-rated split, a sum of deltas — and making the month counters disagree with the ledger by ₹0.01 forever. Rounding at each boundary prevents it without ever telling the owner that decimals are not allowed.

### 1.2 Time

- **All reporting boundaries are `Asia/Kolkata`.** `yearMonth` is `'YYYY-MM'` computed server-side only.
- The browser timezone is never an input to ledger math. A `datetime-local` string is IST wall-clock (`parseIstDateTime`).
- Card cycles come from `currentCardCycle` / `cardCycleWindow`, which clamp day 31 to short months.
- **Why:** the owner is in one timezone but Vercel functions are UTC. `new Date().getMonth()` silently files a 00:30 IST payment into the previous month.

### 1.3 Month identity and deletion

- `txn.yearMonth` is the partition key for every list query.
- Soft delete moves the row to the sentinel month `zz-deleted` (`DELETED_MONTH`) and keeps the document, its alerts and its audit trail.
- **Never** hard-delete a `txn`, `rawAlerts` or `audit` document. Backup pruning (§4.1) deletes backup snapshots only.
- **Why:** a list query then needs one equality facet, not two, and an accidental delete stays recoverable.

### 1.4 Atomic writes and derived counters

- Any mutation of `txn` writes **the row + `stats_months` delta + `audit` row** in one `WriteBatch` or one `runTransaction`.
- `stats_months/{YYYY-MM}` is derived. `recomputeMonth()` must always be able to rebuild it from `txn`.
- New derived fields follow the same rule: if you cannot write them atomically, do not add them.
- **Why:** counters and ledger drifting apart is the failure mode that destroys trust in the whole product, and a single-user app has no reconciliation team.

### 1.5 Transfers never count as income or spending

- A row whose category `kind` is `transfer` contributes **nothing** to `inflowPaise`, `outflowLivingPaise`, `outflowInvestmentPaise`, `byCategory` or `byMode`. It still exists in the ledger and still moves account balances (§4.4).
- Two credit cards can never settle each other.
- **Why:** card-bill payments and self-transfers would otherwise double-count as both spending and income, which is the single most common way personal finance apps lie.

### 1.6 Index discipline

- Eleven composite indexes are deployed (`firestore.indexes.json`). The service account `firebase-adminsdk-fbsvc@smartcar-17fdf.iam.gserviceaccount.com` returns **403 `PERMISSION_DENIED` (“The caller does not have permission”)** on index creation (verified 2026-12-03). It reads and writes documents normally; index administration is the only capability it lacks. Granting `roles/datastore.indexAdmin` to that account would lift the constraint — until then it is hard.
- Therefore: **no query shape that needs a new index, ever.** Options are (a) an existing index, (b) compute a list of document ids in code and use `getAll()`, (c) a wider query with in-memory filtering bounded by an explicit limit, (d) a derived aggregate written atomically.
- A production 500 (`FAILED_PRECONDITION`) was already caused by ignoring this (`d4414f8`).
- **Why:** a missing index is not a slow page, it is a hard failure in production with no self-service fix.

### 1.7 Access

- Firestore security rules deny **all** client reads and writes (`firestore.rules`). The Admin SDK bypasses rules by design.
- The browser holds only a Firebase session cookie. Every page, Server Action and route handler calls `requireOwner()` before doing anything.
- Four conditions, all server-side: verified session cookie (revocation checked), `email_verified`, `email === OWNER_EMAIL`, custom claim `owner === true`.
- **Why:** the entire privacy claim of the product rests on "the browser has no database credential".

### 1.8 Determinism

- Parsing is regex + rule tables + owner-taught rules. **No LLM, no model inference, no external classification API.**
- The same stored `rawAlerts` body must always produce the same verdict under the same parser version.
- `parseStatus`, `templateId`, `templateVersion` are recorded so a reparse is explainable.
- **Why:** the owner must be able to answer "why did this land in Dining?" without trusting a black box, and reparse must be reproducible.

### 1.9 Secrets and side effects

- No secret in the browser bundle, in Firestore, in `rawAlerts` bodies, in logs or in a screenshot.
- Ingest never writes to a bank. The system is read-only toward financial institutions.
- Email is never sent, no message is ever posted to a third party, no telemetry leaves the deployment.

---

## 2. The ₹0 envelope

V2 is a personal project for one user. It must cost **nothing beyond what is already paid for** (which is nothing).

### 2.1 What we may use

| Service | Plan | Free allowance (relevant part) | Our expected V2 usage |
| --- | --- | --- | --- |
| Firebase Firestore | Spark | 1 GiB stored, 50k reads/day, 20k writes/day, 20k deletes/day | < 60 MB stored incl. backups; a dashboard render ≈ 15–25 reads; a month recompute ≈ 1 read per row |
| Firebase Auth | Spark | Free for Google sign-in, generous MAU | 1 user |
| Vercel | **Hobby** | Daily cron only, 60 s function cap, 100 GB bandwidth | 1 daily cron, 2 manual routes, pages |
| GitHub | Free | 2,000 Actions minutes/month (private repo), unlimited for public | CI ≈ 4 min per push ⇒ ~200 pushes/month |
| Gmail API | Free quota | Well above our volume | 2 inboxes, ~100 msgs/day |
| Bun | Local | — | Dev, scripts, `bun test` |
| `bun test` | Built into Bun | — | All unit tests, zero new packages |

### 2.2 What we may not add

- ❌ Vercel Pro (sub-daily cron) — the daily cadence is a constraint to design around, not to buy out of.
- ❌ Any object store: S3, R2, GCS, Supabase Storage, Vercel Blob. **Backups live in Firestore** (§4.1) and are downloadable as a file.
- ❌ Sentry, Datadog, PostHog, Logtail, any observability SaaS. Diagnostics stay `console.error` + `ingestRuns` + `audit`.
- ❌ Resend/SendGrid/Twilio or any notification service. Notifications are out of scope (HLD §18.J).
- ❌ Redis/Upstash, a queue, a workflow engine, a hosted Postgres.
- ❌ A paid test runner, coverage SaaS, or snapshot service.
- ❌ A component library, icon pack, or chart library. Existing stack only: React, Tailwind v4, `lucide-react`, hand-rolled bars.

### 2.3 Guardrails that keep us inside the free tier

| Risk | Guardrail |
| --- | --- |
| Read amplification on dashboard | Balance and trend values come from `stats_months` point reads (§4.4), never from scanning `txn`. Dashboard render target: **≤ 30 reads**. |
| Backup storage growth | Retention schedule in §4.1 + a hard cap of **400 MB** of snapshots; prune oldest first. |
| Write bursts (backup, migration) | Batches of ≤ 400 writes, sequential, with a 100 ms pause between batches. |
| Reparse / recompute cost | Bounded by `limit` and a 45 s budget; resumable via a stored cursor. |
| CI minutes | One workflow, `bun install --frozen-lockfile`, cache `~/.bun/install/cache`, `concurrency` group cancels superseded runs. |
| Gmail quota / 403 bursts | Page size 25, 250 ms between pages, one retry with backoff on 403/429 (§4.3). |

**Rejection test for any proposed solution:** name the free-tier line it consumes and show the monthly total stays inside it. If you cannot, the solution is wrong.

---

## 3. Starting point

### 3.1 What v1 already does (do not rebuild)

Ledger CRUD with splits and soft delete · accounts with cards and cycles · Gmail ingest (2 inboxes, 12-month backfill, daily incremental) · SMS webhook · deterministic 7-tier parser · 12-key dedupe + reference match + reversible merge · NACH mandate matching · heuristic transfer/card-bill pairing · month stats engine with recompute · dashboard (month nav, 6-month strip, categories, modes, cards, sources, review count) · review queue with dismiss/ignore/add · CSV export · audit trail for ledger mutations · four-condition owner gate · repair scripts.

**Read `HLD.md` §8–§12 for the details; this plan does not repeat them.**

### 3.2 File map an agent will actually need

```text
src/app/(app)/dashboard|ledger|accounts|sources   pages (server components)
src/app/(app)/ledger/[id]                         one transaction, splits, alerts
src/app/actions/{txn,account,sources,auth,ping}.ts  Server Actions ("use server")
src/app/api/{auth,cron,export,health,ingest}/…    route handlers
src/components/{txn-form,split-editor,filter-bar,account-form,sync-button,sign-in-form}.tsx
src/lib/{types,schemas,env,money,dates,merchant,dedupe,labels,form-state}.ts
src/lib/firestore/{collections,converters,stats,txnWrite,unmerge,audit}.ts
src/lib/ingest/{parse,ingest,gmail,recurring}.ts
src/lib/queries/{ledger,accounts}.ts
scripts/{seed-emulator,set-owner-claim,rebuild-ledger,sync-recurring-debits}.ts
firestore.indexes.json · firestore.rules · vercel.json · DEPLOYMENT.md · HLD.md
```

### 3.3 Known state at baseline

- Zero tests, no CI, no `error.tsx` / `loading.tsx` / `not-found.tsx`.
- `/api/cron/reparse` has never run against production Firestore.
- `users` and `idempotency` collections are declared and unused.
- `BACKUP_BUCKET` is read by nothing; `IngestRun.kind: "backup"` has no writer.
- Editing a split row's amount desynchronises `byCategory`; a split cannot be removed.
- Account create/edit/deactivate, alert dismiss and sender-restore write no audit row.
- `recentMonths(12, …)` is called to render 6 months.
- Backfill processes at most 40 messages per invocation, with a daily cron.

---

## 4. Decisions locked for V2 (ADRs)

Each decision is settled. Implement it; do not open it.

### 4.1 ADR-01 — Backups live in Firestore, chunked, downloadable

**Decision.** Snapshots are written into the same Firestore database, not to an object store.

- `backups/{YYYYMMDD-HHmm}` metadata: `{ kind: 'daily'|'weekly'|'manual', createdAt, status: 'complete'|'partial', collections: string[], chunkCount, bytes, docCounts: Record<string,number>, schemaVersion }`.
- `backups/{id}/chunks/{seq}`: one field `data: string` holding NDJSON, **≤ 900 KB** per chunk (Firestore caps a document at 1 MiB).
- **Daily** snapshot: `accounts`, `categories`, `merchantRules`, `recurringDebits`, `ignoredSenders`, `stats_months`, `txn`, `monthClose`, `budgets`, `settings`.
- **Weekly** (Sunday) adds `rawAlerts` bodies (the only irreplaceable source text) and `audit`.
- **Retention:** 7 daily, 4 weekly, 6 monthly ≈ 17 snapshots. Prune oldest beyond that, and honour the 400 MB cap by pruning oldest-first. Prune is part of the same job and writes an `ingestRuns` receipt (`kind: "backup"`).
- **Download:** `GET /api/backups/[id]/download` (session, `requireOwner`), streams one concatenated NDJSON file. This is the owner's free off-site copy — save it to Google Drive manually if desired.
- **Restore:** `scripts/restore-backup.ts --id <id> --dry-run|--apply --collections txn,accounts,…` writing in batches of 400, refusing `--apply` without `--yes`.
- **Why not a bucket:** any object store costs money (or a new account), and Firebase's free storage is 1 GiB — more than this dataset will ever need. Firestore is already the one dependency that must exist for the app to run.

**Consequence to respect:** backup writes consume free-tier writes (20k/day). A full snapshot of ~5k docs ≈ 5k writes. Do not snapshot more than once per day, and never in a loop.

### 4.2 ADR-02 — Tests run on `bun test`, CI on GitHub Actions

**Decision.**

- The runner is `bun test` (already installed with Bun). No Jest, no Vitest, no extra dependency beyond `@types/bun` (a dev type package, free).
- Tests live in `tests/` (`tests/unit/*.test.ts`, `tests/fixtures/**`), outside `src/`, so `next build` never bundles them.
- Pure logic only by default — parser, dedupe ids, stats math, dates, recurring windows, money, merchant normalisation. Firestore-backed behaviour is covered by a small emulator suite tagged separately.
- **`server-only` note:** modules that import `server-only` throw outside Next's server condition. Do not fight it — extract the pure part (`src/lib/stats-math.ts`, `src/lib/balance-math.ts`) and re-export from the server module (§M0-T1/M3-T1). The parser (`src/lib/ingest/parse.ts`) has no such import and is directly testable.
- Fixtures come from **real, anonymised** alert bodies in `rawAlerts`, exported by a script the owner reviews before committing (`M0-T2`).
- CI: `.github/workflows/ci.yml` runs `bun install --frozen-lockfile`, `typecheck`, `lint`, `test`, `build` with dummy env values (env is lazy, so the build must pass without secrets — this is also a regression test for §1.9).

**Why:** the parser is the highest-churn, highest-risk module in the codebase and has zero coverage. Nothing in M1–M6 is safe to ship without it.

### 4.3 ADR-03 — Ingestion drains on a time budget, not a message count

**Decision.** Replace the fixed `maxMessages ?? 40` behaviour with a bounded drain:

- `syncGmailSource` loop: `deadline = started + budgetMs` (default 45 000 for cron, 50 000 for a manual run), page size 25, persist `cursor` / `backfill.pageToken` **after every page** so a kill resumes rather than restarts.
- Per-page pacing: 250 ms sleep; on HTTP 403/429 retry once after `Retry-After` or 2 s, then record the error and stop cleanly with progress saved.
- `maxMessages` stays as a hard ceiling (default 500) so one press can finish a 12-month backfill, but it is no longer the primary control.
- The manual "Sync now" path must not be truncated by a shorter function limit than the cron. Verify the actual limit (`M5-T1`); if a Server Action is capped below 60 s, move the manual trigger to `POST /api/sync/now` (session-auth, `maxDuration = 60`).

**Why:** with a daily cron and a 40-message cap, a fresh 12-month connect takes weeks. A time-budgeted, resumable drain finishes in a handful of calls and costs nothing extra.

### 4.4 ADR-04 — Balances are anchor + per-month per-account delta

**Decision.** A balance is never derived by scanning `txn`. It is a derived aggregate, exactly like the month stats.

- `accounts` gains (optional, nullable): `openingBalancePaise: number | null`, `openingBalanceAt: Timestamp | null`.
- New collection `balanceAnchors/{auto}`: `{ accountId, balancePaise, at, source: 'statement'|'manual', note, createdAt }`. The newest anchor per account is the truth; `accounts.openingBalance*` mirrors it for cheap reads.
- `stats_months` gains `byAccount: Record<accountId, signedPaise>`, where the value is **credits − debits for every live row of that account, including internal transfers**. This is deliberately different from `byCategory`/`byMode`, which exclude transfers (§1.5).
- Balance of account A = `anchor.balancePaise + Σ(byAccount[A] for months after anchor.at's month) + (partial-month movements after anchor.at)`.
  - Simplification that must be implemented: **anchors are always written at a month boundary in IST** — the reconcile flow sets `at` to the start of the current month (or the start of the statement month for cards) and the partial-month term disappears. If the owner reconciles mid-month, write the anchor at the current month start with the observed balance minus already-recorded month-to-date movements (computed in the same request from the month's rows for that account, bounded to one month).
- **Sign convention (single rule):** `balancePaise` is the *signed asset value*. A bank/wallet/cash balance is positive. A credit card is **negative when money is owed**. Net worth = Σ balances of active accounts. No per-kind branching anywhere.
- Credit-card outstanding = `-balance`, shown as "owed".
- `recomputeMonth` rebuilds `byAccount`; a one-off script backfills existing months (`M3-T1`).

**Why not read `txn`:** the only account+date index is `occurredAt + accountId`, which the existing code uses by scanning a date range and filtering in memory. Doing that on every dashboard render would cost thousands of reads per view on the free tier, and simply is not index-supported for a per-account range query. A derived map costs zero extra documents and makes net worth a ~12-read operation.

### 4.5 ADR-05 — Category `kind` is immutable; structural categories are protected

**Decision.**

- The owner may create, rename, recolour, reorder and archive categories.
- `kind` is settable **only at creation**. Changing it later is blocked in the UI and in the action, because it silently rewrites the meaning of every past month (§1.5).
- Protected categories can never be archived or deleted: `uncategorised`, `card-bill`, `self-transfer`. They are structural — ingest and stats depend on them existing.
- A category referenced by any `txn.categoryId` or split line cannot be deleted; it can be archived (hidden from pickers, still resolvable by `categoryKindLookup`).
- If the owner ever genuinely needs a kind change, the answer is a documented script that recounts affected months — not a toggle.

### 4.6 ADR-06 — Audit is part of every mutation, without exception

**Decision.** Every state change writes exactly one `audit` row, in the same batch/transaction, with `actor`, `action`, `before`, `after`. Newly covered: account create/update/deactivate, alert dismiss, sender restore, category/rule/mandate CRUD, reconciliation anchor, backup create/prune, manual pair/unpair.

Actions use a dot namespace: `account.create`, `account.update`, `account.deactivate`, `alert.dismiss`, `alert.sender_restore`, `category.create|update|archive`, `rule.create|update|delete`, `mandate.create|update|delete`, `balance.reconcile`, `txn.pair`, `txn.unpair`, `backup.create`, `backup.prune`.

**Why:** the audit collection is the only forensic trail in a system with no other logs, and a half-covered trail is worse than none because it implies completeness.

### 4.7 ADR-07 — Settings is the fifth surface, and it is a real route

**Decision.** `/settings` with server-rendered tabs (`?tab=`): **Rules**, **Mandates**, **Categories**, **Senders**, **Data**. Nav order: Dashboard · Ledger · Accounts · Sources · Settings.

- No client-side router state, no modal-only management. Each tab is a normal page with forms and Server Actions, matching the existing style.
- Destructive actions sit behind a `<details>` disclosure, like soft delete on `/ledger/[id]`.
- Every tab has an empty state that explains how items get created (e.g. "Rules are created when you tick *Always use this category* on a transaction.").

**Why:** rules, mandates and categories currently require editing TypeScript or a seed script. That is the largest usability blocker in the product.

---

## 5. Priority model and release gates

### 5.1 Priority scale

| Tag | Meaning | Ships in |
| --- | --- | --- |
| **P0** | Corrupts money data, or blocks every later milestone | M0 |
| **P1** | Wrong or missing information the owner would act on | M0–M3 |
| **P2** | Makes the app unpleasant or fragile, but not wrong | M2–M5 |
| **P3** | Cosmetic or hygiene | M6 |

### 5.2 Ranking principle

For a single-user, zero-cost product the ordering is:

1. **Correctness of money** — a wrong total is worse than a missing feature.
2. **Recoverability** — can the owner get their data back? (backups before new features)
3. **Control** — can the owner change behaviour without a developer? (settings before new analytics)
4. **Insight** — balances, net worth, budgets.
5. **Comfort** — polish, dark mode, empty states.

This is why tests and the split bug come before every feature, and why polish is last but not optional.

### 5.3 Gates

A milestone is not "done" until all of these are true:

- [ ] Every task card's acceptance block passed, and the exact commands/output are quoted in the final message.
- [ ] `bun run verify` green on the merge commit.
- [ ] No new composite index; `firestore.indexes.json` unchanged (except an explicit, justified removal).
- [ ] No new paid service, no plan upgrade, no secret added to the repo.
- [ ] Free-tier math re-checked (§2.3): reads/day, writes/day, storage.
- [ ] `DEPLOYMENT.md` and `HLD.md` updated for anything an operator or a planner would now get wrong.
- [ ] A manual smoke test on the deployed URL (or an explicit statement of what could not be tested and why).

---

## 6. Milestone map

| # | Name | Theme | Tasks | Est. | Depends on |
| --- | --- | --- | --- | --- | --- |
| **M0** | **Trust** | Tests, CI, and every v1 defect that can corrupt money | 11 | 3–4 d | — |
| **M1** | **Statement truth** | Card utilisation, due dates, backups that actually restore | 6 | 3–4 d | M0 |
| **M2** | **Owner control** | Settings: rules, mandates, categories, senders | 8 | 4–5 d | M0 |
| **M3** | **Money truth** | Anchors, balances, net worth, manual pair/unpair, reconcile | 7 | 5–6 d | M0, M1 |
| **M4** | **Forward look** | Budgets, savings target, month close | 5 | 3–4 d | M2, M3 |
| **M5** | **Ingest at scale** | Drain, pacing, staleness, failure surfacing | 5 | 3 d | M0, M1 |
| **M6** | **Polish** | App shell, empty/error/loading states, dark mode, mobile, a11y | 6 | 3 d | M1–M5 |

**Sequencing note.** M5 can run in parallel with M2–M4 by a second agent because it touches only `src/lib/ingest/*`, `src/app/api/cron/*` and `/sources`. Everything else is sequential: M3 must not start before M1 lands (backup coverage before a schema change), and M4 must not start before M2 (budgets need category hygiene).

```text
M0 ──▶ M1 ──┬──▶ M3 ──▶ M4
            │           ▲
M0 ──▶ M2 ──┴───────────┘
M0 ──▶ M5 (parallel-safe)
M1..M5 ──▶ M6
```

---

## 7. Milestone M0 — Trust (tests, CI, v1 defects)

**Goal.** Make it impossible to break money silently, and close every v1 defect that can produce a wrong total or a lost trail.

**Why first.** Every later milestone edits this code. Without tests and without fixing the split desync, V2 makes the existing wound deeper.

**Out of scope.** Any new feature. Any UI redesign. Any refactor not listed.

---

### M0-T1 — Test harness and a single `verify` command

**Goal.** `bun test` works on pure modules, `bun run verify` runs the whole gate.

**Do**

1. Add `@types/bun` to `devDependencies` (free). If `tsc` complains about conflicting globals, add `"types": ["node", "bun"]` in `tsconfig.json` and keep `@types/node` — do not remove Node types (`firebase-admin` needs them).
2. Create `tests/unit/` and `tests/fixtures/`.
3. Extract the pure maths out of `src/lib/firestore/stats.ts` into **`src/lib/stats-math.ts`** (no `"server-only"`, no `firebase-admin` import):
   - `StatsDelta`, `emptyDelta`, `addDelta`, `contributionOf(txn, kindOf)`, `isEmptyDelta`, and a pure `deltaFields(delta, sign)` that returns plain numbers (the Firestore `FieldValue.increment` wrapping stays in `stats.ts`).
   - `stats.ts` re-exports these so existing imports keep working. Behaviour must be byte-identical; this is a move, not a rewrite.
4. `package.json` scripts:

```json
"test": "bun test tests/unit",
"test:watch": "bun test --watch tests/unit",
"test:coverage": "bun test --coverage tests/unit",
"verify": "bun run typecheck && bun run lint && bun run test && bun run build"
```

5. `tests/unit/stats-math.test.ts` proves the move: a debit, a credit, an investment, a transfer, and a split row produce the expected deltas; `addDelta(x, +1)` then `addDelta(x, -1)` returns to zero.

**Files.** `package.json`, `tsconfig.json`, `src/lib/stats-math.ts` (new), `src/lib/firestore/stats.ts`, `tests/unit/stats-math.test.ts` (new).

**Acceptance**

- `bun run test` passes, with at least 6 assertions in `stats-math.test.ts`.
- `bun run verify` exits 0 from a clean `.next`.
- No behaviour change: `git diff src/lib/firestore/stats.ts` only removes moved code and adds re-exports/`FieldValue` wrapping.

---

### M0-T2 — Parser golden-file fixtures from real alerts

**Goal.** Freeze today's parser behaviour on real bank text so a future regex change cannot silently regress.

**Do**

1. `scripts/export-parser-fixtures.ts` (new): reads `rawAlerts` (live project, same env-loading pattern as `sync-recurring-debits.ts`), one sample per `templateId`/bank family, **redacts before writing**:
   - 4-digit groups and account numbers → `XXXX`;
   - merchant names → `MERCHANT_ONE`, `MERCHANT_TWO`, … deterministically by first appearance;
   - reference/UTR values → `REF0000000001`;
   - amounts are kept (they are not identifying), but the owner must confirm.
   - Writes `tests/fixtures/alerts/{bank}-{case}.txt` (raw body) and `{bank}-{case}.expected.json` (`parseAlert` output: `amountPaise`, `direction`, `paymentMode`, `merchantRaw`, `last4`, `referenceId`, `parseStatus`, `confidence` bucket).
2. `scripts/export-parser-fixtures.ts --check` re-runs `parseAlert` over every fixture and reports diffs without writing. This is the command that makes a parser change visible.
3. `tests/unit/parse.golden.test.ts`: for every fixture, `expect(parseAlert(body)).toMatchObject(expected)` — and a second assertion that the verdict is stable across two consecutive runs (determinism, §1.8).
4. Cover at minimum these families, one case each (more if present in `rawAlerts`): HDFC, ICICI (card + bank), Axis, RBL, SBI CBS (NACH), SBI Card, AU, Kotak, IndusInd, Amex, CRED, GPay, PhonePe, Paytm, IDFC, Yes.
5. Add negative fixtures: OTP mail, promotional mail with a rupee figure, a retailer marketing mail, a correspondence mail → all `ignored`/no amount.

**Files.** `scripts/export-parser-fixtures.ts` (new), `tests/fixtures/alerts/*` (new), `tests/unit/parse.golden.test.ts` (new), `package.json` (add `"fixtures:export"`, `"fixtures:check"`).

**Acceptance**

- `bun run fixtures:check` exits 0 against the committed fixtures.
- At least 15 positive fixtures and 4 negative fixtures exist.
- Fixtures contain no real name, full account number, UTR or email address (agent must grep for `@`, 12+ digit runs, and redaction tokens before committing).
- Deliberately breaking one regex (and reverting) makes `fixtures:check` name the failing fixture and field.

**Note for the agent.** The redaction step is the only part of this plan that touches personal data. Never commit an un-redacted body. If in doubt, drop that fixture rather than risk it.

---

### M0-T3 — Unit tests for dates, money, dedupe, recurring, merchant

**Goal.** Cover the deterministic rules that money depends on.

**Do** — one file per module, table-driven:

| File | Must cover |
| --- | --- |
| `tests/unit/dates.test.ts` | `yearMonthInIst` across the UTC/IST boundary (e.g. `2026-11-30T19:00:00Z` → `2026-12`); `parseIstDateTime` round-trip; `istDate` clamping day 31 in Feb/Apr; `currentCardCycle` before/on/after the statement day; `cardCycleWindow` for Dec→Jan; `formatYearMonth`. |
| `tests/unit/money.test.ts` | `round2` caps at 2 dp (`1249.505` → `1249.51`, `0.005` → `0.01`, `-1.005` → `-1`); `parseRupeesToPaise` accepts `"1,249.50"`, `"1249"`, `"0.01"`, `"1,00,000"` and **rounds** a third decimal instead of rejecting it; rejects negatives, letters, `NaN`, `0`; formatting round-trips paise → rupees → paise. |
| `tests/unit/dedupe.test.ts` | `dedupeIdsFor` produces 12 keys; ±1 day × token/null × last4/null; two channels with different merchant text still collide on the null-token key; `sameDedupeEvent` boundaries. |
| `tests/unit/recurring.test.ts` | `matchRecurringDebit` inside/outside `tolerancePercent`; day window ±`dayTolerance` across a month end; sender mismatch; mode mismatch; closest-amount wins when two mandates both fit. |
| `tests/unit/merchant.test.ts` | `normalizeMerchant` strips punctuation/case/legal suffixes; `merchantTokens` caps at 8 and drops stop words; `merchantRuleKey` is stable. |

**Also in this task (the money rule of §1.1, so the tests describe shipped behaviour):**

1. `src/lib/money.ts`: add `round2(value: number): number` (`Math.round(value * 100) / 100`). `toPaise` and `parseRupeesToPaise` accept any number of decimals up to 6 and **round to the nearest paisa** (`"1249.505"` → `124951`) instead of returning `null`; letters, negatives, zero, `NaN` and values above the cap still return `null`.
2. `src/lib/schemas.ts`: no owner-facing amount field may refuse a valid 2-dp value with `.int()`. Amounts are normalized with `round2`/`toPaise` before the schema sees them, and the schema checks `Number.isFinite` + range only. Firestore still stores integer paise (the encoding, not a user rule).

**Files.** the five test files (new), `src/lib/money.ts`, `src/lib/schemas.ts`.

**Acceptance**

- ≥ 30 assertions total; `bun run test` green.
- Typing `1249.999` into quick-add records `₹1,250.00` and is never refused as “not a whole number”.
- Every test that encodes a business rule has a one-line comment naming the rule.

---

### M0-T4 — Bug B-01: split/amount desync

**Goal.** It must be impossible for `byCategory` to sum to something other than the month's categorized total.

**Do**

1. `src/lib/firestore/txnWrite.ts` → `updateTxn`: when `before.splits.length > 0` and `patch.amountPaise !== before.amountPaise`, **refuse** with `"Remove the split before changing the amount."` Do not silently drop the split (that would lose the owner's intent) and do not keep it (that is the bug).
2. `src/lib/stats-math.ts` → `contributionOf`: make it defensive — if `splits.length > 0` but `Σ splits !== amountPaise`, ignore the splits and attribute the full amount to `categoryId ?? UNCATEGORISED`. This prevents any future writer (script, manual fix, bad import) from poisoning a month.
3. Surface the refusal in the edit form: `src/app/actions/txn.ts` already returns `{status:"error", message}`; make sure the message is shown on `/ledger/[id]` and does not reset the form.
4. Tests in `tests/unit/stats-math.test.ts`: mismatched split sums fall back to the primary category; matching splits are respected; `kind: transfer` still yields a zero delta.

**Files.** `src/lib/firestore/txnWrite.ts`, `src/lib/stats-math.ts`, `src/lib/firestore/stats.ts`, `src/app/actions/txn.ts` (message only), `tests/unit/stats-math.test.ts`.

**Acceptance**

- Unit test: constructing a txn with `amountPaise: 10000`, `splits: [{4000},{4000}]` yields `byCategory` summing to 10000, not 8000.
- Live/emulator check: create a split row, try to change the amount via `updateTxnAction`, see the error message, confirm the row and the month stats are unchanged.
- `bun run verify` green.

---

### M0-T5 — Bug B-02: unsplit a transaction

**Goal.** A split can be removed, atomically, without touching the ledger amount.

**Do**

1. `src/lib/firestore/txnWrite.ts`: add `clearSplits(id, actor)` — a transaction that sets `splits: []`, re-applies stats (subtract old contribution, add new), writes `audit` with action `txn.unsplit` and the removed lines in `before`.
2. `src/app/actions/txn.ts`: `clearSplitsAction(formData)` → `requireOwner()`, validate id, call `clearSplits`, `revalidatePath` ledger + dashboard + the row.
3. `src/app/(app)/ledger/[id]/page.tsx` + `src/components/split-editor.tsx`: when a row is split, show "Remove split" behind a `<details>` disclosure that explains the row will be counted under its primary category.
4. Keep `saveSplitsAction` requiring ≥ 2 lines (a 1-line split is a category change, not a split).

**Files.** `src/lib/firestore/txnWrite.ts`, `src/app/actions/txn.ts`, `src/app/(app)/ledger/[id]/page.tsx`, `src/components/split-editor.tsx`.

**Acceptance**

- Round trip in the emulator: split → unsplit → the month's `byCategory` equals the pre-split values exactly (compare the four counters and `byCategory` before/after).
- Audit shows `txn.split` then `txn.unsplit`.
- A deleted row cannot be unsplit (error, no write).

---

### M0-T6 — Bug B-03: audit coverage for the remaining mutations

**Goal.** Every mutation leaves a trail (§4.6).

**Do**

1. `src/app/actions/account.ts`: `saveAccountAction` writes `account.create` / `account.update` with a before/after snapshot (name, kind, institution, last4, creditLimitPaise, statementDay, dueDay, isActive) in the **same batch** as the account write. `toggleAccountAction` writes `account.deactivate` / `account.activate`.
2. `src/app/actions/sources.ts`: `dismissAlertAction` writes `alert.dismiss` (id, from, subject hash or first 80 chars — never a full body); `restoreSenderAction` writes `alert.sender_restore` (sender key) in the same batch as the delete.
3. Extract a tiny helper `src/lib/firestore/audit.ts` addition: `auditWrite(batch, { actor, action, before, after })` so call sites stop hand-rolling the shape. Existing call sites may stay as they are.
4. Tests: none needed for shape, but add a smoke test in the emulator suite (`tests/emulator/audit.test.ts`) that each action writes exactly one row with a non-null actor.

**Files.** `src/app/actions/account.ts`, `src/app/actions/sources.ts`, `src/lib/firestore/audit.ts`, `tests/emulator/audit.test.ts` (new).

**Acceptance**

- In the emulator, create an account, edit it, deactivate it, dismiss an alert, restore a sender → `audit` contains 5 rows with the documented action names.
- No existing audit action name changed (`txn.create`, `txn.update`, `txn.soft_delete`, `txn.split`, `alert.sender_ignore`, …).

---

### M0-T7 — Bugs B-04 / B-05: read waste and the recompute cap

**Goal.** Stop paying for reads we do not render; make recompute honest for large months.

**Do**

1. `src/app/(app)/dashboard/page.tsx`: call `recentMonths(6, month)` instead of 12 (the strip renders 6). If the page needs a 12-month comparison elsewhere, fetch it explicitly and say why in a comment.
2. `src/lib/firestore/stats.ts` → `recomputeMonth`: replace `.limit(5000).get()` with a paginated walk over the existing `yearMonth + occurredAt` index:

```ts
// loop: where(yearMonth == m).where(occurredAt >= cursor).orderBy(occurredAt).limit(500)
// stop when a page is shorter than the limit; advance cursor to the last occurredAt (+1 ms)
```

   Sum in the same pass; write the final document once. Add a guard: if the walk exceeds `20000` rows, throw with a message naming the month — never write a truncated aggregate.
3. Test in `tests/unit/stats-math.test.ts` is not applicable; instead add `tests/emulator/recompute.test.ts` seeding 1,200 rows for one month across 3 pages and asserting the totals equal an independent in-test sum.

**Files.** `src/app/(app)/dashboard/page.tsx`, `src/lib/firestore/stats.ts`, `tests/emulator/recompute.test.ts` (new).

**Acceptance**

- `recomputeMonth` on a seeded month with > 500 rows returns totals equal to the seed sum.
- Dashboard renders with 6 strip months (count the rows in the HTML) and does not request 12.
- No new index is needed for the paginated walk (the two-field index already exists).

---

### M0-T8 — Bug B-08: remove dead declarations

**Goal.** No code claims a collection the app never uses.

**Do**

1. Delete `users` and `idempotency` from `src/lib/firestore/collections.ts`, and their type imports.
2. If anything references them (grep `collections.users`, `collections.idempotency`), remove that reference.
3. Note in `HLD.md` §8.2 that they were removed in V2 (one line).

**Files.** `src/lib/firestore/collections.ts`, `HLD.md`.

**Acceptance**

- `grep -rn "collections.users\|collections.idempotency" src` returns nothing.
- `bun run verify` green.

---

### M0-T9 — Bug B-09: `DEPLOYMENT.md` tells the truth

**Goal.** The runbook matches the code.

**Do**

1. Replace the backfill claim ("over the next few hours") with the actual behaviour and the V2 behaviour after M5-T1 (time-budgeted drain; resumes on the next call; "Sync now" repeats it).
2. Replace the `BACKUP_BUCKET` section with "backups live in Firestore; see §Backups in this file" and remove the variable from `.env.example` (it is unused in code until M1-T3, and M1-T3 does not need it — see §4.1).
3. Add a short "Free-tier limits" table (reads/day, writes/day, storage, cron cadence, function duration) with the numbers from §2.1, so an operator knows what "normal" looks like.
4. Add the OAuth publishing-status note: an External app in *Testing* expires refresh tokens every 7 days; set it to *In production* and complete verification if Google requires it (owner action).

**Files.** `DEPLOYMENT.md`, `.env.example`.

**Acceptance**

- No sentence in `DEPLOYMENT.md` refers to a bucket, an object store, or "next few hours".
- `grep -rn "BACKUP_BUCKET" . --exclude-dir=node_modules --exclude-dir=.next` returns only the env schema line if M1-T3 has not landed yet, otherwise nothing.

---

### M0-T10 — Bug B-12: run the production reparse to completion

**Goal.** Prove the parser replay path works against real data before V2 changes the parser.

**Do**

1. `CRON_SECRET` is already present in `.env.local` (64 chars) and production accepts it, so no owner round-trip is needed. Run from the repo root and never print the value:

```bash
CRON=$(sed -n 's/^CRON_SECRET=//p' .env.local | head -n1 | tr -d '"')
curl -sS -m 90 -H "Authorization: Bearer $CRON" \
  "https://arthakosha.vercel.app/api/cron/reparse?limit=10"
```

2. Use `limit=10`, **not 200**. `limit` counts *changed* alerts, while the scan walks the whole unchanged prefix on every call (the cursor is per-call), so `limit=1` and `limit=10` both cost ~20–30 s; `limit=200` needs more pages than fit the 60 s function cap and returns **HTTP 504 `FUNCTION_INVOCATION_TIMEOUT`** (measured 2026-12-03).
3. Repeat while `"complete": false`. Baseline on 2026-12-03: **862** queued alerts (`unparsed` 762 + `parsed_incomplete` 100) of 3 026; each call advanced the scan ~100–200 and changed 7–22 alerts with `created: 0`, `failed: 0`.
4. If a call returns 504 or `scanned` stops advancing between calls, fix the loop in the same commit (B-19): check the 45 s budget **inside** the per-alert loop, make `limit` cap scanned alerts as well as changed ones, and keep the walk-past behaviour. Add a unit test with a stubbed page that asserts the function returns before the budget instead of running past it.
5. Append the result to `DEPLOYMENT.md` §Reparse as a dated note.

**Files.** `src/lib/ingest/ingest.ts` and `tests/unit/reparse-budget.test.ts` (new) only if step 4 is needed; `DEPLOYMENT.md` always.

**Acceptance**

- A final response with `"complete": true` (or a documented reason it cannot converge) is quoted in the commit body / final message.
- No call returns 504; every call returns a summary with `complete` present.

**Result (2026-12-03 — done).** Four calls in total: one `limit=200` that returned **504** (`FUNCTION_INVOCATION_TIMEOUT`), two `limit=1` sizing calls (`scanned` 700 then 800), then one `limit=10` call that returned `scanned: 862, changed: 12, complete: true`. Across the three successful calls: `changed` 41 (7 + 22 + 12), `created: 0`, `failed: 0`. The queue held marketing/OTP mail and already-posted alerts, so closing it changed parse metadata only — **no ledger row was created or altered by the repair**. The route, the bearer secret and the replay path are proven against production. Do not re-run this task; only re-open it after a parser change (then it is the same loop, and B-19 still applies).

---

### M0-T11 — CI workflow

**Goal.** Every push is checked without a human.

**Do**

1. `.github/workflows/ci.yml`:

```yaml
name: ci
on:
  push: { branches: [main] }
  pull_request:
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true
jobs:
  verify:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with: { bun-version: latest }
      - uses: actions/cache@v4
        with:
          path: ~/.bun/install/cache
          key: bun-${{ hashFiles('bun.lock') }}
      - run: bun install --frozen-lockfile
      - run: bun run typecheck
      - run: bun run lint
      - run: bun run test
      - run: bun run build
        env:
          NEXT_TELEMETRY_DISABLED: "1"
```

2. Do **not** add the emulator suite to CI (it needs a JDK and slows every run). Add an optional `workflow_dispatch` job for it only if it proves stable locally.
3. Add the status badge? No. Not needed for a single-user repo.

**Files.** `.github/workflows/ci.yml` (new).

**Acceptance**

- The workflow runs on a push to the branch and all five steps pass.
- A deliberately broken type (`const x: number = "a"`) fails it (revert afterwards).
- `bun run build` passes with **no** secrets in env, proving §1.9 lazy env validation.

---

**M0 status (2026-12-04, updated).** Landed: T1, T2, T3, T4, T5, T6, T7, T8, T9, T11 (T10 was already recorded above). `bun run typecheck`, `bun run lint`, `bun run test`, `bun run fixtures:check`, `bun run test:emulator` (7 tests) and `bun run build` pass on the branch. The emulator-backed acceptance checks for T4, T5, T6 and T7 live in `tests/emulator/` (`txn-split.test.ts`, `audit.test.ts`, `recompute.test.ts`) and run against the local Firestore emulator with `bun run test:emulator` (needs a JDK; not in CI).

T2 landed in two layers. **Real alerts:** `scripts/export-parser-fixtures.ts` reads `rawAlerts`, redacts before writing, and produced 19 fixtures (15 positive, 4 negative) over 11 families — amazonpay, AU, Axis, CRED, HDFC, ICICI (card only), IndusInd, Kotak, Paytm, RBL, SBI (5 samples) — with OTP, promotion, marketing and correspondence negatives. `--check` names the fixture and the field that drifted. **Synthetic families:** `tests/fixtures/synthetic/cases.ts` adds 55 invented cases (34 ideal, 21 failure) covering every card, wallet and account the owner holds — HDFC, ICICI, Axis, RBL, IndusInd, Kotak, AU, SBI (card, debit card, account), Niyo/SBM, Amazon Pay, Paytm, CRED, GPay, PhonePe — plus 12 issuers not held yet (IDFC, Yes, Amex, Federal, IDBI, Bank of Baroda, Union, Canara, HSBC, Standard Chartered, DBS, Bandhan), each ideal case paired with a pinned failure and a written `gap`. Nine sender templates were added for those banks so a first alert is not filed under `generic`. Every ideal case must parse (`fixtures:check` fails otherwise); failures are deliberate and visible rather than silent. `tests/emulator/` is intentionally excluded from CI (needs a JDK); add an optional `workflow_dispatch` job only if it proves stable locally.

## 8. Milestone M1 — Statement truth (cards + backups)

**Goal.** Answer the two questions a card owner asks every month — *how much of my limit is used and when is it due* — and make the data recoverable.

**Why now.** Utilisation is nearly free (the data and the cycle spend already exist). Backups must exist before M3 changes the schema.

---

### M1-T1 — Feature F-01: credit-card utilisation and due countdown

**Goal.** Every card shows spend, limit, utilisation and days to due.

**Do**

1. `src/lib/queries/accounts.ts`: `AccountWithSpend` gains `utilisationBasisPoints: number | null` (spend ÷ limit × 10 000, integer, `null` when no limit) and `daysToDue: number | null` (IST day difference to the next `dueDay`, 0 on the day, 1–31 otherwise; `null` when no `dueDay`).
   - Compute in integer arithmetic: `Math.round((spend * 10000) / limit)`. Guard `limit <= 0` → `null`.
   - `daysToDue` uses `istDate` + `formatDateInIst`; never `Date.now() - dueDate` in UTC.
2. `src/components/` → add a small `utilisation-bar` presentational component (no new dependency): a `<div role="progressbar" aria-valuenow aria-valuemin aria-valuemax>` with width%, colour by band: `< 30%` neutral, `30–70%` primary, `> 70%` warning, `≥ 90%` destructive.
3. `/accounts` card: show `₹spent of ₹limit • 42%` + bar + `Due in 6 days` (or `Due today`, `Overdue by 2 days` if the cycle has passed and no bill payment is paired — keep it simple: overdue is computed from the most recent `dueDay` in the current cycle only).
4. Dashboard Cards panel: same bar and due text, current month only (existing behaviour).
5. Text must say what is missing: "No limit set — add one on Accounts." when `creditLimitPaise` is null.

**Files.** `src/lib/queries/accounts.ts`, `src/app/(app)/accounts/page.tsx`, `src/app/(app)/dashboard/page.tsx`, `src/components/utilisation-bar.tsx` (new).

**Acceptance**

- Unit test `tests/unit/utilisation.test.ts`: 0 limit → `null`; spend 27 500 of 100 000 → 2750 bp; spend > limit → > 10000 bp and the bar clamps visually but the number is truthful; `daysToDue` on the due day → 0; the day after → 30 (or 31 for a 31-day cycle).
- Live/emulator render: a card with a limit shows a percentage; a card without one shows the prompt.
- No new read: the values come from the existing single `listAccountsWithSpend()` pass.

---

### M1-T2 — Feature F-01b: statement summary line

**Goal.** The card panel states the cycle explicitly, so "spend" can never be mistaken for "bill".

**Do**

1. On `/accounts`, each credit card shows three lines: `Cycle 26 Oct – 25 Nov`, `Spent ₹41,200`, `Statement day 26 · Due day 10`.
2. When the cycle end is in the past and no card-bill payment is paired in that cycle, show a muted line: `No bill payment recorded for this cycle.` (This is informational; it is not an error.)

**Files.** `src/app/(app)/accounts/page.tsx`, `src/lib/queries/accounts.ts` (expose `cycleStart`/`cycleEnd` labels if not already returned).

**Acceptance**

- Both labels are IST-formatted and end on the day before the statement day (existing behaviour preserved).
- A card with no statement day says `This month` and shows no fake cycle.

---

### M1-T3 — Feature F-02: Firestore-native backups (ADR-01)

**Goal.** A daily snapshot exists, is downloadable as one file, prunes itself, and can be restored.

**Do**

1. `src/lib/backup/writer.ts` (new): `createBackup({ kind, includeRawAlerts })`.
   - Stream each collection with `select()`? The Admin SDK supports `.select()` field masks — use it only if it works in the emulator; otherwise read full docs (data is small).
   - Serialise with a **stable** JSON encoding: Firestore `Timestamp` → `{ __type: "timestamp", seconds, nanoseconds }`, `FieldValue` never present, `undefined` dropped. Write a `serialiseDoc` / `deserialiseDoc` pair in `src/lib/backup/codec.ts` and unit-test the round trip.
   - Accumulate NDJSON strings, flush every 900 KB into a chunk doc.
   - Metadata doc is written **last** with `status: "complete"` and counts; a failed run writes `status: "partial"` with the error and no chunk references beyond what was written.
2. `src/lib/backup/prune.ts`: keep 7 daily, 4 weekly (Sundays), 6 monthly (1st); delete `chunks` first, then the metadata doc; refuse to prune the newest snapshot; cap total bytes at 400 MB.
3. `src/app/api/cron/backup/route.ts` (new): `CRON_SECRET` bearer, `maxDuration = 60`, 503 without the secret, 401 on mismatch, writes an `ingestRuns` receipt (`kind: "backup"`).
4. `vercel.json`: add `{ "path": "/api/cron/backup", "schedule": "30 2 * * *" }` (08:00 IST, after the 07:30 sync). Vercel Hobby allows multiple daily crons.
5. `src/app/api/backups/[id]/download/route.ts` (new): session-auth, `requireOwner`, loads chunks in order, returns `application/x-ndjson` with `Content-Disposition: attachment; filename="artha-kosha-<id>.ndjson"`. Cap at 50 MB; if larger, return 413 with a message.
6. `/sources`: a "Backups" panel — last snapshot (time, docs, size, status), "Download", and a note that a manual copy to Drive is the owner's off-site copy.
7. `scripts/restore-backup.ts` (new): `--id`, `--dry-run` (default), `--apply --yes`, `--collections`. Restores metadata-aware: `set()` per doc, batches of 400, 100 ms pause, refuses to run against a non-empty collection unless `--replace` is passed.
8. `scripts/backup-now.ts` (new): manual snapshot from a laptop (`bun scripts/backup-now.ts --weekly`).

**Files.** `src/lib/backup/{writer,codec,prune}.ts` (new), `src/app/api/cron/backup/route.ts` (new), `src/app/api/backups/[id]/download/route.ts` (new), `src/app/(app)/sources/page.tsx`, `vercel.json`, `scripts/{restore-backup,backup-now}.ts` (new), `tests/unit/backup-codec.test.ts` (new).

**Acceptance**

- `createBackup` in the emulator writes `backups/{id}` with `status: "complete"`, `docCounts` matching the seeded counts, and chunk docs whose concatenation parses back into the same number of documents.
- **Restore drill:** wipe the emulator, run `restore-backup.ts --apply --yes`, then run the app's `recomputeMonth` for the restored months and compare `stats_months` to the snapshot — equal. This drill is the actual proof; a backup without it does not count.
- Prune: seed 8 daily snapshots → after prune, 7 remain and the newest survives.
- Download route returns a file that `wc -l` counts equal to the number of documents.
- Storage check: report the snapshot size in the commit body and confirm < 400 MB total.

---

### M1-T4 — Feature F-02b: backup verification and alerting (no new service)

**Goal.** A silently failing backup is worse than none. The app must say when the last good snapshot is old.

**Do**

1. `/sources` Backups panel: if the newest `status: "complete"` snapshot is older than 36 hours, render a warning band: `Last good backup was 3 days ago.` with a "Run backup now" button (`createBackupAction`, session-auth).
2. `GET /api/health` gains `backup: { lastCompleteAt, ageHours, chunks }` — no secrets, just freshness.
3. `ingestRuns` failure surfacing: the Recent runs table already shows errors; add a count of failures in the last 3 runs as a warning line when > 0.

**Files.** `src/app/(app)/sources/page.tsx`, `src/app/actions/sources.ts`, `src/app/api/health/route.ts`.

**Acceptance**

- With no snapshot, the panel says `No backup yet.` and the health route returns `lastCompleteAt: null`.
- With a snapshot 40 h old, the warning appears.
- "Run backup now" writes a snapshot and the panel refreshes.

---

### M1-T5 — Bug B-13: use `IngestRun.kind: "backup"`; remove `BACKUP_BUCKET`

**Goal.** Types and env stop lying.

**Do**

1. Confirm `recordRun` accepts `kind: "backup"` (it is already in the union) and that M1-T3 uses it.
2. Remove `BACKUP_BUCKET` from `src/lib/env.ts` and `.env.example`. Grep to prove no reader.
3. `HLD.md` §14 env table: drop the row; §16.2.2: mark resolved.

**Files.** `src/lib/env.ts`, `.env.example`, `HLD.md`.

**Acceptance**

- `grep -rn "BACKUP_BUCKET" . --exclude-dir=node_modules --exclude-dir=.next` returns nothing.
- `bun run verify` green.

---

### M1-T6 — Feature F-02c: export the backup path (documentation of the restore runbook)

**Goal.** The owner can restore without an engineer, at 2 a.m.

**Do**

1. `DEPLOYMENT.md` gains a **Backups** section: schedule, retention, download, restore commands, the emulator drill result, and the exact failure messages the app shows.
2. Add a 10-line "Disaster recovery" table: *lost laptop* → sign in; *bad bulk edit* → restore the previous nightly snapshot into the live project with `--apply --yes --replace --collections txn,stats_months` then `recomputeMonth` for affected months; *rotated `TOKEN_ENC_KEY`* → reconnect inboxes (unchanged); *Firestore project deleted* → **not recoverable from the app** (state it plainly).

**Files.** `DEPLOYMENT.md`.

**Acceptance**

- A reader who has never seen the code can perform a restore by following only this section.
- The drill from M1-T3 is referenced with its date and result.

---

**M1 status (2026-12-04).** T1 landed: `src/lib/card-metrics.ts` holds the pure maths (`utilisationBasisPoints`, `daysToDue`, `overdueDays`, `dueText`, banding), `src/components/utilisation-bar.tsx` renders the gauge with `role="progressbar"` and a `--warning` token, and `/accounts` plus the dashboard Cards panel show spend-of-limit, the bar, the due countdown and a `No limit set — add one on Accounts.` prompt. `tests/unit/utilisation.test.ts` covers 0/null limits, 2 750 bp, an over-limit card, the 30/70/90 band edges, the due day (0), the day after (30), 31st-of-month clamping and the overdue count. **Due dates and overdue, corrected 2026-12-04** after a paid HDFC Marriott bill was reported 14 days late. `statementDueDate` puts a statement's due date on the occurrence of `dueDay` at least `MIN_STATEMENT_GRACE_DAYS` (10) days after the statement, so a statement on the 15th with a due day of 20 is due on the 20th of the next month — the old rule said 20 Nov, five days after the statement, which is where the false overdue came from. `unpaidBillDays` then refuses to call a card late unless the ledger can see a bill: spend in the previous cycle (`billPaise` on `AccountWithSpend`), fewer credits than half that bill, and a due date already passed. With no recorded spend there is nothing billed and the surface stays silent (HDFC had ₹343 of spend and no bill), and the line reads `Overdue by N days · no payment recorded` so the claim is about the ledger rather than about the bank's statement. `listAccountsWithSpend` now reads one date-ranged snapshot covering every card's current and previous cycle and the calendar month, instead of one range query per card. `bun run typecheck`, `bun run lint`, `bun run test` (140 tests) and `bun run build` pass. The signed-in render check (a card with a limit shows a percentage; one without shows the prompt) is still unverified because browser sign-in is gated by the Google popup; T2–T6 remain open. **Due countdown anchored to the statement, 2026-12-04.** The old `daysToDue` counted to the next calendar occurrence of `dueDay`, so every card sharing a due day said `Due in 16 days` regardless of its statement, including cards whose bill was already paid and cards the statement billed nothing. It is replaced by `billDueInDays(dueDay, cycleStart, now)`, which measures to `statementDueDate` of the statement that opened the current cycle; `dueText` stays silent for a negative countdown, and `listAccountsWithSpend` now reports `daysToDue` only when the cycle has a statement the ledger can see (`billPaise > 0`) and no bill payment is found against it — a recorded link or a card-side credit of at least half the bill ends the countdown. Live check on 4 Dec 2026: only BMS Play (₹5,447.86) and Legend (₹7,550) carry a bill, both due 20 Dec, so both read 16 days; the other nine cards are silent, and the paid HDFC Marriott bill shows its payment line instead.

**Card bill payments, 2026-12-04.** A paid HDFC Marriott bill still read as unpaid because the payment never reached the card: ₹10,302 left SBI ••6035 on 29 Nov through `SAVESAGE SOLUTIONS`, an aggregator that names no card, and no card-side credit alert existed to pair with it. Pairing only ever ran card-credit-against-bank-debit, so a payment seen on the bank side alone stayed invisible and the card stayed open. `src/lib/card-payments.ts` now recognises the channels that only carry money to an issuer (`SAVESAGE`, `CRED`, `BILLPAY`, `BILLDESK`, `BBPS`, `card payment`) — only for debits on accounts that are not cards, since the same name appears as a convenience fee charged *on* a card. A `cardPayments` document links one payment to one statement, keyed `${accountId}_${cycleStart}` so a cycle can be settled exactly once. `/accounts` lists unassigned aggregator debits in a queue and asks which statement each settled instead of guessing: the ledger's bill never equals the bank's (AU's was ₹29,120.17 against a ₹30,042 payment), and a wrong guess would clear a card that is genuinely unpaid. Assigning is one atomic write — the link, the row's move from spending to `card-bill`, the month counters and an audit row — and the row's previous classification is kept on the link so `Clear recorded payment` restores it. A card whose cycle has a payment shows `Paid ₹10,302.00 on 29 Nov 2026 via SBI Debit Card ••6035` in place of the countdown; a payment smaller than a bill the ledger can see leaves the cycle open and says how much is still owed. `bun run typecheck`, `bun run lint` (0 errors), `bun run test` (151 tests) and `bun run build` pass, and both the assign and clear paths were exercised against the live project — after each write the November counters match a fresh sum of all 74 rows. Separately, `next.config.ts` now sends `next dev` to `.next-dev`: running the gate's production build while the owner's dev server was open overwrote the chunks it was serving, which rendered every page unstyled until `.next` was cleared.

**Statement summary line, 2026-12-04 (M1-T2).** `/accounts` now labels the card amount `Spent ₹…`, prints the IST cycle window (`Cycle 26 Oct – 25 Nov`, or `This month` when the card has no statement day), and `Statement day 26 · Due day 10`. When the billed statement has closed and nothing is recorded against it — a bill the ledger can see, ₹0 paid, and no card-side credit covering half of it — a muted `No bill payment recorded for this cycle.` line appears. The state is precomputed as `hasOpenStatement` on `AccountWithSpend` rather than inferred in the page. `bun run typecheck`, `bun run lint`, `bun run test` (156 tests) and `bun run build` pass; the signed-in render is still unverified.

**Payment window is a length, 2026-12-04.** The Legend card (statement on the 3rd, 20 days to pay) was shown as due on 20 Dec with `Due in 16 days`; it is due 23 Dec. The field had been read as a day of the month and patched by `MIN_STATEMENT_GRACE_DAYS`, which is wrong for every card whose window is not a calendar day. `dueDay` is gone: accounts carry `paymentDays`, the number of days the issuer allows after the statement, and `statementDueDate` adds them to the statement date (`src/lib/card-metrics.ts`). `paymentWindow` in `src/lib/card-payments.ts` had also been passing the *statement* day to that function, which put every payment window on the wrong date; it now takes the card's window. The card panel no longer prints `Statement day 3 · Due day 20` — it prints `Payment due by 23 Dec 2026`, on `/accounts` as its own line and on the dashboard Cards panel after the countdown — while the account form keeps the configuration, relabelled `Days to pay (after statement)` with a 1–90 range. All 16 live account docs were migrated (`dueDay` deleted, `paymentDays` written, one `audit` row each, actor `payment-days-migration`). `tests/unit/utilisation.test.ts` pins the Legend date (19 days on 4 Dec, not 16), month-end and year-end rollovers, the due-day-0 case and the overdue count; `tests/unit/card-payments.test.ts` pins the 15 Nov + 20-day window closing 12 Dec.

**Firestore-native backups, 2026-12-06 (M1-T3, M1-T4, M1-T5).** No object storage was added: a snapshot is Firestore-native, which needs no new account, bucket or permission. `src/lib/backup/codec.ts` tags every value Firestore can hold (`Timestamp`, `Date`, `GeoPoint`, `DocumentReference`, bytes, `NaN`/`±Infinity`, and an object that genuinely owns a `__type` field), one document per NDJSON line. `writer.ts` pages each collection by document id and appends lines into `backups/{id}/chunks/{n}` documents of at most 800 KB, writing the metadata doc first as `running` and last as `complete` (or `partial` with the error), so an interrupted run is visible instead of leaving orphan chunks. `retention.ts` is the pure policy — 7 dailies, the newest snapshot of each of the last 4 Sundays, the newest of each of the last 6 first-of-months, a 400 MB cap that never deletes the newest, and any `running` doc older than 24 h — and `prune.ts` applies it, deleting chunks before the metadata doc. `/api/cron/backup` (`30 2 * * *`, 08:00 IST) runs it with the `CRON_SECRET` gate and writes an `ingestRuns` receipt of kind `backup`; `/api/backups/[id]/download` returns the file to the owner (413 above 50 MB). `/sources` shows the last snapshot (time, documents, size, status) with a download link, warns `Last good backup was N days ago.` with a one-click `Run backup now` when the newest complete snapshot is over 36 hours old, and flags failures among the last three ingest runs; `/api/health` reports `backup: { lastCompleteAt, ageHours, chunks }`. `bun run backup` and `bun run restore --id <id> [--apply --yes] [--replace] [--collections a,b]` are the laptop commands. The emulator drill passes: seed two transactions, `recomputeMonth`, snapshot, wipe `txn` and `stats_months`, restore, and both the restored `stats_months` doc and a fresh `recomputeMonth` equal the snapshot (`tests/emulator/backup.test.ts`, 7 tests). `tests/unit/backup-codec.test.ts` and `backup-retention.test.ts` pin the round trip and the policy. `BACKUP_BUCKET` is gone from `src/lib/env.ts` and `HLD.md`; `IngestRun.kind: "backup"` now has a writer. `bun run typecheck`, `bun run lint` (0 errors), `bun run test` (171 tests), `bun run fixtures:check` (55/55), `bun run test:emulator` (14 tests) and `bun run build` pass.

---

## 9. Milestone M2 — Owner control (Settings)

**Goal.** The owner can change categorisation behaviour, mandates and categories from the browser. No more editing TypeScript or running a seed script.

**Why here.** Everything downstream (balances, budgets) depends on categories being right. Every week this is missing, categorisation quality is frozen at whatever the seed script decided.

**Out of scope.** Bulk re-categorisation of history (a script exists for the mandate case; do not build a bulk editor). Rule "apply to past rows" beyond the preview in M2-T4.

---

### M2-T1 — Settings shell and navigation

**Goal.** `/settings` exists with five tabs, server-rendered, matching the existing visual language.

**Do**

1. `src/app/(app)/layout.tsx`: add `{ href: "/settings", label: "Settings" }` after Sources.
2. `src/app/(app)/settings/page.tsx` (new): reads `searchParams.tab`, validates against `rules|mandates|categories|senders|data`, defaults to `rules`. Renders a tab strip of `<Link>`s (no client JS), then the matching server component.
3. `src/app/(app)/settings/tabs/*.tsx` (new, server components): `rules-tab`, `mandates-tab`, `categories-tab`, `senders-tab`, `data-tab`. Each receives its data as props from the page (one load per tab, no over-fetching).
4. Page-level `export const dynamic = "force-dynamic"` (all data pages already do this).
5. Mobile: the tab strip wraps; it is not a horizontal scroller that hides tabs.

**Files.** `src/app/(app)/layout.tsx`, `src/app/(app)/settings/page.tsx` (new), `src/app/(app)/settings/tabs/*.tsx` (new, 5 files).

**Acceptance**

- `/settings`, `/settings?tab=mandates`, `/settings?tab=bogus` (→ rules, no error) all render signed in.
- Keyboard: Tab reaches every nav item and tab; the current nav item has `aria-current="page"` (add it in the layout for all nav items).
- No client component is needed for tab switching.

---

### M2-T2 — Merchant rules: list, edit, disable, delete

**Goal.** Every rule the app has created is visible and editable.

**Do**

1. Query `merchantRules` ordered by `lastUsedAt desc` (single-field index exists; no composite needed), limit 200, and join category/account names in memory from one `categories` + one `accounts` read.
2. Table columns: Token, Category (linked to picker), Account, Auto-apply, Hits, Last used. Show `Never used` when `lastUsedAt` is null.
3. Row actions (Server Actions in `src/app/actions/settings.ts`, new):
   - `updateRuleAction`: change `categoryId`, `accountId`, `autoApply`. Writes `rule.update` + audit in one batch.
   - `deleteRuleAction`: delete the doc, `rule.delete` + audit. Behind a `<details>` confirmation that names the token.
4. Empty state: `No rules yet. Tick “Always use this category” when you save a transaction and it will appear here.`
5. Sort and filter client-free: a `?q=` substring filter on the token applied in memory over the 200 loaded rows is acceptable and must be documented as such.

**Files.** `src/app/(app)/settings/page.tsx`, `src/app/(app)/settings/tabs/rules-tab.tsx`, `src/app/actions/settings.ts` (new).

**Acceptance**

- A rule created by the "remember" checkbox appears in the list with `hits ≥ 1`.
- Editing the category changes the next ingest outcome for that token: unit test on `loadIngestContext` + `applyMerchantRule` ordering (or emulator test) proving the new category wins over the keyword table.
- Deleting a rule removes it from ingest context on the next load (proved by the same test).
- Every mutation writes exactly one audit row.

---

### M2-T3 — Merchant rules: create without a transaction

**Goal.** The owner can teach a merchant from Settings.

**Do**

1. A form: `token` (text, required, lowercased, trimmed), `category` (select, excludes `transfer`/`investment`? **No** — allow all non-structural kinds, because an owner may legitimately rule a merchant to `investment`), `account` (optional), `autoApply` (default on).
2. Validate with a new `merchantRuleInputSchema` in `src/lib/schemas.ts`: token 2–40 chars, `[a-z0-9 .&-]`, collapsed whitespace; reject the stop-word list already in `merchant.ts` (`MERCHANT_STOP`) so a rule cannot be `the`.
3. Document id is `merchantRuleKey(normalizeMerchant(token))` — the same key ingest uses, so an existing rule is updated rather than duplicated. Show a warning before overwriting: `This merchant already has a rule; saving replaces it.` (render it when the key exists in the loaded list).
4. `createRuleAction` writes `rule.create` (or `rule.update` when overwriting) + audit.

**Files.** `src/lib/schemas.ts`, `src/app/actions/settings.ts`, `src/app/(app)/settings/tabs/rules-tab.tsx`.

**Acceptance**

- Creating `swiggy` then ingesting an alert with `SWIGGY` lands in the chosen category (emulator test).
- Creating `swiggy` twice does not create two documents; the second writes `rule.update`.
- A rejected token (`"  "`, `"the"`, a 60-char string) returns a field error and writes nothing.

---

### M2-T4 — Recurring mandates: CRUD with impact preview

**Goal.** A NACH mandate is data, not a TypeScript file.

**Do**

1. List `recurringDebits` with: label, category, account, amount, tolerance, day ± tolerance, sender pattern, mode, active, hits, last matched.
2. Form fields matching `RecurringDebit` exactly. Validate with `recurringDebitInputSchema` (new): `amountPaise` > 0, `tolerancePercent` 0–100, `dayOfMonth` 1–31, `dayTolerance` 0–15, `senderPattern` 2–80 lowercase, `direction` enum, `paymentMode` nullable enum.
3. **Preview before save** (`?preview=<id>` or a submit button named `intent=preview`): run `matchRecurringDebit` over the last 120 days of `txn` for that account/sender shape, bounded to 500 rows, and list up to 10 would-match rows (date, amount, current label → proposed label). Read-only.
4. `saveMandateAction`, `deleteMandateAction` (soft: set `isActive: false` by default; hard delete only behind an explicit `delete` intent), audit `mandate.create|update|delete`.
5. Keep `scripts/sync-recurring-debits.ts` working: it upserts by document id, so UI-created mandates with the same ids are not duplicated. Do not delete the script — it is the seeding path for a fresh environment.
6. Empty state explains what a mandate is in one sentence.

**Files.** `src/lib/schemas.ts`, `src/app/actions/settings.ts`, `src/app/(app)/settings/tabs/mandates-tab.tsx`, `src/lib/ingest/recurring.ts` (export a `previewMatches` helper — pure, testable).

**Acceptance**

- Creating a mandate with amount ₹1,084, ±30%, day 10 ±6, sender `cbsalerts.sbi@` matches the seeded IDBI insurance alert (emulator test using a stored body).
- Changing the amount in the UI changes what the next matching alert adopts (test: two alerts, one after the edit).
- Preview lists matches without writing anything (assert no new docs).
- Deactivating a mandate prevents matching but keeps the document.

---

### M2-T5 — Categories: CRUD with kind immutability

**Goal.** Categories are owner-managed, without breaking stats semantics (ADR-05).

**Do**

1. List all categories ordered by `sortOrder`, with `isSystem` and archived state. Show row count per category via one `count()` aggregation per category? **No** — that is N reads. Use `stats_months`? Not per category across all time. Acceptable: show nothing, or compute a count only when the owner opens a category's detail via one `count()` on `txn.categoryId == id` (single-field index exists). Do the latter, on demand.
2. `createCategoryAction`: `name`, `slug` (derived from name, `[a-z0-9-]`, unique — check the doc id first), `kind` (select; `uncategorised` is not offered), `color` (a fixed palette of 8 tokens, not a colour picker), `sortOrder` (next integer).
3. `updateCategoryAction`: name, colour, sortOrder. **`kind` is not in the form** for existing categories; the action ignores any `kind` field in the payload and logs nothing (defence in depth: the schema simply does not include it).
4. `archiveCategoryAction` / `restoreCategoryAction`: `isArchived: boolean` (new optional field, default false). Archived categories disappear from pickers (`listCategories` filters) but still resolve in `categoryKindLookup` and render on old rows.
5. Guards: `uncategorised`, `card-bill`, `self-transfer` can never be archived or renamed-but-not? (rename allowed, slug fixed). Any category with `isSystem: true` can be renamed and recoloured, but not archived or deleted if it is one of the three structural ids.
6. Delete: only allowed when a `count()` on `txn.categoryId == id` and on split lines is zero. Split lines cannot be counted with a query — state the rule in the UI: `This category cannot be deleted while split lines use it. Archive it instead.` and require `--force` in a script for the rare real case. **Do not** query the whole ledger to check.
7. Audit `category.create|update|archive|restore`.

**Files.** `src/lib/types.ts` (`isArchived?: boolean`), `src/lib/schemas.ts`, `src/app/actions/settings.ts`, `src/app/(app)/settings/tabs/categories-tab.tsx`, `src/lib/queries/categories.ts` (new, list + on-demand count), pickers in `src/components/txn-form.tsx` / `filter-bar.tsx` (exclude archived).

**Acceptance**

- Creating a category, using it on a row, then archiving it: the row still renders its name and the stats still count it; the picker no longer offers it.
- Attempting to change `kind` via a crafted form post changes nothing (test the action directly).
- Deleting a used category is refused with the documented message; deleting an unused one succeeds and writes audit.
- Renaming a category changes the label everywhere without touching any `txn` document.

---

### M2-T6 — Senders tab

**Goal.** Ignored senders are manageable in one place, with counts and undo.

**Do**

1. Move the ignored-senders list from `/sources` into `settings?tab=senders`, and leave a one-line link on `/sources` (`Manage ignored senders →`). Do not render it twice.
2. Show sender key, label, `hitCount`, created, last used, and a Restore button.
3. Add a note: restoring does not un-dismiss messages already dismissed (existing behaviour), and offer `Restore and requeue`? **No** — requeue would need a bulk write of unknown size. Keep restore-only and say so.
4. Audit on restore (M0-T6 covers it; keep the action here).

**Files.** `src/app/(app)/settings/tabs/senders-tab.tsx`, `src/app/(app)/sources/page.tsx`, `src/app/actions/sources.ts`.

**Acceptance**

- The list is rendered exactly once in the app.
- Restoring a sender removes the doc and writes `alert.sender_restore`.

---

### M2-T7 — Data tab (backups, health, export)

**Goal.** One place for "is my data safe, and what is the app's state?".

**Do**

1. Move the Backups panel from `/sources` (M1-T3) into `settings?tab=data`, keeping the stale-backup warning rendering on `/sources` as a one-line link (no duplication of the table).
2. Show: newest snapshot (time, docs, size, status), retention policy in one sentence, Download, Run now.
3. Show `/api/health` fingerprints inline (call the same helper server-side, not over HTTP): the 8-hex prefixes for `TOKEN_ENC_KEY`, `CRON_SECRET`, `SMS_WEBHOOK_SECRET`, plus `backup.ageHours`.
4. Show the monthly CSV export link with the current month pre-filled.

**Files.** `src/app/(app)/settings/tabs/data-tab.tsx`, `src/app/(app)/sources/page.tsx`, `src/app/actions/sources.ts` (backup action moves here), `src/app/api/health/route.ts` (expose a reusable `healthSnapshot()`).

**Acceptance**

- Backups appear once, in Settings → Data, and `/sources` shows only the stale warning + link.
- Fingerprints match `/api/health`.
- The CSV link downloads the current month.

---

### M2-T8 — Settings guardrails and tests

**Goal.** The new surface cannot be used to corrupt data.

**Do**

1. Every action in `src/app/actions/settings.ts` starts with `requireOwner()` — no exceptions, including previews.
2. Every action validates with Zod; no raw `formData` value reaches Firestore.
3. Emulator test `tests/emulator/settings.test.ts`: create → update → archive → delete for a category; create → toggle → delete for a rule; create → deactivate for a mandate. Assert audit row count per action is exactly 1.
4. A `tests/unit/settings-schemas.test.ts` for the three new schemas (valid + 3 invalid cases each).

**Files.** `src/app/actions/settings.ts`, `tests/emulator/settings.test.ts` (new), `tests/unit/settings-schemas.test.ts` (new).

**Acceptance**

- `bun run verify` green; emulator suite green locally.
- Each of the 3 schemas has ≥ 4 assertions.

---

## 10. Milestone M3 — Money truth (balances, net worth, transfers)

**Goal.** Answer “what do I actually have?” without lying. This is the highest-risk milestone: it is the first feature that requires the ledger to be *complete*, not merely useful.

**Why here.** After M0–M2 the data is trustworthy enough to build a balance on. Before M0 it was not.

**Design stance (important).** A balance is **anchored**, not inferred. The app never pretends to know a bank balance from alerts alone. It knows: the owner's last stated balance, plus every movement the ledger recorded since. Every balance on screen carries its anchor date, and the UI says `as of 1 Dec 2026` — never an unqualified number.

**Out of scope.** Investment holdings/XIRR, tax, multi-currency, bank APIs, automatic statement import.

---

### M3-T1 — `stats_months.byAccount` (ADR-04)

**Goal.** Per-month, per-account signed movement exists atomically, so a balance costs ~12 point reads.

**Do**

1. `src/lib/types.ts` → `MonthStats`: add `byAccount: Record<string, number>` with a comment: **signed paise, credits − debits, includes internal transfers, excludes deleted rows.**
2. `src/lib/stats-math.ts` → `contributionOf`: compute it **before** the `kind === "transfer"` early return, so transfers are included in `byAccount` while still excluded from inflow/outflow/category/mode. When `accountId` is null, use the key `"unassigned"`.
3. `emptyDelta`, `addDelta`, `deltaFields` (and its Firestore wrapper in `stats.ts`), `normalizeStats` — all must carry `byAccount`. `deltaFields` nests it as a map exactly like `byCategory` (never dotted keys).
4. `recomputeMonth` rebuilds it; the paginated walk from M0-T7 is reused.
5. `addDelta(target, delta, -1)` must return byAccount to zero (test).
6. `scripts/backfill-month-account-stats.ts` (new): for every `stats_months` document (and every month present in `txn` that has no document), call `recomputeMonth`. `--dry-run` prints the months and row counts; `--apply` writes. Refuse to run if any month exceeds 20,000 rows (report it instead).
7. Invariant test: for a month, `Σ byAccount.values() === Σ(inflow + outflowLiving + outflowInvestment) + Σ(transfers on both sides)` — express it as: byAccount total equals Σ(credit − debit) over all live rows, computed independently in the test from the seed.

**Files.** `src/lib/types.ts`, `src/lib/stats-math.ts`, `src/lib/firestore/stats.ts`, `scripts/backfill-month-account-stats.ts` (new), `tests/unit/stats-math.test.ts`, `tests/emulator/recompute.test.ts`.

**Acceptance**

- A transfer row contributes `0` to inflow/outflow but a non-zero `byAccount` for both accounts (one positive, one negative).
- `recomputeMonth` output for a seeded month equals the independently computed byAccount map.
- The migration script is idempotent: running `--apply` twice changes nothing the second time.
- Existing stats for inflow/outflow/byCategory/byMode are unchanged after the migration (compare before/after JSON in the emulator).

---

### M3-T2 — Anchors and the balance library

**Goal.** One function that returns a balance with its provenance.

**Do**

1. `src/lib/types.ts`: `Account` gains `openingBalancePaise: Paise | null`, `openingBalanceAt: Timestamp | null`. New interface `BalanceAnchor { accountId, balancePaise, at, source: 'statement'|'manual', note: string|null, createdAt }`.
2. `src/lib/firestore/collections.ts`: add `balanceAnchors`.
3. `src/lib/balance-math.ts` (new, pure, **no** `server-only`):
   - `monthsAfter(anchorYearMonth, throughYearMonth): string[]` — inclusive of the anchor's month? **No**: the anchor is at a month boundary and already includes that month's movements, so months strictly after.
   - `balanceFrom({ anchorPaise, anchorYearMonth, byMonth, accountId, partialPaise }): number`.
   - Unit tests: no movements → anchor; one credit month; one debit month; transfer in/out; a missing stats document counts as zero; a credit card with a negative anchor stays negative.
4. `src/lib/queries/balances.ts` (new):
   - Load the newest anchor per account (`balanceAnchors` ordered by `at desc`, limit `accounts × 3`, pick the first per account in memory — no composite index) plus `accounts`, one `categories` read already available, and `recentMonths(window, currentMonth)` where `window = max(1, months since the oldest anchor)`, capped at 24.
   - Return `{ accountId, balancePaise, anchorAt, anchorSource, monthsCovered, isStale }`. `isStale` when the anchor is older than 45 days **and** the account is active.
   - Accounts with no anchor: `balancePaise: null`, `needsAnchor: true`. Never display `0` for an account that has never been reconciled.
5. `src/app/actions/account.ts`: extend `accountInputSchema` with optional `openingBalance` (rupees text → paise) and require `openingBalanceAt` when a balance is given. Saving an account with a balance creates a `balanceAnchors` row with `source: 'manual'` and mirrors it on the account — in one batch with `account.update` audit.
6. `/accounts`: each card shows `Balance ₹X · as of 1 Dec` or `No balance anchor — add one` with an inline form. Credit cards render the negative as `₹12,400 owed`.

**Files.** `src/lib/types.ts`, `src/lib/firestore/collections.ts`, `src/lib/balance-math.ts` (new), `src/lib/queries/balances.ts` (new), `src/lib/schemas.ts`, `src/app/actions/account.ts`, `src/app/(app)/accounts/page.tsx`, `tests/unit/balance-math.test.ts` (new).

**Acceptance**

- Unit tests cover every case in the `balance-math` list above and pass.
- An account with no anchor shows the prompt, not `₹0`.
- An account with an anchor of 1 Nov and one debit in November shows `anchor − debit` in December view.
- No query in this path uses a non-existent index (inspect the generated queries; document each with its index).

---

### M3-T3 — Reconciliation flow

**Goal.** “My bank says ₹X” is one input and one audit row.

**Do**

1. `src/app/actions/balance.ts` (new): `reconcileBalanceAction(accountId, observedRupees, note, intent)`.
   - Parse to paise; if the account is a credit card, the owner enters the **amount owed** and the action negates it before storing. Label the field accordingly (`Outstanding on card`).
   - Write `at` = start of the current IST month (so the partial-month term is zero), `balancePaise` = observed − Σ(current month's byAccount for that account). If the current month's stats document is missing, recompute that month first (one call) and then proceed — do not guess.
   - Batch: new `balanceAnchors` doc, account mirror update, `balance.reconcile` audit with `{before, observed, adjustedFor, after}`.
   - Refuse a write in the future (`at > now`) or with a non-finite number.
2. UI: a `<details>` "Reconcile" form per account on `/accounts` with the observed amount, an optional note, and the anchor date shown read-only.
3. After reconcile, the page shows the new balance and `as of today`.
4. If the derived balance and the observed amount differ by more than 0, show the difference in the audit row (that difference is the ledger's incompleteness — it is information, not an error).

**Files.** `src/app/actions/balance.ts` (new), `src/app/(app)/accounts/page.tsx`, `src/lib/queries/balances.ts`.

**Acceptance**

- Emulator: anchor 10 000, one debit 2 000 in the month, reconcile to 9 000 → new anchor 11 000 so the derived balance reads 9 000, and the audit shows the −1 000 gap.
- Reconcile twice in a row is idempotent (second call with the same observed value produces the same balance).
- A credit card reconcile with `12,400` owed stores `−1_240_000` paise and renders `₹12,400 owed`.

---

### M3-T4 — Net worth on the dashboard

**Goal.** One honest number, with its as-of date and its gaps named.

**Do**

1. Dashboard gains a `Net worth` card: `Σ balancePaise` over active accounts, split into `Assets` (positive) and `Liabilities` (negative, shown as owed).
2. Under it, one muted line: `As of 1 Dec 2026 · 2 accounts have no anchor` (or `all accounts anchored`).
3. If **any** active account has `needsAnchor`, show the total as `₹X (partial)` — never a bare total.
4. Month context: the card is month-independent (net worth is “now”), so it renders on every month view with the same value. Do not recompute per month.
5. No chart in this task. (A net-worth trend needs anchors with consistent `at` dates; treat it as a stretch goal and only after M4.)

**Files.** `src/app/(app)/dashboard/page.tsx`, `src/lib/queries/balances.ts`.

**Acceptance**

- With two anchors (bank 50 000, card −12 400), the card reads `Net worth ₹37,600`, `Assets ₹50,000`, `Liabilities ₹12,400`.
- With a third account unanchored, it reads `₹37,600 (partial)` and names the count.
- Dashboard read count stays ≤ 30 (log the point-read count in a throwaway probe; do not ship the probe).

---

### M3-T5 — Manual pair and unpair

**Goal.** Transfers the heuristic missed can be fixed by the owner, atomically, without a script.

**Do**

1. `src/lib/firestore/pairing.ts` (new):
   - `pairTxns(aId, bId, actor)`: transaction; validate opposite directions, same `amountPaise`, different accounts, neither already paired, neither deleted, both within ±10 days; set both `isInternalTransfer: true`, shared `transferGroupId` (crypto random), category `card-bill` when one side is a credit card else `self-transfer`; apply stats −old +new for both rows (their month may differ); audit `txn.pair` once with both ids.
   - `unpairTxns(groupIdOrTxnId, actor)`: transaction; reset both to `isInternalTransfer: false`, `transferGroupId: null`, category `uncategorised` (and `categorySource: "manual"`), stats −old +new; audit `txn.unpair`.
2. `/ledger/[id]`: when a row is not paired and is a debit/credit with an account, show “Link to a matching transfer” behind `<details>`: search ±10 days, same amount, opposite direction, different account (reuse the existing candidate scan shape; **do not** add an index — the `amountPaise + direction + occurredAt` index serves it), list up to 5 candidates with merchant/date/account, each a form button.
3. When paired, show the counterpart link and an “Unlink” disclosure explaining that both rows return to Uncategorised and stop being excluded from totals.
4. Actions in `src/app/actions/txn.ts`: `pairTxnAction`, `unpairTxnAction`, both `requireOwner()`, both `revalidatePath` ledger + dashboard + both row pages.

**Files.** `src/lib/firestore/pairing.ts` (new), `src/app/actions/txn.ts`, `src/app/(app)/ledger/[id]/page.tsx`, `tests/emulator/pairing.test.ts` (new).

**Acceptance**

- Pairing two rows makes the month's inflow and outflow drop by the amounts and `byCategory` lose both; unpairing restores exactly the original stats (deep-equal the month document, ignoring `recomputedAt`).
- Pairing is refused for same-account, same-direction, mismatched amount, > 10 days, or an already-paired row.
- A pair across a month boundary moves both months' counters correctly.
- Audit contains exactly one `txn.pair` per pair and one `txn.unpair` per unpair.

---

### M3-T6 — Balance and net-worth tests (regression net)

**Goal.** The whole M3 surface has a test that would catch a sign flip.

**Do**

1. `tests/unit/balance-math.test.ts`: extend with property-style cases — for 200 random movement sequences, `balance(anchor + movements) == anchor + Σmovements`, and reversing the sequence returns the anchor.
2. `tests/emulator/balance.test.ts`: seed accounts + rows across 3 months, assert derived balance; reconcile; assert anchor doc + account mirror; soft-delete a row and assert the balance moves by the same amount.
3. `tests/emulator/pairing.test.ts` from M3-T5.

**Files.** the three test files.

**Acceptance**

- All green locally with the emulator.
- A deliberately flipped sign in `balance-math.ts` fails at least two assertions (revert afterwards).

---

### M3-T7 — Documentation of the balance model

**Goal.** The next agent cannot “simplify” the sign convention into a bug.

**Do**

1. `HLD.md`: rewrite §16.2.3 (“no account balances”) as “balances are anchored — see §8.2 and §9.9”, add the sign convention, the anchor collection, the `byAccount` field, and the reconcile rule.
2. Add one paragraph to `DEPLOYMENT.md`: what to do when a balance looks wrong (reconcile; if still wrong, check for unpaired transfers and re-run `rebuild-ledger.ts --relink`).

**Files.** `HLD.md`, `DEPLOYMENT.md`.

**Acceptance**

- A reader can explain in one sentence why a credit card balance is negative.
- `grep -n "creditLimitPaise" HLD.md` no longer says it is unused.

---

## 11. Milestone M4 — Forward look (budgets, savings, month close)

**Goal.** Turn the ledger from a rear-view mirror into a monthly plan the owner can steer.

**Why here.** Budgets are only meaningful once categories (M2) and balances (M3) are trustworthy; before that they measure noise.

**Product decisions already made** (do not re-open):

- Budgets apply to **living outflow only**. Investments are savings, not spending. Transfers never count.
- A budget is a **monthly cap per category**, in paise, default-applied to every month.
- Split lines count against their own categories automatically, because `byCategory` already follows splits.
- The savings target is measured against **net surplus** = inflow − living outflow − investment outflow (the dashboard's existing “Net surplus”).
- No carry-forward in v1 of this feature. Unspent budget is simply reported as `₹X left`.

---

### M4-T1 — Budget data model

**Goal.** One small, index-free collection.

**Do**

1. `src/lib/types.ts`: `Budget { categoryId, monthlyCapPaise, isActive, note: string|null, createdAt, updatedAt }`. Doc id = `categoryId`.
2. `src/lib/firestore/collections.ts`: add `budgets`.
3. `src/lib/schemas.ts`: `budgetInputSchema` (positive amount with at most 2 decimals, normalized to integer paise by `round2`; note ≤ 200).
4. `src/app/actions/budget.ts` (new): `saveBudgetAction` (upsert, audit `budget.update` with before/after), `deleteBudgetAction` (audit `budget.delete`).
5. `src/lib/queries/budgets.ts` (new): one `budgets` read + one `categories` read; return caps joined with the month's `byCategory` from the already-loaded stats document (pass it in; do not re-read).

**Files.** `src/lib/types.ts`, `src/lib/firestore/collections.ts`, `src/lib/schemas.ts`, `src/app/actions/budget.ts` (new), `src/lib/queries/budgets.ts` (new).

**Acceptance**

- Saving a budget twice updates one document and writes two audit rows (`budget.update`).
- A budget on an archived category is allowed but rendered with `(archived)`.

---

### M4-T2 — Budget UI on Settings and dashboard

**Goal.** The owner sees progress without hunting.

**Do**

1. `settings?tab=budgets` (new tab, between Categories and Senders — and add `budgets` to the tab validator in `settings/page.tsx`): table of category, monthly cap, current month spend, remaining, a progress bar reusing `utilisation-bar` (same component, no second implementation), and edit/remove actions. Empty state explains the concept in one sentence.
2. Dashboard: a `Budgets` card between Spend by category and By mode. Show at most 5 categories, ordered by `spent/cap` descending, each as `Groceries · ₹8,200 of ₹10,000 · 82%` with the bar. Colour: under 80% neutral, 80–99% warning, ≥ 100% destructive. Skip categories with no cap.
3. Budgets card empty state: `No budgets set. Add caps in Settings → Budgets.`
4. Never render a budget for a `transfer` or `investment` category (filter them out even if a row exists in `budgets`; a stale document must not corrupt the card).

**Files.** `src/app/(app)/settings/page.tsx`, `src/app/(app)/settings/tabs/budgets-tab.tsx` (new), `src/app/(app)/dashboard/page.tsx`, `src/components/utilisation-bar.tsx` (reuse; extend props if needed without changing existing call sites).

**Acceptance**

- With a `groceries` cap of ₹10,000 and ₹8,200 spent (including a split line of ₹2,000), the card reads 82%.
- A category with no cap is absent from the dashboard card.
- The card renders on any month (uses that month's stats, not “now”).

---

### M4-T3 — Savings target

**Goal.** One number that says whether the month kept money.

**Do**

1. `settings/app` document (new collection `settings`, doc `app`): `{ savingsTargetPaise: number|null, updatedAt }`. Read once per dashboard render (1 point read).
2. Settings → Data (or a small “Preferences” block on the Budgets tab): a form for the monthly savings target with a clear label (`Monthly savings target`).
3. Dashboard: extend the existing `Net surplus` card with `Target ₹50,000 · 82% of target` and a thin bar; when the target is unset, show `Set a savings target →` linking to Settings.
4. Negative surplus shows `₹X short` in destructive colour; never a negative percentage.
5. No projection, no annualisation.

**Files.** `src/lib/types.ts` (or a local interface), `src/lib/firestore/collections.ts` (`settings`), `src/app/actions/budget.ts` (or `settings.ts`) `savePreferencesAction`, `src/app/(app)/dashboard/page.tsx`, `src/app/(app)/settings/tabs/budgets-tab.tsx`.

**Acceptance**

- Surplus ₹41,000 with target ₹50,000 reads `82% of target` and `₹9,000 short`.
- Target unset → link, no division by zero.
- The value persists across reloads (one `settings/app` doc).

---

### M4-T4 — Month close

**Goal.** A month can be declared reviewed, and late arrivals are called out.

**Do**

1. `monthClose/{YYYY-MM}` (new collection): `{ closedAt, closedBy, note: string|null, txnCountAtClose, netSurplusAtClose }`.
2. `src/app/actions/month.ts` (new): `closeMonthAction`, `reopenMonthAction` — `requireOwner()`, audit `month.close|month.reopen`, `revalidatePath` dashboard + ledger.
3. Dashboard, for the viewed month: `Close month` behind `<details>` with a short explanation (`You can still edit rows; late arrivals will be flagged.`). Closed months show `Closed on 2 Dec · 42 rows` and a `Reopen` action.
4. `/ledger?month=` when the month is closed: a muted band at the top listing rows **created after** `closedAt` for that month (query `yearMonth == month` + `where createdAt > closedAt` needs an index — **do not**. Instead: load the month's first page and filter `createdAt > closedAt` in memory, capped at the page; state that it covers the first 50 rows. Simpler and honest: count via `count()` on `yearMonth == month` and compare to `txnCountAtClose`; if they differ, show `N more rows than when this month was closed.` — one aggregation, no index, always correct for count drift, and it is the signal the owner needs).
5. Do not block edits on a closed month — closing is a marker, not a lock.

**Files.** `src/lib/firestore/collections.ts`, `src/app/actions/month.ts` (new), `src/app/(app)/dashboard/page.tsx`, `src/app/(app)/ledger/page.tsx`, `src/lib/types.ts`.

**Acceptance**

- Close a month, add a row in it → the ledger band reports one more row than at close.
- Reopen removes the band and the marker; audit has both actions.
- Closing does not change any stats value.

---

### M4-T5 — Budget and month-close tests

**Goal.** Arithmetic and guards are covered.

**Do**

1. `tests/unit/budget.test.ts`: percentage rounding (integer, 0 cap → no percentage), remaining can be negative, archived/investment/transfer filtering.
2. `tests/emulator/budgets.test.ts`: save → upsert → delete; month close → drift count.

**Files.** the two test files.

**Acceptance**

- ≥ 12 assertions; green.

---

## 12. Milestone M5 — Ingest at scale (parallel-safe)

**Goal.** A 12-month backfill finishes in minutes of wall-clock work, not weeks; a quiet inbox is visible before it becomes missing data.

**Touches only:** `src/lib/ingest/*`, `src/app/api/cron/*`, `src/app/api/sync/*`, `/sources`, `vercel.json`. It does not collide with M2–M4.

---

### M5-T1 — Time-budgeted, resumable drain (ADR-03)

**Goal.** No more “40 messages per invocation”.

**Do**

1. `src/lib/ingest/gmail.ts`: replace `maxMessages ?? 40` with `{ budgetMs = 45_000, pageSize = 25, hardCap = 500 }`.
   - Loop pages until: budget exhausted, no `nextPageToken`, or `hardCap` reached.
   - Persist `backfill.pageToken` / `cursor` **after every page**, not once at the end. A killed function loses at most one page.
   - Keep the existing “advance cursor to newest internalDate, never wall-clock” rule.
   - Return a summary that includes `pages`, `budgetExhausted`, `remainingEstimate` (null when unknown).
2. `/api/cron/sync`: pass `budgetMs = 45_000` (leaving 15 s of the 60 s cap). Read an optional `?budget=` clamped to 5 000–50 000.
3. `syncAllSources()`: iterate sources sequentially, splitting the remaining budget so inbox 2 is not starved by inbox 1 (`remaining = deadline - now; perSource = max(8_000, remaining / sourcesLeft)`).
4. `syncNowAction` (manual): `budgetMs = 50_000`. If the deployed Server Action is capped below 60 s (verify with a 40+ message backfill; look for a truncated run in `ingestRuns.durationMs`), move the trigger to `POST /api/sync/now` (session cookie, `requireOwner`, `maxDuration = 60`) and point the button at it via a small client form. Document which path shipped.

**Files.** `src/lib/ingest/gmail.ts`, `src/app/api/cron/sync/route.ts`, `src/app/actions/sources.ts`, optionally `src/app/api/sync/now/route.ts` (new) + `src/components/sync-button.tsx`.

**Acceptance**

- Emulator/unit: a fake lister with 10 pages and a 50 ms budget processes ≥ 2 pages and reports `budgetExhausted: true` with `pageToken` persisted.
- Re-running after a budget stop continues from the stored token (no re-processing of the same page; assert by counting processed ids).
- A 300-message backfill completes within 6 consecutive calls (assert in a scripted local run against the emulator with a fake Gmail lister).
- `ingestRuns.durationMs` for cron calls stays < 60 000.

---

### M5-T2 — Pacing and backoff

**Goal.** A faster drain must not trip Gmail's burst limits.

**Do**

1. `gmailList` and `ingestMessages`: 250 ms sleep between pages, 100 ms between message fetches in a batch, and one retry on 403/429 honouring `Retry-After` (cap 5 s), then a clean stop with progress saved and `lastError` set.
2. Never retry a 401 (`invalid_grant` handling stays as is: mark the source and ask for a reconnect).
3. Log one line per page (`[ingest] page n: x messages, y ms`), no per-message logs on success.
4. Test: a stubbed fetch returning 429 once then 200 completes and records one retry; a permanent 403 stops after one retry and sets `lastError`.

**Files.** `src/lib/ingest/gmail.ts`, `tests/unit/gmail-pacing.test.ts` (new, stubbed fetch).

**Acceptance**

- No unbounded retry loop; the total sleep never exceeds the budget.
- `lastError` is a single line ≤ 500 chars.

---

### M5-T3 — Staleness and silence detection

**Goal.** “No alerts from HDFC in 5 days” is visible before it becomes a gap in the ledger.

**Do**

1. `/sources` per channel: `Last message 2 h ago` / `Last message 5 days ago` (from the newest `rawAlerts.receivedAt` for that source — one query per source with `sourceId + receivedAt desc` limit 1, index exists), and a warning band when `> 72 h` for a connected source: `No alerts from this inbox in 5 days. Check the connection.`
2. Compare `lastSyncedAt` to now: `Sync is 2 days overdue` when a source has not synced in 36 h (cron failing silently).
3. SMS source: `Last SMS 3 days ago`, same 72 h threshold, with the forwarder check hint.
4. Newest-message age and last-sync age are two different numbers; label them differently and never merge them into one “last activity”.

**Files.** `src/app/(app)/sources/page.tsx`, `src/lib/queries/sources.ts` (new, small).

**Acceptance**

- With a source whose newest alert is 4 days old, the band renders and names the channel.
- With `lastSyncedAt` 2 days old, the overdue line renders independently.

---

### M5-T4 — Failure surface

**Goal.** Repeated ingest failures are visible without reading logs.

**Do**

1. `/sources`: `Recent runs` gains a `Failed` column already present; add a warning when the last 3 runs have `failed > 0`: `12 messages failed to parse in the last 3 runs.` (sum, not average).
2. Add a per-alert error trail: `rawAlerts` gains optional `ingestError: string | null` (≤ 300 chars) written when `ingestAlert` throws for that message. `unparsed` remains the review status; `ingestError` is a diagnostic, never shown to the review queue as content.
3. Reparse should clear `ingestError` when it succeeds for that alert.
4. No new collection, no dead-letter queue.

**Files.** `src/lib/types.ts`, `src/lib/ingest/ingest.ts`, `src/lib/ingest/gmail.ts` (write the error per message), `src/app/api/cron/reparse/route.ts`, `src/app/(app)/sources/page.tsx`.

**Acceptance**

- A forced ingest exception stores `ingestError` on that alert and increments `failed`.
- Reparse on that alert clears it.
- The review queue never renders `ingestError` as message text.

---

### M5-T5 — Optional zero-cost accelerator (documented, off by default)

**Goal.** If the owner wants better than daily freshness without Vercel Pro, there is a free path — but it is a conscious choice, not a default.

**Do**

1. Add `.github/workflows/ping-sync.yml.disabled` (a **disabled** file, not an active workflow) that would `curl` `/api/cron/sync` every 30 minutes using a repo secret `CRON_SECRET`. Include a header comment: GitHub disables schedules on inactive repos after 60 days; schedules can lag; this is optional.
2. `DEPLOYMENT.md` §Freshness: explain the three options — daily cron (current, ₹0), GitHub Actions every 30 min (₹0 within free minutes, adds a dependency), Vercel Pro (paid, rejected by §2).
3. Do not enable it. Do not ask the owner to enable it in this milestone.

**Files.** `.github/workflows/ping-sync.yml.disabled` (new), `DEPLOYMENT.md`.

**Acceptance**

- The file is inert (a `.disabled` suffix, no `on:` trigger that GitHub reads).
- The doc states the trade-off in ≤ 5 lines and recommends daily cron.

---

## 13. Milestone M6 — Polish (the “state of the art” pass)

**Goal.** The app feels finished: it never shows a blank screen, a stack trace, or a broken layout on a phone. No new data model, no new reads.

**Rule.** Every item here is presentational. If a polish task needs a query or a schema change, it is mis-scoped — move it into the milestone that owns that data.

---

### M6-T1 — App shell: error, loading, not-found

**Do**

1. `src/app/(app)/error.tsx` (client component): friendly message, `Try again` button (`reset()`), and a collapsed `<details>` with `error.digest` only (never `error.message` to the UI). Copy: `Something went wrong on this page. The ledger data is safe.`
2. `src/app/global-error.tsx`: same, full-page, with `<html><body>`.
3. `src/app/not-found.tsx`: `That page does not exist.` + link to Dashboard.
4. `src/app/(app)/loading.tsx` and per-page `loading.tsx` for dashboard, ledger, accounts, sources, settings: skeleton blocks matching the real layout (same heights, no shift). No spinners.
5. `src/app/sign-in/error.tsx` so a failed sign-in never shows the default Next error page.

**Files.** the listed new files.

**Acceptance**

- Visiting `/does-not-exist` renders the custom 404.
- A page forced to throw (temporarily, in a test branch) renders the custom error with a digest and recovers on “Try again”.
- No loading state causes visible layout shift when content arrives (compare heights at 380 px and 1280 px).

---

### M6-T2 — Empty states everywhere

**Do** — each of these is a real branch to write, not a generic component:

| Surface | Empty state |
| --- | --- |
| Dashboard, no data at all | `Nothing here yet. Connect an inbox in Sources, or add a transaction.` + two links |
| Dashboard, month with no rows | `No transactions in Nov 2026.` + “Add one” + prev-month link |
| Ledger, filtered to nothing | `No rows match these filters.` + “Clear filters” |
| Ledger, month with no rows | `This month is empty.` + quick-add focus hint |
| Accounts | `No accounts yet. Add your bank and card to attribute spending.` |
| Sources, nothing pending | `Nothing to review. 0 messages waiting.` (positive tone, not a grey void) |
| Settings tabs | one sentence each, naming how items get created |
| Budgets card | `No budgets set.` + link |
| Backups | `No backup yet.` + Run now |
| Split editor | already fine — verify it still reads well |

**Files.** the pages listed.

**Acceptance**

- Each state renders without an error and without a `0` where a sentence belongs.
- No empty state uses an exclamation mark or the word “Oops”.

---

### M6-T3 — Dark mode

**Do**

1. `src/app/globals.css`: define the palette as CSS variables in `:root` and `@media (prefers-color-scheme: dark)` (Tailwind v4 token style already in use). Ensure `color-scheme: light dark`.
2. A `ThemeToggle` (client, ~20 lines) that sets `document.documentElement.dataset.theme` and persists in `localStorage`; read it in a tiny inline script in `src/app/layout.tsx` to avoid a flash. Three states are unnecessary — two: light/dark, initial = system.
3. Audit every hardcoded colour: progress bars (utilisation/budget) must use tokens, not `bg-red-500`. Status colours keep AA contrast in both themes (4.5:1 for body text, 3:1 for large text and bars).
4. Inputs, tables, `<details>` summaries and focus rings must be legible in both.

**Files.** `src/app/globals.css`, `src/app/layout.tsx`, `src/components/theme-toggle.tsx` (new), `src/components/utilisation-bar.tsx`, any file with a raw colour class.

**Acceptance**

- `grep -rn "bg-red-\|bg-green-\|text-red-\|text-green-" src` returns nothing (tokens only).
- Toggling does not flash, survives reload, and does not change layout.
- Both themes' dashboards were looked at (screenshot or browser) — state that in the final message.

---

### M6-T4 — Mobile and density

**Do**

1. At 380 px: nav wraps to a second line (or a compact menu built from `<details>` — no JS dependency), tables become stacked label/value rows (`sm:table` vs block rows), forms go single-column, action buttons are ≥ 44 px tall.
2. Money columns get `text-right tabular-nums`; dates get `tabular-nums` too, so rows do not jitter between months.
3. Long merchant names truncate with `title` (native tooltip), never wrap the amount out of view.
4. Sticky header is not added (it steals vertical space on a phone); page header scrolls normally.

**Files.** `src/app/(app)/layout.tsx`, `src/app/(app)/ledger/page.tsx`, `src/app/(app)/accounts/page.tsx`, `src/app/(app)/sources/page.tsx`, `src/app/(app)/settings/*`, `src/components/filter-bar.tsx`.

**Acceptance**

- No horizontal scroll at 380 px on any page (check `document.documentElement.scrollWidth <= innerWidth`).
- All interactive targets ≥ 44×44 px on the phone breakpoint.

---

### M6-T5 — Accessibility pass

**Do**

1. `<html lang="en-IN">`; every input has a `<label>` (or `aria-label`); every icon-only control has an accessible name; every form error is associated via `aria-describedby`.
2. `aria-current="page"` on the active nav item and tab; a visible `:focus-visible` ring on every interactive element.
3. Skip link (`Skip to content`) as the first focusable element.
4. Progress bars: `role="progressbar"` with `aria-valuenow/min/max` and a text equivalent (the number is already rendered beside the bar).
5. `<details>` summaries are real `<summary>` elements with a keyboard-operable disclosure (native behaviour — verify).
6. No `div` with an `onClick`. (There should be none; verify.)

**Files.** layout, components, pages as needed.

**Acceptance**

- Keyboard-only pass: sign in → dashboard → ledger → row → split → back, all reachable, focus always visible.
- Nothing in the tab order is a non-interactive wrapper.

---

### M6-T6 — Read budget and final documentation

**Do**

1. Measure the dashboard's Firestore reads in one throwaway probe (`adminDb().getAll` counting is not exposed; instrument with a counter in the query helpers, run once locally, then remove the instrumentation). Target ≤ 30 point reads. If above, name the query and fix it (usually a second `categoryKindLookup` — pass it down instead of calling twice).
2. Confirm no page issues more than 3 sequential Firestore round-trips (look for `await` chains in the page components; parallelise independent loads with `Promise.all`).
3. `HLD.md` final pass: update §8.2 (collections — add `budgets`, `settings`, `balanceAnchors`, `monthClose`), §10 (feature inventory — add Settings, budgets, balances), §12 (new actions/routes), §14 (env — no new variables), §16 (debt — remove closed items), §18 (mark A–I delivered/moved), §19 (V2 milestones as shipped).
4. `DEPLOYMENT.md`: add a “V2 operations” section — backup schedule, monthly close, reconcile cadence, budget setup.
5. Add a `CHANGELOG.md`? **No.** The commit log and HLD §17 are the record.

**Files.** `HLD.md`, `DEPLOYMENT.md`, plus whatever the read-budget fix touches.

**Acceptance**

- Dashboard read count is stated in the final message with the measured number.
- HLD §18 no longer lists anything that shipped as “remaining”.
- Every route in §12 of the HLD exists (grep the app tree against the table).

---

## 14. Bug register

Every bug found in the HLD review and the code read, with severity, impact and the task that closes it. **A bug is not closed until its row says so in this table.**

| ID | P | Bug | Impact | Closed by |
| --- | --- | --- | --- | --- |
| B-01 | 0 | `updateTxn` keeps `splits` while changing `amountPaise`, so `byCategory` sums to the old amount | Month totals silently disagree with the ledger after an edit | M0-T4 |
| B-02 | 1 | A split cannot be removed (`saveSplitsAction` requires ≥ 2 lines) | A mis-split row is permanent through the UI | M0-T5 |
| B-03 | 1 | Account create/edit/deactivate, alert dismiss, sender restore write no audit row | Half-covered audit trail implies completeness that does not exist | M0-T6 |
| B-04 | 2 | Dashboard reads 12 months of stats to render 6 | Wasted free-tier reads on every render | M0-T7 |
| B-05 | 2 | `recomputeMonth` truncates at 5 000 rows without saying so | A large month's “repair” writes a wrong aggregate | M0-T7 |
| B-06 | 2 | “Recalculate” cannot repair a split inconsistency | The repair button fails exactly when it is needed | M0-T4 (defensive `contributionOf`) |
| B-07 | 3 | Merchant rule `hitCount` / `lastUsedAt` may only reflect creation, not application | Rule list would show stale usage | Verify in M2-T2; fix there if false |
| B-08 | 3 | `users` and `idempotency` collections declared, never used | Misleads every future reader | M0-T8 |
| B-09 | 2 | `DEPLOYMENT.md` claims backfill finishes “in hours” and documents an unused bucket | Runbook is wrong at the exact moment it is read | M0-T9 |
| B-10 | 1 | Gmail OAuth app may be in *Testing* → refresh tokens expire every 7 days | Ingestion silently stops weekly | M0-T9 (documented) + owner action |
| B-11 | 2 | Backfill capped at 40 messages per daily invocation | A fresh connect takes weeks to backfill | M5-T1 |
| B-12 | 0 | `/api/cron/reparse` had never run in production | The documented repair path was unproven | **Closed 2026-12-03** — drained to `complete: true`, 0 created, 0 failed (M0-T10) |
| B-13 | 3 | `IngestRun.kind: "backup"` has no writer; `BACKUP_BUCKET` has no reader | Types and env lie about a feature that does not exist | M1-T5 |
| B-14 | 2 | No silence detection: a connected inbox can stop delivering and look healthy | Missing transactions are invisible | M5-T3 |
| B-15 | 2 | A single failed message leaves only a log line | Recurring parse failures are undiagnosable | M5-T4 |
| B-16 | 2 | Manual “Sync now” may be truncated by a shorter function limit than the cron (unverified) | A backfill appears to stall with no error | M5-T1 (measure, then route if needed) |
| B-17 | 3 | `creditLimitPaise` stored but never rendered | The card panel omits the number owners care about | M1-T1 |
| B-18 | 3 | Card panel shows spend without saying which cycle | “Spent” is misread as “bill” | M1-T2 |
| B-19 | 2 | `reparseAlerts` checks its 45 s budget only between pages and `limit` counts changed alerts, so `limit=200` runs past the 60 s function cap and returns HTTP 504; the cursor is per-call so every call re-walks the queue | A large queue makes the documented repair command look broken at exactly the moment it is needed | Fix before the next parser change (M0-T10 step 4) |

---

## 15. Gap register

Structural gaps (not bugs — things that never existed), with the decision taken.

| ID | Gap | Decision | Milestone |
| --- | --- | --- | --- |
| G-01 | No automated tests, no CI | Closed with `bun test` + GitHub Actions (ADR-02) | M0 |
| G-02 | No backup of any kind | Closed in Firestore (ADR-01), with a restore drill | M1 |
| G-03 | No way to manage merchant rules | Settings → Rules | M2 |
| G-04 | Mandates are TypeScript constants | Settings → Mandates with impact preview | M2 |
| G-05 | Categories are seed-only; `kind` cannot be governed | Settings → Categories; `kind` immutable (ADR-05) | M2 |
| G-06 | No account balances; net worth impossible | Anchored balances + `byAccount` (ADR-04) | M3 |
| G-07 | No reconciliation path | Settings-free reconcile form on `/accounts` | M3 |
| G-08 | No manual pair/unpair | Row-level pair/unpair with atomic stats | M3 |
| G-09 | No budgets or savings target | Living-outflow budgets + surplus target | M4 |
| G-10 | No month-close marker | `monthClose` + drift count | M4 |
| G-11 | No silence/failure visibility | Staleness bands + per-alert `ingestError` | M5 |
| G-12 | No error/loading/404 surfaces, no dark mode | App shell + theme | M6 |
| G-13 | No read-budget discipline | Explicit targets + measurement | M0, M6 |
| G-14 | Ingestion freshness bounded by daily cron | Accepted (§2); optional free accelerator documented, off | M5 |
| G-15 | No off-site backup automation | Accepted: one-click download, owner saves to Drive | M1 |

---

## 16. Feature register

What V2 adds, in one line each, with its milestone and its “why it is worth the effort”.

| ID | Feature | Why | M |
| --- | --- | --- | --- |
| F-01 | Card utilisation, cycle summary, due countdown | The two questions a card owner asks monthly | M1 |
| F-02 | Firestore backups, download, prune, restore drill | Recoverability before new schema | M1 |
| F-03 | Merchant rules CRUD + create-without-transaction | Stops “edit code to teach a merchant” | M2 |
| F-04 | Mandate CRUD + match preview | Stops “edit TypeScript to add a NACH” | M2 |
| F-05 | Category CRUD with archive and kind guard | Category hygiene that budgets depend on | M2 |
| F-06 | Settings → Data (backups, health, export) | One place to check safety and secrets | M2 |
| F-07 | Anchored balances with provenance | Honest answer to “what do I have” | M3 |
| F-08 | Reconcile flow | Makes balances correctable without a script | M3 |
| F-09 | Net worth (assets vs liabilities) | The single number the product exists to show | M3 |
| F-10 | Manual pair/unpair | Fixes the pairing misses that corrupt totals | M3 |
| F-11 | Per-category budgets on living outflow | Turns the ledger into a plan | M4 |
| F-12 | Savings target vs net surplus | One number for “did the month go well” | M4 |
| F-13 | Month close + drift count | Confidence that a month is finished | M4 |
| F-14 | Resumable ingest drain | Backfill in minutes, not weeks | M5 |
| F-15 | Staleness, failure and quiet-inbox visibility | Missing data becomes visible | M5 |
| F-16 | App shell, empty states, dark mode, mobile, a11y | The product feels finished | M6 |

---

## 17. Engineering standards

### 17.1 Code shape

- **Server-first.** Pages and Server Actions are server components unless interaction demands otherwise. A client component must be justified by an interaction that cannot be a form; there are currently five.
- **Actions** live in `src/app/actions/*.ts` with `"use server"`, start with `await requireOwner()`, accept `FormData` (or a typed argument from a client component), validate with Zod, and return `FormState` (`{ status, message, fieldErrors? }`) or `void`.
- **Queries** live in `src/lib/queries/*.ts`, import `server-only`, and return view-ready shapes (joined names, formatted labels) so pages do no arithmetic.
- **Domain rules** live in `src/lib/*.ts` (`money`, `dates`, `merchant`, `dedupe`, `stats-math`, `balance-math`, `label` helpers) and are pure, testable and free of `server-only`.
- **Firestore access** only through `src/lib/firestore/*` and `src/lib/queries/*`. No page calls `adminDb()` directly.
- **No barrel files.** `index.ts` re-export chains hide cycles from the type checker and make agent edits ambiguous.
- **Comments explain *why*.** A comment that restates the code is noise; a comment naming the invariant or the incident is load-bearing (the existing codebase is a good model — match it).

### 17.2 Naming

| Thing | Convention |
| --- | --- |
| Money | `…Paise` suffix, always (`amountPaise`, `cycleSpendPaise`) |
| Timestamps (domain) | `occurredAt`, `receivedAt`, `createdAt`, `updatedAt`, `deletedAt`, `closedAt`, `at` |
| Derived keys | `yearMonth` for `'YYYY-MM'`; `byCategory`, `byMode`, `byAccount` for maps |
| Actions | `<verb><Noun>Action` (`saveBudgetAction`, `unpairTxnAction`) |
| Audit actions | `<entity>.<verb>` (`txn.unsplit`, `balance.reconcile`) |
| Test files | `<subject>.test.ts`, subject = module name |

### 17.3 Queries: the four legal shapes

Every new read must be one of these, and the PR/commit body must say which:

1. **Point read(s)** — `doc(id).get()` or `getAll(...ids)` over ids computed in code (trend windows, month stats, anchors).
2. **Existing index** — state the index from `firestore.indexes.json` by name/shape.
3. **Single-field query** — equality/array-contains on one field, bounded by `limit()`. If it also orders by another field, it needs an index: check before writing.
4. **Bounded scan** — a range on one field, `limit()`ed, filtered in memory, with a comment naming the bound and why it is safe.

If a read fits none of these, the answer is a derived aggregate written atomically — not a new index.

### 17.4 Error messages

- User-facing: what happened + what to do. `Could not save that account. Check the name and try again.`
- Never expose a Firestore code, a stack, a document id or an internal field name.
- Never say “Something went wrong” alone in an action result; the page-level `error.tsx` owns the generic case.
- Money refusals must be specific: `The split lines must add up to exactly ₹1,249.50.` (formatting the expected amount from paise).

### 17.5 UI standards (the polish bar)

| Standard | Test |
| --- | --- |
| Every page has a defined empty state | Visit it with an empty emulator DB |
| Every page has a defined error state | `error.tsx` covers it; no unhandled throw in render |
| No layout shift when data loads | Compare heights before/after with a throttled load |
| Money right-aligned, `tabular-nums` | Visual check on `/ledger` |
| Dates in IST, `dd Mmm yyyy` | No `toLocaleDateString()` without a timezone |
| One primary action per screen | Buttons use the existing `Button` variants |
| Destructive actions require a disclosure | `<details>` with the consequence written out |
| Contrast ≥ 4.5:1 body / 3:1 large, both themes | Check the token pairs once in M6-T3 |
| No spinner-only states, no skeletons that change height | Inspect `loading.tsx` |
| Copy is sentence case, no exclamation marks, no “Oops” | Grep the strings |

### 17.6 Performance targets (free-tier driven)

| Surface | Target | How it is checked |
| --- | --- | --- |
| Dashboard | ≤ 30 Firestore reads, ≤ 3 sequential round-trips | Instrumented once in M6-T6 |
| Ledger page | ≤ 12 reads (stats 1, config 3, page 1, count 1) | Same |
| Accounts | 1 + N reads (N = accounts, cycle queries) | Same |
| Settings tab | ≤ 6 reads | Same |
| Ingest, per message | ≤ 8 reads/writes | `ingestRuns` duration + code review |
| Backup, full | ≤ 5 000 writes, once daily | `ingestRuns` receipt |

---

## 18. Testing playbook

### 18.1 Layout

```text
 tests/
   unit/            pure functions only; no Firestore, no Next
   emulator/        requires FIRESTORE_EMULATOR_HOST; run locally, not in CI
   fixtures/
     alerts/        redacted real bodies + .expected.json
```

### 18.2 Commands

```bash
bun run test            # unit only, what CI runs
tests/emulator: bun test tests/emulator   # requires `bun run emulator` in another terminal
bun run fixtures:check  # parser drift detector
bun run verify          # typecheck + lint + test + build
bun run test:coverage   # unit coverage report (informational, no gate)
```

### 18.3 What must be tested, by module

| Module | Must cover |
| --- | --- |
| `ingest/parse` | Every fixture family; determinism; noise rejection; focus window; date plausibility |
| `ingest/recurring` | Amount tolerance, day window across month end, sender/mode mismatch, closest match |
| `dedupe` | 12-key generation, cross-channel collision, day boundaries |
| `stats-math` | Five contribution cases, split fallback, add/subtract zero, byAccount incl. transfers |
| `balance-math` | Anchor + months, missing month = 0, sign convention, reversal |
| `dates` | IST boundary, clamping, card cycles |
| `money` | Parse/format round-trips, rejects |
| `merchant` | Normalisation, tokens, rule key |
| schemas | Each new schema: valid + 3 invalid |

### 18.4 Rules

- **A bug fix ships with the test that would have caught it.** No exceptions for B-01…B-05.
- **No snapshot tests** for HTML. They fail on a class rename and prove nothing about behaviour.
- **No mocking Firestore in unit tests.** If a function needs Firestore, it belongs in `tests/emulator/`.
- **Fixtures are data, never generated at test time.** A fixture change is a deliberate commit with a reason.
- **Never assert on a formatted rupee string** when the value is available in paise — assert both only when formatting itself is the unit under test.

---

## 19. Data migration rules

Any task that changes a stored shape follows all five:

1. **Additive and optional.** New fields are `?` in TypeScript and defaulted at read (`normalizeStats`, `normalizeAccount`, …). No rename, no type change of an existing field.
2. **Read path tolerates absence.** Old documents must render before the backfill runs.
3. **Backfill is a script**, in `scripts/`, with `--dry-run` default and `--apply` explicit, idempotent, batched (≤ 400), paced (100 ms), and loud about counts (`scanned / updated / skipped / failed`).
4. **Verification is part of the task.** Quote the dry-run output, then the apply output, then a spot check of two documents.
5. **Rollback is stated.** For `byAccount`: re-run `recomputeMonth` (derived, safe). For anchors: delete the `balanceAnchors` docs created by the run (ids are listed by the script). No schema change is allowed without a named rollback.

**Never** drop a field in V2. `Txn` documents are immutable history; old fields may become unused but they stay readable.

---

## 20. Agent execution protocol

### 20.1 Before you start a task

1. Read the task card and the two or three files in its `Files` list.
2. Read the relevant invariant in §1 and the ADR in §4, if the task references one.
3. Run `bun run verify` on a clean tree to confirm the baseline is green. If it is not, stop and report — do not start on a red baseline.
4. If the task needs a decision this document does not make, stop and ask. Do not invent product behaviour.

### 20.2 While working

- Commit once per task. Keep the worktree clean otherwise.
- Run the task's own acceptance commands as you go, not only at the end.
- If you find a bug outside the task: do **not** fix it. Add a row to §14 in the same commit if it is small enough to describe in one line, and mention it in the final message.
- If an acceptance criterion cannot be met (missing credential, blocked index, blocked popup auth): report it as **blocked** with the exact command and the exact error. Never mark it done.

### 20.3 Commit format

```
<imperative subject, ≤ 72 chars, no trailing period>

Why this change was needed, in two or three sentences: the observed
behaviour, the failure it caused, and what the change makes true.

Refs: M2-T4

🤖 Generated with Codebuff
Co-Authored-By: Codebuff <noreply@codebuff.com>
```

- One `Refs:` line per task id. If a commit closes a bug, add `Closes: B-01`.
- No `wip`, no `fix`, no `updates` as a subject.
- Never commit `.env.local`, a fixture with real personal data, a key, or `.next`.

### 20.4 After the task

Reply with exactly:

1. **What changed** — files, in one line each, and the behaviour that is now true.
2. **Checks run** — the commands, their exit status, and the relevant output lines (test counts, build result).
3. **Not checked** — anything that needed a live signed-in browser, the production project, or an owner action.
4. **Next task** — the id, and any finding that changes its scope.

### 20.5 Stop conditions

Stop and report instead of proceeding when:

- A solution requires a new composite index, a paid tier, or a new SaaS.
- A solution requires hard-deleting `txn`, `rawAlerts` or `audit` documents.
- A migration cannot be made idempotent or cannot be rolled back.
- Tests pass only after weakening an assertion.
- Two task cards disagree (e.g. one says `byAccount` excludes transfers, another includes them). Cite both; do not pick silently.

---

## 21. Traceability and what V2 deliberately does not do

### 21.1 HLD backlog → this plan

| HLD §18 | Item | Disposition |
| --- | --- | --- |
| A | Credit-card utilisation | **F-01 / M1** |
| B | Backups and restore | **F-02 / M1** — re-scoped to Firestore (ADR-01) instead of object storage, to stay at ₹0 |
| C | Merchant rules + mandate UI | **F-03, F-04 / M2** |
| D | Category management | **F-05 / M2**, with `kind` immutability (ADR-05) |
| E | Balances and net worth | **F-07…F-09 / M3**, anchored model (ADR-04) |
| F | Budgets and savings target | **F-11, F-12 / M4** |
| G | Tests and CI | **M0-T1…T3, M0-T11** (ADR-02) |
| H | Ingestion robustness | **M5** |
| I | Operational leftovers | **M0-T4…T10** |
| J | Deferred list | **Still deferred** (§21.2) |

### 21.2 Explicitly out of scope for V2

Multi-user or household sharing · bank API / Account Aggregator · investment holdings, XIRR, portfolio valuation · tax computation or reports · native mobile app · push/email/WhatsApp notifications · PDF statements · receipt attachments · CSV import · multi-currency · offline mode · i18n · public API · a charting library · a UI component library · net-worth history chart (revisit after M4) · automatic statement parsing (PDF) · Cloud Scheduler · Vercel Pro.

If the owner asks for one of these, it is a V3 conversation. Do not slip it into a milestone.

### 21.3 Questions this plan already answered

| HLD §20 question | Answer taken |
| --- | --- |
| Source of truth for a balance | A manual statement anchor + derived movements (ADR-04). Never the ledger alone. |
| Is ingest completeness a goal? | No. Balances name their gaps (`partial`, `needsAnchor`) instead of pretending completeness. |
| Acceptable email latency | Daily is accepted for v2; SMS remains near-real-time; §M5-T5 documents a free accelerator without adopting it. |
| Retention | `rawAlerts` bodies and `audit` are kept indefinitely (they are small); backup *snapshots* are pruned (7/4/6). |
| May `kind` change after rows reference it? | No (ADR-05). |
| Is multi-user ever in scope? | No. |

---

## 22. Release checklist (run at the end of every milestone)

```text
[ ] bun run verify                      → exit 0
[ ] bun run test                        → all pass, count recorded
[ ] bun run fixtures:check              → exit 0 (parser untouched or intentionally updated)
[ ] firestore.indexes.json              → unchanged
[ ] grep -rn "BACKUP_BUCKET|collections.users|collections.idempotency" src → empty
[ ] grep -rn "bg-red-|text-red-" src    → empty after M6-T3
[ ] Every new audit action in §4.6 has a writer and a test
[ ] HLD.md updated for changed behaviour
[ ] DEPLOYMENT.md updated for changed operations
[ ] Free-tier math re-checked: reads/day, writes/day, storage
[ ] Deployed smoke test: sign in, dashboard, ledger, accounts, sources, settings
[ ] Rollback named for every schema change
```

### Verification transcript template (paste into the final message)

```text
Milestone: M2 — Owner control
Tasks: M2-T1 … M2-T8
bun run verify     → exit 0 (typecheck, lint, 96 tests, build)
bun run test       → 96 pass, 0 fail
Emulator suite     → 14 pass (settings.test.ts 8, recompute 3, audit 3)
Not checked        → browser sign-in (Google popup), production data untouched
Deployed           → https://arthakosha.vercel.app/settings renders tabs; no errors in the function log
Commit             → <sha> "Add owner-managed rules, mandates and categories"
```

---

## 23. One-page summary for the owner

- **M0 (3–4 d)** — tests, CI, and the four defects that can make a total wrong. Nothing new ships; everything after this is safer.
- **M1 (3–4 d)** — card utilisation and due dates; backups that live in Firestore and have a tested restore.
- **M2 (4–5 d)** — a Settings area, so rules, mandates and categories stop being TypeScript.
- **M3 (5–6 d)** — anchored balances, net worth, reconcile, and manual pair/unpair. The first “what do I actually have” answer.
- **M4 (3–4 d)** — budgets on living outflow, a savings target, and a month-close marker.
- **M5 (3 d, parallel)** — ingest drains in minutes instead of weeks; quiet inboxes and failures become visible.
- **M6 (3 d)** — error/loading/empty states, dark mode, mobile, accessibility, and a measured read budget.

**Total: roughly 24–30 focused days of agent work, ₹0 added spend, no new vendor, no new index.**

Order matters. Do not start M3 before M1 lands, and do not let M6 slip in early — polish applied to a wrong number is worse than no polish.

