# Artha-Kosha — High-Level Design (v1, current `main`)

| | |
| --- | --- |
| **Document type** | High-Level Design / current-state architecture |
| **System** | Artha-Kosha — private, single-owner personal income & cash-flow ledger |
| **Version described** | `main` @ `d4414f8` (latest deployed commit) |
| **Date** | 2 December 2026 |
| **Audience** | Technical product manager (V2 milestone planning), future engineers |
| **Source of truth** | This document is derived from the code in this repository, not from an external spec. Where behaviour and comments disagree, the code behaviour is described. |

---

## 1. Purpose of this document

Artha-Kosha is a working private application, built and operated by one person for one person's finances. This document exists so that V2 can be planned without re-reading the codebase: it states what the system does today, how it is put together, what invariants must not be broken, and what is genuinely missing versus deliberately excluded.

Read sections 3–6 for the shape of the system, 8–11 for what it actually does, 16 for the constraints that will bound V2 design, and **18–19 for the remaining work and a suggested milestone split**.

---

## 2. Product summary

Artha-Kosha turns Indian bank/credit-card transaction alerts (Gmail emails and Android SMS) into a single clean monthly ledger, with deterministic parsing and a human review queue for anything ambiguous. It is:

- **Single-owner.** Exactly one Google account can read or write anything. There is no sign-up and no second user.
- **Read-only toward banks.** Money data arrives by Gmail read-only OAuth and by an SMS forwarder on the owner's phone. Nothing is ever written back to a bank.
- **Private by construction.** The browser has zero database access; all reads and writes go through the Next.js server holding the only credential.
- **Deterministic.** No LLM, no model inference, no heuristics service. Parsing is regex + rule tables + owner-taught merchant rules.
- **Self-hosted on owned infrastructure.** One Firebase project (Firestore + Auth) and one Vercel deployment. No third-party SaaS beyond Google, Firebase and Vercel.

### What problem it solves

Indian bank alerts are noisy and inconsistent: every bank prints amount, payee, card, reference and date differently; the same payment often arrives twice (email and SMS); NACH/mandate debits usually name no payee at all; and marketing mail quotes rupee figures that look like transactions. The system's core value is: **one payment → one ledger row, with a category, an account and a correct monthly total, or an explicit review item.**

---

## 3. Scope

### In scope (implemented)

| Capability | Status |
| --- | --- |
| Manual ledger CRUD (quick add, edit, soft delete) | Implemented |
| Split a transaction across multiple categories | Implemented (with a caveat, §16.6) |
| Accounts (bank, credit card, debit card, wallet, cash) with card statement/due day | Implemented |
| Gmail ingest: 2 inboxes, 12-month backfill + daily incremental sync | Implemented |
| SMS ingest: Android forwarder webhook | Implemented |
| Deterministic parsing with sender templates and promo/noise rejection | Implemented |
| Cross-channel de-duplication and merge (email + SMS for one payment) | Implemented |
| Merchant learning (rules created from the "remember" checkbox) | Implemented (write-only, no management UI) |
| NACH / recurring mandate matching with amount tolerance | Implemented (rules seeded by script) |
| Internal transfer & credit-card bill pairing | Implemented (heuristic) |
| Monthly stats engine (inflow, living outflow, investments, by category, by mode) | Implemented |
| Dashboard with month navigation, 6-month strip, categories, modes, cards, sources, review count | Implemented |
| Review queue with true counts, per-channel filter, dismiss, "ignore sender", "add to ledger" | Implemented |
| CSV export of the filtered month | Implemented |
| Audit trail for ledger mutations | Implemented |
| Owner-only auth (Google sign-in + session cookie + custom claim) | Implemented |
| Repair tooling (rebuild, rescan, repair, relink, recompute) | Implemented as scripts |

### Explicit non-goals (do not add without a decision)

- No LLM or AI categorisation (deliberate: determinism and privacy).
- No third-party SaaS for data, queues, telemetry or analytics.
- No multi-user, shared household, or invites — one owner by design.
- No bank API / account-aggregator integration (no Account Aggregator, no Plaid-equivalent).
- No investment portfolio or holdings valuation (investments are only flagged as an outflow class).
- No tax computation or filing.
- No paid Vercel tier: the daily cron cadence exists because Hobby rejects sub-daily schedules.

---

## 4. System architecture

```text
                       ┌──────────────────────────────┐
   Bank alert email ──▶│ Gmail (2 inboxes, read-only) │
                       └──────────────┬───────────────┘
                                      │ OAuth refresh token (sealed)
                                      ▼
┌────────────┐   HTTPS    ┌───────────────────────────┐    Admin SDK    ┌────────────────────┐
│  Browser   │───────────▶│  Next.js 15 on Vercel     │────────────────▶│  Firestore         │
│ (owner's   │  session   │  - RSC pages              │                 │  asia-south1       │
│  Google    │  cookie    │  - Server Actions         │                 │  (project          │
│  account)  │◀───────────│  - Route Handlers         │◀────────────────│   smartcar-17fdf)  │
└────────────┘            │  - no client DB access    │                 └────────────────────┘
                          └───────┬───────────▲───────┘
                                  │           │
        Vercel Cron 07:30 IST ────┘           │  Firebase Auth (session cookie mint/verify)
        (GET /api/cron/sync)                  │
                                              │
   Android phone ── POST /api/ingest/sms ─────┘
   (SMS to URL Forwarder, shared secret)
```

**Two trust boundaries:**

1. **Browser ↔ server.** The browser never holds a Firestore credential. It holds a Firebase session cookie (`__session`) that the server mints after verifying a Google ID token, the owner's email, and the `owner: true` custom claim. Firestore security rules deny *all* client access (`allow read, write: if false`), so even a leaked project id and API key read nothing.
2. **Server ↔ providers.** The server holds the service-account key, the sealed Gmail refresh tokens, and the cron/webhook shared secrets. Every external entry point is either session-authenticated (pages, Server Actions) or secret-authenticated (cron, SMS).

---

## 5. Technology stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Framework | Next.js 15.5.7 (App Router, RSC) | Node.js runtime everywhere; `dynamic = "force-dynamic"` on all data pages |
| UI | React 19.1.1, Tailwind CSS v4, `class-variance-authority`, Radix Slot, lucide icons | No component library beyond a local `Button`; server-rendered tables and forms |
| Language | TypeScript 5.7 (`tsc --noEmit` in CI-equivalent) | Path alias `@/* → src/*` |
| Database | Firestore (Native mode), `asia-south1` | Accessed **only** via `firebase-admin` |
| Auth | Firebase Auth (Google provider) + Admin SDK session cookies | Custom claim `owner` is the second gate |
| Validation | Zod 3.24 | Forms, webhook payloads, env schema |
| Crypto | Node `crypto` — AES-256-GCM, SHA-256, `timingSafeEqual` | Token sealing, secret comparison, OAuth state signing |
| Runtime/tooling | Bun for local scripts (`bun --conditions react-server scripts/*.ts`) | App itself runs on Vercel's Node runtime |
| Quality gates | `bun run typecheck`, `bun run lint`, `bun run build` | Lint has one pre-existing config warning; **no automated tests** |

