# Moving production from Supabase Cloud to Oracle Cloud

Status: **Phase 1 (backups) ready to switch on.** Phases 2–4 not started.
Last reviewed: 2026-12-09.

## Why

Supabase's free plan caps the database at 500 MB and files at 1 GB. With many
facilities onboarding, both will be reached. Oracle Cloud's Always Free tier
gives far more room on our own machines, and the same account can host a
private AI model server.

## What we have today

| | Today | Oracle target |
|---|---|---|
| Database | Supabase, eu-west-1 (Ireland), Postgres 17, 141 MB of 500 MB | Self-hosted Supabase on Oracle, Johannesburg |
| Files | Supabase Storage, ~75 MB after cleanup (1 GB cap) | Supabase Storage (self-hosted), files on Oracle Object Storage |
| App servers | Vercel, `dub1` (Dublin) | Vercel, `cpt1` (Cape Town) |
| Backups | Supabase's own (not off-site) | Nightly encrypted copy in Oracle Object Storage |

Oracle account: tenancy `synapseostech`, **home region Johannesburg (JNB)**,
Free Tier. Always Free machines can only be created in the home region.

## What the app needs, and whether self-hosting covers it

Checked against the code on 2026-12-09:

- **Auth (sign-in, MFA, admin user API):** Supabase Auth (GoTrue) runs self-hosted. `auth.users` moves with the data, password hashes included, so nobody resets a password. Sessions end at cut-over (new JWT secret): everyone signs in once.
- **Row-level security, PostgREST API:** plain Postgres plus PostgREST; self-hosted Supabase includes both.
- **Storage API:** included; can store files on Oracle Object Storage through its S3 backend.
- **Not used:** Edge Functions, Realtime, pg_cron, pg_net. Nothing to rebuild.
- **Extensions:** `pgcrypto`, `pg_trgm`, `uuid-ossp`, `vector`, `pg_stat_statements`: all in the self-hosted Postgres image.
- **Supabase-only:** the admin Health page counts projects through Supabase's Management API. On Oracle it shows "not configured"; replace it with machine metrics later.

So the apps change **URLs and keys only**, not code.

## Why the app servers move to Cape Town

The database answers every page several times. Dublin to Johannesburg is
roughly 160 ms per round trip; Cape Town to Johannesburg is ~20 ms. Leaving
Vercel in Dublin would make every page noticeably slower. Moving it to
`cpt1` puts app, database and most users (Uganda, South Africa) in the same
part of the world, which should be faster for them than today.
The move is a one-line change to `regions` in `vercel.json` and
`apps/pharmacy/vercel.json`, done **at cut-over, not before**.

## Phases

### Phase 1: nightly off-site backups (now)

Workflow `.github/workflows/backup-oracle.yml`, 00:00 UTC daily:

1. `supabase db dump` writes roles, schema and data separately, the format Supabase documents for restoring into a self-hosted instance.
2. The job checks the dump contains the core tables (`tenants`, `patients`, `profiles`, `auth.users`). A short dump fails the run.
3. Every Storage file is copied (`scripts/backup/export-storage.mjs`).
4. Everything is packed and encrypted with AES-256 (gpg, `BACKUP_PASSPHRASE`), then checked to decrypt before upload.
5. The copy goes to bucket `synapse-backups`: `daily/` kept 30 days, `monthly/` (1st of the month) kept 12 months.

Until the secrets exist the job reports "not configured" and passes.

**One-time setup (owner):**

1. Oracle console → Storage → Buckets → *Create bucket* `synapse-backups` in the root compartment, Standard tier, **private** (the default).
2. Oracle console → your profile → *Customer secret keys* → *Generate*. Copy the secret when shown (it is shown once) and the access key.
3. Supabase → Project → *Connect* → **Session pooler** connection string (port 5432), with the database password.
4. Generate a passphrase, e.g. `openssl rand -base64 48`. **Store a copy outside GitHub** (password manager). Without it the backups cannot be opened.
5. GitHub → repo → Settings → Secrets → Actions, add:
   `SUPABASE_DB_URL`, `OCI_S3_ACCESS_KEY_ID`, `OCI_S3_SECRET_ACCESS_KEY`, `BACKUP_PASSPHRASE`.
   (`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` already exist.)
6. Actions → *Nightly backup to Oracle* → *Run workflow*, and check the run.

**Restoring a backup:**

```bash
aws --endpoint-url https://axgxykpy7bj9.compat.objectstorage.af-johannesburg-1.oraclecloud.com \
  s3 cp s3://synapse-backups/daily/synapse-YYYY-MM-DD.tar.gz.gpg .
gpg -d synapse-YYYY-MM-DD.tar.gz.gpg | tar -xz        # asks for BACKUP_PASSPHRASE
psql "$TARGET_DB_URL" -f db/roles.sql
psql "$TARGET_DB_URL" -f db/schema.sql
psql "$TARGET_DB_URL" -c 'SET session_replication_role = replica' -f db/data.sql
```

Do a practice restore once a month into a scratch database (Phase 2 machine).

### Phase 1b: import files on Oracle (now)

