// Isolated Phase 3 Emulator Test Server (port 4174)
// Strictly connects ONLY to local Firebase Auth (127.0.0.1:9098) and Firestore (127.0.0.1:8085) Emulators.
// Zero production database connections, zero external email delivery.

process.env.NODE_ENV = 'development';
process.env.SKIP_SERVER_START = 'true';
process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';

// Client Vite env vars for localhost browser emulator isolation
process.env.VITE_FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.VITE_FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.VITE_FIREBASE_EMULATOR_PROJECT_ID = 'demo-shikshantar-test';

// Strictly disable all external email providers & Turnstile production secrets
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
  const app = await createApp({ skipOutboxWorker: true });
  const PORT = Number(process.env.PHASE3_TEST_PORT || 4174);
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`PHASE3_TEST_SERVER_READY: http://127.0.0.1:${PORT} (project=${process.env.GCLOUD_PROJECT}, firestore=${process.env.FIRESTORE_EMULATOR_HOST}, auth=${process.env.FIREBASE_AUTH_EMULATOR_HOST})`);
  });
}

main().catch((err) => {
  console.error('Failed to start Phase 3 isolated test server:', err);
  process.exit(1);
});
