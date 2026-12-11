# Security Summary

**Reviewed Files**: 14 (`/server.ts`, `/firestore.rules`, `/firestore.indexes.json`, `/firebase-applet-config.json`, `/src/firebase.ts`, `/src/lib/backupExportEngine.ts`, `/src/lib/cashPaymentEngine.ts`, `/src/lib/feePolicyEngine.ts`, `/src/lib/nepalGradingEngine.ts`, `/src/lib/studentRemarksEngine.ts`, `/src/lib/familyBillingEngine.ts`, `/api/_lib/auth.ts`, `/api/_lib/feeGovernanceCrypto.ts`, `/api/_lib/feeReversalAllocator.ts`)
**Issues Resolved**: 0

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Three-Role Access Control & Primary Admin Tier | `firestore.rules`, `server.ts` | Enforces strictly three application roles (`admin`, `teacher`, `student`) with Primary Admin enforced as a verified authorization tier and single-use operation-bound SHA-256 approval tokens (`api/_lib/feeGovernanceCrypto.ts`). |
| Approval PIN & Secret Boundaries | `server.ts`, `api/_lib/feeGovernanceCrypto.ts` | Evaluates `FEE_APPROVAL_PIN` and salted `scrypt` PIN hashes exclusively on the server, failing closed (`HTTP 503`) if unconfigured and never exposing secrets in client bundles. |
| Student Privacy & IDOR Protection | `firestore.rules`, `server.ts`, `src/pages/Account.tsx` | Blocks student self-updates to financial/academic fields (`FIX-01`) and serves student fee ledgers through the authenticated, sanitized `/api/student/fee-ledger` endpoint (`FIX-05`). |
| Financial Integrity & Pool-Bounded Reversals | `src/lib/cashPaymentEngine.ts`, `api/_lib/feeReversalAllocator.ts` | Enforces integer NPR amounts, physical-cash-only conservation (`Cash Tendered = Amount Applied + Change Returned + Advance Created`), and pool-bounded multi-bill reversals with immutable audit logging. |
| One-Way Backup & Secret Scrubbing | `src/lib/backupExportEngine.ts`, `server.ts` | Strips passwords, PINs, hashes, tokens, and private keys before generating ExcelJS, JSON, or Google Sheets exports, keeping Google OAuth tokens in volatile memory only. |