No ORM, no queue, no cache, no background worker, no cron library, no observability SDK. Everything asynchronous is either a Vercel cron HTTP call, a serverless request, or a manually run script.

---

## 6. Deployment topology

| Concern | Current value |
| --- | --- |
| Production URL | `https://arthakosha.vercel.app` |
| Host | Vercel, framework preset Next.js, function region **Mumbai `bom1`** |
| Database | Firestore `asia-south1`, project `smartcar-17fdf` |
| Auth project | same Firebase project (`smartcar-17fdf.firebaseapp.com`) |
| Cron | `vercel.json` → `/api/cron/sync` at `0 2 * * *` UTC = **07:30 IST**, daily only |
| Function limits | `maxDuration = 60` on cron routes; Server Action body cap 1 MB |
| Deploy trigger | push to `main` → Vercel auto-deploy |
| Local dev | `bun run dev` on `http://localhost:3100` (origin must match the Google OAuth redirect URI exactly) |
| Local emulation | Firebase Emulator Suite (`bun run emulator`, `bun run seed`); needs a JDK |

Environment variables are listed in §14; the step-by-step runbook (OAuth redirect URIs, Firebase authorised domains, SMS forwarder setup, secret rotation) lives in `DEPLOYMENT.md` and is not duplicated here.

**Deployment constraint that shapes the design:** the Vercel Hobby plan rejects sub-daily cron expressions, so ingestion freshness is worst-case ~24 h for email. SMS is push-based from the phone and therefore near-real-time. The repo also contains `scripts/setup-cloud-scheduler.sh` for an optional Cloud Scheduler job; it is documented but abandoned by decision — no Cloud Scheduler job is in use.

---

## 7. Identity and access

Single gate, four independent conditions, all enforced server-side in `getOwnerSession()`:

1. `__session` cookie verifies via Admin SDK **with revocation checked** (`verifySessionCookie(cookie, true)`).
2. `email_verified === true`.
3. `email === OWNER_EMAIL` (server env).
4. Custom claim `owner === true`.

Session minting (`POST /api/auth/session`) additionally calls `verifyIdToken(idToken, true)` and re-checks all four conditions before `createSessionCookie`. Cookie: `httpOnly`, `secure` in production, `SameSite=Lax`, 5-day max age, path `/`.

Sign-out revokes refresh tokens and deletes the cookie. `src/app/(app)/layout.tsx` redirects unauthenticated visitors to `/sign-in`, but **layout auth is not relied on for security** — every Server Action and every route handler calls `requireOwner()` first, because a Server Action is a public HTTP endpoint. `requireOwner()` throws `NotOwnerError` (403).

The `owner` claim is granted out-of-band by `bun run owner-claim` (`scripts/set-owner-claim.ts`); nothing in the app can self-grant it.

There is **no middleware file** and no route-level rate limiting.

---

## 8. Data model (Firestore)

### 8.1 Global invariants

These are load-bearing; any V2 feature must respect them.

| Invariant | Rule |
| --- | --- |
| **Money** | Integer **paise** everywhere (`Paise = number`). ₹1,249.50 → `124950`. Never floating-point rupees in the database or in arithmetic. |
| **Time** | All reporting boundaries are **Asia/Kolkata**. `yearMonth` is `'YYYY-MM'` computed server-side in IST. Browser timezone is never used for ledger math. |
| **Month identity** | `txn.yearMonth` is *the* partitioning key. Deleted rows move to the sentinel month `zz-deleted`, so list queries never need a second `deletedAt` facet. |
| **Writes** | Ledger mutations (create/update/delete/split/unmerge/pair/relabel) write the row, the month counters and an audit entry in **one transaction or batch**. |
| **Counters** | `stats_months/{YYYY-MM}` is a derived aggregate; `recomputeMonth()` can rebuild any month from `txn` and is exposed as the dashboard "Recalculate" button. |
| **Deletion** | Soft delete only. The document, its alerts and its audit trail survive. |
| **Access** | Client SDK has no Firestore access at all (deny-all rules). |
| **Idempotency** | `rawAlerts` doc id is deterministic (`{sourceId}_{externalId}`) and written with `create()`, which is the ingest lock. |

### 8.2 Collections

| Collection | Doc id | Purpose | Written by |
| --- | --- | --- | --- |
| `txn` | auto | The ledger rows (one per payment) incl. splits | ingest, Server Actions, scripts |
| `rawAlerts` | `{sourceId}_{externalId}` | Immutable-ish copy of every parsed alert (body capped 4 KB) with parse verdict | ingest, reparse, review actions |
| `dedupeKeys` | `amt-{paise}-{dir}-{dayIndex}-{token}-{last4}` | Mutex documents preventing two rows for one payment | ingest, unmerge |
| `stats_months` | `YYYY-MM` | Per-month aggregates (`inflow`, living/investment outflow, `byCategory`, `byMode`, `txnCount`) plus `byAccount`: each account's signed movement (credits − debits) | every ledger mutation, recompute |
| `sources` | `gmail-primary`, `gmail-secondary`, `sms-phone` | One row per ingest channel: sealed Gmail token, cursor, backfill state, last error | OAuth callback, sync, SMS route |
| `accounts` | auto (seeded ones fixed: `hdfc-savings`, `icici-credit-card`, `cash`) | Bank/card/wallet/cash records incl. `creditLimitPaise`, `statementDay`, `paymentDays` (days allowed after the statement), and `openingBalancePaise`/`openingBalanceAt` (a mirror of the newest anchor) | Accounts UI, seed script |
| `balanceAnchors` | auto | One signed balance at the start of an IST month per account: `{accountId, balancePaise, at, source: statement\|manual, note}`. The newest per account is the anchor a balance is derived from | `/accounts` reconcile form, account save with a balance, scripts |
| `categories` | slug (`groceries`, `dining`, …) | 16 system categories with `kind` ∈ expense/investment/income/transfer/uncategorised | seed script, mandate script |
| `merchantRules` | normalised merchant slug | Learned merchant → category (and account) mapping | "remember" checkbox on txn save/edit |
| `recurringDebits` | `idbi-home-loan-emi`, `idbi-loan-insurance` | Standing mandates (label, amount ± tolerance, day, sender pattern) | `sync-recurring-debits.ts` |
| `ignoredSenders` | senderKey (email address / sender id) | Senders the owner never wants in the review queue again | "Ignore this sender" |
| `audit` | auto | Actor/action/before/after per mutation | ledger mutations, pair/unpair, sender-ignore, scripts |
| `ingestRuns` | auto | Receipt per Gmail sync (fetched/created/merged/failed, duration, error) | Gmail sync |
| `users`, `idempotency` | — | Removed in V2 (M0-T8): declared but never read or written. | — |

### 8.3 Key document shapes

**`txn`** — the central record:

