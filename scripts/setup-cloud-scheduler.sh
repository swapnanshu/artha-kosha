#!/usr/bin/env bash
# Creates or updates the Cloud Scheduler job that calls /api/cron/sync once a
# day. It is a second trigger next to Vercel's own cron (vercel.json): either
# one is enough, and running both is harmless because a sync is idempotent.
#
#   bash scripts/setup-cloud-scheduler.sh          # create or update the job
#   bash scripts/setup-cloud-scheduler.sh --run    # ...and fire one tick now
#
# What only you can do, because it needs a browser and a billing account:
#   gcloud auth login
#   # and billing enabled on the project (3 free jobs per billing account)
#
# Overridable: GCP_PROJECT, GCP_REGION, SCHEDULE, TIMEZONE, TARGET_URL.
# The secret is read from CRON_SECRET or .env.local and is never printed.
set -euo pipefail

PROJECT="${GCP_PROJECT:-}"
if [ -z "$PROJECT" ] && [ -f .env.local ]; then
  PROJECT="$(sed -n 's/^FIREBASE_PROJECT_ID=//p' .env.local | head -n1 | tr -d '"' | tr -d "'")"
fi
PROJECT="${PROJECT:-artha-kosha}"
REGION="${GCP_REGION:-asia-south1}"
JOB="${JOB_NAME:-artha-kosha-daily-sync}"
SCHEDULE="${SCHEDULE:-30 7 * * *}"
TIMEZONE="${TIMEZONE:-Asia/Kolkata}"
TARGET_URL="${TARGET_URL:-https://arthakosha.vercel.app/api/cron/sync}"
RUN_NOW=0
[ "${1:-}" = "--run" ] && RUN_NOW=1

# Git Bash cannot run gcloud.cmd (it rewrites its own path), but the Python
# entry point that the wrapper calls works from any shell.
SDK="${LOCALAPPDATA:-}/Google/Cloud SDK/google-cloud-sdk"
GCLOUD_PY=""
[ -n "${LOCALAPPDATA:-}" ] && [ -f "$SDK/lib/gcloud.py" ] && GCLOUD_PY="$SDK/lib/gcloud.py"

gcloud_run() {
  if [ -n "$GCLOUD_PY" ] && command -v python >/dev/null 2>&1; then
    python "$GCLOUD_PY" "$@"
  elif command -v gcloud >/dev/null 2>&1; then
    gcloud "$@"
  else
    echo "gcloud not found. Install it, then open a new terminal:" >&2
    echo "  winget install --id Google.CloudSDK --exact" >&2
    exit 1
  fi
}

if [ -z "$(gcloud_run auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | head -n1)" ]; then
  echo "No active gcloud account, so nothing can be created yet." >&2
  echo "Run: gcloud auth login" >&2
  exit 1
fi

SECRET="${CRON_SECRET:-}"
if [ -z "$SECRET" ] && [ -f .env.local ]; then
  SECRET="$(sed -n 's/^CRON_SECRET=//p' .env.local | head -n1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
fi
if [ -z "$SECRET" ]; then
  echo "CRON_SECRET is empty in the environment and absent from .env.local." >&2
  echo "The route returns 503 without it, so there is nothing to schedule yet." >&2
  exit 1
fi

echo "project   $PROJECT"
echo "region    $REGION"
echo "schedule  $SCHEDULE ($TIMEZONE)"
echo "target    $TARGET_URL"
echo ""

gcloud_run config set project "$PROJECT" >/dev/null
gcloud_run services enable cloudscheduler.googleapis.com --project "$PROJECT" >/dev/null

# The job stores the header; its logs show the header name, not the token.
if gcloud_run scheduler jobs describe "$JOB" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud_run scheduler jobs update http "$JOB" \
    --location "$REGION" --project "$PROJECT" \
    --schedule "$SCHEDULE" --time-zone "$TIMEZONE" \
    --uri "$TARGET_URL" --http-method GET \
    --headers "Authorization=Bearer $SECRET" \
    --description "Artha-Kosha Gmail sync (idempotent, also run by Vercel Cron)"
  echo "updated $JOB"
else
  gcloud_run scheduler jobs create http "$JOB" \
    --location "$REGION" --project "$PROJECT" \
    --schedule "$SCHEDULE" --time-zone "$TIMEZONE" \
    --uri "$TARGET_URL" --http-method GET \
    --headers "Authorization=Bearer $SECRET" \
    --description "Artha-Kosha Gmail sync (idempotent, also run by Vercel Cron)"
  echo "created $JOB"
fi

if [ "$RUN_NOW" = "1" ]; then
  gcloud_run scheduler jobs run "$JOB" --location "$REGION" --project "$PROJECT"
  echo "triggered once; check Vercel logs for the 200"
fi
