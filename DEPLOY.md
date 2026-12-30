# Putting Selverity staging online (Render)

Staging is a private copy of Selverity on the internet, loaded with the made-up demo company.
Use your personal accounts only. Never connect your employer's CRM, email or data.

## One-time setup (about 15 minutes)

1. **Create a Render account** at render.com. Sign up with your personal GitHub (rcranejr).
2. **Connect the repo.** In Render, choose **New > Blueprint**, then pick `rcranejr/verity`. Render reads `render.yaml` and shows
   what it will create: a database (`verity-staging-db`) and a web service (`verity-staging`).
3. **Fill in the two prompts.**
   - `STAGING_ACCESS_CODE`: make up a long phrase (for example, four random words). Save it in your password manager.
     Anyone with the site address *and* this code can see the demo. After 10 wrong tries, an address is locked out for 15 minutes.
   - `ANTHROPIC_API_KEY`: leave it empty for now. Add it later to turn on company research, recap drafts and CRM updates from calls.
4. **Click Apply.** The first deploy takes a few minutes. It builds the app, creates the database tables and loads the demo company.
5. **Open the site.** Render shows the address (like `https://verity-staging.onrender.com`). Enter your access code, then pick a person:
   Jordan or Sam (reps), Alex (manager), Chris (VP) or Demo Admin.

## Day to day

- **Every push to `main` redeploys automatically.** The GitHub checks (tests, plus a Docker image build) run on every push too.
- **Demo dates go stale.** The demo's meetings and forecast weeks are set when it's built. On the sign-in page, click
  **Rebuild demo for today** (it needs the access code). The old demo company is detached, not deleted, because audit records and locked forecasts are permanent.
- **Costs:** the Blueprint uses Render's smallest paid web service and database plans. Check Render's pricing page for current prices before you apply.

## What's set automatically

| Setting | What it does |
| --- | --- |
| `NODE_ENV=staging` | Turns on the demo sign-in, which then requires the access code |
| `AUTO_MIGRATE=true`, `SEED_DEMO=true` | Creates or updates database tables on each deploy; loads the demo company if it isn't there |
| `DATABASE_ADMIN_URL` | From the Render database; used only to set up tables |
| `VERITY_APP_PASSWORD` | Random. The app connects as a separate low-privilege user that can never see across companies |
| `AUTH_DEV_SECRET` | Random. Signs demo sign-in tokens |

## Connecting a CRM

Follow `integrations/hubspot-oauth/SETUP.md`. It adds a second, empty company (the sandbox) for your test CRM, so the demo company stays clean.
Salesforce uses the same screen once its app credentials are added (an External Client App in a free Developer Edition org).

## Moving to AWS later

The same Docker image runs on AWS (ECS/Fargate with RDS Postgres). Only the environment variables change, plus real single sign-on
(`AUTH_JWKS_URL`) instead of the demo sign-in. Production never runs the demo sign-in: the server refuses to start with it.
