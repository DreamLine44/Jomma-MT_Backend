# Jomma-MT — Backend

Jomma-MT is a backend-first remittance transfer and agent wallet accounting system. It records customer transfer requests, agent wallet funding confirmations, transfer assignment/reservations, payout records, ledger entries and audit history. It does **not** move money, hold customer funds, connect to banks, or represent a payment processor.

## Technology
- Node.js 22.12+ (or 24+), Express 4, MongoDB/Mongoose
- JavaScript (CommonJS, modern Node runtime)
- JWT access tokens and rotating opaque refresh tokens
- bcrypt password hashing, Helmet, CORS allowlist, rate limits
- MongoDB transactions (replica set required)

## Setup
1. Install Node.js 22.12+ (or 24+) and MongoDB configured as a replica set (or supported sharded cluster). The application refuses to start against a standalone MongoDB server because its financial workflows require multi-document transactions.
2. Copy `.env.example` to `.env` (or provide variables from the deployment environment) and set a unique random access and refresh secret (32+ characters each), MongoDB URI, and allowed frontend origins. `EXCHANGE_RATE_MAX_AGE_HOURS` defaults to 24 and controls how long a manually configured rate remains usable. Password-reset delivery is optional: configure both `RESEND_API_KEY` and `PASSWORD_RESET_FROM_EMAIL`, or a custom HTTPS `PASSWORD_RESET_WEBHOOK_URL`, to enable it. With no provider or only one Resend setting, the production API starts normally, but password-reset requests return `503 PASSWORD_RESET_UNAVAILABLE`. For Resend, the sender address must belong to a domain verified with Resend. Optional `DELIVERY_ENCRYPTION_KEY` separates at-rest outbox encryption from JWT secrets; use a random value of at least 32 characters. During rotation, set `DELIVERY_ENCRYPTION_PREVIOUS_KEYS` to semicolon-separated prior keys until all pending deliveries encrypted with them have drained. If pending records were encrypted before a dedicated key was introduced, include the former `JWT_REFRESH_SECRET` there as well. Without a dedicated key, the refresh JWT secret remains the backward-compatible encryption key. Outbound delivery is at-least-once: webhook receivers should deduplicate using the `Idempotency-Key` header (and `X-Delivery-Id` for webhook deliveries). Shell variables take precedence. The startup loader also supports `.env.local`, `.env.<NODE_ENV>` and `.env.<NODE_ENV>.local`; never commit environment files.
3. Install: `npm ci` for repeatable deployment installs. The committed lockfile is the source of truth.
4. Start the API. It automatically creates and verifies required database indexes; `npm run db:indexes` remains available for controlled maintenance or troubleshooting. See the [owner-friendly database index guide](./DATABASE-INDEXES-GUIDE.md).
5. Create the first Super Admin: `npm run seed:admin -- "Your Name" admin@example.com "A-Strong-Password-Here"`. Alternatively, set `ADMI_EMAIL` and `ADMI_PASSWORD` for first setup. The environment name is not used; the Super Admin can set their display name in Account Security.
6. Start: `npm run dev`; production: `npm start`.
7. Readiness check: `GET /health` pings MongoDB and returns `503` when the database is disconnected or unavailable; `GET /health/live` checks only that the API process is running.

The server is containerized with the included `Dockerfile`. Inject production secrets through the runtime environment or a secret manager; do not bake secrets into the image.

Never commit `.env`. Keep database backups encrypted and test restores. Production MongoDB must support transactions. The API intentionally fails financial transactions if MongoDB transactions are unavailable; do not replace them with non-atomic writes.

## Deploy this service on Railway

This backend is prepared as a separate Railway service using the repository-root `Dockerfile`; no Railway project is created and no deployment is performed by this repository.

**Credential hygiene:** a prior backend commit included the local environment file. Do not reuse credentials from that file for production. Rotate the MongoDB credential and any JWT/admin secrets it contained; removing the file from the current Git index does not remove it from commit history.