```text
occurredAt: Timestamp        yearMonth: 'YYYY-MM' (IST)
amountPaise: int (>0)        direction: 'debit' | 'credit'
categoryId: string | null    categorySource: 'rule' | 'manual' | 'default'
accountId: string | null     paymentMode: upi | credit_card | debit_card |
                             netbanking | imps_neft | cash | wallet |
                             auto_debit | other
merchantRaw | merchantNorm | merchantTokens[]   (normalised + search tokens)
last4: string | null         referenceId: string | null   (UTR/RRN)
isInternalTransfer: bool     transferGroupId: string | null
isInvestment: bool           notes: string | null
splits: TxnSplitLine[]       (empty, or 2+ lines that sum to amountPaise)
alertIds: string[]           alertCount: int   (how many channels produced it)
createdAt | updatedAt        deletedAt: Timestamp | null
```

**`rawAlerts`** — every message the parser saw, kept so it can be re-read later:

```text
sourceId | externalId | from | subject | receivedAt
body: string            (capped 4096 chars, original text)
parseStatus: parsed | parsed_incomplete | unparsed | manual | ignored
confidence: number      templateId | templateVersion
candidate: { amountPaise, direction, merchantRaw, last4 } | null
txnId: string | null    reviewedAt: Timestamp | null
```

**`sources`** (Gmail) — the only place a long-lived credential exists:

```text
kind | label | identifier | isActive
cursor: { internalDateMs, messageId }        incremental watermark
backfill: { query, pageToken, done, startedAt, completedAt, messagesSeen }
gmail: { refreshTokenEnc, iv, tag, scope, connectedAt }   AES-256-GCM sealed
lastSyncedAt | lastError
```

### 8.4 Indexes

Eleven composite indexes are deployed (`firestore.indexes.json`). They are a **hard constraint**, not an implementation detail: the project's service account returns 403 on index creation, so no new query shape may require a new index.

`txn`:

| Index | Serves |
| --- | --- |
| `yearMonth` + `occurredAt` ↓ | ledger list, dashboard recent rows |
| `yearMonth` + `accountId` + `occurredAt` ↓ | ledger filtered by account |
| `yearMonth` + `categoryId` + `occurredAt` ↓ | ledger filtered by category |
| `yearMonth` + `paymentMode` + `occurredAt` ↓ | ledger filtered by mode |
| `yearMonth` + `merchantTokens[] (CONTAINS)` + `occurredAt` ↓ | merchant text search |
| `yearMonth` + `accountId` + `categoryId` + `occurredAt` ↓ | both filters at once |
| `referenceId` + `direction` | hard de-dup on UTR/RRN |
| `occurredAt` ↑ + `accountId` | card-cycle spend range |
| `amountPaise` + `direction` + `occurredAt` ↑ | transfer pairing candidate scan |

`rawAlerts`:

| Index | Serves |
| --- | --- |
| `sourceId` + `receivedAt` ↓ | per-channel review queue |
| `parseStatus` + `receivedAt` ↑ | reparse walk |

**No index includes document id ordering**, which is why the dashboard trend window is built from 12 point reads rather than a document-id range query (a prior production 500, fixed in `d4414f8`). Any V2 trend/chart feature must follow the same pattern: **compute the id list in code, then `getAll()`**.

### 8.5 Rules and emulator

`firestore.rules` denies all reads and writes to all clients. The Admin SDK bypasses rules, which is intended. `firebase.json` configures emulators (Auth 9099, Firestore 8080, UI 4000, single-project mode).

---

## 9. Core flows

### 9.1 Manual entry

Ledger page quick-add (or prefilled from a review item) → `createTxnAction` → `requireOwner()` → validate amount/date/schema → `createTxn()`:

one `WriteBatch` containing the `txn` document, `stats_months` increments for its month, an `audit` row, an optional `merchantRules` upsert (when "Always use this category for this merchant" is checked), and — for review-queue entries — the `rawAlerts` row stamped `manual` with `txnId`.

Edit (`updateTxn`) runs in a transaction: subtract the old contribution from the old month, add the new contribution to the new month (which may be a different month), write the row and an audit entry. Delete (`softDeleteTxn`) subtracts the contribution and moves `yearMonth` to `zz-deleted`.

### 9.2 Ingest pipeline

```text
Gmail (poll) ─┐
              ├─▶ ingestAlert()
SMS (push)  ──┘      │
                     ├─ 1. parse (deterministic, no network)
                     ├─ 2. insert rawAlerts with create()  ← idempotency lock
                     ├─ 3. classify: ignored / review / needs amount+direction
                     ├─ 4. recurring-mandate match (may rename + recategorise)
                     ├─ 5. account resolution (last4 → institution+mode)
                     ├─ 6. merchant rule → keyword table → uncategorised
                     ├─ 7. transaction: dedupe lookup, hard-reference match,
                     │      merge into an existing row or create a new one,
                     │      month counters ±, audit row, alert link
                     └─ 8. best-effort transfer/card-bill pairing
```

**Gmail specifics:** scope `gmail.readonly openid email`; sender allowlist (HDFC, ICICI, Axis, RBL ×2 domains, IndusInd, Kotak ×2, AU, SBI ×4, SBI Card, Niyo, GPay alerts, PhonePe, CRED, Samsung, Amazon Pay, IDFC, Yes, Amex, Paytm/Paytm Bank). First connect freezes a 12-month backfill query (`after:<365d> from:(…)`); a stored `nextPageToken` is only valid with that stored query. Incremental sync uses `after:<cursor − 60s>` for a deliberate overlap, then advances the cursor to the **newest message's internalDate**, never to wall-clock now.

**SMS specifics:** `POST /api/ingest/sms`, authenticated by `x-webhook-secret`, `Authorization: Bearer`, or the forwarder's HMAC-SHA256 `X-Signature` (constant-time compare). Accepts both this app's contract (`{from, body, receivedAt}`) and the forwarder's native payload (`{from, text, sentStamp, receivedStamp}`). External id is a SHA-256 of `from|receivedAt|body`, so a retried webhook is a duplicate, not a new row. The `sms-phone` source is created lazily.

### 9.3 Parsing (deterministic tiers)

`parseAlert()` extracts, in this order of confidence:

1. **Amount** — three patterns (₹/Rs/INR prefix, verb-first, label-first `Amount (INR)`); rejects > ₹1 crore.
2. **Direction** — debit/credit word counts after stripping "credit card"; explicit overrides for card-bill payments received, FD auto-sweeps.
3. **Payment mode** — card bill → auto debit; VPA/UPI → upi; credit card / debit card / NEFT-IMPS / NACH-mandate / netbanking / wallet / other.
4. **Merchant** — labelled fields (`Terminal Owner Name`), three-segment UPI tokens, VPA handle, `at/to/from` phrases; then cleaned and rejected if prose, junk, a phone number, or a stop word.
5. **Last 4** — "ending 1234", "A/c XX1234", "x1234".
6. **Reference** — `utr|rrn|ref|txn id` + 6–24 alnum.
7. **Occurred at** — dd-mm-yy / dd/mm/yyyy / 12-Nov-26 / "Nov 23, 2026"; only accepted if plausible (≤2 days ahead, ≤400 days back), otherwise the message date is used.

The **focus window** is ±260/320 characters around the amount: payee, card and verb only count near the money. A row needs *amount + direction + an anchor* (a reference, a transaction verb, or a deposit sweep); missing merchant does **not** block a row — it lands Uncategorised instead.

