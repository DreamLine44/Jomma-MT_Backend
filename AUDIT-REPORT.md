# Jomma-MT — Re-audit and hardening report (updated 2026-12-22)

## Latest remediation continuation

- Session inventory now excludes sessions from older account token generations. Password changes mark all active session records revoked in the same database transaction, and account/session revocation paths disconnect the corresponding authenticated realtime sockets after the authoritative database change.
- Delivery-outbox payloads support a separate optional encryption key, key IDs, legacy ciphertext decryption, and configured previous-key fallback for rotation. Outbound requests carry stable delivery IDs as idempotency headers; delivery remains at-least-once and webhook consumers must deduplicate.
- Both `.gitignore` files now exclude local env files and common build/cache/log/key material while allowing example env templates. Verified that the backend `.env.development.local` still exists and is ignored; its contents were not read or modified.
- Removed user-facing toast messages for optional realtime connection failures; the failures remain visible in browser diagnostics while data refresh remains available.
- Latest verification: backend 179 tests passed and 2 MongoDB replica-set integration tests were skipped; backend syntax/import checks passed. Frontend 49 tests, lint, and production build passed.
- This is local code verification, not production certification. Replica-set behavior still needs `TEST_MONGODB_URI`; deployment topology, external delivery provider and receiver behavior, secret rotation/history cleanup, backups/restore drills, monitoring, accounting acceptance, and applicable payment/compliance approvals remain operational or business prerequisites.

## 2026-12-23 audit continuation

- Corrected administrator-created transfers to remain pending until an administrator explicitly approves them, while keeping agent reservations and approval notifications intact.
- Made explicit refreshes and realtime-triggered fetches bypass stale in-flight GET responses. Per-resource request sequencing prevents an unrelated refresh from discarding valid results or leaving the initial workspace load stuck.
- Removed periodic REST fallback polling in favor of authenticated WebSocket activity updates, enabled realtime by default in sample configuration, and corrected the local frontend/backend realtime overrides that had explicitly disabled it. WebSocket failures are logged without adding UI noise; manual Refresh remains available.
- Expanded realtime activity keys and recipient routing so funding confirmation/disputes/cancellations, wallet adjustments, transfer status changes, payouts, and affected users' notifications refresh the relevant records, balances, ledger, and audit history.
- Prevented wallet funding confirmation and adjustments from overflowing the wallet accounting version, without changing balances or creating partial financial records.
- Regression suites passed: frontend 43 tests across 10 files; backend 167 unit tests; frontend lint/build; backend syntax and import checks; both project diffs pass `git diff --check`.
- Replica-set integration behavior and deployment WebSocket support still require `TEST_MONGODB_URI` and the target deployment environment; neither is verified by local unit tests.

## 2026-12-22 latest verification

- The backend full unit suite passed: 163 tests. Backend syntax and local-import checks passed.
- Backend dependency audit and frontend production-dependency audit each reported zero vulnerabilities.
- Added configurable `API_RATE_LIMIT` with a default of 3,000 requests per client IP per 15 minutes, preserving stricter endpoint-specific authentication limits.
- Corrected the frontend README to describe the implemented two-factor authentication and session management.
- Frontend lint and production build had passed during the immediately preceding UI changes. The latest full frontend test attempt passed 40 tests but Vitest could not start the i18n test worker because of worker-startup timeouts; frontend tests are not claimed as fully green in this run.
- No replica-set integration run was possible because `TEST_MONGODB_URI` is unset. No live database was accessed. The local backend `.env.development.local` was preserved.

## 2026-12-22 remediation status

- Aligned administrator-issued temporary passwords to the stronger 12-character account-password baseline and updated validators, tests, README, and OpenAPI.
- Added validated `TRUST_PROXY_HOPS` configuration to production and non-production startup, replacing fixed one-hop proxy assumptions.
- Added proxy-hop and temporary-password regression coverage and added the replica-set integration runner to backend CI.
- Final local verification passed: 136 unit tests, JavaScript syntax/import checks, and production dependency audit.
- The live replica-set integration test remains skipped until `TEST_MONGODB_URI` is supplied to CI or a disposable local replica set.