1. Create a Railway service from this backend repository and use the repository root as its root directory. Railway detects the capitalized `Dockerfile`. Do not set a fixed `PORT`; the server reads Railway's injected port.
2. Before deploying, add these service variables in Railway:
   - `NODE_ENV=production`
   - `MONGODB_URI`: a MongoDB replica-set or supported sharded-cluster URI. MongoDB Atlas is suitable when network access permits this Railway service.
   - `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`: different, cryptographically random values of at least 32 characters each.
   - Optional password-reset delivery: configure `RESEND_API_KEY` and `PASSWORD_RESET_FROM_EMAIL` after creating a Resend API key and verifying its sender domain. Alternatively, `PASSWORD_RESET_WEBHOOK_URL` may point to a trusted HTTPS webhook that accepts the documented reset payload. Without a provider, or if only one Resend setting is present, the API still starts but password-reset requests return `503 PASSWORD_RESET_UNAVAILABLE`.
   - `ADMI_EMAIL` and `ADMI_PASSWORD`: keep these private in Railway as the initial Super Admin setup and emergency credential-rotation pair. Use a password with at least 12 Unicode characters and no more than 72 UTF-8 bytes. On a database that already has a Super Admin but has not yet recorded a rotation baseline, the first startup records the current pair without changing account credentials; after that, changing either variable and redeploying updates the Super Admin email/password, revokes all sessions and reset tokens, and records an audit event. The account name is never read from environment variables. App-managed password changes are not reset on routine restarts when the pair is unchanged.
   - `CORS_ORIGINS`: set this to the exact HTTPS frontend origin, such as `https://your-frontend.up.railway.app` (no trailing slash, path, wildcard, or local HTTP origins). Production startup always includes the current `https://jmma-mt-frontend.vercel.app` frontend origin; additional HTTPS origins may be comma-separated.
   - Optional receipt branding: `BUSINESS_NAME`, `BUSINESS_PHONE`, and `BUSINESS_ADDRESS`.
3. Ensure the MongoDB deployment is reachable from Railway. Do not use a standalone MongoDB server: startup verifies transaction-capable topology and required unique indexes. For index setup or the optional Railway pre-deploy command, see the [owner-friendly database index guide](./DATABASE-INDEXES-GUIDE.md). Back up an existing database before changing indexes; setup stops if duplicate ledger lines prevent the required unique index.
4. In the Railway service settings, configure the HTTP healthcheck path as `/health` and allow up to 300 seconds for startup. This endpoint checks database readiness; `/health/live` checks only that the process is alive.
5. Generate a public HTTPS domain for the backend. After deployment, verify `https://<backend-domain>/health/live` and `https://<backend-domain>/health`; the latter must return ready/connected.
6. Deploy the frontend as a separate Railway service, then add its exact HTTPS origin to this backend's `CORS_ORIGINS` and redeploy the backend.

**Emergency Super Admin rotation:** on an existing database, deploy this rotation-capable version once with the current `ADMI_EMAIL` and `ADMI_PASSWORD` unchanged. Startup records a protected fingerprint and deliberately leaves the existing login untouched. Then change both values in Railway and redeploy the backend; startup applies the new email/password, revokes prior sessions and reset tokens, and audits the rotation. The old login will no longer work. Do not remove the two credential variables if you want to retain this recovery path. Remove `ADMI_NAME`; it is not used. If a rotation fails because the new email is already registered or the variables are invalid, startup stops rather than silently accepting a partial change.

Rate-limit counters are shared through MongoDB, so multiple API replicas use the same fixed-window buckets. The general API limit defaults to `API_RATE_LIMIT=3000` requests per client IP per 15 minutes; tune it to the expected concurrent workspace users because background refreshes share the client IP's limit. Login, password-reset, invitation, refresh, and two-factor endpoints keep separate stricter limits. Startup automatically creates and verifies application indexes and the `rate_limit_buckets` TTL index if needed; the MongoDB account needs index-creation permission on first startup. Controlled historical migrations remain available through `npm run db:indexes`. Set `TRUST_PROXY_HOPS` to the actual trusted proxy hop count (default `1` in production and `0` outside production) and validate the ingress/load-balancer topology so client IP limits cannot be bypassed or incorrectly shared. Do not put database credentials, JWT secrets, or admin passwords in source files or Docker build arguments. Because this service requires MongoDB transactions, keep an external replica-set database and tested backups; a platform-provided database is not suitable unless its topology and transaction support are verified.

