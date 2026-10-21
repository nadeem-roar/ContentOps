# ContentOps → Kurama: gap analysis

Written 21 Oct 2026 against `KURAMA_IMPLEMENTATION.md` v1 (slim). For Nads to approve before any build work starts.

## Verdict

**Build on ContentOps. No rebuild needed.**

The codebase is small (about 6,400 lines), typed throughout, and well commented. `tsc --noEmit` is clean and all 39 tests pass. The parts that were hard to get right are solid and worth keeping: the Drive client with OAuth refresh-token auth, streamed uploads with a real byte cap, idempotent Drive filing, the auth redirect behind Roar's proxy, cron auth that accepts `ROAR_CRON_SECRET`, and RLS checks that catch silent failures.

What changes is mostly the **data model and workflow**. ContentOps is a configurable, multi-client agency board. Kurama is one team, a fixed 6-stage pipeline, and approvals as first-class records. Expect most migrations to be rewritten and most of the UI around the board to be rebuilt. The plumbing stays.

## Keep

| Area | Where | Notes |
|---|---|---|
| Google sign-in via Supabase Auth | `src/app/auth/callback`, `src/middleware.ts`, `src/app/login` | Keep the flow. The allow-list check changes (see Rework). |
| Public origin behind the proxy | `src/lib/public-url.ts` (+ tests) | Roar fix. Keep as is. |
| Cron auth | `src/lib/cron-auth.ts` (+ tests) | Roar fix (`x-roar-cron-secret` or Bearer). Keep. |
| Drive client | `src/lib/drive/client.ts` | OAuth refresh token, `ensureFolder`, `moveAndRename`, streamed `uploadFile`, `downloadFile`. Keep. Folder layout changes. |
| Drive preflight | `scripts/check-drive.mjs`, `scripts/get-drive-token.mjs` | Keep. Extend `drive:check` to verify the three person folders and the `Operator` folder. |
| Streamed upload route | `src/app/api/assets/upload/route.ts` | Keep the streaming and the 500 MB cap. Change the permission check and the target folder. |
| Asset versioning | `assign_asset_version` trigger with advisory lock (0006) | Keep the logic and move it onto the new `assets` table. |
| Comments and unread inbox | `comments`, `comment_recipients`, `fan_out_comment`, `my_unread_count` | Keep. These power "Feedback waiting" on My Work. Add `author_operator`. |
| Board drag and fractional ordering | `src/components/board/*`, `position_between` | Keep. The columns become the fixed stages. |
| Month calendar with drag to reschedule | `src/components/calendar/calendar-grid.tsx` | Keep. Add a week view and channel colours, and make it read-only for creatives. |
| `addBusinessDays` | `src/lib/automations/engine.ts` | Keep the function. Most of the engine around it goes (see Remove). |
| shadcn/ui primitives, Tailwind, Dockerfile, health route | `src/components/ui`, `Dockerfile`, `/api/health` | Keep. |
| Deployment notes | `DEPLOYMENT.md` | Keep and update: app id, Supabase project, Drive root and cron jobs all change. |

## Rework

