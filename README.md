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
- The SECRET script property holds the sync key. Triggers: an on-edit trigger on the sheet, plus `pullFromApp` every 5 minutes, plus `checkSync` every hour (since 2026-12-07; edits Instinct makes through the Sheets API do not fire onEdit, so this is what picks them up). checkSync compares every row in the sheet with the app, pushes any sheet row that differs (the sheet wins), and writes the result to the "Sync check" tab.
- Run `pushAll` or `showStatus` from the Apps Script editor when needed. The original in-sheet version is `Gateway Task Sync.gs`. It only works when the browser is signed in to one Google account.
- Live sheet (since 2026-12-04): Grant's company copy, owned by grant@gatewaysubs.com (ID `1iu-BqdRjDGTSxROqwY3cEWQeBdGepEOkojSnDhXNRNg`). Tasks live on its "One-time tasks" tab, and a task's project comes from "Macro project (pick ID)". The earlier copy owned by Grant's personal Gmail is retired: nothing syncs with it anymore.
- Dates typed as text in the sheet ("Dec 3", "12/3") are read as real dates (no year = whichever year is closest to today). A blank Added keeps the app's date. pushAll logs any row the app rejected, with the reason.
- Routines have no ID column and match by name + area. Renaming a routine in the sheet makes a new one in the app, so delete the old one there.
- Owner text that isn't one person ("Grant/Brandon", "Team", "NA") is kept in `owner_label`, so it never gets blanked. Picking one person in the app replaces it.
- Notes (add yours here), Progress and "Waiting on (who)" sync both ways. Progress uses the same dropdown values as the sheet.
- One status list (2026-12-08, Grant approved, migration 011): Not started, In progress, Waiting on, In review, Done, Parked, for projects and tasks. The old Stage column is now "Waiting on (who)" (a person, or free text like "Trudy"). Picking a person in the app switches the status to Waiting on. sheet-sync translates old words (Intake/Ready/New, Blocked, Waiting on Grant, Review) so Instinct can still write them. Sheet backup from before the change: https://docs.google.com/spreadsheets/d/1JMql-PA_uy54GTRH6YKAzeDnbnJxeVhOjQOkXyXh4Q0
- New project form (2026-12-08, migration 012): steps instead of separate stage/sub-task/checklist boxes. Each step = a stage with owner and due date (project_stages.due); its to-dos are tasks with stage_id. A to-do with no owner goes to the step owner, no due date takes the step's. Leaving step names blank makes a simple project whose to-dos are plain tasks. The project page groups tasks under their step (with an add line per step), plus "Other tasks" for ones not tied to a step. The per-task checkboxes are now called "checklist".
- Big projects (2026-12-08, migration 013): projects.is_big marks a big project; a sub-project points at it with projects.parent_id (only a big project can be a parent). Sub-projects keep their own steps and to-dos; tasks can also sit straight under a big project. Work opens on "By project": one folded section per big project (arrow opens it, title opens the page), then "Not in a big project yet". The big project page lists its sub-projects with "+ Add sub-project"; progress = sub-projects done. New/Edit project have "Part of big project" and "This is a big project". Everyone signed in can see big projects (headings only). Sheet: Macro tasks has a "Part of" column (parent T- ID, or "Big project"), synced both ways.
- Finished items leave the workflow after 48 hours (2026-12-08, migration 014): a trigger stamps projects/tasks.finished_at when status becomes Done or Parked (cleared on reopen; Done also fills closed_on). App: the Open view keeps them for 48 hours, then they only show under Done and behind "Show N finished more than 2 days ago" on their project page. Sheet: sheet-sync pull returns an `archive` list (finished 48+ hours ago) and leaves those rows out of pull and snapshot; the Apps Script archive_ step moves them from Macro tasks / One-time tasks to a "Done archive" tab (typed columns shift up, formula columns stay) and takes reopened items back off it. Weekly review "Done in last 7 days" and "Next new task ID" also count the archive.
- Shared owners (2026-12-09, migration 015): projects, tasks and routines have co_owner_ids (uuid[]) next to owner_id (the main owner). Every owner sees the item under Mine, can open it, and counts it in Weekly review load. Forms have an "Also owned by" checkbox row. A trigger drops duplicates and the main owner from the list. Sheet: the Owner column can hold several names ("Grant/Brandon", "Grant, Brandon", "Grant & Brandon", "Grant and Brandon"); if every name matches a person they are linked, otherwise the text is kept as a label. The app writes them back as "Grant/Brandon", and the hourly check ignores spacing and order.
- Calendar and colors (2026-12-09): a Calendar tab shows due dates for tasks, project deadlines and stage deadlines on a month grid (an agenda list on phones). It opens on your own items; "Whose" switches to Everyone or any one person (including Managers and Staff), "Store" narrows to one store, and checkboxes add routine next-due dates and finished items. Colors are navy and orange (light) with a matching dark mode; --pri is the button color and --side-* the sidebar.
- Project page (2026-12-03): opening a project shows stages, a project checklist, tasks with their own to-do lists, files, an Updates feed and history. Progress fills in from all checked boxes (project checklist + task to-dos) and goes to the sheet rounded to 0/25/50/75/100%. With no checkboxes, the hand-picked Progress stays.
- @mentions in Updates create an in-app notification ("Mentioned you" on Work) and let that person open the project. No email yet.
- Anyone can hide a project, task or routine from their own screens (`hidden_items`). Nothing changes in the sheet or for anyone else; the Hidden filter shows them again.
- Slack DMs for @mentions: edge function `slack-notify` (called by a trigger on `notifications` through pg_net; key in sync_config.slack_hook_secret). The Slack app "Gateway Tasks" is made from `slack-app-manifest.yml`; its Bot User OAuth Token goes in the Supabase Edge Function secret `SLACK_BOT_TOKEN`. People are matched to Slack by email; if someone's Slack email is different, put their Slack member ID in people.slack_id.
