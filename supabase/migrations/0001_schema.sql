-- Kurama :: core schema (spec Section 9)
--
-- One team (Creator Flow marketing), one fixed pipeline. Files live in Google Drive; every
-- row here that mentions a file holds a Drive id or a link, never the bytes.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------- enums

create type user_role as enum ('director', 'creative');

-- The pipeline. Fixed on purpose: transitions are enforced in 0003, not configured.
create type item_status as enum (
  'planned', 'drafting', 'your_review', 'in_production', 'ready', 'live', 'blocked', 'cancelled'
);

-- "Your review" holds two kinds of review. The item says which one it is waiting for.
create type review_kind as enum ('copy', 'creative');

create type approval_decision as enum ('approved', 'changes_requested');

create type task_kind as enum ('ask', 'draft', 'newsletter', 'build_draft', 'home_brief');

create type task_status as enum ('queued', 'claimed', 'done', 'needs_nads', 'failed');

-- ---------------------------------------------------------------- people and sign-in

create table profiles (
  id               uuid primary key references auth.users (id) on delete cascade,
  email            text not null unique,
  full_name        text,
  avatar_url       text,
  role             user_role not null default 'creative',
  slack_user_id    text,
  -- The person's folder under "Creative Team". Item folders are created inside it.
  drive_folder_id  text,
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Who may sign in. An exact email beats a domain, so one address on an allowed domain
-- can still be given a different default role (Nads is 'director').
create table allowed_signins (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('domain', 'email')),
  value         text not null check (value = lower(btrim(value)) and value <> ''),
  default_role  user_role not null default 'creative',
  created_at    timestamptz not null default now(),
  unique (kind, value)
);

-- ---------------------------------------------------------------- planning

create table pillars (
  id        uuid primary key default gen_random_uuid(),
  name      text not null,
  audience  text not null check (audience in ('clients', 'creators')),
  sub_type  text,
  cadence   text,
  skills    text[] not null default '{}',
  active    boolean not null default true,
  unique nulls not distinct (name, sub_type)
);

