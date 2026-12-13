# Deploying Artha-Kosha

Everything runs on your own Firebase project plus a Vercel host. No databases,
queues or telemetry on any third-party SaaS.

## 1. Environment variables

Set exactly these on Vercel (Project → Settings → Environment Variables, all
Production **and** Preview unless noted).

| Name | Value | Notes |
| --- | --- | --- |
| `FIREBASE_PROJECT_ID` | `smartcar-17fdf` | plain |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | base64 of the service-account JSON | **Sensitive** |
| `OWNER_EMAIL` | `borkarswapnanshu@gmail.com` | plain |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | from Firebase web app config | public by design |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | `smartcar-17fdf.firebaseapp.com` | public |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | `smartcar-17fdf` | public |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | from Firebase web app config | public |
| `NEXT_PUBLIC_OWNER_EMAIL` | `borkarswapnanshu@gmail.com` | public |
| `NEXT_PUBLIC_USE_EMULATORS` | `false` | must be `false` |
| `GOOGLE_OAUTH_CLIENT_ID` | OAuth web client id | Sensitive |
| `GOOGLE_OAUTH_CLIENT_SECRET` | OAuth web client secret | **Sensitive** |
| `TOKEN_ENC_KEY` | same value as local | **Sensitive** — changing it invalidates stored Gmail tokens, see §1b |
| `SMS_WEBHOOK_SECRET` | same value as local | **Sensitive** |
| `CRON_SECRET` | same value as local | **Sensitive** |

Do **not** set `FIRESTORE_EMULATOR_HOST` or `FIREBASE_AUTH_EMULATOR_HOST` on
Vercel: either one being present routes the Admin SDK to a non-existent local
emulator.

Copy each value from `.env.local` (never commit that file). Locally the file is
already git-ignored.

### Free-tier limits (what "normal" looks like)

| Resource | Spark / Hobby allowance | This app |
| --- | --- | --- |
| Firestore reads | 50k/day | a dashboard render is ≈ 15–25 reads, a /sources render ≈ 40, a dismiss ≈ 1; a month recompute is one read per row |
| Firestore writes | 20k/day | a sync or edit is a handful; a backup run is the exception |
| Firestore storage | 1 GiB | under 60 MB including backups |
| Vercel cron | once a day | `/api/cron/sync` at 02:00 |
| Vercel function duration | 60 s | sync and reparse stop on their own 45 s budget first |

## 1b. Rotating a secret

Environment values are read once per process, so after changing any of them:
redeploy on Vercel (**env changes only apply to a new deployment**) and restart
`bun run dev` locally. Then check the three consumers below.

**`TOKEN_ENC_KEY`** is the only one that loses data. It decrypts the sealed
Gmail refresh token, so a new key makes every stored token permanently
unreadable. The app detects this and marks both inboxes `Not connected` with
`TOKEN_ENC_KEY changed, so the stored Gmail token can no longer be read.`
Recovery is a reconnect, not a repair:

1. `/sources` → **Connect Gmail** for each inbox. The callback seals a fresh
   refresh token with the new key and freezes a new 12-month backfill.
2. The backfill then proceeds one page per `/api/cron/sync` call.

Previously ingested alerts and rows are untouched — losing the token stops
future syncs, it does not erase the ledger.

**`CRON_SECRET`** is only checked by `/api/cron/sync` and `/api/cron/reparse`.
Vercel Cron reads the value from the project env on each invocation, so a
rotation only needs a redeploy. If you also run the optional Cloud Scheduler job
from §6, update its header too (read the value from the file, so the secret never
reaches shell history or a chat):

```bash
CRON=$(sed -n 's/^CRON_SECRET=//p' .env.local | tr -d '"')
gcloud scheduler jobs update http artha-kosha-sync \
  --project smartcar-17fdf --location us-central1 \
  --update-headers "Authorization=Bearer $CRON"
```