## Financial rules
- Funding records are separate from customer transfers. A funding record does not affect wallet spendable balance until the agent confirms it.
- Disputed funding stays unavailable until resolved by an authorized process.
- Configured exchange rates expire for new transfers after `EXCHANGE_RATE_MAX_AGE_HOURS` (24 hours by default); publish a fresh rate before it expires.
- Administrator-created transfers must select an active payout agent with enough available funds; creation reserves the funds and makes the transfer available for that agent to confirm. Customer- and agent-created requests stay pending until an administrator assigns an agent and approves the transfer.
- Assignment reserves payout funds atomically. A pending transfer remains `PENDING_APPROVAL` until an administrator approves it; an approved transfer becomes `ASSIGNED`. Reassignment releases the old agent's reservation and reserves the new agent's balance in the same transaction, removing the transfer from the old agent's assignment list.
- The recipient-side agent must confirm an assigned transfer before recording payout. Confirmation commits the reserved amount out of the agent's available/reserved balance and posts a balanced ledger movement; payout then verifies recipient details and marks the transfer paid without debiting the wallet a second time.
- Cancellation is allowed only before agent confirmation. It releases any eligible reservation and records matching ledger lines; processing, paid and cancelled transfers cannot be cancelled.
- Each user can privately archive paid, rejected or cancelled transfers and mark any visible transfer important. These personal markers are separately stored and audited; they never alter the financial transfer or ledger records. API startup creates the required unique archive-state index automatically.
- Super Admin and appropriately permissioned Admin users can make reasoned CREDIT/DEBIT adjustments to an agent’s available balance. Every adjustment is immutable, idempotency-aware, audited and paired with balanced ledger entries; reserved funds cannot be adjusted directly.
- Each ledger transaction uses debit/credit lines in the same currency. Ledger entries are not exposed through mutation endpoints.
- Sender-side agents are recorded separately from recipient-side assigned agents. Both can download an eligible transfer's PDF receipt; the customer account that submitted it can also download it. The receipt shows sender/recipient details, reference, both agents, amounts, exchange rate, admin-approval and agent-confirmation timestamps, dates and current status.
- Receipt PDFs honor `Accept-Language: es` for Spanish labels and preserve Spanish accents; characters unavailable in the built-in WinAnsi font are shown as explicit Unicode code points rather than silently removed.
- Password reset is sent directly through Resend when `RESEND_API_KEY` and `PASSWORD_RESET_FROM_EMAIL` are configured. Email text is localized using the `Accept-Language` hint. A custom webhook remains available as an alternative and receives the same `language` hint (`en` or `es`).
- Amounts are stored as integer minor units. EUR, GBP and GMD are kept in separate wallets.
- Administrators manage configured exchange-rate records. Customers and agents use the latest active rate; only a Super Admin or an Admin explicitly granted `TRANSFERS_OVERRIDE_PRICING` can override the rate or payout amount; every override requires a reason. The applied values are snapshotted when the transfer is created. Automatic rate feeds are not included.

## Roles
- `SUPER_ADMIN`: unrestricted administration.
- `ADMIN`: access is restricted by the stored route-group permissions (`USERS_READ/WRITE`, `WALLETS_READ/FUND/ADJUST`, `TRANSFERS_READ/CREATE/APPROVE/ASSIGN/OVERRIDE_PRICING/CANCEL`, `LEDGER_READ`, `AUDIT_READ`, `RATES_READ/WRITE`, and `BUSINESS_SETTINGS_WRITE`). Super Admin grants these permissions. Review the permission matrix whenever a route is added or changed.
- `AGENT`: sees own assigned/sender-side transfers, own wallet funding and wallet summaries, wallet ledger history and paid-out transfer history; confirms/disputes funding; accepts and pays assigned transfers. Can download eligible receipts for transfers where they are a participating agent.
- `CUSTOMER`: creates transfer requests and sees only their own requests.

