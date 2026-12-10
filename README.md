# Kurama

Where Creator Flow marketing is planned, prepared and approved. Claude (the Operator) does the work, Nads approves and publishes, and the creative team sees the plan and delivers.

The spec is [KURAMA_IMPLEMENTATION.md](KURAMA_IMPLEMENTATION.md). What changed from ContentOps, and why, is in [docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md).

## How it hangs together

```
Planned → Drafting → Your review → In production → Ready → Live
              ↑           │ (changes requested)
              └───────────┘
Any stage → Blocked (reason) | Cancelled
```

- **Two roles.** `director` (Nads) does everything and is the only one who can approve. `creative` (Ayesha, Achintha, Janith) reads the whole plan and, on their own items, uploads and comments.
- **Approvals are the only way out of Your review.** A trigger on `approvals` refuses anyone who isn't an active director, sets `decided_by` itself, and moves the item. Nothing else can change the status of an item in Your review: not the Board, not the service role, not the Operator.
- **The Operator** is Claude in Nads's account. It reaches the database through the Supabase connector and calls only the `op_*` functions in `supabase/migrations/0005_operator.sql`. It has no `auth.uid()`, so it can never approve. Signed-in users can't call `op_*` at all.
- **The Ask box** (Nads only) is the Ask Claude button in the nav, or ⌘K / Ctrl+K on any screen. Each request becomes an `operator_tasks` row that Claude claims on its next pass and answers in the thread at `/ask/<id>`. On an item page the request is linked to that item. If Nads replies to a finished request (including one where Claude asked him something), it goes back in Claude's queue automatically. The Ask tab badge counts requests waiting on his answer.
- **Files live in Google Drive only.** Item folders are `<person folder>/<YYYY>/<MM Month>/<item-slug>/{Drafts,Final}`. Uploads go to `Drafts/`, and an upload on an item in production sends it to Your review. On creative approval, the filing cron moves the file to `Final/` as `<item-slug>_final.<ext>`. Supabase holds Drive ids and metadata, never bytes.
- **The app never calls AI models**, Klaviyo, Postiz, CreatorFlow or Meta. It holds Supabase, Google Drive and (from step 2) Slack bot credentials only.
- **Dates are Sydney dates.** The server clock is UTC, so "today", due dates and publish times go through `src/lib/dates.ts` with an explicit zone.

## Setup

### 1. Install

```bash
npm install
```

### 2. Supabase

Apply `supabase/migrations/` in order (`npx supabase db push` on a linked project, or the Supabase connector's `apply_migration`):

| File | What |
|---|---|
| `0001_schema.sql` | Tables (spec Section 9) |
| `0002_auth.sql` | Allow-list sign-in, `is_director()`, audit log |
| `0003_workflow.sql` | Status guard, approvals, asset versions, comment fan-out |
| `0004_rls.sql` | Row level security |
| `0005_operator.sql` | `op_*` functions, locked away from app users |
| `0006_config.sql` | Allow-list, Drive folder ids, Slack channel, pillars, reminder rules |
| `0007_views.sql` | `item_cards` read model |
| `0008_ask.sql` | Ask box: Nads-only threads; a reply on a finished ask re-queues it for Claude |

Enable Google as an auth provider and set the redirect URL to `https://YOUR_APP/auth/callback`.

Sign-in is allowed for the `creatorflow.com.au` domain and `janith@roar.global`. `nadeem@creatorflow.com.au` becomes `director`, and everyone else defaults to `creative`. Change the list in the `allowed_signins` table (Settings, from step 2).

`supabase/seed.sql` adds five synthetic `[Sample]` items for a first look. Don't run it on a project that holds real work.

### 3. Google Drive

Drive runs as one Google account through an OAuth refresh token. The org blocks service-account keys.

1. In the GCP project, enable the **Google Drive API**. Create an OAuth client ID (Web application) with `http://localhost:53682/` as a redirect URI.
2. Run the one-time consent as the account that owns "Creative Team":

   ```bash
   GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_CLIENT_SECRET=... npm run drive:token
   ```

3. Store the printed refresh token as `GOOGLE_OAUTH_REFRESH_TOKEN`.
4. Run `npm run drive:check` to confirm the account can write to the root folder.

Folder ids live in the `settings` table under `drive`: the root, the `Claude` folder for the Operator's outputs, and one folder per person keyed by email.

### 4. Environment

```bash
cp .env.example .env.local
```

`SUPABASE_SERVICE_ROLE_KEY`, the Google secrets and `SLACK_BOT_TOKEN` are server-only. Put them in the host's secrets, never in the repo.

### 5. Run

```bash
npm run dev
```

## Commands

```bash
npm run dev        # local dev server
npm run build      # production build
npm run typecheck  # tsc --noEmit
npm test           # unit tests (dates, Drive naming, cron auth, public URL)
npm run test:db    # permission and pipeline tests against a throwaway Postgres (needs Docker)
npm run db:types   # regenerate database types from the linked project
npm run drive:check
```

`npm run test:db` starts `postgres:15` in Docker and applies `supabase/tests/bootstrap.sql`, a stand-in for Supabase's `auth` schema, API roles and default grants. It then applies every migration, runs `supabase/tests/*.test.ts`, and removes the container. It never touches a real project.

## Deployment

Roar AI, project `ContentOps`. It deploys from `main` on push. See [DEPLOYMENT.md](DEPLOYMENT.md) for IDs, redirect URLs and scheduled jobs.

| Endpoint | Cadence | Does |
|---|---|---|
| `/api/cron/file-creatives` | every 5 min | Moves approved creatives into the item's `Final/` |

Cron routes skip the auth middleware and accept `x-roar-cron-secret: $ROAR_CRON_SECRET` (Roar scheduled jobs) or `Authorization: Bearer $CRON_SECRET` (manual runs). **Redeploy after creating or changing a Roar job.** The secret is injected at deploy time.

`NEXT_PUBLIC_*` values are inlined at build time, so set them before the first build.

## Layout

```
src/
  app/
    (app)/          board, calendar, inbox, ask, items/[itemId]: everything behind sign-in
    actions/        server actions: board moves, approvals, comments, ask
    api/            upload (streams to Drive), cron/file-creatives, health
    auth/           Google sign-in callback (allow-list check)
  components/       board, calendar, item page pieces, UI primitives
  lib/
    dates.ts        Sydney/Colombo-aware dates
    pipeline.ts     stages, labels, what can be dragged where
    drive/          Drive client, item folders, naming, filing worker
    supabase/       browser, server and service-role clients
supabase/
  migrations/       the schema, in order
  tests/            database tests (npm run test:db)
  archive/          the old ContentOps migrations, for reference only
```

## Data handling

- Creator names, client-facing copy and campaign details are confidential. Files live in the company Google Drive, and metadata lives in Supabase.
- RLS is on for every table. The service-role key bypasses it and is used only by the crons and to record Drive folder ids.
- Every `op_*` call, approval and change to items, settings or the allow-list is written to `audit_log`.
- Never commit `.env*` files or secrets. Use synthetic data locally.