If that job does not exist yet (`gcloud scheduler jobs describe` fails), create
it with the command in §6 instead — until it exists nothing triggers the sync.

**`SMS_WEBHOOK_SECRET`** is only checked by `/api/ingest/sms`, so the phone app's
`{"x-webhook-secret":"…"}` header has to be edited to the new value and saved
with **Test** answering `{"ok":true,…}`.

### Proving Vercel and local agree

`GET /api/health` returns an 8-character SHA-256 fingerprint of each of the three
secrets. It is a fingerprint, not the secret: it proves two copies match without
shipping the value. Compare it with the local file:

```bash
for k in TOKEN_ENC_KEY CRON_SECRET SMS_WEBHOOK_SECRET; do
  v=$(sed -n "s/^$k=//p" .env.local | tr -d '"')
  printf '%-18s %s\n' "$k" "$(printf %s "$v" | sha256sum | cut -c1-8)"
done
```

A `null` in the response means that variable is not set on that environment; a
different fingerprint means the deployment is still running an old value or was
not redeployed after the change.

## 2. Google OAuth — register both redirect URIs

Google Cloud → APIs & Services → Credentials → your **Web** client →
Authorised redirect URIs. Each must match the origin the browser is on, exactly,
including port:

- `http://localhost:3100/api/ingest/gmail/callback` (local dev)
- `https://<your-project>.vercel.app/api/ingest/gmail/callback` (production)

The session cookie is scoped to one origin, so sign in on exactly the origin
Google returns to. In local development, open the app at
`http://localhost:3100` (not `127.0.0.1`, and not a proxy that rewrites the
`Host` header): the redirect URI above is built from the request host, so
visiting `127.0.0.1` sends Google a `localhost` return address and the callback
arrives without a session cookie. If you do need `127.0.0.1`, register that
URI too and use the same host throughout.

Also confirm on the OAuth consent screen that the scopes `gmail.readonly`,
`openid` and `email` are present, and that `borkarswapnanshu@gmail.com` is
listed as a test user.

Note that an External app left in **Testing** gets refresh tokens that expire
after 7 days. If Gmail sync stops with `invalid_grant` about a week after
connecting, that is this limit, not a bug: reconnect from /sources, and if it
recurs, set the consent screen's publishing status to **In production** (you
will see an "unverified app" warning when signing in, which is normal for a
restricted scope like `gmail.readonly` and safe to click through for your own
account).

## 2b. Firebase Auth — authorise the Vercel domain

`signInWithPopup` refuses any origin that is not listed in the Firebase project,
and the failure is a client-side `auth/unauthorized-domain` error before the page
ever reaches the server. Firebase only trusts `localhost` and
`<project>.firebaseapp.com` out of the box, so add every domain the app is served
from:

Firebase Console → **Authentication** → **Settings** → **Authorized domains** →
*Add domain*:

- `artha-kosha.vercel.app` (production)
- any Vercel preview alias you actually sign in on, e.g.
  `artha-kosha-git-main-<team>.vercel.app` (each preview URL is its own domain;
  there is no wildcard, so add the ones you use)

Do this once per Firebase project, not per deployment, and it takes effect
immediately — no redeploy needed.

## 3. Deploy on Vercel

1. Push this repo to GitHub (below), then Vercel → Add New → Project → import it.
2. Framework preset: **Next.js** (build `next build`, output `.next`). No
   `vercel.json` is needed.
3. Project → Settings → Functions → Region: **Mumbai (bom1)** — same city as the
   `asia-south1` Firestore database.
4. Add the environment variables from step 1, then deploy.
5. Add the Vercel redirect URI from step 2 to Google, then redeploy or just
   re-open /sources: environment changes only apply to a new deployment.
6. Open the deployment, sign in, and confirm /sources loads.

## 4. Push to GitHub

The repository is already initialised locally on `main` with one commit. It has
no remote yet:

