# Verity

Evidence-based sales intelligence: deal truth, forecasting and coaching, built so every claim traces back to something the buyer said.

This repository holds the **Foundation** (weeks 1–3 of the build plan): the enterprise-grade backbone every module is built on.

## What's built

| Area | What it does | Where |
| --- | --- | --- |
| Customer data separation | Every record belongs to one customer; the database itself blocks access to any other customer's data (row-level security). No request context means no data. | `packages/db/migrations` |
| Roles and visibility | Rep, manager, VP, RevOps, admin. Reps see their deals, managers their team's, VPs the company. Enforced in the database, not just the app. | `packages/db/migrations/001_foundation.sql` |
| Audit trail | Permanent record of deal views, rep entries, AI actions, CRM syncs and forecast submissions. Cannot be edited or deleted. | `audit_log` table, `packages/db/src/audit.ts` |
| Evidence with provenance | Every claim stored with source, speaker, timestamp and the AI call that produced it. | `evidence` table |
| Truth score | 8 Deal Truth questions, recency-weighted, scored by every methodology (MEDDICC, MEDDPICC, SPICED, BANT, Sandler, Value Selling, 4Vs). Weights configurable per customer. | `packages/core/src/truthScore.ts` |
| Forecast engine | Worst case, commit and best case from the rep, the CRM (by stage) and the evidence (by truth score). Week 1, 4 and 8 checkpoints on each customer's fiscal calendar. Submissions are locked snapshots. | `packages/core/src/forecast.ts`, `fiscal.ts` |
| Claude gateway | The only path to Claude: checks permissions before sending any data, versioned prompts, validated output, cost and latency logging, audit entries. Quotes the model returns are kept only if they appear word for word in a buyer's line. | `packages/ai` |
| CRM sync | One interface for every CRM, with Salesforce and HubSpot adapters, retries on rate limits, paging, and per-customer field mapping. | `packages/crm` |
| API | One API for web, iPhone and Android. Enterprise sign-in (any SSO provider via standard tokens). | `apps/api` |
| Customer setup | One command creates a customer: settings, a system user for sync, and the first admin. | `packages/db/src/provision.ts` |
| User management | Admin-only add, change and deactivate (enforced in the database). Ready to receive SSO directory sync events. Deactivated users can't sign in. | `apps/api/src/routes/admin.ts` |
| Call transcripts | Import Zoom or Teams transcript files; buyer vs. seller worked out automatically; Claude extracts evidence with exact quotes and timestamps; transcript stored for the call player. | `packages/core/src/transcripts.ts`, `apps/api/src/routes/calls.ts` |
| HubSpot test app | Project files and plain-English steps to connect a HubSpot developer test account. | `integrations/hubspot-app` |

## Tests

50 automated tests cover customer setup, user management, transcript import, customer isolation, hierarchy visibility, audit immutability, forecast locking and rules, the truth score, the AI permission checks, CRM sync and the API. They run on every push (GitHub Actions).

## Running locally (for engineers)

```bash
cp .env.example .env            # fill in values
docker compose up -d            # local Postgres
pnpm install
DATABASE_ADMIN_URL=postgres://verity_admin:devpass@localhost:5432/verity VERITY_APP_PASSWORD=devpass pnpm migrate
pnpm test
pnpm dev                        # API on http://localhost:3000
```

The app connects as `verity_app`, a database role that cannot bypass row-level security. Migrations run with a separate admin connection.

## Next in the build plan

1. Choose the SSO provider (WorkOS or Auth0) and connect its directory sync to the admin user routes.
2. Web app shell (screens from the design canvas), then Account Planning.
3. Cloud setup (AWS, infrastructure as code), secrets vault, monitoring, and the SOC 2 tool.
