# Connect Selverity to your HubSpot test account

**Replaced by `../hubspot-oauth/SETUP.md`.** This older single-token app is no longer used; you can delete it in HubSpot.
It never touches any other HubSpot account. Takes about 15 minutes, once.

This is for building and testing. Real customers will connect with a "Connect HubSpot" button (OAuth), built later.

## Before you start

- Your free HubSpot account (personal email) and the developer test account inside it.
- Node.js installed on your computer: download the LTS version from https://nodejs.org and install it.
- This repository downloaded to your computer (on GitHub: green **Code** button > **Download ZIP**, then unzip).

## Steps

1. **Open a terminal in this folder.**
   On a Mac: open Terminal, type `cd ` (with a space), drag the `integrations/hubspot-app` folder into the window, press Enter.

2. **Install HubSpot's tool.** Copy, paste, press Enter:
   ```
   npm install -g @hubspot/cli
   ```

3. **Sign the tool in to your personal HubSpot account.**
   ```
   hs init
   ```
   It opens HubSpot in your browser and asks you to create a **personal access key**. Create it, copy it, and paste it **into the terminal** when asked.
   Make sure you pick your **personal** HubSpot account, not your employer's.

4. **Upload the app.**
   ```
   hs project upload
   ```
   Answer **yes** if it asks to create the project. If it shows an error, copy the error text (not any keys) and send it to Claude.

5. **Install it in the test account.** In HubSpot (your personal account):
   Development > Projects > **Verity test connection** > the app > **Distribution** tab.
   Install it into your **developer test account**.

6. **Copy the access token to your password manager.**
   On the app's **Auth** tab, copy the static access token and save it in your password manager as "Selverity HubSpot test token".
   **Do not paste it into chat, email or any file in this repository.** It goes into the secure vault when the cloud is set up.

## What Selverity can do with this token

| Permission | Why |
| --- | --- |
| Read deals, contacts, companies, owners | Sync deals and match them to reps |
| Read products | Quote from the price book |
| Update deals | Write the quoted amount back so the forecast matches |

To revoke access at any time: uninstall the app in HubSpot, or rotate the token on the Auth tab.
