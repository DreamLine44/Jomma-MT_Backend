# Integration tests

The MongoDB transaction test is skipped unless `TEST_MONGODB_URI` is set to a disposable MongoDB replica-set database.

Example:

```bash
TEST_MONGODB_URI="mongodb://127.0.0.1:27017/jomma_test?replicaSet=rs0" npm run test:integration
```

Use a dedicated test database. Never point this variable at production.

Before production, add endpoint-level integration coverage for funding confirmation/dispute, transfer approval/assignment/reassignment/cancellation, payout idempotency, concurrent wallet reservations, role permissions, and receipt access boundaries.