## 2026-12-22 extended remediation status

- Added per-session refresh-token records, session inventory, individual revocation, and revoke-all-session controls.
- Added TOTP setup/enable/disable/login verification plus one-time recovery codes.
- Added an AES-256-GCM encrypted password-reset and notification delivery outbox with bounded exponential retry and failed-attempt handling.
- Added scheduled scripts for delivery outbox processing and audit-log retention.
- Added `NOTIFICATION_WEBHOOK_URL`, `AUDIT_LOG_RETENTION_DAYS`, and documentation for scheduled operational jobs.
- Added replica-set rollback and concurrent increment integration scenarios; both require `TEST_MONGODB_URI`.
- Final local verification passed: 138 unit tests, JavaScript syntax/import checks, and production dependency audit.

**Scope:** Backend and frontend source review, targeted fixes, tests, production dependency audit, OpenAPI validation, and follow-up remediation verification. The live database/readiness check below was performed on 2026-12-20, not during the 2026-12-21 code changes.
**Database:** During the 2026-12-20 check, existing local configuration was used without printing or changing credentials. MongoDB connectivity and required indexes were verified; no customer or accounting documents were read or modified. Index metadata had previously been updated through `npm run db:indexes`. No live database was accessed during the 2026-12-21 remediation verification.
**Assessment:** Improved and verified, but not production-certified. Outstanding operational, integration, and regulatory work remains listed below.

## Repository recovery

- Restored 21 project files removed by the latest backend commit, including package manifests, CI, docs, scripts, and `src/app.js`.
- Removed `.env.development.local` and `node_modules` from the current Git index while preserving the local environment file and installed dependency directory.
- The current commit (also referenced by the local `origin/main` tracking ref) contains the environment file in Git history. Rotate credentials from that file and coordinate repository-history cleanup; removing it from the current index does not erase prior commits. Its contents were not displayed or changed during this recovery.

## Current re-audit changes

