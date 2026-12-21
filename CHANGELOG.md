# Changelog

## Unreleased
- Fixed Agent member creation: multi-document wallet initialization now uses Mongoose's `ordered: true` option inside MongoDB sessions.
- Added a regression assertion that Agent wallet creation passes the active transaction session and ordered insertion mode.

## 1.7.0
- Centralized all financial ledger posting behind balanced, single-currency validation using exact integer arithmetic.
- Added a unique ledger transaction/account/currency index to prevent duplicate account lines.
- Strengthened payout recording: mandatory idempotency key and exact recipient name/phone match before payout; replay checks recipient details before returning the prior result.
- Hardened Admin permission-array checks against missing or malformed data.
- Added unit tests for ledger balance invariants and recipient detail matching.


## 1.6.0 — 2026-12-19
- Added decimal-safe integer payout calculations and same-currency invariants.
- Separated Admin transfer creation, approval and pricing-override permissions.
- Required a reason for Admin pricing overrides.
- Added agent-only wallet ledger and paid-transfer history endpoints.
- Improved agent transfer filtering, pagination, audit history and funding notifications.
- Added route parameter ObjectId validation and safer customer sender identity handling.
- Enforced MongoDB replica-set/sharded-cluster support and critical unique-index verification at startup; disabled automatic index creation.
- Scoped payout idempotency by agent and added legacy index cleanup.
- Added ledger account allowlisting, immutable financial identity fields, multi-page receipt layout and expanded API documentation.
- Added local import validation to the project check command.
