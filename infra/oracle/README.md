# Self-hosted Supabase on Oracle

The plan and its reasons are in `docs/infra/ORACLE_MIGRATION.md`. This is the runbook.

## The machine

| | |
|---|---|
| Address | `db.synapseos.tech` (an A record on Vercel DNS) |
| Region | Oracle Johannesburg (af-johannesburg-1) |
| Shape | Ampere A1, 2 OCPU / 12 GB, Ubuntu 24.04, 100 GB boot volume |
| Open ports | 443 and 80 (HTTPS and certificate renewal); 22 only from the owner's IP |
| SSH | `ssh -i ~/.ssh/synapse_oracle ubuntu@db.synapseos.tech` |

## What runs

- **Supabase:** the official Docker Compose setup, pinned to `self-hosted/v0.8.6`. It runs Postgres 17.6, the same version as Supabase Cloud production. It lives in `/opt/supabase`, and its secrets are in `/opt/supabase/.env`, which only root can read.
- **Caddy:** provides HTTPS (Let's Encrypt). It passes on only `/auth/v1`, `/rest/v1` and `/storage/v1`. Everything else gets a 404.
- **Studio (the dashboard):** not public. To reach it:
  `ssh -i ~/.ssh/synapse_oracle -L 3000:localhost:3000 ubuntu@db.synapseos.tech`, then open http://localhost:3000.
- **Postgres and the pooler:** listen on the machine itself only.

## Set up a machine

```bash
scp -i ~/.ssh/synapse_oracle -r infra/oracle ubuntu@db.synapseos.tech:/tmp/
ssh -i ~/.ssh/synapse_oracle ubuntu@db.synapseos.tech \
  'sudo DOMAIN=db.synapseos.tech SITE_URL=https://<app address> bash /tmp/oracle/bootstrap.sh'
```

`bootstrap.sh` can safely be run again: it keeps the existing secrets.

## The app's keys

The machine has its own JWT secret, anon key and service-role key, all generated there. To copy them into Vercel, run this on the machine and read the output yourself:

```bash
sudo sh /opt/supabase/run.sh secrets
```

## Restore a backup

GitHub → Actions → **Restore backup to Oracle server** → Run workflow.

- **Date:** `latest`, or a date such as `2026-12-09`.
- **Replace:** tick it only to wipe the server first.
- **Secrets needed:** the three backup secrets, plus `ORACLE_SSH_KEY` (the private key of `~/.ssh/synapse_oracle`).

The restore:
1. loads roles, schema and data in one transaction;
2. prints row counts for tenants, patients, profiles, `auth.users` and `storage.objects`;
3. uploads every file through the Storage API.

**Practice restore:** run it once a month and compare the row counts with production.