| Area | Today | Kurama |
|---|---|---|
| **Multi-client layer** | `clients` table, `client_id NOT NULL` on items, Clients page, client in filenames and Drive paths | Remove. Creator Flow only. |
| **Campaigns** | `campaigns` table and page | Replace with `campaign_tag text` on items. Campaign pages are on the Later list. |
| **Roles** | 7-value enum (`admin` … `viewer`). The first sign-in becomes `admin`, everyone else `viewer`. | Two roles: `director` and `creative`. New allowed users default to `creative`. Nads is seeded as `director` by email, not by "first to sign in". |
| **Allow-list** | `ALLOWED_EMAIL_DOMAINS` env var plus a DB setting read by `handle_new_user`. Domains only. | An `allowed_signins` table (domain or exact email) that both the callback and the trigger read, editable in Settings. Needed for `janith@roar.global`. |
| **Pipeline** | 8 free-text columns plus a `stage_type` enum, each column with a role, editable | Fixed statuses: `planned, drafting, your_review, in_production, ready, live, blocked, cancelled`, plus `review_kind`. Transitions enforced in SQL, not by editable rules. |
| **Approvals** | Implied by dragging a card into "Approved". `approved_by := auth.uid()` in a trigger. Any writer role can do it. | An `approvals` table with a director-only trigger that sets `decided_by` server-side. Only an approval moves an item out of Your review. Tests prove creatives and `op_*` can't approve. |
| **Content items** | `hook`, `caption`, single `channel`, `due_date`, `scheduled_for`, `priority` | Section 9 shape: `channels[]`, `publish_at`, `delivery_due`, `brief`, `approved_copy`, `approved_meta`, `links jsonb`, `source_sheet_ref`, `recurring_item_id`. New `content_versions` table for drafts. |
| **Drive layout** | `<root>/<Client>/<Campaign>/{Working,Final}`. Root comes from an env var. | `<person folder>/<YYYY>/<MM Month>/<item-slug>/{Drafts,Final}`. Folder IDs live in `settings`. Folders move on reassignment. |
| **Drive filing** | `fileApprovedAssets`: moves files to `Final/` with the name `client_campaign_channel-format_date_vN.ext` | Same move logic, triggered by a creative approval. The name becomes `<item-slug>_final.<ext>`. |
| **Write permissions (RLS)** | Any non-viewer role can edit any card. Uploads by role. | Director: everything. Creative: status changes (In production ↔ Your review only), uploads and comments **on their own items**. Can't change copy, dates or assignee. Probably needs a `SECURITY DEFINER` RPC for the creative status move rather than column-level RLS. |
| **Activity log** | `activity` table, app-inserted | Becomes `audit_log` (actor, before/after). `op_*` functions write to it. |
| **Timezone** | `toDateOnly` uses the server's local time. Nothing sets `TZ`, so the Roar container is almost certainly on UTC, not Sydney. The commit fixed the UTC-conversion bug but not the zone. | Work out dates explicitly in `Australia/Sydney` (due dates) and `Asia/Colombo` (Monday 9:00 Slack post), not from the server clock. Add tests. |
| **Inbox page** | Standalone `/inbox` | Folds into My Work ("Feedback waiting") and the Review tabs. The route can stay as a fallback. |

## Remove

| What | Why |
|---|---|
| WIP limits (`wip_limit`, `enforce_wip_limit` trigger) | Section 12. Not in v1. |
| Editable automations (`automations` table, engine actions, `bump_automation_run`, seed rules) | Kurama's transitions are fixed and driven by approvals, the Drive watcher and `op_*` functions. A rules engine adds clicks and an attack surface. Keep only `addBusinessDays` and the "evaluate before writing" pattern. |
| Least-loaded auto-assignment (`leastLoadedForRole`) | Nads assigns. Capacity balancing is on the Later list. |
| Publish scheduler cron (`/api/cron/scheduler`, `due_for_publish`) | Kurama never moves to Live on a timer. The Operator does it with `op_set_live` after it sees the item scheduled in Klaviyo/Postiz. Delete the Roar job `0d21d16a…` too. |
| Clients and Campaigns pages and dialogs | See Rework. |
| `vercel.json` crons, `supabase/optional/scheduled_jobs.sql` | Roar runs the jobs. Leaving these in risks double-firing if someone applies them. |
| `priority` | Not in the spec. Add it back if Nads misses it. |

## Build new

