# Jomma-MT — Re-audit and hardening report (2026-12-20)

**Scope:** Backend and frontend source review, targeted fixes, tests, production dependency audit, OpenAPI validation, and a read-only live database/readiness check.
**Database:** Existing local configuration was used without printing or changing credentials. MongoDB connectivity and required indexes were verified; no customer or accounting documents were read or modified during this check. Index metadata had previously been updated through `npm run db:indexes`.
**Assessment:** Improved and verified, but not production-certified. Outstanding operational, integration, and regulatory work remains listed below.

## Repository recovery

- Restored 21 project files removed by the latest backend commit, including package manifests, CI, docs, scripts, and `src/app.js`.
- Removed `.env.development.local` and `node_modules` from the current Git index while preserving the local environment file and installed dependency directory.
- The current commit (also referenced by the local `origin/main` tracking ref) contains the environment file in Git history. Rotate credentials from that file and coordinate repository-history cleanup; removing it from the current index does not erase prior commits. Its contents were not displayed or changed during this recovery.

## Current re-audit changes

- A follow-up production-readiness pass now treats incomplete Resend settings like an unavailable reset provider instead of aborting startup; the API starts without a reset-delivery startup warning, while password-reset requests return 503. Production CORS now requires at least one exact HTTPS origin and rejects paths/insecure origins. The frontend Vite development server now binds only to localhost by default; LAN exposure must be explicitly requested with the documented HTTPS setup. Public customer self-registration is disabled in production, matching the documented staff-provisioned onboarding model. Removed the tracked `Untitled-1.yaml` scratch file, which contained broad `git add .` and initial-repository commands rather than YAML.
- Password-reset requests now use indexed token lookup and endpoint-specific rate limits. Delivery failures remain generic to prevent account enumeration, are bounded by a timeout, and log only the request ID. Production can send localized reset emails directly through Resend or use a custom HTTPS webhook. Without a provider, startup warns and reset requests return an explicit 503 without revealing whether an account exists.
- Authentication now forwards database outages as server errors rather than reporting them as invalid sessions. Readiness checks ping MongoDB with a bounded timeout.
- Added query indexes for common paginated lists and dashboard queries; required-index verification now includes the reset-token index.
- Updated runtime constraints and deployment images/CI to supported Node.js releases. Frontend static assets now receive their own CSP and security headers in Nginx.
- Clarified the access-token expiry setting: `JWT_ACCESS_EXPIRES_IN` is unsupported and ignored; `ACCESS_TOKEN_MINUTES` controls the lifetime. Startup now warns if the unsupported variable is present.
- Updated password-reset API documentation and added regression tests for rate limits, delivery privacy, database errors, expiry configuration, and production reset-delivery requirements.
- The frontend dashboard loads role-authorized datasets together during initial load and refreshes targeted datasets for pagination/search changes.
- Added English and Spanish UI localization with a persistent language selector, browser-language fallback, locale-aware dates/currency, and `Accept-Language` hints for API requests. Spanish PDF receipts and password-reset delivery language hints are supported.
- Fixed localized child rendering to preserve React list keys and prevent the browser console warning observed during the sign-in smoke test.
- Admin-issued temporary passwords now require at least 7 characters and one letter, while retaining bcrypt's 72-byte limit; the creation form tells recipients to change it from Account Security after sign-in. Customer registration and user-selected password changes keep their existing stronger minimum.
- Dashboard KPI cards now use role-scoped server-side counts instead of counts from the first paginated page. Agent payout-ready figures distinguish recipient-side assignments from sender-side visibility; active-agent totals use filtered pagination counts.
- Reworked the role-scoped transfer summary to use parallel `countDocuments` queries instead of the failing grouped aggregation, retaining the complete transfer-status breakdown and agent assignment counts.
- Customer receipt search now runs server-side across reference/name/phone before pagination, and validates query types and lengths.
- The frontend API client now rejects successful HTML, malformed JSON, unexpected JSON envelopes and incomplete refresh responses instead of treating them as successful requests.
- The workspace sidebar navigation now scrolls independently on short viewports, supports an accessible desktop collapse/reopen toggle, and keeps its mobile drawer behavior. Creating a team member resets user pagination and reloads the team and active-agent counts so the new account is visible immediately.
- The frontend Docker build accepts `VITE_API_BASE_URL` as a build argument. Deployment docs now clarify that the included Nginx serves static assets only; same-origin deployments need an external `/api/v1` proxy. Added backend CI for install, syntax/import checks, tests and dependency audit.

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