- A follow-up production-readiness pass now treats incomplete Resend settings like an unavailable reset provider instead of aborting startup; the API starts without a reset-delivery startup warning, while password-reset requests return 503. Production CORS now requires at least one exact HTTPS origin and rejects paths/insecure origins. The frontend Vite development server now binds only to localhost by default; LAN exposure must be explicitly requested with the documented HTTPS setup. Public customer self-registration is disabled in production, matching the documented staff-provisioned onboarding model. Removed the tracked `Untitled-1.yaml` scratch file, which contained broad `git add .` and initial-repository commands rather than YAML.
- Password-reset requests use indexed token lookup and endpoint-specific rate limits. Delivery failures remain generic to prevent account enumeration, are bounded by a timeout, and log only the request ID. Production can send localized reset emails directly through Resend or use a custom HTTPS webhook. Without a provider, startup succeeds and reset requests return an explicit 503 without revealing whether an account exists.
- Authentication now forwards database outages as server errors rather than reporting them as invalid sessions. Readiness checks ping MongoDB with a bounded timeout.
- Added query indexes for common paginated lists and dashboard queries; required-index verification now includes the reset-token index.
- Updated runtime constraints and deployment images/CI to supported Node.js releases. Frontend static assets now receive their own CSP and security headers in Nginx.
- Clarified the access-token expiry setting: `JWT_ACCESS_EXPIRES_IN` is unsupported and ignored; `ACCESS_TOKEN_MINUTES` controls the lifetime. Startup now warns if the unsupported variable is present.
- Updated password-reset API documentation and added regression tests for rate limits, delivery privacy, database errors, expiry configuration, and production reset-delivery requirements.
- The frontend dashboard loads role-authorized datasets together during initial load and refreshes targeted datasets for pagination/search changes.
- Added English and Spanish UI localization with a persistent language selector, browser-language fallback, locale-aware dates/currency, and `Accept-Language` hints for API requests. Spanish PDF receipts and password-reset delivery language hints are supported.
- Fixed localized child rendering to preserve React list keys and prevent the browser console warning observed during the sign-in smoke test.
- Admin-issued temporary passwords now require at least 12 Unicode characters and one letter, while retaining bcrypt's 72-byte limit; the creation form tells recipients to change it from Account Security after sign-in. Customer registration and user-selected password changes keep the same strong minimum.
- Dashboard KPI cards now use role-scoped server-side counts instead of counts from the first paginated page. Agent payout-ready figures distinguish recipient-side assignments from sender-side visibility; active-agent totals use filtered pagination counts.
- Reworked the role-scoped transfer summary to use parallel `countDocuments` queries instead of the failing grouped aggregation, retaining the complete transfer-status breakdown and agent assignment counts.
- Customer receipt search now runs server-side across reference/name/phone before pagination, and validates query types and lengths.
- The frontend API client now rejects successful HTML, malformed JSON, unexpected JSON envelopes and incomplete refresh responses instead of treating them as successful requests.
- The workspace sidebar navigation now scrolls independently on short viewports, supports an accessible desktop collapse/reopen toggle, and keeps its mobile drawer behavior. Creating a team member resets user pagination and reloads the team and active-agent counts so the new account is visible immediately.
- Confirmed the team onboarding model: administrators create pending member accounts with an initial password; members can sign in and change their password while pending, but operational access remains blocked until administrator approval. Legacy invitation acceptance remains available for accounts created by the previous invitation flow.
- Enforced the OpenAPI-required `Idempotency-Key` for transfer, funding and wallet-adjustment creation and added regression tests for missing keys.
- The frontend Docker build accepts `VITE_API_BASE_URL` as a build argument. Deployment docs now clarify that the included Nginx serves static assets only; same-origin deployments need an external `/api/v1` proxy. Added backend CI for install, syntax/import checks, tests and dependency audit.
- Transfer creators can no longer approve or reject their own pending transfers; the UI also hides those actions from the creator.
- Customer receipt search/download now excludes transfers cancelled before approval. Previously approved transfers retain receipt eligibility if later cancelled.
- Exchange rates older than `EXCHANGE_RATE_MAX_AGE_HOURS` (24 hours by default) are rejected for lookups and new transfers. Rate history now marks active but stale rates so the UI does not present them as usable.
- Super Admin environment credentials now use a stored one-way fingerprint: on first upgrade, the current pair is pinned without overwriting existing account credentials; a later change to either `ADMI_EMAIL` or `ADMI_PASSWORD` rotates the Super Admin login, revokes sessions/reset tokens and writes an audit event. Routine restarts do not overwrite app-managed password changes. Super Admin display names are managed in the authenticated profile, not by an environment variable.
- Notifications are paginated, while unread badges/counts use the complete server-side unread total rather than the visible page. The customer in-progress metric includes on-hold transfers.
- Transfers held during processing preserve and restore their prior state, and cannot be cancelled while held. Transfer and funding idempotent retries replay the original record before checking mutable agent eligibility.
- Admin member creation confirms the initial password before submission. Help text directs members to change that password through Account Security.
- Fixed the confirmed 500 error for Agent member creation. Mongoose rejected multi-document wallet creation inside a MongoDB session because `ordered: true` was missing. The wallets are now created in the same transaction with ordered insertion; isolated local reproduction now returns 201/PENDING.
- Unsupported characters in generated PDF receipts are shown using explicit Unicode code-point notation rather than silently disappearing. This preserves character identity but is not full Unicode font rendering.
- Transfer history is filterable by status and creation-date range and sortable by priority, date, reference, sent amount, payout amount or status. The same validated, role-scoped, personal-archive-aware query and ordering drive the active list and CSV/PDF exports; PDF reports are capped at 500 records.
- Customers can export receipt-eligible history separately. Agents can export only transfers where they are assigned recipient-side or sender-side agents; customers remain limited to their own transfers, and administrators need `TRANSFERS_READ`. CSV values use exact minor-unit amounts, include record counts and sent/payout totals grouped by currency (never mixed-currency totals), are protected against spreadsheet formula injection, and are served with private/no-store caching.
- Individual approved-transfer PDFs remain available to the submitting customer and participating agents; the UI offers them only when the transfer is eligible. Admins with transfer-read access can also download them. Receipts download directly as PDFs from the corresponding transaction or payout row; filtered transaction records can be downloaded as CSV or as a bounded, landscape PDF report.
- Production rate limits now use atomic fixed-window buckets in shared MongoDB storage, so multiple API replicas share counters. Startup automatically creates and verifies the rate-limit TTL index when needed; the DB user needs index-creation privilege on first setup. Tests retain the in-memory store. Validate the existing one-hop proxy/IP configuration against the actual ingress before deployment.