Verdicts: `parsed` (row created), `parsed_incomplete` (amount but no direction → review), `unparsed` (no amount → review), `ignored` (OTP, promo, correspondence, muted sender — never shown again), `manual` (owner entered it by hand).

Noise rejection is layered: OTP/promo keyword filters, a multi-marker promotional test that requires ≥2 markers *and* no account mention, a complaint/correspondence test, a retailer-only sender rule, and a junk-merchant/ prose-start filter.

### 9.4 De-duplication and merge

Two mechanisms:

- **Document-id mutex.** A deterministic `dedupeKeys` document per (amount, direction, IST day index, first merchant token, last4). Twelve keys are written per row (±1 day × token/null × last4/null) so unknown values still collide. Both the lookup and the write happen inside one transaction.
- **Hard reference match.** A shared UTR/RRN identifies the payment even across channels, amounts and days (index `referenceId + direction`).

A second channel may name the payee differently because the SMS is cut to a fixed width: `WWWYESM` on the phone is the mail's `YES MADAM`. Such a name only matches when it is the other name with its tail or spaces missing (`merchantsCompatible`) and both rows fall on the same IST day, so a repeated amount on another day stays its own row. `fix-merchant-spacing` applies the same rule to existing rows.

On a match the parser **merges instead of duplicating**: fills gaps (account, last4, reference, merchant, tokens), appends `alertIds`, increments `alertCount`, adopts the other channel's category if the first had none, and moves the month counters by the delta. The merchant name is the clearest of the two (`pickBetterMerchant`), but only when both names are the same shop cut differently and the row was not named by the owner; a later source can never make a good name worse. The merged row takes over the freed dedupe keys. A wrong merge is reversible: `/ledger/[id]` shows each contributing alert with a **"Not a duplicate"** button → `unmergeAlert()` detaches that alert into its own row and rewrites counters atomically.

### 9.5 Account resolution

`resolveAccount()` decides which card/bank moved the money:

1. Exact `last4` match; if several, the one whose `kind` fits the payment mode.
2. No/ambiguous last-4 → sender institution + payment mode (credit card mode → credit card only, debit card → debit card only).
3. Two accounts at one bank and no last-4 → link only on an exact kind match, otherwise leave `null` (guessing would misattribute spending).

### 9.6 Transfer and card-bill pairing (heuristic)

After a row is committed (best effort; a failure never fails the ingest), `tryPairTransfer()` looks for a counterpart within ±5 days, same amount, opposite direction, **different** account, requiring that a credit card is involved or the alert itself said "bill payment"/"self transfer". Two credit cards can never settle each other. On a pair, both legs get `isInternalTransfer = true`, a shared `transferGroupId`, and the category `card-bill` or `self-transfer` — which removes them from inflow/outflow and from the category breakdown. The counterpart scan takes the first 20 candidates and pairs at most one.

The heuristic is only a first pass. `/ledger/[id]` offers **Link to a matching transfer** for an unpaired row: the same ±10-day, same-amount, opposite-direction, different-account scan, listed as at most five one-click forms. `pairTxns()` re-validates inside a transaction (neither row deleted or already paired), writes both legs and both months' counters atomically, and records one `txn.pair` audit row with both ids. **Unlink** calls `unpairTxns()`, which returns both rows to `categoryId: 'uncategorised'` and `categorySource: 'manual'` rather than guessing back the category the pair overwrote, applies the counter deltas, and writes one `txn.unpair` audit row. No index is added: the candidate scan uses the existing `amountPaise + direction + occurredAt` index.

### 9.7 Recurring mandates (NACH)

`recurringDebits` documents carry a label, category, expected amount, `tolerancePercent`, expected IST day ± `dayTolerance`, a sender fragment and an optional payment mode. `matchRecurringDebit()` requires sender + direction (+ mode if set) + amount inside the window + day inside the window, and picks the closest amount. On a match, ingest **uses the mandate's label as the merchant**, its category, and **adopts the matched amount as the new expectation** (`amountPaise`, `hitCount`, `lastMatchedAt`), so a floating-rate EMI revision is absorbed.

Current seeded mandates (both are SBI CBS alerts, sender `cbsalerts.sbi@`, day 10 ± 6):

| Label | Amount | Tolerance | Category |
| --- | --- | --- | --- |
| IDBI Home Loan EMI | ₹56,259.00 (`56_25_900` paise) | ±25% | `loan` |
| IDBI Loan Insurance Premium | ₹1,084.00 (`1_08_400` paise) | ±30% | `insurance` |

### 9.8 Reparse

`GET /api/cron/reparse` replays stored `rawAlerts` bodies through the *current* parser. Bounded work per call: 100 changed alerts, ≤1000 messages scanned, 45 s internal budget (route cap 60 s). It only touches alerts with no linked row and no human decision (`parsed_incomplete`, `unparsed`), so it can add rows but never rewrite a posted one. The response ends with `complete: true|false`; `false` means call again. Unchanged alerts are skipped, and the scan walks past them so one call is not stuck on the same page.

> **Operational status:** this route has **never been executed against production Firestore**. The owner should call it once and confirm `"complete": true`.

### 9.9 Stats engine (derived aggregates)

`contributionOf(txn, kindOf)` decides what a row adds to its month:

| Case | Effect |
| --- | --- |
| category kind `transfer` | **nothing** — not inflow, not outflow, still in the ledger |
| direction `credit` | `inflowPaise` |
| debit + kind `investment` | `outflowInvestmentPaise` |
| debit otherwise | `outflowLivingPaise` |
| always (unless transfer) | `txnCount` +1, `byCategory[line.categoryId]`, `byMode[paymentMode]` |

Splits override the category breakdown: when `splits` is non-empty, `byCategory` follows the split lines (and `'uncategorised'` is a real key, never a null case), while the row still counts once and its amount still drives inflow/outflow.

`applyStats()` writes nested-map `FieldValue.increment()` deltas with `recomputedAt`, inside the caller's transaction. `getMonthStats()` returns the stored document, or **recomputes the month from the ledger if the document does not exist** (a month the ledger never wrote is absent, and callers treat absence as zero). `recentMonths(limit, until)` performs `getAll()` point reads over computed `YYYY-MM` ids.

Because every mutation writes the counters atomically, the aggregates are *usually* correct by construction; recompute exists as the repair path (dashboard "Recalculate", scripts).

**`byAccount` and the balance model.** `contributionOf` also bumps `byAccount[accountId]` by `+amount` for a credit and `−amount` for a debit, *before* the transfer early-return: money moved between the owner's own accounts still changes both accounts, it just is not income or spending. This is what makes a balance cheap to derive.

A balance is **anchor + every movement from the anchor's month onward**: `balanceFrom()` in `balance-math.ts`. The anchor is stored at the first instant of an IST month, so its own month's movements happened after it and are applied too; a missing `stats_months` document is zero movement, not an error. Sign convention: a balance is what the account holds, so a credit card owed ₹12,400 reads `−1_240_000` and every view renders it as *owed* without special-casing the account kind.

