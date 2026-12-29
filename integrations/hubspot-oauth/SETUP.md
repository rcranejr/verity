# Connect Selverity to HubSpot (OAuth)

This replaces the earlier single-token test app. OAuth is how every customer will connect, so it's built once, now.
Use your **personal** HubSpot developer account and its **developer test account** only. Never your employer's HubSpot.

## 1. Fake data in your test account (10 minutes)

In your developer test account (not the developer account itself):
- Create 3 to 5 **companies** (made-up names).
- Create 4 to 8 **deals** on those companies, spread across stages, with amounts and close dates this quarter and next.
- Make yourself the **deal owner** on them. Your HubSpot login email is how Selverity matches deals to you.
- Optional: log a call, an email and a meeting on a deal, so Activity shows up.

## 2. Upload the app (5 minutes)

You already installed HubSpot's tool (`hs`) for the earlier test app. In a terminal:

```
cd path/to/verity/integrations/hubspot-oauth
hs project upload
```

Answer **yes** to create the project. If you see an error, send Claude the error text (never keys or secrets).

Before uploading, the app file must list **your** Render address (from the Render dashboard, not a guess). Claude adds it for you.

## 3. Allow your test account (2 minutes)

In HubSpot: Development > Projects > **Verity** > the app > **Distribution**. Make sure your developer test account can install it.
Don't click Install here. Selverity starts the install from its own "Connect HubSpot" button.

## 4. Give Render the app's credentials (3 minutes)

In HubSpot, on the app's **Auth** tab, find the **Client ID** and **Client secret**.
In Render: the **verity-staging** service > **Environment**. Add:

| Key | Value |
| --- | --- |
| `HUBSPOT_CLIENT_ID` | the Client ID |
| `HUBSPOT_CLIENT_SECRET` | the Client secret (put it in your password manager too) |
| `SANDBOX_ADMIN_EMAIL` | the email you sign in to HubSpot with |
| `SANDBOX_COMPANY_NAME` | anything, e.g. `Rick's Test Co` |
| `CRM_TOKEN_KEY` | only if it isn't already there: a long random value (Render's **Generate** button) |

Save. Render redeploys by itself (2 to 4 minutes). **Never paste the client secret into chat.**

## 5. Connect

1. Open Selverity, enter the access code, pick the **sandbox company** at the top, and sign in with your HubSpot email.
2. In the menu: **CRM connection** > **Connect HubSpot**. HubSpot asks you to pick an account: choose your **test account**, then approve.
3. You land back on Selverity. The first sync runs (under a minute). Then:
   - **Stage mapping**: check each HubSpot stage counts as the right Selverity stage, then **Save mapping** and **Sync now**.
   - **People in the CRM**: add anyone else who owns deals, then **Sync now**.
4. Open **Deals**, **Today** and **Forecast** to see your HubSpot data.

## What Selverity can do in your HubSpot

| Permission | Why |
| --- | --- |
| Read deals, companies, contacts, owners | Sync deals and accounts, and match deals to people |
| Read emails, calls, meetings | Count activity behind each deal (calls and meetings come through the contacts permission) |
| Update deals | Write back close date, stage, amount and next step, **only** after the deal owner approves in Selverity |
| Create companies and contacts, and leave notes | Only when an admin's choices on **CRM connection** need it: deals that start in Selverity, won deals sent to the CRM, or new people added to the CRM |
| Read products (optional) | Quoting, later |

A connection made before those choices existed doesn't have the create permission. The page says so: click **Disconnect**, then **Connect HubSpot** again.

## Fill my test CRM (staging only)

On staging, in the sandbox company, the HubSpot card has a **Fill my test CRM** button. It creates 6 made-up companies with buying teams
and about 8 deals across your stages, owned by you, then syncs. It needs the create permission above.

To revoke: **Disconnect** in Selverity (deletes the stored tokens), and uninstall the app in HubSpot.