## Changes made in v1.7.0

### 1. Centralized and validated ledger posting
- Added `src/services/ledgerService.js`; all funding, adjustment, reservation, reservation-release and payout ledger writes now go through this service.
- Added `src/utils/ledger.js` to validate every posting before it is written.
- A posting must contain at least two lines, use one currency, use only allowed ledger accounts, identify the owner of every agent-wallet line, use safe integer minor units, contain exactly one positive debit or credit per line, and have equal debit and credit totals.
- Debit and credit totals are compared with `BigInt`, avoiding floating-point rounding during the balance check.
- Added an enum for supported ledger entry types.
- Added a unique compound index on `{ transactionId, account, currency }` to prevent duplicate account lines inside a ledger transaction.
- Startup now verifies this index. The index setup script checks for duplicate historical ledger lines before replacing the old non-unique index; it stops and reports examples rather than deleting or silently altering historical ledger records.

### 2. Stronger payout checks
- Payout now requires a unique `Idempotency-Key` header.
- The recipient name and phone must be submitted by the agent and match the live transfer details before payout is recorded. Name matching ignores case and surrounding spaces; phone matching ignores spaces, parentheses, periods and hyphens.
- A retry of an already-paid transfer is returned only after the submitted recipient details match the transfer and the same idempotency key is supplied.
- This is a manual cross-check against the transfer record. It is not identity verification, an OTP, or a collection PIN.

### 3. Agent status and financial-operation concurrency
- Funding confirmation, funding dispute, transfer acceptance and payout now write-lock the active agent record inside the same database transaction.
- Reassignment locks both the newly selected agent and the previously assigned agent before moving the wallet reservation.
- Cancellation locks the assigned agent before releasing a reservation.
- These writes serialize important agent status changes with financial activity, reducing the chance that an agent is suspended while a concurrent operation is still changing their financial workload.

### 4. Permission and request hardening
- Admin transfer and funding permission checks now safely handle missing or malformed permission arrays rather than throwing an unhandled runtime error.
- Non-administrator users can no longer silently submit a `sourceAgentId` that the API ignores; the API explicitly rejects the unauthorized field.
- Updated OpenAPI payout schema to require recipient details and the idempotency header.

### 5. Tests and documentation
- Added unit tests for balanced ledger validation, invalid ledger lines and recipient detail matching.
- Updated package version, changelog, README and OpenAPI version to 1.7.0.

## English and Spanish support

- The sign-in and application UI provide English/Spanish selection, persist the preference, and fall back to the browser's Spanish preference when no selection exists.
- Dates and currency use locale-aware formatting. API requests send `Accept-Language`; Spanish PDF receipts and password-reset webhook language hints are supported.
- Unrecognized backend-generated error text may still appear in English. API field names and status codes remain language-independent.

## Verification performed

- 2026-12-21 latest backend `npm test`: 79 passed, 0 failed, 1 replica-set integration test skipped because `TEST_MONGODB_URI` was unset; no database was accessed. `npm run check` passed — syntax check for 75 JavaScript files and local import check for 76 files.
- 2026-12-21 latest frontend `npm test`: 19 passed; `npm run lint` and `npm run build` passed. Vite's resolved development host is `127.0.0.1`.
- OpenAPI YAML parsed successfully after documenting the transaction filters and CSV export.
- Latest backend dependency audit and frontend production-dependency audit: 0 vulnerabilities each (2026-12-22).
- OpenAPI parsing and the read-only MongoDB connectivity/index check with `/health` returning ready were performed on 2026-12-20; those external checks were not repeated during this follow-up.
- Docker and Nginx executables are unavailable in this environment, so container configuration could not be validated with their native config/test commands.