**Reconcile rule.** "My bank says ₹X" writes one anchor dated the start of the current IST month with `balancePaise = observed − this month's byAccount movement` (already in the stats document), so the derived balance equals exactly what the owner read. For a credit card the owner enters the amount owed and the action negates it. The gap against the previous derivation is recorded in the `balance.reconcile` audit row, not refused; a month document that has never been written is recomputed first rather than assumed zero. An account with no anchor renders **no balance** (a prompt to add one), never ₹0.

### 9.10 Category assignment priority

1. Structural transfer (card-bill payment / self transfer) — beats any merchant rule.
2. Learned merchant rule (`merchantRules`): exact normalised key, else the **longest** matching token (so "amazon pay" beats "amazon").
3. Keyword table (dining, groceries, travel, fuel, utilities, shopping, healthcare, rent, loan, insurance, emis, salary, cashback, investments).
4. `null` → Uncategorised (a legitimate state, shown as such and counted under `uncategorised`).

`merchantRaw` is normalised (`normalizeMerchant`) and tokenised (`merchantTokens`, ≤8 tokens, noise words dropped) for `array-contains` search.

---

## 10. Feature inventory (by route)

### `/dashboard` — month overview (`?month=YYYY-MM`)
Four summary cards: Inflow, Living outflow, Investments, Net surplus — each with a "vs last month" delta (or "money kept"/"spent from savings"). Month navigation (prev / next / "This month"), clamped so a future month is never shown. "Recalculate" rebuilds that month's counters.

Then: **Last six months** strip (net kept per month + outflow bar, each month clickable); **Spend by category** (top 8, bar-scaled); **By mode**; **Latest transactions** (6 rows, linked); **Needs review** (true count via Firestore `count()` aggregation, degrades to "count unavailable" rather than failing the page); **Sources** (per-channel connected state, last sync timestamp, last error); **Cards** (only for the current month — credit cards with cycle spend, cycle label and due day).

### `/ledger` — the month's rows (`?month=`, plus filters)
Header: month totals (`txnCount`, inflow, outflow out of the stats document). Quick-add form (amount + debit/credit first; date/mode/merchant/last-4/notes/remember behind "More"). Filter bar: month, category, account, payment mode, merchant text. 50 rows per page with an opaque cursor (`occurredAt millis : doc id`). Rows show split and multi-source badges. "Export CSV" carries the current filters. When the filter set exceeds the deployed index set, the page **says which filters were ignored** instead of silently returning a wrong subset (account+category can combine; mode or search then only run alone).

### `/ledger/[id]` — one transaction
Full edit form, split editor (2–12 lines that must sum exactly), contributing alerts with per-alert "Not a duplicate", soft delete behind a disclosure, and provenance (source label(s), `categorySource`, `alertCount`, `referenceId`).

### `/accounts`
Account cards: name, kind, institution, masked last 4, active state, **cycle spend** with its window label, statement/due day for cards. Add/edit form (name, kind, institution, last4, credit limit, statement day, due day). Deactivate/reactivate instead of delete. Cycle spend is computed per account: a credit card with a `statementDay` uses the statement cycle `[statementDay last month, statementDay this month)` clamped to short months; everything else uses the calendar month. Transfers and credits are excluded.

### `/sources`
Needs-review queue: true total from a `count()` aggregation, per-channel chips with counts (All / Gmail 1 / Gmail 2 / Phone SMS), 20 newest per page with cursor, message preview, amount/direction if the parser got that far, and three actions — **Add to ledger** (prefilled), **Dismiss**, **Ignore this sender**. Ignoring stores the exact From address in `ignoredSenders`, dismisses every pending message from it, writes an audit row, and is undoable from the collapsed "Ignored senders" list.

Also: Gmail connect/disconnect per inbox with live backfill progress; Phone SMS setup instructions (endpoint, sender regex, header) generated from the request origin; "Scheduled sync" panel showing the cron URL and whether `CRON_SECRET` is set; **Recent runs** table (when, source, fetched/new/merged/failed, error).

### `/sign-in`
Google popup sign-in → ID token → `POST /api/auth/session` → cookie → redirect to `/dashboard`. Any other Google account is refused by the server.

### `/api/health`
Returns an 8-hex SHA-256 **fingerprint** of `TOKEN_ENC_KEY`, `CRON_SECRET`, `SMS_WEBHOOK_SECRET` so a secret rotation can be verified without exposing values.

---

## 11. Jobs, schedulers and scripts

### Scheduled (production)

| Job | Trigger | Auth | Behaviour |
| --- | --- | --- | --- |
| Gmail sync | Vercel Cron `0 2 * * *` (07:30 IST), daily | `Authorization: Bearer $CRON_SECRET` (Vercel injects from project env) | `syncAllSources()`: each active Gmail source, one after another, each with its own `ingestRuns` receipt. Also advances a pending 12-month backfill. |
| Reparse | **Not scheduled** — manual only | same bearer secret | Replays pending alerts through the current parser; `?limit=` capped at 200. |

`/api/cron/sync` and `/api/cron/reparse` answer **503** when `CRON_SECRET` is unset and **401** on a wrong secret. There is no other scheduler; the Cloud Scheduler helper script exists but is not in use.

### Push (real time)

| Source | Trigger | Auth |
| --- | --- | --- |
| Phone SMS | every matching bank SMS, immediately | `x-webhook-secret` / bearer / HMAC signature |

### Manual / operational scripts

All are run against the live project by the owner (they load `.env.local`, strip quotes, force `NEXT_PUBLIC_USE_EMULATORS=false`, and delete emulator host vars):

| Script | Purpose | Write? |
| --- | --- | --- |
| `seed-emulator.ts` (`bun run seed`, `bun run seed:remote`) | Idempotently seed 16 categories + 3 starter accounts | yes |
| `set-owner-claim.ts` (`bun run owner-claim`) | Grant `owner: true` to `OWNER_EMAIL` and revoke refresh tokens | yes (Auth) |
| `rebuild-ledger.ts` | `--resume` continue backfill · `--rescan` re-walk 12 months with the current sender list · `--repair` drop rows/alerts the current parser rejects · `--relink` match stored rows to accounts that exist now, undo false card↔card pairs, re-pair, recompute · `--yes` full wipe of derived collections + backfill | yes, transactional per row |
| `sync-recurring-debits.ts` | Create `loan`/`insurance` categories if missing, upsert the two mandates, relabel every existing row they explain, recompute affected months. Dry run by default | with `--apply` |
| `setup-cloud-scheduler.sh` | Idempotent Cloud Scheduler job for the same cron URL | unused |

---

## 12. HTTP surface

| Method + path | Auth | Purpose |
| --- | --- | --- |
| `GET /` | — | Redirect to `/dashboard` |
| `GET /sign-in` | — | Sign-in page (redirects if already signed in) |
| `POST /api/auth/session` | Google ID token | Mint `__session` cookie after 4-condition check |
| `GET /api/auth/session` | session | Current session probe (401 if none) |
| `DELETE /api/auth/session` | session | Revoke refresh tokens, clear cookie |
| `GET /api/ingest/gmail/connect?source=&hint=` | session | Start OAuth (source id must match `gmail-[a-z0-9-]{1,32}`) |
| `GET /api/ingest/gmail/callback` | session + signed state | Exchange code, seal refresh token, freeze backfill |
| `POST /api/ingest/sms` | shared secret / HMAC | SMS ingest webhook |
| `GET /api/cron/sync` | bearer secret | Gmail sync tick |
| `GET /api/cron/reparse` | bearer secret | Parser replay |
| `GET /api/export?month=&categoryId=&accountId=&paymentMode=&q=` | session | CSV of the filtered month (≤1000 rows, UTF-8 BOM for Excel) |
| `GET /api/health` | none (fingerprints only) | Secret rotation check |