```bash
# create an EMPTY repo on github.com (no README, no .gitignore), then:
git remote add origin https://github.com/<you>/artha-kosha.git
git push -u origin main
```

`git` will ask for a credential: use a fine-grained Personal Access Token
(GitHub → Settings → Developer settings → Tokens) with `Contents: read/write`
on that one repo, as the password. Or install the GitHub CLI and run
`gh auth login` once, then `gh repo create artha-kosha --private --source=. --push`.

## 5. Phone SMS forwarding (₹0)

**App:** [SMS to URL Forwarder](https://f-droid.org/packages/tech.bogomolov.incomingsmsgateway/)
by Konstantin Bogomolov — MIT, free, no account, no backend, no analytics. It
posts locally from the phone straight to your endpoint, so no SMS content
touches a third party. It cannot be on the Play Store (Google forbids
`RECEIVE_SMS` for this use case), so install it from F-Droid.

1. Install **F-Droid** (https://f-droid.org), then in F-Droid search
   *SMS to URL Forwarder* and install. If Play Protect warns, choose
   *Install anyway* — that warning is expected for every sideloaded SMS app.
2. Open the app, allow **SMS** permission and **notifications** (the `F`
   status-bar icon needs notifications on).
3. **+** → new forwarding rule:
   - **Sender**: tick *Sender is a regular expression*, then
     `(?i)hdfcbank|icici|axis|sbi|kotak|rbl|idfc|indusind|aubank|yesbank|niyo|cred|paytm|phonepe|gpay|amazonpay|amex`
     (bank sender IDs look like `VM-HDFCBK`, `AD-ICICIB`; the substring match
     handles the operator prefix).
   - **URL**: `https://<your-project>.vercel.app/api/ingest/sms`
   - **Payload**: leave the default —
     `{"from":"%from%","text":"%text%","sentStamp":%sentStamp%,"receivedStamp":%receivedStamp%,"sim":"%sim%"}`
     The endpoint understands this shape directly.
   - **Headers**: `{"x-webhook-secret":"<SMS_WEBHOOK_SECRET from .env.local>"}`
     (the app's built-in HMAC-SHA256 `X-Signature` option also works if you
     prefer a signature over a static header).
   - **Retries**: 10. **Chunked mode**: off (fixed-length is friendlier to
     hosts).
   - **Store failed messages**: on, so a dead network never loses an alert.
4. Tap **Test** — it should answer `{"ok":true,...}`. A real bank SMS then shows
   up in the ledger within seconds, with "last synced" moving on /sources.

### Make it survive Android 16

- Settings → Apps → SMS to URL Forwarder → **Battery** → *Unrestricted*
  (ASUS: also Mobile Manager → Auto-start manager → allow it).
- Settings → Apps → SMS to URL Forwarder → *Pause app activity if unused*: off.
- **Turn off RCS** in Google Messages (Settings → RCS chats → off). RCS
  messages never trigger the SMS broadcast, so a bank that switched you to RCS
  looks like "the app silently stopped".
- Keep the app's own **heartbeat** off unless you already run a monitor; it
  would be the only thing leaving your infrastructure.
- After a phone reboot, open the app once — the foreground-service icon should
  be back in the status bar.

## 6. Scheduled Gmail sync (₹0)

`vercel.json` declares the scheduler, so nothing has to be created by hand:

```json
{ "crons": [{ "path": "/api/cron/sync", "schedule": "0 2 * * *" }] }
```

Vercel sends `Authorization: Bearer $CRON_SECRET` from the project env on every
invocation, the same header `/api/cron/sync` already checks, so the route needs
no special case for it.

**The schedule is once a day because a Hobby project rejects anything more
frequent: a `*/15` expression fails the deployment itself.** On Pro, change the
expression to `*/15 * * * *` and new mail lands within the quarter hour. Without
an upgrade the alternative is Cloud Scheduler (3 free jobs per billing account)
pointed at the same URL:

The repository has that ready as a script (idempotent: it updates the job if it
already exists):

```bash
bash scripts/setup-cloud-scheduler.sh          # daily at 07:30 IST
bash scripts/setup-cloud-scheduler.sh --run    # ...and fire one tick now
```

Two things only you can do, because gcloud needs a browser and a billing
account: `gcloud auth login`, then enable billing on the project (Cloud
Scheduler includes 3 free jobs per billing account). Registration is not
needed: the job sends `Authorization: Bearer $CRON_SECRET` itself.

Run one tick by hand at any time:

```bash
CRON=$(sed -n 's/^CRON_SECRET=//p' .env.local | tr -d '"')
curl -s -H "Authorization: Bearer $CRON" https://arthakosha.vercel.app/api/cron/sync
```

`/api/cron/sync` also advances the 12-month Gmail backfill one page per call.
The backfill drains on a time budget, not "in a few hours": each call ingests
what fits its budget and stores a cursor, and the next call resumes from there.
A fresh connection therefore completes over several daily ticks; **Sync now**
on /sources repeats a tick on demand.

## 6b. Replaying alerts (reparse)

`GET /api/cron/reparse` replays the alerts still in the review queue through the
current parser (same bearer secret). Call it once after a parser change ships.
It only adds rows for messages you have not already decided on and never
rewrites an existing transaction.

`?limit=` counts **changed** alerts, not scanned ones: every call still walks
the unchanged prefix, and the cursor is per-call. Use `limit=10`. A request with
`limit=200` needs more pages than fit the 60-second function cap and returns
HTTP 504 `FUNCTION_INVOCATION_TIMEOUT` (measured 2026-12-03); `limit=1` and
`limit=10` both take roughly 20–30 s.

```bash
CRON=$(sed -n 's/^CRON_SECRET=//p' .env.local | head -n1 | tr -d '"')
curl -sS -m 90 -H "Authorization: Bearer $CRON" \
  "https://arthakosha.vercel.app/api/cron/reparse?limit=10"
```

The response ends with `complete`: `false` means the queue or the 45-second
budget outlasted the call, so run it again until it answers `true`.

**2026-12-03 — production queue drained.** The last call returned
`scanned: 862, changed: 12, created: 0, failed: 0, complete: true`. Across all
calls that day `changed` was 41, with no row created or altered: the queue held
marketing/OTP mail and already-posted alerts, so the replay rewrote parse
metadata only. Re-open this task only after a parser change.

## 7. Recurring mandates (IDBI home loan + attached insurance)

The EMI and the premium arrive as SBI NACH alerts that name no payee at all:
"your A/c XX9711 has a debit by NACH of Rs 56,259.00". No keyword can know
which is which, so the mapping is stored as a `recurringDebits` document:

| Label | Amount | Day (IST) | Category |
| --- | --- | --- | --- |
| IDBI Home Loan EMI | ₹56,259.00 | 10th | `loan` |
| IDBI Loan Insurance Premium | ₹1,084.00 | 10th | `insurance` |

Each rule carries `amountPaise`, `tolerancePercent`, `dayOfMonth` /
`dayTolerance`, `senderPattern` (`cbsalerts.sbi@` — the SBI CBS alert mailbox
only, so an SBI Card alert is never mistaken for the EMI) and the `label` that
becomes the ledger merchant.

**The amount is a window, not a fixed figure.** A floating home-loan rate moves
the EMI, so a match inside `tolerancePercent` is accepted and ingest adopts the
matched amount as the new expectation. A revision that lands outside the window
still reaches the ledger, just uncategorised — fix that row once, or widen the
rule, and the next month is automatic.

Repair or re-seed both mandates (dry run first; `--apply` writes):

```bash
bun --conditions react-server scripts/sync-recurring-debits.ts
bun --conditions react-server scripts/sync-recurring-debits.ts --apply
```

It creates the `loan` and `insurance` categories if missing, stores the rules,
relabels every existing row they explain and moves the month counters in the
same transaction. Safe to run twice.

## 8. Review queue

`/sources` shows the true pending total (a Firestore aggregation over
`parsed_incomplete` + `unparsed`), a per-channel split, and 20 newest messages
per page. Dismiss is one click and decrements the total. "Add to ledger" opens
the ledger form prefilled from the message (amount, direction, date, mode,
account) and links the alert when saved, so it leaves the queue.

"Ignore this sender" stores the exact From address in `ignoredSenders` and
dismisses every pending message from it — 279 Amazon Pay receipts are one
decision, not 279. Undo it from "Ignored senders" on the same page; new mail
from a muted sender is stamped `ignored` at ingest and never appears.

Ordering needs the two `rawAlerts` composite indexes in `firestore.indexes.json`
(`parseStatus + receivedAt desc`, and `sourceId + parseStatus + receivedAt desc`).
Deploy them once with `firebase deploy --only firestore:indexes`. With the index
in place a page reads 21 alerts, so the queue costs the same whether the backlog
is 20 messages or 8,000. Dismissing a message writes one document and
revalidates nothing: the row leaves the list in the browser, so clearing 200
messages costs about 200 reads and not 200 page renders. If the index is missing
the page still loads, but it walks the collection instead (capped at 200 rows)
and logs `the rawAlerts review index is not deployed` on every render. Keep that
warning out of the logs. The true totals come from Firestore count aggregations,
not the page length.

## 9. Backups

A snapshot lives in the same Firestore project, in the `backups` collection:
one metadata document plus a few `backups/{id}/chunks/{n}` documents, each
holding up to 800 KB of NDJSON (one document per line). No bucket, no service
account, no extra cost — Firestore's own storage quota covers it.

### Schedule

`vercel.json` adds `{ "path": "/api/cron/backup", "schedule": "30 2 * * *" }`
(08:00 IST, after the 07:30 sync). It checks `CRON_SECRET` like every other cron
route and writes an `ingestRuns` receipt of kind `backup`, so a failed night is
visible in **Recent runs** on `/sources`.

To take one right now: **Run backup now** on `/sources` (the button appears
with the stale-backup warning), or from the laptop:

```bash
bun run backup                # manual snapshot, then prune
bun run backup --weekly       # tag this one weekly
bun run backup --no-prune     # keep everything as it is
```

### Retention

Seven dailies, the newest snapshot of each of the last four Sundays, and the
newest of each of the last six first-of-months. Older snapshots are deleted,
chunks first. The newest snapshot is never deleted, even if it alone is over
the 400 MB cap. A `running` snapshot older than 24 hours (an interrupted run)
is removed with its chunks.

### Download

`/sources` → **Backups** → **Download**, or `/api/backups/<id>/download` while
signed in. The file is NDJSON: `wc -l artha-kosha-<id>.ndjson` counts the
documents. Over 50 MB the route returns 413 — restore in place instead.

**Keep one download in Google Drive.** The snapshot includes `sources` (the
sealed Gmail refresh tokens in encrypted form) and every transaction, so treat
the file as private. That Drive copy is the only backup that survives losing the
Firebase project itself.

### Restore

```bash
bun run restore --id <id>                                   # dry run: what the file holds
bun run restore --id <id> --apply --yes --replace \
    --collections txn,stats_months                          # write it
```

Rules:

- Without `--apply` nothing is written; `--apply` alone refuses without `--yes`.
- A collection that already holds documents refuses to be overwritten unless
  `--replace` is passed. Nothing is ever deleted: documents the snapshot does
  not contain stay where they are.
- After restoring `txn`, rebuild the month counters (`recomputeMonth` for each
  restored `yearMonth`) or the dashboard keeps the old totals.
- `--emulator` points both commands at the local emulator for a rehearsal.

### The drill (2026-12-06)

The restore path is exercised by `tests/emulator/backup.test.ts`: seed two
transactions, `recomputeMonth("2026-11")`, take a snapshot, wipe `txn` and
`stats_months`, restore, then compare. The restored `stats_months` document and
a fresh `recomputeMonth` both equal the snapshot — **passed**. Run it with
`bun run test:emulator` while the emulator is up.

### What the app says when something is wrong

| Message | Meaning | What to do |
| --- | --- | --- |
| `No backup yet.` | No snapshot has ever completed | **Run backup now**; check `CRON_SECRET` and that the cron is registered |
| `Last good backup was N days ago.` | The newest complete snapshot is over 36 hours old | **Run backup now**; then look at **Recent runs** for the failed nights |
| `status: partial` on the snapshot | The run stopped mid-way; `error` says where | The partial is restorable; the next night should be complete — investigate if it repeats |
| `/api/health` → `backup.ageHours` > 36 or `lastCompleteAt: null` | Same, for a monitor | Same as above |
| `N of the last 3 runs reported a failure.` | Sync or backup returned an error | Read **Recent runs**; Gmail `invalid_grant` means reconnect the inbox |
| `That backup is still running…` on download | The snapshot is being written | Wait for the run to finish |
| `…already holds N document(s); pass --replace` | Restore into a non-empty collection | Add `--replace` only when you mean to overwrite |

### Disaster recovery

| Situation | What to do |
| --- | --- |
| **Lost laptop** | Sign in at `https://arthakosha.vercel.app`; nothing to restore |
| **Bad bulk edit** (a whole month recategorised by mistake) | Download or identify the previous nightly snapshot, then `bun run restore --id <id> --apply --yes --replace --collections txn,stats_months`, then `recomputeMonth` for the affected months |
| **A collection lost or emptied** | Restore only that collection: `--collections txn` (omit `--replace` if it is empty) |
| **Rotated `TOKEN_ENC_KEY`** | Nothing to restore: the sealed Gmail tokens can no longer be read. Reconnect both inboxes; the ledger is untouched |
| **Firestore project deleted** | **Not recoverable from the app.** The `backups` collection lived in that project. Only the Drive download can be turned back into data (`bun run restore` needs the project, so re-create it, deploy, then import the NDJSON) |
| **Accidental delete of one transaction** | Not a backup case: deletion is soft, so set `deletedAt` back to `null` on that `txn` document (the `audit` row records what it was) |

## 10. When a balance looks wrong

A balance is `anchor + every movement since the anchor's month`, so a wrong
number has only three possible causes: a stale anchor, a missing or extra row,
or a transfer the pairing heuristic did not see.

1. **Reconcile that account.** `/accounts` → the account card → **Reconcile with
   a statement**, enter what the bank or card app shows today. This writes a new
   anchor at the start of this month and records the gap in a
   `balance.reconcile` audit row. Reconciling twice to the same amount is
   idempotent.
2. **If the gap is large or keeps recurring, look for unpaired transfers.**
   Open a suspicious row in `/ledger/[id]` and use **Link to a matching
   transfer**. A missing pair shows both legs as
   income and spending in the same month, which overstates both sides but leaves
   each account's `byAccount` movement correct.
3. **If a row is misattributed to the wrong account**, fix it with Edit on
   `/ledger/[id]` (the month counters follow the account change), then reconcile
   again.
4. **Only if the ledger itself is suspect** (a polluted import, a month whose
   counters disagree with its rows), re-run the relink pass:

   ```bash
   bun --conditions react-server scripts/rebuild-ledger.ts --relink
   ```

   It re-pairs equal-and-opposite rows and rebuilds the affected month counters;
   reconcile the account afterwards so the anchor reflects the cleaned ledger.

Never "fix" a balance by editing `accounts.openingBalancePaise` in the console:
the mirror and `balanceAnchors` would then disagree, and the next reconcile
overwrites the edit anyway.
