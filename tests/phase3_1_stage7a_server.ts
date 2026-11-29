// Ultra-lightweight Stage 7A Static Emulator Test Server (port 4174)
// Serves prebuilt /tmp/dist_e2e static assets via Express (skipVite: true -> ~50 MB RAM, zero Vite dev overhead)
// Strictly isolated to local Firebase Auth (127.0.0.1:9098) and Firestore (127.0.0.1:8085) Emulators.

import express from 'express';
import path from 'path';
import fs from 'fs';

process.env.NODE_ENV = 'development';
process.env.SKIP_SERVER_START = 'true';
process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';

// Disable all external email providers & production Turnstile secrets
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.SMTP_PASSWORD = '';
process.env.SMTP_HOST = '';
process.env.RESEND_API_KEY = '';
process.env.TURNSTILE_SECRET_KEY = '';
process.env.VITE_TURNSTILE_SITE_KEY = '';
process.env.VITE_EMAILJS_PUBLIC_KEY = '';
process.env.VITE_EMAILJS_SERVICE_ID = '';
process.env.VITE_EMAILJS_TEMPLATE_ID = '';

async function main() {
  const { createApp } = await import('../server.ts');
  const app = await createApp({ skipOutboxWorker: true, skipVite: true });
  const distDir = process.env.E2E_STATIC_DIST_DIR || '/tmp/dist_e2e';
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`Prebuilt static E2E bundle missing at ${indexHtml}`);
  }
  app.use(express.static(distDir));
  app.use(express.static(path.resolve(process.cwd(), 'public')));
  app.get('*', (_req, res) => {
    res.sendFile(indexHtml);
  });

  const PORT = Number(process.env.PHASE3_TEST_PORT || 4174);
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`STAGE7A_STATIC_SERVER_READY: http://127.0.0.1:${PORT} (dist=${distDir}, project=${process.env.GCLOUD_PROJECT})`);
  });
}

main().catch((err) => {
  console.error('Failed to start Stage 7A static test server:', err);
  process.exit(1);
});
