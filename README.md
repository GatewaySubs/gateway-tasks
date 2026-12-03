# Gateway Tasks

Company task app for Gateway Subs: projects with stages and handoffs, tasks, routines, approvals, the weekly review, and a two-way sync with Grant's Google Sheet (which is also how Instinct feeds it).

## What lives where
- **App (static site):** `index.html`, `app.js`, `config.js`, `icon.svg`, `manifest.json`. These are the only files that get published.
- **Database:** Supabase project `gateway-tasks` (`imfvtojwcwksxvxckaxq`) in the "Gateway Subs" org.
- **Schema:** `supabase/migrations/001…010` (run in order on a fresh project to rebuild it).
- **Sync function:** `supabase/functions/sheet-sync/index.ts` (deploy with verify_jwt off; it checks its own key).
- **Sheet side:** `Gateway Task Sync.gs` (paste into the sheet's Extensions > Apps Script; install steps are at the top of that file).
- **Never publish:** `supabase/seed.sql` and `tools/` (they contain company task data). See `.gitignore`.

## Access
- `people` is the team list. Any @gatewaysubs.com email can create an account; new people join as regular users (admins can change that in Team). Other emails need an admin to add them with **Can log in**. Turning a person off (inactive) blocks their login.
- **Admin** sees everything (Review, Inbox, Team settings). **User** sees projects they own, run a stage of, approve, or have a task in, plus their own routines.

## Moving to another Supabase account
- Easiest: Supabase > Project Settings > General > **Transfer project** to another org (you must be an owner of both). Nothing else changes.
- Rebuild: run the 10 migrations, redeploy `sheet-sync`, add a new `sheet_secret` row in `sync_config`, copy the data over, change the 2 values in `config.js`, update `SYNC_URL` in the Apps Script and re-run Set up sync, and have people create accounts again.

## Rules carried over from Grant's sheet
- One owner per project/task. Moving a deadline needs a reason (kept in History, original due is remembered).
- Closed on is confirmed by an admin, never automatic.
- The app sends and orders nothing outside the company.

## Sheet sync (installed 2026-12-03)
- Runs as its own Apps Script project, "Gateway Task Sync", in the gatewaysubscalendar@gmail.com account (script.google.com). It opens the sheet by ID, so there's no menu inside the sheet. The code is in `Gateway Task Sync (standalone).gs`.
- The SECRET script property holds the sync key. Triggers: an on-edit trigger on the sheet, plus `pullFromApp` every 5 minutes, plus `checkSync` every day around 6 AM. checkSync compares every row in the sheet with the app, pushes any sheet row that differs (the sheet wins), and writes the result to the "Sync check" tab.
- Run `pushAll` or `showStatus` from the Apps Script editor when needed. The original in-sheet version is `Gateway Task Sync.gs`. It only works when the browser is signed in to one Google account.
- Routines have no ID column and match by name + area. Renaming a routine in the sheet makes a new one in the app, so delete the old one there.
- Owner text that isn't one person ("Grant/Brandon", "Team", "NA") is kept in `owner_label`, so it never gets blanked. Picking one person in the app replaces it.
- Notes (add yours here), Progress and Stage sync both ways. Progress and Stage use the same dropdown values as the sheet, because the sheet rejects anything else.
- Project page (2026-12-03): opening a project shows stages, a project checklist, tasks with their own to-do lists, files, an Updates feed and history. Progress fills in from all checked boxes (project checklist + task to-dos) and goes to the sheet rounded to 0/25/50/75/100%. With no checkboxes, the hand-picked Progress stays.
- @mentions in Updates create an in-app notification ("Mentioned you" on Work) and let that person open the project. No email yet.
- Anyone can hide a project, task or routine from their own screens (`hidden_items`). Nothing changes in the sheet or for anyone else; the Hidden filter shows them again.
- Slack DMs for @mentions: edge function `slack-notify` (called by a trigger on `notifications` through pg_net; key in sync_config.slack_hook_secret). The Slack app "Gateway Tasks" is made from `slack-app-manifest.yml`; its Bot User OAuth Token goes in the Supabase Edge Function secret `SLACK_BOT_TOKEN`. People are matched to Slack by email; if someone's Slack email is different, put their Slack member ID in people.slack_id.
