# Runbooks

- `../MIGRATION_REHEARSAL.md` — source/export approval, isolated real-export reconciliation, repeat/provenance/rollback evidence (#104); procedure only, no run or production authorization.

- `RELEASE_AND_ROLLBACK.md`
- `INCIDENT_RESPONSE.md`
- `SUPPORT.md` — handling a beta support request: verification or reset email, export and deletion, bug intake, privacy or child-safety escalation, response times, public communication strategy and workload-based support scaling triggers (#146)
- `TRANSACTIONAL_EMAIL.md` — Mailgun settings, DNS, verification/reset email tests and deliverability (#103); missing email is a beta launch blocker; production changes need Cameron's approval
- `BACKUPS.md` — D1 export and restore rehearsal; the retired VPS PostgreSQL backup timer and scripts were removed on 2026-12-07
- `CALENDAR_SYNC.md` — register the Google/Microsoft OAuth apps, set secrets, verify, revoke and rotate for two-way calendar sync (#264); enabling it in production needs Cameron's approval
- `EVENT_IMPORT.md` — Anthropic workspace, key, spend cap, enabling, privacy and rollback for the review-first event import from text, photo or PDF (#270); enabling it in production needs Cameron's approval
- `MEALS_GROCERIES_BACKFILL.md` — gated production run of the ADR-0007 meal/grocery backfill (#250); needs Cameron's approval for the run
- `INVENTORY_SCAN.md` — enabling, capping and turning off the AI fridge photo scan (#265); enabling needs Cameron's approval

Future runbooks should cover device pairing/revoke, sync outage, auth/recovery, provider/AI degradation and Android bad-release handling as implementations become concrete.