Supabase's free tier allows 1 GB of Storage, and Tally import files alone passed it. New import files now go to Oracle Object Storage, bucket `synapse-imports` (private, free up to 20 GB), when the apps have these environment variables:

| Variable | Value |
|---|---|
| `OCI_S3_ENDPOINT` | `https://axgxykpy7bj9.compat.objectstorage.af-johannesburg-1.oraclecloud.com` |
| `OCI_S3_REGION` | `af-johannesburg-1` |
| `OCI_S3_ACCESS_KEY_ID` | the customer secret key's access key (same as the GitHub secret) |
| `OCI_S3_SECRET_ACCESS_KEY` | its secret (same as the GitHub secret) |
| `OCI_IMPORTS_BUCKET` | `synapse-imports` (optional; this is the default) |

Set them on **both** Vercel projects (pharmacy and web), Production and Preview. Without them nothing changes: files stay in Supabase.

- The browser uploads straight to Oracle with a presigned URL (Oracle allows cross-origin PUTs), so large exports still skip Vercel's 4.5 MB body limit.
- Reads try Oracle first and fall back to Supabase, so imports started before the switch keep working.
- Deletes (stock sheet removal, pharmacy reset, retention sweep) clear both.
- The platform storage panel and the nightly retention job count files in both.

Moving the existing files: Actions → **Move import files to Oracle** → Run. It first round-trips a test file (including a browser-style upload), copies everything, checks each copy's size, and only deletes the Supabase originals when "Delete the Supabase originals" is ticked. Re-running skips files already copied.

### Phase 2: a test copy on Oracle

1. Upgrade the Oracle account to **Pay As You Go**. Always Free resources stay free, but A1 capacity is far easier to get and idle machines are not reclaimed. Set a budget alert at $1.
2. Create two Ampere A1 machines in Johannesburg (2 OCPU / 12 GB each, Ubuntu 24.04), in a private subnet. Only ports 443 (through the load balancer) and SSH from your IP are open.
3. Machine 1: self-hosted Supabase (Docker Compose, the official `supabase/docker` setup), Postgres data on a 100 GB block volume. Machine 2: a Postgres streaming replica of machine 1, and later the AI model server.
4. Restore last night's backup into machine 1. Point the **demo** site at it, with demo Vercel functions in `cpt1`.
5. Measure: page times against today, a load test of 50 concurrent users, and a practice restore.

Done when the demo runs on Oracle for a week with no incident and pages are no slower than today.

### Phase 3: cut-over (when a trigger is reached)

Triggers: database over **350 MB**, files over **700 MB**, or a decision to move.

1. Announce a 30-minute window (evening, East Africa time).
2. Put the apps in read-only maintenance mode.
3. Take a final backup; restore it on Oracle and compare row counts per table.
4. Switch the environment variables in Vercel (`NEXT_PUBLIC_SUPABASE_URL`, anon and service keys, `SYNAPSE_JWT_SECRET`) and move `regions` to `cpt1`. Redeploy.
5. Smoke test: sign-in with MFA, a pharmacy sale, a patient search, a lab result, the admin console.
6. Leave maintenance mode. Keep Supabase untouched, paused but not deleted, for 30 days.

**Going back:** switch the environment variables and regions back and redeploy. Anything written on Oracle after cut-over must be copied back first, so decide within the first hours.

### Phase 4: after the move

- Nightly backups continue, now from Oracle, still off-site (a second region or another provider).
- Uptime checks and disk alerts on both machines.
- Monthly OS and Supabase image updates.
- The AI model server on machine 2, behind the AI gateway.

## Risks

| Risk | What we do about it |
|---|---|
| A machine dies | Replica on machine 2; nightly backups; documented restore |
| Oracle closes or reclaims the account | Pay As You Go; backups kept outside the machines; Supabase kept 30 days after cut-over |
| We run the database ourselves | Monthly patch day; practice restores; alerts |
| Health-data protection (Uganda DPA, South Africa POPIA) | Encrypted at rest and in transit; private subnet; access logged; data stays in Africa |
| Slow pages if the app and database are far apart | Move Vercel to `cpt1` at cut-over |

## The alternative

Supabase Pro costs about $25 a month for 8 GB of database, 100 GB of files,
daily backups and no maintenance. If paying customers arrive before the
triggers, compare that cost with the time Phase 4 takes.

### Rotating the Oracle key

The apps (Vercel synapse-pharm and synapse-os) and the GitHub workflows share one
Oracle customer secret key. To rotate it:

1. In Oracle, Profile → Customer secret keys → Generate secret key. Copy the secret at once.
2. Put both values in `~/.config/synapse/oracle.env` (outside the repo, mode 600):
   `OCI_S3_ACCESS_KEY_ID=…` and `OCI_S3_SECRET_ACCESS_KEY=…`
3. Run `bash scripts/oracle/set-oracle-keys.sh`. It sets the keys as Secrets on both
   Vercel projects (Production and Preview) and as GitHub secrets, without printing them.
4. Redeploy both projects, run "Move import files to Oracle" (delete unticked) to prove
   the key works, then delete the old key in Oracle.
