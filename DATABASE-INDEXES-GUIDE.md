# Database Indexes — Owner Guide

## What is this?

Database indexes help the app find records quickly and enforce important rules, such as preventing duplicate financial ledger entries. Setting them up is a technical maintenance task; the business owner does not need to use this command during normal app use.

## Do I need to do this now?

No. The API automatically creates and verifies application indexes and the rate-limit TTL index during startup. The command below is a controlled maintenance/troubleshooting option, not a normal deployment step.

## Command

```text
npm run db:indexes
```

It is a backend maintenance command, not something to enter into the app, GitHub settings, or an `.env` file.

## Automatic startup behavior

The backend creates required indexes after connecting to MongoDB and before accepting HTTP requests. It also verifies required unique indexes. If a migration is unsafe, startup stops instead of silently continuing. The MongoDB account must have index-creation permission.

## If it reports an error

The script stops if it finds duplicate historical ledger entries that prevent a required unique index. Do not ignore the error, repeatedly redeploy, or delete records to get past it. Ask your technical provider to review the database and resolve it safely.

This command changes database indexes; it does not delete customer or transaction records. It must connect to the intended database, so the `MONGODB_URI` configured for the Railway backend service must be correct.