| Item | Notes |
|---|---|
| Schema (Section 9) | Fresh migrations `0007+` that drop or rename the old tables. See question 3 on existing data. |
| `allowed_signins`, Settings page | Allow-list and roles, Drive folder IDs, Slack IDs and reminder rules, recurring items, Klaviyo audience presets, targets. |
| Home | Waiting on you, Late, Ships this week, Targets pace, Operator status, Monday talking points, success measures, Friday hours log (`ops_hours`). |
| Review | Copy, Creative and Ready to schedule tabs, batch approve, critic flags only. Mobile layout. |
| Ask box (`⌘K` and on every screen) | Creates an `operator_tasks` row. Thread view from `task_messages`. |
| My Work | Due this week, Coming up (4 weeks), Feedback waiting, Drive folder link. Nads can view anyone's. |
| Item page | Rebuild of `board/[cardId]` around brief, approved copy and meta, versions, files, comments, activity and links. |
| `op_*` functions | All 12 in Section 8, `SECURITY DEFINER`, validated, audited. Tests: can't approve, can't leave Your review, can't change settings. |
| `operator/OPERATOR.md` | From Appendix C. |
| Drive `Drafts/` watcher | 15-minute cron that lists each open item's `Drafts/`, registers new files as versions, and moves the item to Your review (creative). |
| Slack reminders | 15-minute cron plus the Monday post. Bot token only (`chat:write`, `im:write`, `users:read`). Templates from Appendix B. Every send logged in `notifications`. Idempotent so a retry never double-DMs. |
| Recurring items | `rrule` expansion into Planned items with `lead_days`. Planned → Drafting creates an Operator task 7 days ahead (social) or 3 days ahead (newsletters). |
| Sheet import | `op_import_content_rows`: alias map, header on row 5, year taken from the tab, recurring phrases, status and assignee maps, import report. Unit tests on the parser. |
| Fresh Faces | Tuesday recurring item and Operator task, plus the shortlist UI on the item. |
| `docs/TEAM_GUIDE.md`, `CLAUDE.md`, README, `.env.example` | `.env.example` gains `SLACK_BOT_TOKEN` and loses the service-account and `GOOGLE_DRIVE_ROOT_FOLDER_ID` lines. |
| Rename to Kurama | Package name, UI strings, Roar app display name. The URL stays `contentops-acd1.roarai.app` unless Nads adds a domain. |

## Decisions (Nads, 22 Oct 2026)

1. **Supabase:** reuse and overwrite the existing ContentOps project (`titpmpvwckvpfbiwtvyc`). Hosting stays on Roar AI.
2. **Repo:** stays at `github.com/nadeem-roar/ContentOps`. Access from this machine confirmed.
3. **Data:** start afresh. The schema is a clean reset; nothing in the old tables is kept.
4. **Drive:** Operator outputs go in a new `Claude` folder under "Creative Team" (the spec calls it `Operator`).
5. **Slack:** marketing channel is `#marketing-creative`. Bot token still to come.

## Questions for Nads before build (answered above)

1. **Hosting and accounts (raise now, before real data).** The company's written rules approve the company Vercel team and company AWS/GCP for anything with client or user data. Roar AI isn't on that list (spec 13.5). Also, `DEPLOYMENT.md` says the Supabase project (`titpmpvwckvpfbiwtvyc`) and the GitHub repo are in **personally-named accounts**. The spec assumes "company Supabase". Kurama will hold creator names, client-facing copy and Klaviyo links. Please confirm with the Roar Global AI team that Roar AI and this Supabase project are approved, or move Supabase into the company account, before importing the real sheet. Until then I'll build and test against synthetic seed data only.
2. **GitHub repo.** `nadeem-roar/ContentOps` is a personal account, which the company rules ask me to flag. You've confirmed it stays there, so I'll proceed on that basis. Also, `git fetch` from this machine just returned "Repository not found". The local copy is current to 19 Sep, but please check the repo still exists under that name and that this machine's credentials can reach it.
3. **Existing data.** Is there anything in the live ContentOps database worth keeping (cards, comments, Drive files under "ContentOps Creatives")? If not, I'll write the Kurama schema as a clean reset. That's simpler and safer than an in-place conversion.
4. **Drive root.** ContentOps today files into a Shared Drive (`ContentOps Creatives`). The spec moves to the "Creative Team" folder in your My Drive, and later into a Shared Drive. Is the refresh token's Google account allowed to write into "Creative Team" and all three person folders? `npm run drive:check` will confirm this once the IDs are in Settings.
5. **Slack (spec 13.2).** The bot token, the marketing channel name, and whether Ayesha, Achintha and Janith are all in the workspace. This is only needed for step 2. I'll build the sender against a stub until then.

The switch-over date (13.3) and the Supabase connector (13.1) don't block step 1.

## Proposed order (matches spec Section 11)

1. **Foundations:** rename, clean-reset schema, roles and allow-list, approvals trigger, `op_*` stubs with permission tests, synthetic seed data.
2. **Plan and team:** Calendar, Board, My Work, Item page, Drive folders, uploads, `Drafts/` watcher, Slack, recurring items, import.
3. **Nads and the Operator:** Home, Review, Ask, full `op_*`, `OPERATOR.md`, Fresh Faces.