Server Actions (all `requireOwner()` first): `createTxnAction`, `updateTxnAction`, `deleteTxnAction`, `saveSplitsAction`, `unmergeAlertAction`, `recalcMonthAction`, `saveAccountAction`, `toggleAccountAction`, `syncNowAction`, `disconnectSourceAction`, `dismissAlertAction`, `ignoreSenderAction`, `restoreSenderAction`, `signOutAction`, `pingOwner`.

---

## 13. Security model

| Concern | Control |
| --- | --- |
| Browser data access | Firestore rules deny everything; all access via Admin SDK |
| Session | HttpOnly `__session` cookie, 5 days, `Secure` in prod, `SameSite=Lax`, revocation checked on every verify |
| Authorization | `OWNER_EMAIL` + `email_verified` + `owner === true` claim, checked in every action and handler |
| Gmail credential at rest | AES-256-GCM (`TOKEN_ENC_KEY`), iv+tag stored per token; unreadable key → source auto-disabled with an actionable message, not a crash |
| OAuth CSRF | `state` is a payload signed with SHA-256 keyed by `TOKEN_ENC_KEY`, valid 1 hour |
| Webhook / cron secrets | Constant-time compare (`timingSafeEqual`); absent secret → 503, wrong secret → 401 |
| Secret verification | `/api/health` exposes SHA-256 prefixes only |
| Transport | HTTPS on Vercel; OAuth redirect URI built from the request origin so it always matches the browser's origin |
| Input validation | Zod schemas on forms and webhook payloads; amount/date/split-sum checks in the write layer |
| Abuse limits | 1 MB Server Action body cap; cron/reparse bounded by alert count, scan cap and time budget |
| Audit | Every ledger mutation writes actor/action/before/after |

**Known security-adjacent gaps** (see §16): no rate limiting on the SMS webhook beyond the secret; account/category edits and alert dismissals write no audit row; the `users` and `idempotency` collections are dead declarations.

---

## 14. Configuration

Validated by Zod in `src/lib/env.ts`, lazily (never at import time, so `next build` works without secrets).

| Variable | Scope | Required? | Effect if missing |
| --- | --- | --- | --- |
| `FIREBASE_PROJECT_ID` | server | yes (default `artha-kosha-dev`) | wrong project |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | server | yes in prod (base64 or raw JSON) | Admin SDK calls fail |
| `OWNER_EMAIL` | server | yes | **every** session refused, loud error |
| `GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` | server | for Gmail | Connect button disabled, callback errors |
| `TOKEN_ENC_KEY` | server | for Gmail / OAuth state | ≥16 chars; must be identical across deploys |
| `SMS_WEBHOOK_SECRET` | server | for SMS | webhook returns 503 |
| `CRON_SECRET` | server | for cron | both cron routes return 503 |
| `NEXT_PUBLIC_FIREBASE_API_KEY` / `_AUTH_DOMAIN` / `_PROJECT_ID` / `_APP_ID` | browser | yes | sign-in impossible |
| `NEXT_PUBLIC_OWNER_EMAIL` | browser | cosmetic | — |
| `NEXT_PUBLIC_USE_EMULATORS` | both | must be `false` in prod | Admin SDK routed to a non-existent emulator |

`FIRESTORE_EMULATOR_HOST` / `FIREBASE_AUTH_EMULATOR_HOST` must be **absent** in production.

---

## 15. Operational procedures (summary)

| Situation | Procedure |
| --- | --- |
| Verify a secret rotation | Compare `/api/health` fingerprints with `sha256sum` of the local values; redeploy after any env change (env changes only apply to a new deployment) |
| Gmail sync stopped with `invalid_grant` | OAuth consent screen in *Testing* expires refresh tokens after 7 days — reconnect, and set the app to *In production* if it recurs |
| `TOKEN_ENC_KEY` rotated | Unavoidable: reconnect both inboxes; history is untouched |
| Parser improved | Run `/api/cron/reparse` until `complete: true`; for messages older than the queue, `rebuild-ledger.ts --rescan` (or `--repair` then `--rescan`) |
| Accounts added after rows were ingested | `rebuild-ledger.ts --relink` (re-links rows, undoes false card↔card pairs, re-pairs, recomputes months) |
| Monthly totals look wrong | Dashboard "Recalculate" (one month) or `recomputeMonth()` per month in a script |
| Backups | Nightly at 08:00 IST into the `backups` collection; download from `/sources`, or restore with `bun run restore --id <id> --apply --yes`; see `DEPLOYMENT.md` §Backups |
| Mandates changed | Edit and re-run `sync-recurring-debits.ts --apply` |
| Backfill is slow | Each sync invocation processes at most 40 messages per source; pressing "Sync now" repeatedly (or raising `maxMessages`) is the only acceleration |

---

## 16. Limits, constraints and known technical debt

### 16.1 Platform limits

1. **Cron is daily only** (Vercel Hobby). Worst-case email latency ~24 h. SMS is unaffected.
2. **60-second function cap** on cron routes; reparse is therefore bounded (100 changes / 1000 scanned / 45 s) and needs repeat calls.
3. **Backfill throughput is 40 messages per invocation per inbox** (`syncGmailSource` default `maxMessages`), while the backfill query covers 12 months. A fresh connect therefore fills in slowly at one cron call per day. (`DEPLOYMENT.md` says "over the next few hours"; the code does not do that unless Sync now is pressed repeatedly.)
4. **No index creation rights** for the project's service account (403). New query shapes must either use the 11 existing indexes or avoid queries entirely (compute ids → `getAll`). This has already caused one production 500.
5. **Serverless, stateless**: no in-process cache, no scheduled in-process work, no long jobs.

### 16.2 Data/model debt

