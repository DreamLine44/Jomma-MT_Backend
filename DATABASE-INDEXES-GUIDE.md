# Database Indexes — Owner Guide

## What is this?

Database indexes help the app find records quickly and enforce important rules, such as preventing duplicate financial ledger entries. Setting them up is a technical maintenance task; the business owner does not need to use this command during normal app use.

## Do I need to do this now?

The project audit confirmed that the current database indexes had already been set up. You do not need to run the command unless you create a new database or your technical provider asks you to update indexes. The API automatically creates and verifies the rate-limit TTL index at startup.

## Command

```text
npm run db:indexes
```

It is a backend maintenance command, not something to enter into the app, GitHub settings, or an `.env` file.

## Optional: have Railway run it before backend deployments

If you want Railway to run the command automatically:

1. Open your project in Railway and choose the **backend/API service**, not the frontend service.
2. Open that service's **Settings** and find **Pre-deploy Command** under deployment settings.
3. Enter `npm run db:indexes` and save.
4. Confirm the backend service is using the backend repository as its root directory and has the correct `MONGODB_URI` variable.

Railway runs a pre-deploy command before **every deployment**. It is not a one-time command. If the command fails, Railway will not continue with that deployment. The existing indexes normally remain in place, but the setup script can remove obsolete index definitions. Back up the database before enabling this on an existing production database.

Railway instructions: <https://docs.railway.com/deployments/pre-deploy-command>

## If it reports an error

The script stops if it finds duplicate historical ledger entries that prevent a required unique index. Do not ignore the error, repeatedly redeploy, or delete records to get past it. Ask your technical provider to review the database and resolve it safely.

This command changes database indexes; it does not delete customer or transaction records. It must connect to the intended database, so the `MONGODB_URI` configured for the Railway backend service must be correct.
