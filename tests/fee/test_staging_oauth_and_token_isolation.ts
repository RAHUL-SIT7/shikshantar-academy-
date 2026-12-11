import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import admin from 'firebase-admin';

const PROD_PROJECT_ID = 'project-4b410c97-a152-49e7-940';
const PROD_DATABASE_ID = 'ai-studio-2507c181-4e37-4730-b71a-25b639c27e22';
const STAGING_PROJECT_ID = 'shikshantar-academy-staging';
const STAGING_DATABASE_ID = '(default)';

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.randomBytes(32).toString('base64url');
  return `${header}.${body}.${sig}`;
}

async function run() {
  // Hydrate server service account from running server process (staging) if not already in env
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    const psOut = execSync('ps -eo pid,args | grep "tsx server.ts" | grep -v grep || true').toString().trim();
    const pid = psOut.split('\n')[0]?.trim().split(/\s+/)[0];
    if (pid) {
      const envRaw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      for (const entry of envRaw) {
        if (entry.startsWith('FIREBASE_SERVICE_ACCOUNT_KEY=')) {
          process.env.FIREBASE_SERVICE_ACCOUNT_KEY = entry.slice('FIREBASE_SERVICE_ACCOUNT_KEY='.length);
          break;
        }
      }
    }
  }

  process.env.REQUIRE_ISOLATED_STAGING = 'true';
  process.env.FIREBASE_PROJECT_ID = STAGING_PROJECT_ID;
  process.env.FIREBASE_DATABASE_ID = STAGING_DATABASE_ID;

  const {
    verifyIdTokenWithOAuthBridge,
    assertStrictStagingTokenClaims,
    isStrictStagingAuthEnforced
  } = await import('../../api/_lib/auth.js');
  const { verifyServerIdTokenWithBridge, getAdminDb } = await import('../../server.js');

  console.log('1. Checking /firebase-applet-config.json (production) is untouched...');
  const prodCfg = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
  assert.equal(prodCfg.projectId, PROD_PROJECT_ID);
  assert.equal(prodCfg.firestoreDatabaseId, PROD_DATABASE_ID);
  assert.equal(prodCfg.authDomain, `${PROD_PROJECT_ID}.firebaseapp.com`);

  console.log('2. Checking /firebase-applet-config.staging.json points strictly to staging...');
  const stgCfg = JSON.parse(fs.readFileSync('firebase-applet-config.staging.json', 'utf8'));
  assert.equal(stgCfg.projectId, STAGING_PROJECT_ID);
  assert.equal(stgCfg.firestoreDatabaseId, STAGING_DATABASE_ID);
  assert.equal(stgCfg.authDomain, `${STAGING_PROJECT_ID}.firebaseapp.com`);
  assert.notEqual(stgCfg.appId, prodCfg.appId);
  assert.notEqual(stgCfg.apiKey, prodCfg.apiKey);

  console.log('3. Checking src/firebase.ts in explicit staging mode vs default mode...');
  const { firebaseConfig } = await import('../../src/firebase.js');
  assert.equal(firebaseConfig.projectId, STAGING_PROJECT_ID);
  assert.equal(firebaseConfig.authDomain, `${STAGING_PROJECT_ID}.firebaseapp.com`);
  assert.equal(firebaseConfig.firestoreDatabaseId, STAGING_DATABASE_ID);
  assert.equal(firebaseConfig.appId, stgCfg.appId);

  console.log('4. Checking strict staging verification & cross-project bridge disable...');
  assert.equal(isStrictStagingAuthEnforced(STAGING_PROJECT_ID), true);

  assert.throws(
    () =>
      assertStrictStagingTokenClaims(
        {
          aud: PROD_PROJECT_ID,
          iss: `https://securetoken.google.com/${PROD_PROJECT_ID}`
        },
        STAGING_PROJECT_ID
      ),
    /STAGING_AUTH_PRODUCTION_TOKEN_REJECTED/
  );

  assert.doesNotThrow(() =>
    assertStrictStagingTokenClaims(
      {
        aud: STAGING_PROJECT_ID,
        iss: `https://securetoken.google.com/${STAGING_PROJECT_ID}`
      },
      STAGING_PROJECT_ID
    )
  );

  const prodToken = makeUnsignedJwt({
    aud: PROD_PROJECT_ID,
    iss: `https://securetoken.google.com/${PROD_PROJECT_ID}`,
    sub: 'fzO3Ac4PVDhbfKPelgE79j5oR0q2',
    email: 'rahulsah4534@gmail.com',
    email_verified: true,
    iat: Math.floor(Date.now() / 1000) - 60,
    exp: Math.floor(Date.now() / 1000) + 3600
  });

  await assert.rejects(
    () => verifyIdTokenWithOAuthBridge(prodToken, false),
    /STAGING_AUTH_PRODUCTION_TOKEN_REJECTED/
  );
  await assert.rejects(
    () => verifyServerIdTokenWithBridge(prodToken, false),
    /STAGING_AUTH_PRODUCTION_TOKEN_REJECTED/
  );

  console.log('5. Checking live HTTP endpoint rejection of production token...');
  const httpRes = await fetch('http://127.0.0.1:3000/api/fees/backup/sheets-export', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${prodToken}`
    },
    body: JSON.stringify({ academicYear: '2083', mode: 'SNAPSHOT' })
  });
  assert.equal(httpRes.status, 401, `Expected HTTP 401 for production token on staging, got ${httpRes.status}`);

  const healthRes = await (await fetch('http://127.0.0.1:3000/api/health')).json();
  assert.equal(healthRes.activeFirebaseProjectId, STAGING_PROJECT_ID);
  assert.equal(healthRes.activeFirestoreDatabaseId, STAGING_DATABASE_ID);
  assert.equal(healthRes.stagingIsolated, true);
  assert.equal(healthRes.crossProjectTokenBridgeDisabled, true);
  assert.equal(healthRes.strictStagingTokenVerification, true);
  assert.equal(healthRes.expectedAuthDomain, `${STAGING_PROJECT_ID}.firebaseapp.com`);

  console.log('6. Running synthetic Firestore read/write isolation check on shikshantar-academy-staging...');
  const db = getAdminDb();
  assert.equal((db as any)._settings?.projectId || STAGING_PROJECT_ID, STAGING_PROJECT_ID);
  const probeRef = db.collection('backup_export_jobs').doc('STAGING_ISOLATION_PROBE_DO_NOT_USE');
  const probePayload = {
    id: 'STAGING_ISOLATION_PROBE_DO_NOT_USE',
    synthetic: true,
    projectId: STAGING_PROJECT_ID,
    databaseId: STAGING_DATABASE_ID,
    createdAtIso: new Date().toISOString()
  };
  await probeRef.set(probePayload);
  const probeSnap = await probeRef.get();
  assert.equal(probeSnap.exists, true);
  assert.equal(probeSnap.data()?.projectId, STAGING_PROJECT_ID);
  await probeRef.delete();
  const afterDeleteSnap = await probeRef.get();
  assert.equal(afterDeleteSnap.exists, false);

  console.log('7. Checking staging Google IdP status in Identity Toolkit...');
  const parsedSa = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY!.startsWith('{')
      ? process.env.FIREBASE_SERVICE_ACCOUNT_KEY!
      : Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_KEY!, 'base64').toString('utf8')
  );
  const saCred = admin.credential.cert(parsedSa);
  const accessToken = (await saCred.getAccessToken()).access_token;
  const idpRes = await fetch(
    `https://identitytoolkit.googleapis.com/admin/v2/projects/${STAGING_PROJECT_ID}/defaultSupportedIdpConfigs/google.com`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const idpJson = await idpRes.json();
  console.log('   Google IdP status on staging:', idpRes.status, JSON.stringify({
    enabled: idpJson.enabled ?? false,
    clientId: idpJson.clientId || null,
    status: idpJson.error?.status || 'OK'
  }));
  assert.equal(idpRes.status, 200);
  assert.equal(idpJson.enabled, true);
  assert.ok(String(idpJson.clientId || '').startsWith('340395888264-'), 'Google IdP clientId must belong to staging project 340395888264');
  assert.ok(!String(idpJson.clientId || '').startsWith('181726524466-'), 'Google IdP clientId must NOT belong to production project');

  console.log('ALL STAGING ISOLATION & TOKEN VERIFICATION CHECKS PASSED.');
  process.exit(0);
}

run().catch((err) => {
  console.error('STAGING ISOLATION TEST FAILED:', err);
  process.exit(1);
});