1. **`users` and `idempotency` collections are declared but unused** — dead code / reserved placeholders. Remove or use.
2. ~~`BACKUP_BUCKET` is read by nothing and `IngestRun.kind` includes `"backup"` with no writer.~~ **Resolved 2026-12-06:** snapshots live in the `backups` collection (metadata) plus one `backups/{id}/chunks/{n}` document each; `/api/cron/backup` writes one daily with an `ingestRuns` receipt of kind `backup`, and `scripts/restore-backup.ts` restores it. The unused `BACKUP_BUCKET` variable is gone.
3. ~~**No account balances.**~~ **Resolved (V2 M3): balances are anchored — see §8.2 and §9.9.** `balanceAnchors` holds one signed balance per stated month per account, mirrored to `accounts.openingBalance*`; `stats_months.byAccount` carries the signed movement, so a balance is `anchor + movements` and the dashboard derives net worth from it.
4. ~~**Credit limit is stored but unused.**~~ **Resolved:** `Account.creditLimitPaise` drives the utilisation bar on `/accounts` and the dashboard Cards panel (`listAccountsWithSpend` → `utilisationBasisPoints`, warning threshold ≥ 80%).
5. **Audit coverage is uneven.** Ledger mutations, pairing, relabel and sender-ignore write `audit`; **account create/edit/deactivate, alert dismiss, and ignore-restore do not.**
6. **Stats can drift from ledger in one edge case:** `updateTxn` keeps existing `splits` while changing `amountPaise`, so editing the amount of a split row leaves `byCategory` summing to the old total. Recompute does not fix the underlying inconsistency because it recomputes from the same splits. (Flagged, not currently reachable by design intent — but reachable in the UI.)
7. **A split cannot be removed through the UI.** `saveSplitsAction` requires ≥2 lines that sum exactly, so once split there is no "unsplit" path.
8. ~~**No manual pair/unpair UI.**~~ **Resolved (V2 M3-T5):** `/ledger/[id]` links an unpaired row to a candidate leg and unlinks a pair; see §9.6.
9. **Dashboard reads 12 months of stats (`recentMonths(12, month)`) but renders 6** — 6 wasted point reads per render.
10. **`recomputeMonth` caps at 5000 rows per month**; a month larger than that would be silently truncated.

### 16.3 Feature debt

1. Merchant rules exist only as a side effect of the "remember" checkbox: **no UI to view, edit, disable or delete rules**, and no way to create one without saving a transaction.
2. Recurring mandates are **script-only**: no UI, no nav entry, and adding a mandate requires editing a TypeScript file.
3. Categories are **seed-only**: no create/rename/reorder/archive UI, no colour management; new categories require a script.
4. Review queue has no inline category creation, no bulk dismiss beyond "ignore sender", no keyboard-first flow.
5. No notifications of any kind (due-day reminders, mandate missed, sync failed, review backlog).
6. No recurring/expected-income view, no budgets, no savings target.
7. Export is CSV-only, one month at a time; there is **no import** (historical data can only come from Gmail backfill).
8. No month close / reconciliation state, no "all accounts accounted for" check.
9. Transfers are heuristic only; a missed pair inflates both inflow and outflow.

### 16.4 Quality debt

1. **Zero automated tests** (no test runner in `package.json`, no test files) and **no CI** (`.github` does not exist). Verification today is manual: `typecheck` + `lint` + `build`, plus throwaway live probes.
2. **Parser regressions are only detectable in production data** — the highest-risk area in the codebase (large regex surface, bank-template specific) is the least covered.
3. **No structured logging or metrics.** Diagnostics are `console.error`, `ingestRuns` rows and the audit collection.
4. **Browser verification of the deployed app is effectively blocked** for automated agents by Google popup sign-in; live checks have been done with server-side probes instead.

---

## 17. Release history (current state)

| Commit | Change |
| --- | --- |
| `ef8c6d7` | v1 baseline: M1–M3 — ledger CRUD + splits + soft delete, accounts with card cycles, seeded categories, dashboard, CSV export, Gmail/SMS ingest with dedupe and transfer pairing, review queue, recurring mandates, `/api/health` |
| `44eb8f7` | Phone forwarder's native payload accepted; deployment runbook |
| `dacef0a` | Tabular bank alerts parsed; mailboxes no longer read as UPI handles |
| `581e305` | Every bank alert domain queried; promo mail kept out |
| `6732310` | Debit cards added; pre-account rows re-linked |
| `bfea01f` | `auth/unauthorized-domain` documented |
| `9762a90` | Retailer marketing excluded |
| `695485d` | Cross-channel split of one payment stopped; contributing alerts shown |
| `5d895a5` | Survives a rotated `TOKEN_ENC_KEY` |
| `a1c2a2c` | Sync run timestamps to the minute; Vercel owns the schedule |
| `c929f38` | IDBI mandates labelled; review queue totals exact |
| `08c8e2c` | Existing category preserved by forms |
| `f905720` | Edit returns to the ledger, not back into its own form |
| `9b15df3` | Dashboard `?month=` navigation, real source state, exact pending count, card panel only for the current month |
| `87cefc6` | Reparse walks the whole queue |
| `e296c96` | Last-six-months strip |
| `d4414f8` | Trend window read by document id (fixes production 500 `FAILED_PRECONDITION`) |

Production status at the time of writing: deployed and working for the owner; dashboard renders the 6-month strip; `/api/cron/reparse` still unproven in production.

---

## 18. What remains (V2 candidate backlog)

Ordered by the value/effort ratio I would defend, with the evidence for each item and its dependencies. These are *candidates*; the TPM owns prioritisation.

### A. Credit-card utilisation
**Resolved.** `utilisationBasisPoints` is computed by `listAccountsWithSpend()` and rendered on both `/accounts` and the dashboard Cards panel; a card with no limit renders no gauge.
**What "done" looks like:** utilisation = cycle spend ÷ credit limit, a bar with a warning threshold, and the number on both `/accounts` and the dashboard Cards panel; handle "no limit set" explicitly.
**Dependencies:** none new — `listAccountsWithSpend()` already fetches the card's cycle spend in the same pass.
**Risk:** low. Purely presentational over existing data.

### B. Backups and restore
**Resolved 2026-12-06.** No object storage was added: a snapshot is Firestore-native, so it needs no new service and no new permissions. `src/lib/backup/writer.ts` streams every collection into NDJSON (one document per line, `Timestamp`/`GeoPoint`/`Reference`/bytes tagged by `codec.ts`) and splits it into `backups/{id}/chunks/{n}` documents; `prune.ts` keeps 7 dailies, 4 Sundays and 6 first-of-months under a 400 MB cap; `/api/cron/backup` (08:00 IST) writes it with an `ingestRuns` receipt of kind `backup`; `/api/backups/{id}/download` returns the file to the owner; `/sources` shows the last snapshot and warns when the last complete one is over 36 hours old; `/api/health` reports its age. `scripts/restore-backup.ts` restores it, and the emulator drill (wipe → restore → `recomputeMonth` matches the snapshot) runs in `tests/emulator/backup.test.ts`.

### C. Management UI for merchant rules and recurring mandates
**Missing:** merchant rules are created only by the "remember" checkbox on txn save/edit and are otherwise invisible; mandates are created only by `scripts/sync-recurring-debits.ts`, with hardcoded values in TypeScript.
**What "done" looks like:** a Settings/Rules area with (1) merchant rules list: token, category, account, hit count, last used, enable/disable, delete; (2) mandate CRUD: label, category, account, amount, tolerance %, day + day tolerance, sender pattern, payment mode, active; (3) preview of which existing rows a proposed mandate would match before saving; (4) both mutations write audit rows.
**Dependencies:** navigation currently has exactly four items (Dashboard/Ledger/Accounts/Sources) — this introduces a fifth surface.
**Risk:** medium — mandate edits change future categorisation, so the preview/impact step matters.

### D. Category management
**Missing:** 16 categories exist only because a seed script wrote them; there is no create/rename/reorder/archive UI, no colour editing, and no way to retire a category without a script.
**What "done" looks like:** category CRUD with `sortOrder`, colour, `kind` (which changes stats semantics — see §9.9), archive-not-delete, and a guard that a category referenced by rows cannot be deleted. Must preserve the rule that `kind: "transfer"` excludes a row from inflow/outflow.
**Dependencies:** none technically; product decision needed on whether the owner may create `transfer`/`investment` kinds (it changes the meaning of existing totals).
**Risk:** medium — `kind` is semantic, not cosmetic.