- Latest backend `npm test`: 41 passed, 0 failed, 1 replica-set integration test skipped because `TEST_MONGODB_URI` was deliberately unset; no database was accessed. `npm run check` passed — syntax check for 66 JavaScript files and local import check for 67 files.
- Latest frontend `npm test`: 17 passed; `npm run lint` and `npm run build` passed. Vite's resolved development host is `127.0.0.1`.
- Full `npm audit`: 0 vulnerabilities reported for both packages.
- A prior same-day verification parsed the OpenAPI YAML and passed a read-only MongoDB connectivity/index check with `/health` returning ready. Those external checks were not repeated during this cleanup pass.
- Docker and Nginx executables are unavailable in this environment, so container configuration could not be validated with their native config/test commands.

## Remaining blockers — not certified for live operation

1. **Reset delivery:** configure and verify a production Resend sender domain/API key or a trusted HTTPS webhook to enable recovery. Without one, password-reset requests are unavailable. Delivery is not durable yet: retries, queueing, delivery monitoring and alerting remain to be implemented.
2. **Rate-limit deployment:** current rate limits use in-process storage; use a shared store for multiple API instances and validate proxy/IP configuration in the production topology.
3. **Integration and concurrency testing:** run the skipped transaction suite only against a disposable MongoDB replica set. Add broader endpoint-level tests for permissions, funding, assignment/reassignment, payout retries, concurrent reservations, receipts and reconciliation. Never point destructive integration tests at production data.
4. **Frontend integration:** run authenticated end-to-end flows against a staging API and verify responsive desktop/mobile behavior in real browsers; current frontend tests/build/lint do not prove all role/API combinations work in deployment.
   - Review remaining dynamic backend errors and content for complete Spanish coverage; unknown server-generated messages may remain in English.
5. **Container validation:** validate Docker builds, Nginx syntax, CSP compatibility, health checks and shutdown behavior in the actual deployment environment. The frontend image requires either a build-time API origin or an external same-origin `/api/v1` reverse-proxy route; validate this routing against the actual deployment.
6. **Security operations:** rotate the database, JWT and administrator credentials previously exposed in chat; add administrator 2FA and session/device management; complete independent security review, monitoring/alerting, incident response, encrypted backups and restore drills. `ADMI_*` bootstrap credentials are reapplied on every server start while configured, so changing the password in the app alone will not persist across restarts.
7. **Accounting acceptance:** reconcile opening balances and historical ledger treatment, validate funding evidence, rate governance, agent statements and ledger-to-wallet reconciliation with the accounting owner. Back up before any legacy payout-ledger migration.
8. **Payments and regulation:** the software records transfer and payout workflows but does not move money or connect to payment rails. Confirm applicable Spain and The Gambia licensing, partner, AML/KYC and consumer-protection requirements with qualified professionals before live use.
9. **Configuration:** `JWT_ACCESS_EXPIRES_IN` is not supported. Use `ACCESS_TOKEN_MINUTES`; the application emits a startup warning when the unsupported name is set.
10. **Independent acceptance:** perform operational, security and accounting reviews before handling real funds.

## Assessment

The earlier v1.7.0 work added balanced-ledger posting validation and stronger payout recipient confirmation. This re-audit adds authentication/readiness hardening, reset-flow privacy and production configuration checks, deployment/runtime updates, and frontend loading improvements. The available unit suites, frontend lint/build, dependency audits, OpenAPI parse, and live read-only readiness check pass. The system is **not production-certified**: end-to-end integration, durable reset delivery, distributed rate limiting, deployment validation, operational controls, accounting acceptance, and regulatory/independent reviews remain required. No audit can guarantee that every possible defect has been eliminated.
