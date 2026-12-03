# Gateway Tasks

Company task app for Gateway Subs: projects with stages and handoffs, tasks, routines, approvals, the weekly review, and a two-way sync with Grant's Google Sheet (which is also how Instinct feeds it).

## What lives where
- **App (static site):** `index.html`, `app.js`, `config.js`, `icon.svg`, `manifest.json`. These are the only files that get published.
- **Database:** Supabase project `gateway-tasks` (`imfvtojwcwksxvxckaxq`) in the "Gateway Subs" org.
- **Schema:** `supabase/migrations/001…004` (run in order on a fresh project to rebuild it).
- **Sync function:** `supabase/functions/sheet-sync/index.ts` (deploy with verify_jwt off; it checks its own key).
- **Sheet side:** `Gateway Task Sync.gs` (paste into the sheet's Extensions > Apps Script; install steps are at the top of that file).
- **Never publish:** `supabase/seed.sql` and `tools/` (they contain company task data). See `.gitignore`.

## Access
- `people` is the team list. Any @gatewaysubs.com email can create an account; new people join as regular users (admins can change that in Team). Other emails need an admin to add them with **Can log in**. Turning a person off (inactive) blocks their login.
- **Admin** sees everything (Review, Inbox, Team settings). **User** sees projects they own, run a stage of, approve, or have a task in, plus their own routines.

## Moving to another Supabase account
- Easiest: Supabase > Project Settings > General > **Transfer project** to another org (you must be an owner of both). Nothing else changes.
- Rebuild: run the 5 migrations, redeploy `sheet-sync`, add a new `sheet_secret` row in `sync_config`, copy the data over, change the 2 values in `config.js`, update `SYNC_URL` in the Apps Script and re-run Set up sync, and have people create accounts again.

## Rules carried over from Grant's sheet
- One owner per project/task. Moving a deadline needs a reason (kept in History, original due is remembered).
- Closed on is confirmed by an admin, never automatic.
- The app sends and orders nothing outside the company.