### E. Account balances and net worth
**Missing:** no balance field anywhere. Cycle spend is not a balance; there is no opening balance, no reconciliation, no net-worth view.
**What "done" looks like:** an anchor balance + as-of date per account, derived current balance (anchor ± ledger movements), liabilities aggregated separately from assets, and a net-worth figure with its as-of time. Explicitly decide how credit-card outstanding is derived (debits − credits − bill payments within a cycle).
**Dependencies:** needs a decision on where the anchor comes from (manual entry vs statement), and probably a "reconciliation" flow; interacts with transfer pairing (§9.6) because an unpaired transfer double-counts.
**Risk:** high — this is the first feature that requires the ledger to be *complete* rather than *useful*; pairing misses become visible errors.

**Implemented (V2 M3).** `balanceAnchors` holds one signed balance per stated month, mirrored to `accounts.openingBalance*`; `stats_months.byAccount` carries each account's signed movement, so a balance is anchor + movements and costs a handful of point reads. An anchor is always written at the start of an IST month; reconciling mid-month records the observed balance minus that month's already-recorded movement, and the difference against the previous derivation is stored in the `balance.reconcile` audit row rather than refused. Credit cards store the negative of the amount owed, so no view branches on account kind. Net worth is on the dashboard (`Σ balances`, split into assets and liabilities, `(partial)` and a no-anchor count when an active account is unanchored), and manual pair/unpair keeps unpaired transfers from showing up as spending (§9.6).

### F. Budgets and savings targets
**Missing:** nothing exists — no collection, no UI, no concept.
**What "done" looks like:** per-category and/or total monthly budget with progress vs `stats_months.byCategory`, carry-forward policy, and a savings target against net surplus. Must decide whether budgets are in paise per month, whether they apply to living outflow only (investments excluded), and what happens to split lines.
**Dependencies:** E is not strictly required; A/B/C/D are not required. Benefits from better category hygiene (D).
**Risk:** medium — mostly product definition, low technical risk.

### G. Test suite and CI
**Missing:** zero tests, no runner, no CI workflow, no fixtures. The parser (the highest-churn, highest-risk module) has no coverage.
**What "done" looks like:** a runner wired into `package.json`; **parser golden-file tests** from anonymised real alert bodies (one per bank template: HDFC, ICICI, Axis, RBL, SBI CBS/NACH, SBI Card, AU, Kotak, Amex, CRED, GPay, PhonePe, Paytm); dedupe/merge tests; `applyStats` delta property tests (add-then-remove equals zero); mandate matching window tests; a CI job running typecheck + lint + tests + build on every push.
**Dependencies:** the anonymised corpus is the real work — it must come from the owner's `rawAlerts` (bodies are already stored).
**Risk:** low technically, high value: it is the only thing that makes §A–F safe to iterate on.

### H. Ingestion robustness / throughput
**Missing:** 40 messages per invocation; daily cron; heuristic-only transfer pairing with a 20-candidate window; no dead-letter surface for repeated ingest failures; no alerting when a channel goes quiet.
**What "done" looks like:** a configurable per-run batch, a documented "catch up" path that does not require pressing a button 30 times, a failure count that surfaces on `/sources`, and a staleness indicator ("no mail from inbox 1 in 4 days") rather than only `lastError`.
**Dependencies:** none; interacts with the Hobby-plan cron limit (a Pro plan or an external scheduler would change the calculus).
**Risk:** medium.

### I. Operational leftovers (must be closed regardless of V2 scope)
1. **Run `/api/cron/reparse` once against production** and confirm `"complete": true` (never executed).
2. **UI gaps found during this review:** editing the amount of a split row desynchronises `byCategory`; a split cannot be unsplit; account and alert-dismiss actions write no audit row; "Recalculate" cannot repair a split inconsistency.
3. **Remove or use the dead `users` and `idempotency` collections.**
4. **Reconcile `DEPLOYMENT.md` with behaviour:** backfill throughput wording. (The `BACKUP_BUCKET` half is moot: the variable is gone and backups are Firestore-native.)
5. **Gmail OAuth publishing status:** an External app in *Testing* expires refresh tokens every 7 days; leaving it there is a recurring manual chore.

### J. Explicitly deferred (raise only if the owner asks)
Multi-user/household sharing · bank API / Account Aggregator integration · investment holdings and XIRR · tax reports · native mobile app · push/email notifications · PDF statements · receipt attachment storage · dark-mode and theming polish · i18n.

---

## 19. Suggested milestone shape for the TPM

A split that respects dependency order and keeps the system verifiable at each step:

| Milestone | Contents | Why in this order |
| --- | --- | --- |
| **V2-M1 — Confidence** | §18.G test suite + CI (parser golden files first), §18.I operational leftovers | Nothing else should ship before the parser and the stats maths are covered; it also makes every later milestone cheaper to verify. |
| **V2-M2 — Finish v1's promises** | §18.A credit-card utilisation, §18.B backups + restore drill | A is small and uses existing data; B closes a real data-safety hole and its restore drill proves the export path that later features (import/export) will reuse. |
| **V2-M3 — Owner control** | §18.C merchant-rule + mandate UI, §18.D category management | These remove "edit a TypeScript file to change behaviour", which is the biggest usability blocker today, and they improve categorisation quality that everything downstream depends on. |
| **V2-M4 — Truth about money** | §18.E balances and net worth, then §18.F budgets/savings target | E is the highest-risk item (it exposes pairing gaps) and F is only meaningful once balances and categories are trustworthy. |
| **V2-M5 — Ingestion at scale** | §18.H robustness/throughput | Revisit only after M1–M4, and only with a plan decision (stay on Hobby daily cron, or move to Pro/external scheduler). |

**Design constraints every V2 milestone inherits:** integer paise; IST-only date math; Admin SDK only with deny-all rules; no new composite index (compute ids → `getAll()` instead); every ledger mutation writes counters + audit atomically; `kind: "transfer"` rows never affect inflow/outflow; soft delete only.

---

## 20. Open questions for the TPM / owner

1. **Is multi-user ever in scope?** The entire auth and data model assumes one owner (`owner` claim, `OWNER_EMAIL`, no per-user scoping). Retrofitting it is not a V2-sized change.
2. **What is the "source of truth" for a balance** — a manual anchor, a monthly statement the owner types, or the ledger itself (which requires 100% ingest coverage)?
3. **Is ingest completeness a goal?** Balances/net worth only become correct if every account appears in alerts. Which accounts never send alerts (cash, some wallets)?
4. **Acceptable email latency:** is daily (07:30 IST) enough long-term, or is the Pro-plan quarter-hourly cron worth the cost?
5. **Retention:** how long should `rawAlerts` bodies (which contain bank message text) and `audit` history be kept, and where may backups live?
6. **Category semantics:** may the owner change a category's `kind` after rows reference it? Doing so silently changes historical inflow/outflow totals.
