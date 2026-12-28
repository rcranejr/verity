# Selverity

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
| Web app | React app with the design's look: sign-in, Deals, Deal Room (truth by question, methodology lenses, truth check, rep entries, transcript upload), Forecast submission, user admin. | `apps/web` |
| Account Planning | Starts from a website: Claude researches the company, its people and signs of need on the public web, then the plan, the white space and the next steps to win or expand are built from it. Fit is scored in code from quotes that must be in the research. What you sell (products, signals, buyers, proof) is editable, with a ready-made Graphwise profile. The plan itself keeps only real sources, and a readiness gate blocks unsourced, contradictory or unrealistic plans. | `apps/api/src/routes/accountBuild.ts`, `apps/api/src/routes/sellProfiles.ts`, `packages/core/src/whiteSpace.ts`, `packages/core/src/accountPath.ts`, `apps/web/src/pages/AccountPlan.tsx` |
| Company research | New account from company name and website; Claude's web search researches it and every fact keeps its source link; step-by-step guidance on what a strong plan includes. | `packages/ai/src/research.ts` |
| Methodology modules | Included and licensed tiers (qualification, discovery, forecast, pipeline, coaching); licensed modules need a license reference; Gap Selling scores from the account plan. Admin screen to turn them on and off. | `packages/core/src/modules.ts`, `apps/web/src/pages/Modules.tsx` |
| Proposal content | Every proposal section built from the account plan, labeled Sourced / Needs buyer / Missing. | `packages/core/src/proposalContent.ts` |
| 4Vs | Value (value engineering, time to value, ongoing value), Vision (future state, gap, capability coverage, team alignment), Velocity (days in stage vs. won deals, from stage history), Volume (pipeline coverage, deal count vs. team median, activity behind each deal). | `packages/core/src/fourVs.ts`, `packages/core/src/volume.ts` |
| Rep forecast | Own call vs. CRM vs. evidence at each checkpoint, locked snapshots with what changed since, how the commit moved, leader tips, own Volume and call accuracy. | `apps/web/src/pages/Forecast.tsx` |
| CRM connection | Admins connect HubSpot (and Salesforce) with OAuth; tokens are encrypted and refreshed automatically; sync runs every 15 minutes or on demand, with a run history; CRM owners become Selverity users in a click; CRM stages map to Selverity stages. | `packages/crm/src/oauth.ts`, `packages/crm/src/runner.ts`, `apps/web/src/pages/Integrations.tsx` |
| Today | The rep's home screen: top 3 actions ranked by dollars at stake (with the reason shown), today's meetings with a goal and a pre-call brief, CRM updates Selverity filled from calls (each citing its source line) approved in one click and written back to Salesforce or HubSpot, recap email drafts, and the quarter at a glance. | `packages/core/src/today.ts`, `apps/api/src/routes/today.ts`, `apps/web/src/pages/Today.tsx` |
| Team forecast | Manager and VP roll-up by checkpoint: each rep's call vs. evidence vs. CRM, call accuracy over 4 quarters, per-rep manager commit, team call with a required reason when above the team or the evidence, commits the evidence doesn't back, Volume per rep. Activities sync from Salesforce and HubSpot. | `apps/api/src/routes/teamForecast.ts`, `apps/web/src/pages/TeamForecast.tsx` |
| HubSpot test app | Project files and plain-English steps to connect a HubSpot developer test account. | `integrations/hubspot-app` |

## Tests

128 automated tests cover customer setup, user management, transcript import, customer isolation, hierarchy visibility, audit immutability, forecast locking and rules, the truth score, the AI permission checks, CRM sync and the API. They run on every push (GitHub Actions).

## Running locally (for engineers)

```bash
cp .env.example .env            # fill in values
docker compose up -d            # local Postgres
pnpm install
DATABASE_ADMIN_URL=postgres://verity_admin:devpass@localhost:5432/verity VERITY_APP_PASSWORD=devpass pnpm migrate
pnpm test
pnpm seed:demo                  # optional: "Demo Co" with the sample team and deals
AUTH_DEV_SECRET=<any 32+ chars> pnpm dev   # API on http://localhost:3000
pnpm dev:web                    # web app on http://localhost:5173
```

Sign in to the demo as jordan@demo.verity (rep), alex@demo.verity (manager), chris@demo.verity (VP) or admin@demo.verity.
Development sign-in only exists when AUTH_DEV_SECRET is set and NODE_ENV is not production.

The app connects as `verity_app`, a database role that cannot bypass row-level security. Migrations run with a separate admin connection.

## Next in the build plan

1. Choose the SSO provider (WorkOS or Auth0) and connect its directory sync to the admin user routes.
2. Manager Hub, then the remaining modules in priority order.
3. Cloud setup (AWS, infrastructure as code), secrets vault, monitoring, and the SOC 2 tool.

## Staging

One Docker image serves the web app and the API (under `/api`). See [DEPLOY.md](DEPLOY.md) to put staging online on Render with the demo company, behind an access code.
