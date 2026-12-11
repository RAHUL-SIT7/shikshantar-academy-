#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# SHIKSHANTAR ACADEMY ERP — HARDENED PHASE 9 CLOUD STAGING RUNNER
# Enforces strict production isolation (fail-closed) and executes against
# an explicitly verified separate Firebase Cloud Staging Project.
# ==============================================================================

PROD_PROJECT_ID="project-4b410c97-a152-49e7-940"
PROD_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"

STAGING_PROJECT_ID="${1:-${STAGING_PROJECT_ID:-}}"
STAGING_DATABASE_ID="${2:-${STAGING_DATABASE_ID:-(default)}}"

if [ -z "$STAGING_PROJECT_ID" ]; then
  echo "ABORT: Missing staging Project ID."
  echo "Usage: bash scripts/run_phase9_cloud_staging.sh <STAGING_PROJECT_ID> [STAGING_DATABASE_ID]"
  exit 1
fi

# 1. Hard Reject Protected Production Project ID & Database ID
if [ "$STAGING_PROJECT_ID" = "$PROD_PROJECT_ID" ]; then
  echo "FATAL ABORT: STAGING_PROJECT_ID ($STAGING_PROJECT_ID) matches protected production project ($PROD_PROJECT_ID)!"
  exit 1
fi

if [ "$STAGING_DATABASE_ID" = "$PROD_DATABASE_ID" ]; then
  echo "FATAL ABORT: STAGING_DATABASE_ID ($STAGING_DATABASE_ID) matches protected production database ($PROD_DATABASE_ID)!"
  exit 1
fi

echo "[PASS] Guard 1: Target project ($STAGING_PROJECT_ID) and database ($STAGING_DATABASE_ID) are strictly distinct from production."

# 2. Enforce Fail-Closed Staging Environment Variables (Never Fall Back to firebase-applet-config.json)
export REQUIRE_ISOLATED_STAGING="true"
export FIREBASE_PROJECT_ID="$STAGING_PROJECT_ID"
export STAGING_FIREBASE_PROJECT_ID="$STAGING_PROJECT_ID"
export FIREBASE_DATABASE_ID="$STAGING_DATABASE_ID"
export STAGING_FIREBASE_DATABASE_ID="$STAGING_DATABASE_ID"

# 2b. If FIREBASE_SERVICE_ACCOUNT_KEY is configured in environment secrets, materialize ephemeral /tmp key for firebase-tools
if [ -n "${FIREBASE_SERVICE_ACCOUNT_KEY:-}" ] && [ -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ]; then
  EPHEMERAL_SA_PATH="/tmp/shikshantar_staging_sa.json"
  node -e '
    const fs = require("fs");
    const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT_KEY || "").trim();
    const jsonText = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(jsonText);
    if (parsed.project_id === "project-4b410c97-a152-49e7-940") {
      console.error("FATAL ABORT: Service account belongs to protected production project!");
      process.exit(1);
    }
    fs.writeFileSync("/tmp/shikshantar_staging_sa.json", JSON.stringify(parsed), { mode: 0o600 });
  '
  export GOOGLE_APPLICATION_CREDENTIALS="$EPHEMERAL_SA_PATH"
fi

# 3. Verify Firebase CLI Authentication & Confirm Staging Project Exists in Account
echo "[INFO] Verifying Firebase CLI authentication and staging project visibility..."
if ! PROJECT_LIST_OUTPUT="$(npx firebase-tools projects:list 2>&1)"; then
  echo "FATAL ABORT: Firebase CLI is not authenticated. Refusing to proceed or fall back."
  exit 1
fi

if ! echo "$PROJECT_LIST_OUTPUT" | grep -q "$STAGING_PROJECT_ID"; then
  echo "FATAL ABORT: Staging project '$STAGING_PROJECT_ID' was not found in authenticated Firebase CLI projects list."
  exit 1
fi

echo "[PASS] Guard 2: Firebase CLI authenticated and '$STAGING_PROJECT_ID' verified in cloud project list."

# 4. Require Explicit Service Account or Staging Admin Credentials for Node Execution (Never Fall Back to Production ADC)
if [ -z "${FIREBASE_SERVICE_ACCOUNT_KEY:-}" ] && [ -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ]; then
  echo "FATAL ABORT: Neither FIREBASE_SERVICE_ACCOUNT_KEY nor GOOGLE_APPLICATION_CREDENTIALS is set for staging project '$STAGING_PROJECT_ID'. Refusing to fall back to container default credentials."
  exit 1
fi

echo "[PASS] Guard 3: Explicit staging credentials present."

# 5. Deploy Firestore Security Rules and Composite Indexes to Staging Project ONLY
echo "[INFO] Deploying firestore.rules and firestore.indexes.json exclusively to staging project '$STAGING_PROJECT_ID'..."
npx firebase-tools deploy --only firestore:rules,firestore:indexes --project "$STAGING_PROJECT_ID"
echo "[PASS] Firestore Rules and Composite Indexes deployed to '$STAGING_PROJECT_ID'."

# 6. Execute Synthetic Financial & 15-Tab Backup Parity Verification via tsx
echo "[INFO] Running synthetic financial workflow and 15-tab backup parity verification..."
npx tsx tests/fee/test_fee_e2e_lifecycle_and_security.ts
npx tsx tests/fee/test_google_sheets_backup_formatting_and_parity.ts

echo "[PASS] Phase 9 cloud staging deployment and verification completed for '$STAGING_PROJECT_ID'."