## API overview
Base path: `/api/v1`
- `POST /auth/register` (development only; disabled in production), `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/profile`, `POST /auth/change-password`
- `POST /users`, `GET /users`, `PATCH /users/:id` (pending member details), `POST /users/:id/invitation`, `PATCH /users/:id/status`, `PATCH /users/:id/permissions`
- `POST /auth/invitations/accept`
- `GET /wallets/mine`, `GET /wallets/summary`, `GET /wallets/agents/:agentId`, `GET /wallets/agents/:agentId/adjustments`, `POST /wallets/agents/:agentId/adjustments`
- `POST /wallets/fundings`, `GET /wallets/fundings`, `POST /wallets/fundings/:id/confirm`, `/dispute`, `/cancel`
- `POST /transfers` (admins, customers and sender-side agents), `GET /transfers`, `GET /transfers/summary`, `GET /transfers/export` (download filtered CSV; `scope=payouts` exports paid records), `GET /transfers/export/pdf` (download a filtered PDF report), `GET /transfers/my/receipts` (supports search, filters and sorting), `GET /transfers/:id`, `GET /transfers/:id/receipt` (download individual PDF), `POST /transfers/:id/approve`, `/reject`, `/assign`, `/accept`, `/hold`, `/release-hold`, `/cancel`
- `GET /payments/mine` (agent's paid transfers), `POST /payments/transfers/:transferId/payout`, `GET /payments` (administrators)
- `GET /ledger/mine` (agent's own wallet ledger history)
- `GET /ledger`, `GET /ledger/reconcile`, `GET /ledger/wallet-check/:agentId`
- `GET /audit-logs`, `GET /notifications`, `PATCH /notifications/:id/read`

Use `Authorization: Bearer <accessToken>`. Refresh requires `userId` and the 96-character opaque `refreshToken` in the body; refresh tokens expire after `REFRESH_TOKEN_DAYS` and rotate on use. Payout requires `recipientConfirmed: true`. This is a simple agent confirmation that the recipient details have been checked against the transfer; no OTP, collection PIN, SMS code or external identity service is used. The receipt is a reference document only and never authorizes or proves payout by itself.

Every authenticated user, including a pending member, can edit their own display name from Account Security; profile changes are audited. Administrators create team accounts with an initial password of at least twelve Unicode characters including a letter (maximum 72 UTF-8 bytes). Members change that password from Account Security using the stronger account-password policy, and only that change activates the account. Pending members cannot access operational data or functions until activation. Share initial passwords through a trusted channel. Pending accounts can also use password recovery for a lost initial password; the reset preserves pending status until the member completes the activation password change. Agent wallets are created in the same database transaction as the pending agent account. Team & Access includes a separately paginated pending-activation queue where authorized administrators can edit contact details, reset initial passwords, resend unaccepted invitations, or cancel pending accounts. Edits are audited and cannot change passwords or roles after activation. Invitation acceptance and resend remain available for legacy invitation records.

## Important limitations before live financial use
This repository is an improved development foundation, not a certified production remittance platform. The following must be completed and independently tested before real payouts:
1. Complete an independent role/permission review and add integration tests for every Admin route and permission combination.
2. Set the receipt branding in the admin **Business Profile** page and test PDF downloads from the actual agent/customer clients. Settings are persisted in MongoDB, audited, and applied to individual receipt PDFs. The optional `BUSINESS_NAME`, `BUSINESS_PHONE` and `BUSINESS_ADDRESS` environment variables are only used as initial defaults until the profile is saved.
3. The funding dispute decision workflow (reopen/cancel), notification and audit trail are implemented. Evidence attachments and a richer dispute case-management workflow are not included.
4. Transfer creation, wallet-funding creation, wallet adjustments and payouts require a unique `Idempotency-Key` (up to 120 characters) to make retries safe. Other state transitions use conditional state checks and return conflict responses on repeats; add replay semantics only where the client workflow requires them.
5. Add automated integration tests for funding, assignment, reassignment, cancellation, payout, duplicate payout, insufficient balance, ledger balance and transaction rollback.
6. Review ledger account semantics and reconcile wallet snapshots against the ledger as part of deployment acceptance. Existing v1.3 payout ledger rows using `PAYOUT_CLEARING` need a controlled migration to `AGENT_WALLET_PAID_OUT` before relying on the updated paid-out wallet check.
7. Complete backup/restore drills, monitoring and independent security review; configure scheduled delivery-outbox and audit-retention jobs.
8. Confirm all required Spain and The Gambia licensing/partner arrangements with qualified compliance professionals before using the software for live remittance operations. Software does not grant authorization.

## Tests
Run `npm run check` for JavaScript syntax and local import checks, then `npm test`. Backend CI runs these checks and `npm audit` for pushes and pull requests. Unit tests cover environment validation, authentication error handling, password-reset privacy, money conversion and decimal-safe payout calculation, pagination/email validation, role-scoped dashboard counts, receipt search and PDF output. A replica-set transaction rollback integration test is available and is skipped unless `TEST_MONGODB_URI` is configured. These tests are not a substitute for broader endpoint-level authorization and concurrency tests.

## Operational security jobs
- Run `npm run deliver:outbox` on a scheduled worker to retry encrypted password-reset deliveries. Run it from the deployment environment with the same provider secrets and MongoDB URI.
- Run `npm run audit:retain` on a scheduled worker. Set `AUDIT_LOG_RETENTION_DAYS` to the approved retention period (default 365, minimum 30). Back up audit records before retention deletion.
- Set `NOTIFICATION_WEBHOOK_URL` to a trusted HTTPS endpoint to enqueue database notifications for external delivery; the outbox is processed by `npm run deliver:outbox`.
- TOTP setup endpoints are `POST /api/v1/auth/two-factor/setup`, `/enable`, and `/disable`; login verification is `POST /api/v1/auth/two-factor/verify`.
- Session inventory and revocation are `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`, and `POST /api/v1/auth/sessions/revoke-all`.


## Additional completed workflows

### Exchange rates
- `GET /api/v1/rates/current?from=EUR&to=GMD` returns the latest active configured rate.
- `GET /api/v1/rates` lists configured rate history (requires `RATES_READ`).
- `POST /api/v1/rates` creates a new rate (requires `RATES_WRITE`). Rates are historical records; do not edit old rate values to rewrite previous transfers.
- Customers and agents cannot supply exchange-rate or payout-amount overrides. They use the latest active configured rate. Only a Super Admin or an Admin with `TRANSFERS_OVERRIDE_PRICING` can explicitly override the rate and/or payout amount, and a reason is mandatory; the applied values are snapshotted and audited on the transfer. Same-currency transfers are forced to rate 1 and equal source/payout amounts.

### Transaction history and receipts
- The Transfers page is role-scoped: customers see only transfers they submitted, agents see transfers where they are the sender-side or recipient-side agent, and administrators need `TRANSFERS_READ`.
- Filter history by status, creation date range and search term. Sort by priority, date, reference, sent amount, payout amount or status. The same filters, sort order and personal-archive visibility apply to the page and its exports.
- `GET /api/v1/transfers/export` downloads all matching non-archived visible records across pages as a spreadsheet-friendly CSV, followed by the matching record count and sent/payout totals grouped by currency (currencies are never combined). It does not expose unrelated users' transfers. Customers can use `?scope=receipts` to export only receipt-eligible transfers from My Receipts.
- `GET /api/v1/transfers/export?scope=payouts` downloads paid transaction records as CSV. Agents are limited to payouts assigned to them; customers cannot access this export.
- `GET /api/v1/transfers/export/pdf` downloads the same filtered, sorted and non-archived transaction rows as a landscape PDF report. PDF exports are limited to 500 records to bound memory use; use CSV for larger result sets.
- `GET /api/v1/transfers/:id/receipt` downloads an individual PDF receipt for an authorized customer, sender-side agent or assigned recipient-side agent. `GET /api/v1/transfers/reference/:reference/receipt` supports the same access by reference. Receipts become available after assignment or administrator approval; cancelled transfers are eligible only if administrator approval had already been recorded.
- CSV exports contain transaction record details and exact decimal amounts. Receipts download as individual PDFs from each eligible row. Neither an export nor a receipt proves payout or authorizes collection. All data is generated from stored transfer values; clients cannot change transfer calculations through sorting or export options.
- `BUSINESS_NAME`, `BUSINESS_PHONE`, and `BUSINESS_ADDRESS` in `.env` provide initial receipt-branding defaults. After an administrator saves the Business Profile in the app, the MongoDB settings take precedence. Update receipt details from **Management → Business Profile** using an administrator granted `BUSINESS_SETTINGS_WRITE`.

### Idempotency and dispute resolution
- Send `Idempotency-Key` when creating transfers or wallet funding records to make client retries safe.
- Send `Idempotency-Key` when recording a payout; retrying the same successful payout request returns the already-paid transfer instead of paying twice.
- `POST /api/v1/wallets/fundings/:id/resolve` lets an authorized administrator resolve a disputed funding record with `decision: REOPEN` or `decision: CANCEL` and a reason.
- `GET /api/v1/ledger/wallet-check/:agentId` compares stored available/reserved balances with ledger-derived balances.

Admin permission codes include `WALLETS_ADJUST`, `TRANSFERS_CREATE`, `TRANSFERS_OVERRIDE_PRICING`, `RATES_READ` and `RATES_WRITE`. Creating a transfer and overriding its price are separate permissions.

## Source structure

```text
Jomma-MT/
├── docs/                     # OpenAPI specification and technical documentation
├── scripts/                  # Admin seeding, indexes, migrations and checks
├── tests/
│   ├── unit/                 # Fast tests for isolated utilities and validation
│   └── integration/          # MongoDB replica-set integration tests
├── src/
│   ├── config/               # Environment and database configuration
│   ├── constants/            # Shared roles, permissions, currencies and statuses
│   ├── controllers/          # HTTP request handlers, grouped by domain
│   ├── middleware/           # Authentication, authorization and error handling
│   ├── models/               # Mongoose schemas and indexes
│   ├── routes/               # Endpoint definitions only
│   ├── services/             # Audit logging and transaction boundary services
│   ├── utils/                # Small reusable utilities and PDF generation
│   ├── validators/           # Shared input validation helpers
│   ├── app.js                # Express application composition
│   └── server.js             # Process startup and graceful shutdown
├── .env.example
├── .gitignore
├── .nvmrc
├── package.json
└── README.md
```

Route modules use singular, descriptive filenames such as `userRoutes.js`, `transferRoutes.js` and `walletRoutes.js`. Each route module creates its own Express router and delegates request handling to a matching controller, for example `userRoutes.js` → `userController.js`. Controllers no longer define Express routes. Shared audit logging and mandatory MongoDB transaction handling live in `src/services`.

The controllers currently contain the domain workflows as well as HTTP response handling. A further service-layer extraction can be done incrementally with endpoint-level regression tests; it should not be attempted as a blind file move because financial state transitions must remain atomic.

## Environment and database setup

- `.env.example` contains safe placeholders; you must copy it to `.env` and replace the MongoDB URI and both JWT secrets before starting the API. No real database credentials are included in this archive.
- The MongoDB URI must point to a replica set. For local development, initialize a local replica set and include its replica-set name in the URI.
- `package-lock.json` is committed; use `npm ci` for reproducible local and deployment installs.
- Exchange rates are stored to a maximum of 8 decimal places. Payout minor units are calculated using integer arithmetic and half-up rounding rather than binary floating-point multiplication.

## v1.7.0 financial hardening

- All wallet and payout ledger writes pass through a single ledger service that rejects unbalanced, mixed-currency, invalid-account, ownerless-wallet or unsafe-integer postings before insertion.
- Ledger transaction/account/currency lines have a unique compound index to prevent duplicate account lines inside one transaction. API startup creates it automatically and fails safely if historical duplicates need reconciliation.
- Payout requires a unique `Idempotency-Key` header and the agent must enter the recipient name and phone as displayed on the transfer. The submitted details are matched before the payout can be recorded. This is a manual cross-check, not identity verification or a collection PIN.