## Remaining blockers — not certified for live operation

1. **Reset delivery operations:** configure and verify a production Resend sender domain/API key or trusted HTTPS webhook. The encrypted delivery outbox provides durable queued retries; schedule its worker and monitor delivery failures before relying on password recovery.
2. **Database/proxy deployment:** application indexes and the rate-limit TTL index are now created automatically at API startup. Duplicate ledger records intentionally block unsafe unique-index creation and require manual reconciliation. Set `TRUST_PROXY_HOPS` from the verified ingress/load-balancer topology; incorrect proxy trust can cause requests to be grouped by the wrong IP or allow clients to influence rate-limit identity.
3. **Integration and concurrency testing:** run the skipped transaction suite only against a disposable MongoDB replica set. Add broader endpoint-level tests for permissions, funding, assignment/reassignment, payout retries, concurrent reservations, receipts and reconciliation. Never point destructive integration tests at production data.
4. **Frontend integration:** run authenticated end-to-end flows against a staging API and verify responsive desktop/mobile behavior in real browsers; current frontend tests/build/lint do not prove all role/API combinations work in deployment.
   - Review remaining dynamic backend errors and content for complete Spanish coverage; unknown server-generated messages may remain in English.
5. **Container validation:** validate Docker builds, Nginx syntax, CSP compatibility, health checks and shutdown behavior in the actual deployment environment. The frontend image requires either a build-time API origin or an external same-origin `/api/v1` reverse-proxy route; validate this routing against the actual deployment.
6. **Security operations:** rotate database, JWT and administrator credentials that were committed or otherwise exposed, and coordinate repository-history cleanup; complete independent security review, monitoring/alerting, incident response, encrypted backups and restore drills. Two-factor authentication and session/device management are implemented, but should be included in the independent acceptance review. Keep the Railway `ADMI_EMAIL`/`ADMI_PASSWORD` pair private; changing either after the initial baseline rotates the Super Admin login at next deployment. Ensure only trusted operators can edit deployment variables.
7. **Accounting acceptance:** reconcile opening balances and historical ledger treatment, validate funding evidence, rate governance, agent statements and ledger-to-wallet reconciliation with the accounting owner. Back up before any legacy payout-ledger migration.
8. **Payments and regulation:** the software records transfer and payout workflows but does not move money or connect to payment rails. Confirm applicable Spain and The Gambia licensing, partner, AML/KYC and consumer-protection requirements with qualified professionals before live use.
9. **Configuration:** `JWT_ACCESS_EXPIRES_IN` is not supported. Use `ACCESS_TOKEN_MINUTES`; the application emits a startup warning when the unsupported name is set.
10. **Independent acceptance:** perform operational, security and accounting reviews before handling real funds.
11. **Beneficiary identity:** a beneficiary is currently stored as transfer contact details, not as an authenticated user linked to the transfer. Direct beneficiary sign-in/download needs a verified account-linking or one-time-code workflow; do not grant access based on a transfer reference alone.

## Assessment

The earlier v1.7.0 work added balanced-ledger posting validation and stronger payout recipient confirmation. This re-audit adds authentication/readiness hardening, reset-flow privacy and production configuration checks, deployment/runtime updates, frontend loading improvements, and the 2026-12-21 financial workflow, receipt/rate freshness, transaction history/archive, and shared rate-limit remediations listed above. Backend unit tests, backend syntax/import checks, and both dependency audits pass; frontend lint/build passed in the preceding UI verification, while the latest frontend test run was incomplete due to a Vitest worker-startup timeout. The replica-set integration suite and live readiness check were not run during this pass. The system is **not production-certified**: endpoint-level integration, deployment configuration, proxy/IP validation, operational controls, accounting acceptance, and regulatory/independent reviews remain required. No audit can guarantee that every possible defect has been eliminated.