create table recurring_items (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  pillar_id    uuid references pillars (id) on delete set null,
  format       text not null,
  channels     text[] not null default '{}',
  -- RFC 5545 rule, e.g. 'FREQ=WEEKLY;BYDAY=WE'. Expanded by the app, not the database.
  rrule        text not null,
  assignee_id  uuid references profiles (id) on delete set null,
  -- Business days between delivery and publish.
  lead_days    integer not null default 2 check (lead_days >= 0),
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- content

create table content_items (
  id                   uuid primary key default gen_random_uuid(),
  title                text not null check (btrim(title) <> ''),
  pillar_id            uuid references pillars (id) on delete set null,
  campaign_tag         text,
  format               text not null default 'static',
  channels             text[] not null default '{}',
  publish_at           timestamptz,
  delivery_due         date,
  recurring_item_id    uuid references recurring_items (id) on delete set null,
  assignee_id          uuid references profiles (id) on delete set null,
  status               item_status not null default 'planned',
  review_kind          review_kind,
  blocked_reason       text,
  brief                text,
  approved_copy        text,
  approved_meta        jsonb,
  approved_version_id  uuid,
  drive_folder_id      text,
  -- {klaviyo_template, klaviyo_campaign, postiz_post, canva, live_url, scheduled_at}
  links                jsonb not null default '{}'::jsonb,
  source_sheet_ref     jsonb,
  -- Board ordering within a column. Fractional, so a drag writes one row.
  position             double precision not null default 1000,
  created_by           uuid references profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  -- Your review always says which review it is waiting for, and nothing else carries one.
  constraint review_kind_matches_status
    check ((status = 'your_review') = (review_kind is not null)),
  constraint blocked_has_reason
    check (status <> 'blocked' or nullif(btrim(blocked_reason), '') is not null)
);

create index content_items_status_idx   on content_items (status, position);
create index content_items_assignee_idx on content_items (assignee_id, delivery_due);
create index content_items_publish_idx  on content_items (publish_at);
create index content_items_due_idx      on content_items (delivery_due);
create unique index content_items_sheet_ref_idx on content_items ((source_sheet_ref ->> 'key'))
  where source_sheet_ref ? 'key';

-- Every draft of the words. The Operator writes these; Nads can too when he edits in Review.
create table content_versions (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references content_items (id) on delete cascade,
  copy        text,
  meta        jsonb not null default '{}'::jsonb,
  brief       text,
  -- Critic flags for Nads, e.g. [{"code":"offer_end_date","message":"..."}]. Never full reports.
  flags       jsonb not null default '[]'::jsonb,
  -- Exactly one of: written by the Operator, or by a person.
  author_operator  boolean not null default false,
  author_id        uuid references profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint version_has_one_author
    check (author_operator <> (author_id is not null))
);

create index content_versions_item_idx on content_versions (item_id, created_at desc);

alter table content_items
  add constraint content_items_approved_version_fk
  foreign key (approved_version_id) references content_versions (id) on delete set null;

-- Creative files. A pointer into Drive (or a pasted Canva/Figma/Drive link) plus the
-- workflow state around it.
create table assets (
  id               uuid primary key default gen_random_uuid(),
  item_id          uuid not null references content_items (id) on delete cascade,
  version          integer not null default 0,
  drive_file_id    text,
  file_name        text not null,
  mime             text,
  size_bytes       bigint,
  web_view_link    text,
  thumbnail_link   text,
  uploaded_by      uuid references profiles (id) on delete set null,
  is_final         boolean not null default false,
  -- The Drive folder the file sits in now: Drafts/ until approved, Final/ after.
  drive_parent_id  text,
  -- Stamped once the file has been moved into Final/ and renamed.
  filed_at         timestamptz,
  filing_error     text,
  filing_attempts  integer not null default 0,
  created_at       timestamptz not null default now(),
  unique (item_id, version),
  constraint asset_points_somewhere check (drive_file_id is not null or web_view_link is not null)
);

-- The Drafts/ watcher relies on this to never register the same file twice.
create unique index assets_drive_file_idx on assets (drive_file_id) where drive_file_id is not null;
create index assets_pending_filing_idx on assets (created_at) where is_final and filed_at is null;

create table comments (
  id               uuid primary key default gen_random_uuid(),
  item_id          uuid not null references content_items (id) on delete cascade,
  asset_id         uuid references assets (id) on delete set null,
  author_id        uuid references profiles (id) on delete set null,
  author_operator  boolean not null default false,
  body             text not null check (btrim(body) <> ''),
  resolved         boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint comment_has_one_author check (author_operator <> (author_id is not null))
);

create index comments_item_idx on comments (item_id, created_at);

-- One row per person who should see a comment. Drives "Feedback waiting".
create table comment_recipients (
  comment_id  uuid not null references comments (id) on delete cascade,
  profile_id  uuid not null references profiles (id) on delete cascade,
  reason      text not null default 'thread',
  read_at     timestamptz,
  primary key (comment_id, profile_id)
);

create index comment_recipients_unread_idx on comment_recipients (profile_id) where read_at is null;

-- Only Nads decides. The trigger in 0003 enforces that and fills decided_by itself.
create table approvals (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references content_items (id) on delete cascade,
  kind        review_kind not null,
  decision    approval_decision not null,
  decided_by  uuid references profiles (id) on delete set null,
  version_id  uuid references content_versions (id) on delete set null,
  asset_id    uuid references assets (id) on delete set null,
  comment     text,
  created_at  timestamptz not null default now(),
  constraint changes_need_a_comment
    check (decision = 'approved' or nullif(btrim(comment), '') is not null)
);

create index approvals_item_idx on approvals (item_id, created_at desc);

-- ---------------------------------------------------------------- the Operator

create table operator_tasks (
  id              uuid primary key default gen_random_uuid(),
  kind            task_kind not null,
  item_id         uuid references content_items (id) on delete cascade,
  request         text,
  status          task_status not null default 'queued',
  due_at          timestamptz,
  result_summary  text,
  question        text,
  created_by      uuid references profiles (id) on delete set null,
  claimed_at      timestamptz,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz
);

create index operator_tasks_queue_idx on operator_tasks (status, due_at nulls last, created_at);
-- At most one open drafting task per item, so a re-run never queues a second.
create unique index operator_tasks_open_draft_idx on operator_tasks (item_id, kind)
  where status in ('queued', 'claimed') and kind in ('draft', 'newsletter', 'build_draft');

create table task_messages (
  id               uuid primary key default gen_random_uuid(),
  task_id          uuid not null references operator_tasks (id) on delete cascade,
  author_operator  boolean not null default false,
  author_id        uuid references profiles (id) on delete set null,
  body             text not null check (btrim(body) <> ''),
  -- [{"name": "...", "url": "...", "drive_file_id": "..."}]
  attachments      jsonb not null default '[]'::jsonb,
  created_at       timestamptz not null default now(),
  constraint message_has_one_author check (author_operator <> (author_id is not null))
);

create index task_messages_task_idx on task_messages (task_id, created_at);

create table operator_runs (
  id           uuid primary key default gen_random_uuid(),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  summary      text,
  -- {"connectors": {"klaviyo": "ok", "postiz": "needs_login", ...}, "done": 3, "stuck": 1}
  health       jsonb not null default '{}'::jsonb
);

create table home_briefs (
  date                   date primary key,
  body                   text not null,
  monday_talking_points  text,
  updated_at             timestamptz not null default now()
);

create table target_metrics (
  metric      text not null,
  period      text not null,
  value       numeric,
  target      numeric,
  updated_at  timestamptz not null default now(),
  primary key (metric, period)
);

-- ---------------------------------------------------------------- reminders and settings

create table reminder_rules (
  id        uuid primary key default gen_random_uuid(),
  key       text not null unique,
  name      text not null,
  trigger   jsonb not null default '{}'::jsonb,
  template  text not null,
  enabled   boolean not null default true
);

create table notifications (
  id             uuid primary key default gen_random_uuid(),
  rule_id        uuid references reminder_rules (id) on delete set null,
  item_id        uuid references content_items (id) on delete cascade,
  to_profile_id  uuid references profiles (id) on delete set null,
  -- Channel posts (the Monday summary) have no profile.
  to_channel     text,
  body           text not null,
  status         text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  error          text,
  -- The sender inserts with this first, so a retry or an overlapping cron run never sends twice.
  dedupe_key     text not null unique,
  created_at     timestamptz not null default now(),
  sent_at        timestamptz
);

create table settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);

-- Nads's Friday log, for the "hours on marketing ops" success measure.
create table ops_hours (
  week_start  date primary key check (extract(isodow from week_start) = 1),
  hours       numeric not null check (hours >= 0),
  updated_at  timestamptz not null default now()
);

create table audit_log (
  id          bigserial primary key,
  -- A profile id, 'operator', or 'system' (crons).
  actor       text not null,
  action      text not null,
  entity      text not null,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  created_at  timestamptz not null default now()
);

create index audit_log_entity_idx on audit_log (entity, entity_id, created_at desc);
create index audit_log_recent_idx on audit_log (created_at desc);
