-- ONE-OFF, generated 2026-12-10. Paste the whole file into the Supabase SQL Editor and click Run, once.
-- It is supabase/reset/drop_contentops.sql followed by supabase/migrations/0001..0008, unchanged.
-- It wipes the old ContentOps tables (login accounts are kept). Never run it again after Kurama holds real work.


-- ================================================================ supabase/reset/drop_contentops.sql

-- ONE-OFF. Clears the old ContentOps schema out of project titpmpvwckvpfbiwtvyc so the
-- Kurama migrations can be applied to a clean public schema. Nads decided to start afresh
-- (22 Oct 2026): nothing in these tables is kept.
--
-- Run once, before supabase/migrations/0001..0007. Never run it again after Kurama holds
-- real work. auth.users is left alone; leftover accounts are re-checked against the
-- allow-list by ensure_profile() at their next sign-in.

begin;

-- The old sign-up trigger lives on auth.users, outside public, so the schema drop below
-- would leave it pointing at a function that no longer exists and break every sign-in.
drop trigger if exists on_auth_user_created on auth.users;

drop schema public cascade;
create schema public;

-- Supabase's standard grants and default privileges for the public schema.
grant usage on schema public to postgres, anon, authenticated, service_role;
grant all on schema public to postgres, service_role;
alter default privileges in schema public grant all on tables    to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to postgres, anon, authenticated, service_role;

-- Forget the old migration history so `supabase db push` applies 0001..0007 from scratch.
do $$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations;
  end if;
end;
$$;

commit;


-- ================================================================ supabase/migrations/0001_schema.sql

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


-- ================================================================ supabase/migrations/0002_auth.sql

-- Kurama :: who is signed in, who may sign in, and the audit trail

-- ---------------------------------------------------------------- helpers

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_updated_at        before update on profiles        for each row execute function set_updated_at();
create trigger recurring_items_updated_at before update on recurring_items for each row execute function set_updated_at();
create trigger content_items_updated_at   before update on content_items   for each row execute function set_updated_at();
create trigger comments_updated_at        before update on comments        for each row execute function set_updated_at();
create trigger settings_updated_at        before update on settings        for each row execute function set_updated_at();

-- Is the caller a signed-in, active team member?
create or replace function is_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from profiles where id = auth.uid() and active);
$$;

-- Is the caller Nads (or any active director)? The Operator has no auth.uid(), so this is
-- always false for it, whatever function it calls through.
create or replace function is_director()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from profiles where id = auth.uid() and active and role = 'director');
$$;

-- Who did this, for the audit log: the signed-in person, else whoever the calling
-- function said it was ('operator' from op_*, 'system' from crons), else the DB role.
create or replace function current_actor()
returns text
language sql
stable
as $$
  select coalesce(
    auth.uid()::text,
    nullif(current_setting('kurama.actor', true), ''),
    'db:' || current_user
  );
$$;

create or replace function write_audit(
  p_action text, p_entity text, p_entity_id text, p_before jsonb, p_after jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into audit_log (actor, action, entity, entity_id, before, after)
  values (current_actor(), p_action, p_entity, p_entity_id, p_before, p_after);
$$;

-- Generic row audit for the tables where "who changed what" matters.
create or replace function audit_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  key_value text;
begin
  if tg_op = 'DELETE' then
    key_value := coalesce(to_jsonb(old) ->> 'id', to_jsonb(old) ->> 'key');
    perform write_audit(lower(tg_op), tg_table_name, key_value, to_jsonb(old), null);
    return old;
  end if;

  key_value := coalesce(to_jsonb(new) ->> 'id', to_jsonb(new) ->> 'key');

  -- Skip no-op updates (e.g. a re-save that changes only updated_at).
  if tg_op = 'UPDATE'
     and (to_jsonb(old) - 'updated_at' - 'position') = (to_jsonb(new) - 'updated_at' - 'position') then
    return new;
  end if;

  perform write_audit(
    lower(tg_op), tg_table_name, key_value,
    case when tg_op = 'UPDATE' then to_jsonb(old) end,
    to_jsonb(new)
  );
  return new;
end;
$$;

create trigger content_items_audit   after insert or update or delete on content_items   for each row execute function audit_row();
create trigger approvals_audit       after insert                     on approvals       for each row execute function audit_row();
create trigger profiles_audit        after update or delete           on profiles        for each row execute function audit_row();
create trigger allowed_signins_audit after insert or update or delete on allowed_signins for each row execute function audit_row();
create trigger settings_audit        after insert or update or delete on settings        for each row execute function audit_row();

-- ---------------------------------------------------------------- the allow-list

-- The role an address would get, or null if it may not sign in. Exact email wins over domain.
create or replace function signin_role_for(p_email text)
returns user_role
language sql
stable
security definer
set search_path = public
as $$
  select default_role
  from allowed_signins
  where (kind = 'email'  and value = lower(btrim(p_email)))
     or (kind = 'domain' and value = lower(split_part(btrim(p_email), '@', 2)))
  order by (kind = 'email') desc
  limit 1;
$$;

-- Settings hold each person's Drive folder by email, so it can be set before they first sign in.
create or replace function person_drive_folder(p_email text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select value -> 'person_folders' ->> lower(p_email)
  from settings where key = 'drive';
$$;

-- First Google sign-in. Refusing here (not only in the app) means a leaked redirect URL
-- still cannot mint an account for someone off the list.
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  granted user_role := signin_role_for(new.email);
begin
  if granted is null then
    raise exception 'Kurama: % is not on the sign-in allow-list', new.email
      using errcode = 'check_violation';
  end if;

  insert into profiles (id, email, full_name, avatar_url, role, drive_folder_id)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url',
    granted,
    person_drive_folder(new.email)
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Called by the sign-in callback. Covers an auth user that already existed before the
-- profile did (accounts left over from ContentOps), and re-checks the allow-list for
-- everyone, so taking a domain off the list locks its people out at their next sign-in.
-- Returns the caller's profile, or null if they may not use Kurama.
create or replace function ensure_profile()
returns profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  uid     uuid := auth.uid();
  u       auth.users%rowtype;
  granted user_role;
  result  profiles%rowtype;
begin
  if uid is null then
    return null;
  end if;

  select * into u from auth.users where id = uid;
  granted := signin_role_for(u.email);

  if granted is null then
    return null;
  end if;

  insert into profiles (id, email, full_name, avatar_url, role, drive_folder_id)
  values (
    uid,
    lower(u.email),
    coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
    u.raw_user_meta_data ->> 'avatar_url',
    granted,
    person_drive_folder(u.email)
  )
  on conflict (id) do nothing;

  select * into result from profiles where id = uid and active;
  return result;
end;
$$;


-- ================================================================ supabase/migrations/0003_workflow.sql

-- Kurama :: the pipeline and the rules that keep it honest (spec Section 5)
--
--   Planned → Drafting → Your review → In production → Ready → Live
--                 ↑           │ (changes requested)
--                 └───────────┘
--   Any stage → Blocked (reason) | Cancelled
--
-- The one rule everything else hangs off: only an approval moves an item out of Your
-- review, and only a director can make an approval. Nads can still block or cancel
-- something that is waiting on him.

-- ---------------------------------------------------------------- status transitions

create or replace function guard_status_change()
returns trigger
language plpgsql
as $$
begin
  if new.status = old.status then
    return new;
  end if;

  if old.status = 'your_review'
     and coalesce(current_setting('kurama.via_approval', true), '') <> 'on'
     and not (new.status in ('blocked', 'cancelled') and is_director()) then
    raise exception 'Kurama: only an approval can move "%" out of Your review', old.title
      using errcode = 'check_violation';
  end if;

  -- Leaving Your review always clears the review kind; entering it must set one.
  if new.status <> 'your_review' then
    new.review_kind := null;
  end if;

  if new.status <> 'blocked' then
    new.blocked_reason := null;
  end if;

  return new;
end;
$$;

create trigger content_items_guard_status
  before update of status on content_items
  for each row execute function guard_status_change();

-- Nothing is ever born past Planned/Drafting except history from the sheet import (Live)
-- or an Operator-created item. Inserting straight into Your review would skip the guard.
create or replace function guard_status_insert()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'your_review' then
    raise exception 'Kurama: items cannot be created in Your review'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger content_items_guard_status_insert
  before insert on content_items
  for each row execute function guard_status_insert();

-- ---------------------------------------------------------------- approvals

-- Before insert: who may decide, and on what.
create or replace function check_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  item content_items%rowtype;
begin
  if not is_director() then
    raise exception 'Kurama: only a director can approve or request changes'
      using errcode = 'insufficient_privilege';
  end if;

  -- Never trust the client for these.
  new.decided_by := auth.uid();
  new.created_at := now();

  select * into item from content_items where id = new.item_id for update;

  if not found then
    raise exception 'Kurama: item % not found', new.item_id;
  end if;

  if item.status <> 'your_review' or item.review_kind <> new.kind then
    raise exception 'Kurama: "%" is not waiting for % review', item.title, new.kind
      using errcode = 'check_violation';
  end if;

  -- Pin what was approved: the latest words, or the latest file.
  if new.kind = 'copy' then
    select id into new.version_id
    from content_versions where item_id = new.item_id
    order by created_at desc, id desc limit 1;

    if new.version_id is null then
      raise exception 'Kurama: "%" has no draft to review', item.title;
    end if;
  else
    select id into new.asset_id
    from assets where item_id = new.item_id
    order by version desc limit 1;

    if new.asset_id is null then
      raise exception 'Kurama: "%" has no creative to review', item.title;
    end if;
  end if;

  return new;
end;
$$;

create trigger approvals_check
  before insert on approvals
  for each row execute function check_approval();

-- After insert: move the item. This is the only code path that sets kurama.via_approval.
create or replace function apply_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  item content_items%rowtype;
  v    content_versions%rowtype;
begin
  select * into item from content_items where id = new.item_id;

  perform set_config('kurama.via_approval', 'on', true);

  if new.kind = 'copy' and new.decision = 'approved' then
    select * into v from content_versions where id = new.version_id;

    update content_items set
      approved_copy       = v.copy,
      approved_meta       = v.meta,
      approved_version_id = v.id,
      brief               = coalesce(v.brief, brief),
      -- Nobody to hand it to means the Operator builds it (newsletters): straight to Ready.
      status              = case when item.assignee_id is null then 'ready' else 'in_production' end::item_status
    where id = new.item_id;

  elsif new.kind = 'copy' then
    update content_items set status = 'drafting' where id = new.item_id;

    -- Hand it back to the Operator with Nads's note as the request.
    insert into operator_tasks (kind, item_id, request, due_at, created_by)
    values (
      case when 'email' = any(item.channels) then 'newsletter' else 'draft' end::task_kind,
      new.item_id,
      'Changes requested: ' || new.comment,
      now(),
      new.decided_by
    )
    on conflict do nothing;

  elsif new.decision = 'approved' then
    -- Creative approved: this file is the final. The filing cron moves it into Final/.
    update assets set is_final = true where id = new.asset_id;
    update content_items set status = 'ready' where id = new.item_id;

  else
    update content_items set status = 'in_production' where id = new.item_id;
  end if;

  -- Feedback always lands as a comment too, so it shows in the thread and in My Work.
  if nullif(btrim(new.comment), '') is not null then
    insert into comments (item_id, asset_id, author_id, body)
    values (new.item_id, new.asset_id, new.decided_by, new.comment);
  end if;

  perform set_config('kurama.via_approval', '', true);
  return new;
end;
$$;

create trigger approvals_apply
  after insert on approvals
  for each row execute function apply_approval();

-- Approvals are a record. Nobody rewrites them.
create or replace function approvals_are_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Kurama: approvals cannot be changed or deleted'
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger approvals_append_only
  before update or delete on approvals
  for each row execute function approvals_are_append_only();

-- ---------------------------------------------------------------- assets

-- Versions per item, assigned under a per-item lock so two uploads at once cannot both
-- read the same max(version).
create or replace function assign_asset_version()
returns trigger
language plpgsql
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.item_id::text, 0));

  select coalesce(max(version), 0) + 1 into new.version
  from assets where item_id = new.item_id;

  return new;
end;
$$;

create trigger assets_version
  before insert on assets
  for each row execute function assign_asset_version();

-- A new file on an item in production sends it to Nads for creative review. Same path
-- whether it was uploaded in Kurama or dropped in Drive and picked up by the watcher.
create or replace function asset_sends_for_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update content_items
  set status = 'your_review', review_kind = 'creative'
  where id = new.item_id and status = 'in_production';
  return new;
end;
$$;

create trigger assets_send_for_review
  after insert on assets
  for each row execute function asset_sends_for_review();

-- ---------------------------------------------------------------- comments

-- Who should see a new comment: the assignee, the director(s) when a creative writes,
-- anyone already in the thread, and anyone @named by the local part of their email.
create or replace function fan_out_comment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  mentioned text[];
begin
  select array_agg(distinct lower(m[1]))
  into mentioned
  from regexp_matches(new.body, '@([A-Za-z0-9._-]+)', 'g') as m;

  insert into comment_recipients (comment_id, profile_id, reason)
  select new.id, p.id,
    case
      when lower(split_part(p.email, '@', 1)) = any(coalesce(mentioned, '{}')) then 'mention'
      when p.id = i.assignee_id then 'assignee'
      when p.role = 'director' then 'director'
      else 'thread'
    end
  from profiles p
  join content_items i on i.id = new.item_id
  where p.active
    and p.id is distinct from new.author_id
    and (
      lower(split_part(p.email, '@', 1)) = any(coalesce(mentioned, '{}'))
      or p.id = i.assignee_id
      or (p.role = 'director' and not exists (
            select 1 from profiles d where d.id = new.author_id and d.role = 'director'))
      or p.id in (select c.author_id from comments c where c.item_id = new.item_id and c.id <> new.id)
    )
  on conflict do nothing;

  return new;
end;
$$;

create trigger comments_fan_out
  after insert on comments
  for each row execute function fan_out_comment();

create or replace function my_unread_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer from comment_recipients where profile_id = auth.uid() and read_at is null;
$$;

-- Fractional board ordering: a position between two neighbours.
create or replace function position_between(before_pos double precision, after_pos double precision)
returns double precision
language sql
immutable
as $$
  select case
    when before_pos is null and after_pos is null then 1000::double precision
    when before_pos is null then after_pos - 1000
    when after_pos is null then before_pos + 1000
    else (before_pos + after_pos) / 2
  end;
$$;


-- ================================================================ supabase/migrations/0004_rls.sql

-- Kurama :: row level security (spec Section 3)
--
-- director: everything, and the only one who can approve.
-- creative: reads the whole plan; on their own items can upload and comment. They never
--           write content_items directly: an upload moves their item to Your review
--           through a trigger (0003), so there is nothing for them to drag.
-- Operator: not a login. It goes through the op_* functions in 0005, which no app role
--           can execute.

alter table profiles           enable row level security;
alter table allowed_signins    enable row level security;
alter table pillars            enable row level security;
alter table recurring_items    enable row level security;
alter table content_items      enable row level security;
alter table content_versions   enable row level security;
alter table assets             enable row level security;
alter table comments           enable row level security;
alter table comment_recipients enable row level security;
alter table approvals          enable row level security;
alter table operator_tasks     enable row level security;
alter table task_messages      enable row level security;
alter table operator_runs      enable row level security;
alter table home_briefs        enable row level security;
alter table target_metrics     enable row level security;
alter table reminder_rules     enable row level security;
alter table notifications      enable row level security;
alter table settings           enable row level security;
alter table ops_hours          enable row level security;
alter table audit_log          enable row level security;

-- ---------------------------------------------------------------- the plan: everyone reads

create policy "members read profiles"  on profiles         for select using (is_member());
create policy "members read pillars"   on pillars          for select using (is_member());
create policy "members read recurring" on recurring_items  for select using (is_member());
create policy "members read items"     on content_items    for select using (is_member());
create policy "members read versions"  on content_versions for select using (is_member());
create policy "members read assets"    on assets           for select using (is_member());
create policy "members read comments"  on comments         for select using (is_member());
create policy "members read approvals" on approvals        for select using (is_member());

-- ---------------------------------------------------------------- director writes

create policy "director writes profiles" on profiles
  for update using (is_director()) with check (is_director());
create policy "director writes pillars" on pillars
  for all using (is_director()) with check (is_director());
create policy "director writes recurring" on recurring_items
  for all using (is_director()) with check (is_director());
create policy "director writes items" on content_items
  for all using (is_director()) with check (is_director());

-- Nads editing copy in Review saves a new version under his name.
create policy "director writes versions" on content_versions
  for insert with check (is_director() and author_id = auth.uid() and not author_operator);

-- The check_approval trigger enforces this too; RLS just refuses earlier.
create policy "director approves" on approvals
  for insert with check (is_director());

-- ---------------------------------------------------------------- creatives: own items only

create or replace function is_my_item(p_item_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from content_items i
    join profiles p on p.id = auth.uid() and p.active
    where i.id = p_item_id
      and (p.role = 'director' or i.assignee_id = p.id)
  );
$$;

create policy "upload to own items" on assets
  for insert with check (is_my_item(item_id) and uploaded_by = auth.uid());
-- Filing state and is_final are set by triggers and the service-role cron, not by people.

create policy "comment on own items" on comments
  for insert with check (is_my_item(item_id) and author_id = auth.uid() and not author_operator);
create policy "edit own comments" on comments
  for update using (author_id = auth.uid() or is_director())
  with check (author_id = auth.uid() or is_director());
create policy "delete own comments" on comments
  for delete using (author_id = auth.uid() or is_director());

create policy "read own recipients" on comment_recipients
  for select using (profile_id = auth.uid());
create policy "mark own read" on comment_recipients
  for update using (profile_id = auth.uid()) with check (profile_id = auth.uid());

-- ---------------------------------------------------------------- Nads only

create policy "director allow-list" on allowed_signins
  for all using (is_director()) with check (is_director());
create policy "director settings" on settings
  for all using (is_director()) with check (is_director());
create policy "director reminders" on reminder_rules
  for all using (is_director()) with check (is_director());
create policy "director notifications" on notifications
  for select using (is_director() or to_profile_id = auth.uid());

-- The Ask box: Nads files requests and talks in the thread. The Operator answers via op_*.
create policy "director tasks" on operator_tasks
  for select using (is_director());
create policy "director files asks" on operator_tasks
  for insert with check (is_director() and kind = 'ask' and status = 'queued' and created_by = auth.uid());
create policy "director task messages" on task_messages
  for select using (is_director());
create policy "director writes task messages" on task_messages
  for insert with check (is_director() and author_id = auth.uid() and not author_operator);

create policy "director runs"    on operator_runs  for select using (is_director());
create policy "director briefs"  on home_briefs    for select using (is_director());
create policy "director targets" on target_metrics for select using (is_director());
create policy "director hours"   on ops_hours
  for all using (is_director()) with check (is_director());
create policy "director audit"   on audit_log      for select using (is_director());

-- Nothing in the app may write the audit log directly; triggers and op_* do (security definer).


-- ================================================================ supabase/migrations/0005_operator.sql

-- Kurama :: the Operator's functions (spec Section 8)
--
-- The Operator is Claude in Nads's account, reaching this database through the Supabase
-- connector. It has no auth.uid(), so is_director() is false for it and the approvals
-- trigger refuses it. These functions are the only things it should call.
--
-- Every op_* function:
--   - is SECURITY DEFINER with a pinned search_path;
--   - validates its inputs and the item's status before writing;
--   - marks itself as the 'operator' for the audit log;
--   - never approves, never moves an item out of Your review, never touches settings.
--
-- None is executable by anon or authenticated, so nobody signed in to the app can call
-- them through the API.

-- Marks the transaction as Operator work, for audit_row() and write_audit().
create or replace function op_begin()
returns void
language sql
as $$
  select set_config('kurama.actor', 'operator', true);
$$;

-- ---------------------------------------------------------------- runs

create or replace function op_start_run()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  run_id uuid;
begin
  perform op_begin();
  insert into operator_runs default values returning id into run_id;
  perform write_audit('op_start_run', 'operator_runs', run_id::text, null, null);
  return run_id;
end;
$$;

create or replace function op_finish_run(run_id uuid, summary text, health jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform op_begin();

  update operator_runs
  set finished_at = now(), summary = op_finish_run.summary, health = coalesce(op_finish_run.health, '{}'::jsonb)
  where id = run_id and finished_at is null;

  if not found then
    raise exception 'op_finish_run: run % not found or already finished', run_id;
  end if;

  perform write_audit('op_finish_run', 'operator_runs', run_id::text, null,
    jsonb_build_object('summary', summary, 'health', health));
end;
$$;

-- ---------------------------------------------------------------- tasks

-- Lead time before delivery_due at which the Operator starts drafting.
create or replace function draft_lead_days(p_channels text[])
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select (value ->> case when 'email' = any(p_channels) then 'newsletter' else 'social' end)::integer
     from settings where key = 'draft_lead_days'),
    case when 'email' = any(p_channels) then 3 else 7 end
  );
$$;

-- Queues drafting for Planned items that have come into range, then claims the next tasks
-- in due order. Claiming locks with SKIP LOCKED so two passes never take the same task.
create or replace function op_next_tasks(task_limit integer default 10)
returns setof operator_tasks
language plpgsql
security definer
set search_path = public
as $$
begin
  perform op_begin();

  if task_limit is null or task_limit < 1 or task_limit > 50 then
    raise exception 'op_next_tasks: limit must be 1–50';
  end if;

  insert into operator_tasks (kind, item_id, request, due_at)
  select
    case when 'email' = any(i.channels) then 'newsletter' else 'draft' end::task_kind,
    i.id,
    'Draft copy, meta and creative brief.',
    i.delivery_due::timestamptz
  from content_items i
  where i.status = 'planned'
    and i.delivery_due is not null
    and i.delivery_due - draft_lead_days(i.channels) <= (now() at time zone 'Australia/Sydney')::date
  on conflict do nothing;

  return query
  with next as (
    select t.id from operator_tasks t
    where t.status = 'queued'
    order by t.due_at nulls last, t.created_at
    limit task_limit
    for update skip locked
  ),
  claimed as (
    update operator_tasks t
    set status = 'claimed', claimed_at = now()
    from next where t.id = next.id
    returning t.*
  )
  select * from claimed order by due_at nulls last, created_at;

  -- Claiming a drafting task starts the item's Drafting stage.
  update content_items i
  set status = 'drafting'
  from operator_tasks t
  where t.item_id = i.id
    and t.status = 'claimed'
    and t.kind in ('draft', 'newsletter')
    and i.status = 'planned';
end;
$$;

-- Everything the Operator needs to do one task, in one call.
create or replace function op_get_context(task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t   operator_tasks%rowtype;
  ctx jsonb;
begin
  perform op_begin();

  select * into t from operator_tasks where id = task_id;
  if not found then
    raise exception 'op_get_context: task % not found', task_id;
  end if;

  select jsonb_build_object(
    'task', to_jsonb(t),
    'messages', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at)
                          from task_messages m where m.task_id = t.id), '[]'::jsonb),
    'item', (select to_jsonb(i) || jsonb_build_object(
               'pillar', (select to_jsonb(p) from pillars p where p.id = i.pillar_id),
               'assignee', (select jsonb_build_object('id', a.id, 'full_name', a.full_name, 'email', a.email)
                            from profiles a where a.id = i.assignee_id))
             from content_items i where i.id = t.item_id),
    'versions', coalesce((select jsonb_agg(to_jsonb(v) order by v.created_at desc)
                          from content_versions v where v.item_id = t.item_id), '[]'::jsonb),
    'assets', coalesce((select jsonb_agg(to_jsonb(a) order by a.version desc)
                        from assets a where a.item_id = t.item_id), '[]'::jsonb),
    'comments', coalesce((select jsonb_agg(jsonb_build_object(
                            'body', c.body, 'author_operator', c.author_operator,
                            'author', (select full_name from profiles where id = c.author_id),
                            'resolved', c.resolved, 'created_at', c.created_at) order by c.created_at)
                          from comments c where c.item_id = t.item_id), '[]'::jsonb),
    'approvals', coalesce((select jsonb_agg(to_jsonb(ap) order by ap.created_at desc)
                           from approvals ap where ap.item_id = t.item_id), '[]'::jsonb),
    -- Folder IDs, lead days, Klaviyo audience presets, targets. Read-only to the Operator.
    'settings', coalesce((select jsonb_object_agg(s.key, s.value) from settings s), '{}'::jsonb)
  ) into ctx;

  return ctx;
end;
$$;

create or replace function op_complete_task(
  task_id uuid, status task_status, summary text default null, question text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform op_begin();

  if status not in ('done', 'needs_nads', 'failed') then
    raise exception 'op_complete_task: status must be done, needs_nads or failed';
  end if;

  if status = 'needs_nads' and nullif(btrim(question), '') is null then
    raise exception 'op_complete_task: needs_nads must say what Nads needs to answer';
  end if;

  update operator_tasks t
  set status = op_complete_task.status,
      result_summary = summary,
      question = op_complete_task.question,
      finished_at = now()
  where t.id = task_id and t.status = 'claimed';

  if not found then
    raise exception 'op_complete_task: task % is not claimed', task_id;
  end if;

  perform write_audit('op_complete_task', 'operator_tasks', task_id::text, null,
    jsonb_build_object('status', status, 'summary', summary, 'question', question));
end;
$$;

-- Answer to an Ask-box request, into the task's thread.
create or replace function op_reply(task_id uuid, body text, attachments jsonb default '[]'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  message_id uuid;
begin
  perform op_begin();

  if not exists (select 1 from operator_tasks where id = task_id) then
    raise exception 'op_reply: task % not found', task_id;
  end if;

  if jsonb_typeof(coalesce(attachments, '[]'::jsonb)) <> 'array' then
    raise exception 'op_reply: attachments must be a JSON array';
  end if;

  insert into task_messages (task_id, author_operator, body, attachments)
  values (task_id, true, body, coalesce(attachments, '[]'::jsonb))
  returning id into message_id;

  perform write_audit('op_reply', 'task_messages', message_id::text, null,
    jsonb_build_object('task_id', task_id));
  return message_id;
end;
$$;

-- ---------------------------------------------------------------- items

-- A new draft (critic already run) → Your review (copy).
create or replace function op_save_draft(
  item_id uuid, copy text, meta jsonb default '{}'::jsonb, brief text default null,
  flags jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  item       content_items%rowtype;
  version_id uuid;
begin
  perform op_begin();

  select * into item from content_items i where i.id = op_save_draft.item_id for update;
  if not found then
    raise exception 'op_save_draft: item % not found', item_id;
  end if;

  if item.status not in ('planned', 'drafting') then
    raise exception 'op_save_draft: "%" is %, drafts are only saved in Planned or Drafting',
      item.title, item.status;
  end if;

  if nullif(btrim(copy), '') is null then
    raise exception 'op_save_draft: copy is empty';
  end if;

  if jsonb_typeof(coalesce(flags, '[]'::jsonb)) <> 'array' then
    raise exception 'op_save_draft: flags must be a JSON array';
  end if;

  insert into content_versions (item_id, copy, meta, brief, flags, author_operator)
  values (item.id, copy, coalesce(meta, '{}'::jsonb), brief, coalesce(flags, '[]'::jsonb), true)
  returning id into version_id;

  update content_items i
  set status = 'your_review', review_kind = 'copy', brief = coalesce(op_save_draft.brief, i.brief)
  where i.id = item.id;

  return version_id;
end;
$$;

-- Klaviyo/Postiz/Canva draft links. live_url and scheduled_at only via op_set_live.
create or replace function op_set_link(item_id uuid, key text, value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform op_begin();

  if key not in ('klaviyo_template', 'klaviyo_campaign', 'postiz_post', 'canva') then
    raise exception 'op_set_link: unknown link key "%"', key;
  end if;

  if value !~ '^https://' then
    raise exception 'op_set_link: value must be an https URL';
  end if;

  update content_items i
  set links = i.links || jsonb_build_object(key, value)
  where i.id = op_set_link.item_id
    and i.status in ('ready', 'live', 'in_production', 'drafting');

  if not found then
    raise exception 'op_set_link: item % not found or not in a stage that takes links', item_id;
  end if;
end;
$$;

-- Ready → Live once Nads has scheduled it; called again after sending with the live URL.
create or replace function op_set_live(
  item_id uuid, scheduled_at timestamptz, live_url text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform op_begin();

  if scheduled_at is null then
    raise exception 'op_set_live: scheduled_at is required';
  end if;

  if live_url is not null and live_url !~ '^https://' then
    raise exception 'op_set_live: live_url must be an https URL';
  end if;

  update content_items i
  set status = 'live',
      links = i.links
              || jsonb_build_object('scheduled_at', scheduled_at)
              || case when live_url is null then '{}'::jsonb else jsonb_build_object('live_url', live_url) end
  where i.id = op_set_live.item_id and i.status in ('ready', 'live');

  if not found then
    raise exception 'op_set_live: item % not found or not Ready/Live', item_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------- Home

create or replace function op_save_home_brief(
  brief_date date, body text, monday_talking_points text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform op_begin();

  if nullif(btrim(body), '') is null then
    raise exception 'op_save_home_brief: body is empty';
  end if;

  insert into home_briefs (date, body, monday_talking_points)
  values (brief_date, body, monday_talking_points)
  on conflict (date) do update
  set body = excluded.body,
      monday_talking_points = coalesce(excluded.monday_talking_points, home_briefs.monday_talking_points),
      updated_at = now();

  perform write_audit('op_save_home_brief', 'home_briefs', brief_date::text, null, null);
end;
$$;

-- rows: [{"metric": "meta_purchases_aud", "period": "2026-10", "value": 21400, "target": 30000}, ...]
create or replace function op_save_target_metrics(rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  saved integer;
begin
  perform op_begin();

  if jsonb_typeof(rows) <> 'array' then
    raise exception 'op_save_target_metrics: rows must be a JSON array';
  end if;

  insert into target_metrics (metric, period, value, target, updated_at)
  select r.metric, r.period, r.value, r.target, now()
  from jsonb_to_recordset(rows) as r(metric text, period text, value numeric, target numeric)
  where nullif(btrim(r.metric), '') is not null and nullif(btrim(r.period), '') is not null
  on conflict (metric, period) do update
  set value = excluded.value,
      target = coalesce(excluded.target, target_metrics.target),
      updated_at = now();

  get diagnostics saved = row_count;
  perform write_audit('op_save_target_metrics', 'target_metrics', null, null,
    jsonb_build_object('rows', saved));
  return saved;
end;
$$;

-- ---------------------------------------------------------------- lock it down

-- Supabase grants EXECUTE on new public functions to anon and authenticated by default.
-- None of these is for them.
do $$
declare
  fn record;
begin
  for fn in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'op\_%' or p.proname = 'draft_lead_days')
  loop
    execute format('revoke all on function %s from public', fn.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', fn.sig);
    end if;
  end loop;
end;
$$;

-- Same for internals that only triggers and op_* should run, and for the allow-list
-- lookups (which would otherwise tell anyone whether an address can sign in).
revoke all on function write_audit(text, text, text, jsonb, jsonb) from public;
revoke all on function signin_role_for(text) from public;
revoke all on function person_drive_folder(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function write_audit(text, text, text, jsonb, jsonb) from anon, authenticated;
    revoke all on function signin_role_for(text) from anon, authenticated;
    revoke all on function person_drive_folder(text) from anon, authenticated;
    revoke all on function ensure_profile() from anon;
  end if;
end;
$$;


-- ================================================================ supabase/migrations/0006_config.sql

-- Kurama :: starting configuration
--
-- Everything here is data Nads can change in Settings afterwards. Idempotent: re-running
-- never overwrites what he has changed.

-- ---------------------------------------------------------------- who can sign in (spec Section 3)

insert into allowed_signins (kind, value, default_role) values
  ('email',  'nadeem@creatorflow.com.au', 'director'),
  ('domain', 'creatorflow.com.au',        'creative'),
  ('email',  'janith@roar.global',        'creative')
on conflict (kind, value) do nothing;

-- ---------------------------------------------------------------- settings

insert into settings (key, value) values
  -- spec Section 6. The "Creative Team" folder and one folder per person, keyed by email.
  -- claude_folder_id is filled in once Nads has created the Claude folder.
  ('drive', jsonb_build_object(
     'root_folder_id', '1qxq33PjISjXwXtoizzF049wKZqfrySN9',
     'claude_folder_id', null,
     'person_folders', jsonb_build_object(
       'ayesha.w@creatorflow.com.au', '1XqZPRPgT45fJpLW2x40Es-HengDzqEYh',
       'achintha@creatorflow.com.au', '15TvTHsaEwya7ohU-mfgXcaBObMM-qSF1',
       'janith@roar.global',          '15lXOVzITzGKorU1hRJc0s51j4KcRViTG'
     )
  )),
  ('slack', jsonb_build_object('channel', 'marketing-creative')),
  ('draft_lead_days', jsonb_build_object('social', 7, 'newsletter', 3)),
  -- spec Section 4, Home → Targets pace.
  ('targets', jsonb_build_object(
     'meta_purchases_aud_per_month', 30000,
     'meta_roas', 8,
     'email_active_client_purchase_rate', 0.30
  )),
  ('klaviyo_audience_presets', '[]'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- reminders (spec Section 7, Appendix B)

insert into reminder_rules (key, name, trigger, template) values
  ('assigned', 'Item assigned', '{"event": "assigned"}',
   'Hey {first_name}, new one for you: *{title}* ({format}). Delivery due {delivery_due}. Brief: {link}'),
  ('due_3d', 'Due in 3 days, nothing uploaded', '{"days_before_due": 3, "only_if_no_upload": true}',
   'Heads up {first_name}, *{title}* is due {delivery_due}. {link}'),
  ('due_1d', 'Due tomorrow', '{"days_before_due": 1}',
   '*{title}* is due tomorrow. Drop it in your Drafts folder or upload here: {link}'),
  ('overdue', 'Overdue', '{"overdue": true}',
   '*{title}* was due {delivery_due}. Can you share an ETA? {link}'),
  ('changes', 'Changes requested', '{"event": "changes_requested"}',
   'Nads left feedback on *{title}*: "{comment_excerpt}" {link}'),
  ('monday', 'Monday 9:00 Colombo: the team''s week',
   '{"weekly": {"isodow": 1, "time": "09:00", "tz": "Asia/Colombo"}, "to": "channel"}',
   'This week: {n} deliveries. {per_person_list} Full plan: {calendar_link}')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- pillars (spec Section 10.2)

insert into pillars (name, audience, sub_type, cadence, skills) values
  ('Fresh Creator Faces',      'clients',  null, 'Every Wed',
     array['cf-fresh-faces-weekly', 'convert-email-design-to-klaviyo']),
  ('Concierge Promo',          'clients',  null, 'Per plan',  array['marketing:email-sequence', 'cf-pricing']),
  ('Edits Promo',              'clients',  null, 'Per plan',  array['marketing:email-sequence', 'cf-pricing']),
  ('Audience Promo',           'clients',  null, 'Per plan',  array['marketing:email-sequence', 'cf-pricing']),
  ('Product feature launches', 'clients',  'Platform updates, maintenance and notices', 'Ad hoc', array['marketing:email-sequence']),
  ('Product feature launches', 'clients',  'Feature announcements', 'Ad hoc', array['marketing:email-sequence']),
  ('Automated flows',          'clients',  'Welcome Series: Clients', 'Always on (Klaviyo)', array['marketing:email-sequence']),
  ('Promo campaigns',          'clients',  'BFCM', 'Annual', array['marketing:email-sequence', 'cf-pricing']),
  ('Promo campaigns',          'clients',  'Quarter-based', 'Quarterly', array['marketing:email-sequence', 'cf-pricing']),
  ('Promo campaigns',          'clients',  'Financial Year', 'Annual', array['marketing:email-sequence', 'cf-pricing']),
  ('Promo campaigns',          'clients',  'Holiday-based', 'Per holiday', array['marketing:email-sequence', 'cf-pricing']),
  ('Creator Tips by Calan',    'creators', null, 'Every Fri', array['marketing:email-sequence']),
  ('Brief Shoutout',           'creators', null, 'When a brief is published', array['brief-shout-out-newsletter-style']),
  ('Top-Rated Review',         'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Testimonial',              'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('UGC Video',                'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Concierge',                'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Audience',                 'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets']),
  ('Seasonal',                 'clients',  'Social', 'Per plan', array['cf-social-copy', 'cf-branding-tone', 'cf-marketing-assets'])
on conflict (name, sub_type) do nothing;


-- ================================================================ supabase/migrations/0007_views.sql

-- Kurama :: read models
-- One query for the board, calendar and My Work instead of N+1 count round trips.

create or replace view item_cards
with (security_invoker = true)
as
select
  i.*,
  p.full_name   as assignee_name,
  p.avatar_url  as assignee_avatar_url,
  pl.name       as pillar_name,
  coalesce(a.asset_count, 0)      as asset_count,
  a.latest_asset_version,
  a.has_unfiled_final,
  coalesce(cm.open_comments, 0)   as open_comment_count,
  -- Critic flags on the newest draft, so Review can show them without opening the item.
  coalesce(v.flags, '[]'::jsonb)  as latest_flags
from content_items i
left join profiles p  on p.id = i.assignee_id
left join pillars  pl on pl.id = i.pillar_id
left join lateral (
  select
    count(*)                                  as asset_count,
    max(x.version)                            as latest_asset_version,
    bool_or(x.is_final and x.filed_at is null) as has_unfiled_final
  from assets x where x.item_id = i.id
) a on true
left join lateral (
  select count(*) as open_comments
  from comments c where c.item_id = i.id and not c.resolved
) cm on true
left join lateral (
  select cv.flags from content_versions cv
  where cv.item_id = i.id
  order by cv.created_at desc, cv.id desc limit 1
) v on true;

comment on view item_cards is
  'Read model for Board, Calendar and My Work. security_invoker keeps RLS on the base tables in force.';


-- ================================================================ supabase/migrations/0008_ask.sql

-- Kurama :: the Ask box (spec Section 4).
--
-- Nads files a request from any screen. It becomes an operator_tasks row (kind 'ask') that
-- the Operator claims on its next pass and answers into the thread with op_reply. When Nads
-- writes back in a finished thread (an answer to "needs Nads", or a follow-up), the request
-- goes back in the queue by itself, so replying is the only thing he has to do.

-- An ask always says what is being asked.
alter table operator_tasks
  add constraint ask_has_request
  check (kind <> 'ask' or nullif(btrim(request), '') is not null);

-- Nads talks only in Ask threads. Draft and newsletter tasks are the Operator's own
-- bookkeeping; feedback on those goes through comments and approvals.
drop policy "director writes task messages" on task_messages;
create policy "director writes ask messages" on task_messages
  for insert with check (
    is_director()
    and author_id = auth.uid()
    and not author_operator
    and exists (select 1 from operator_tasks t where t.id = task_id and t.kind = 'ask')
  );

-- Nads's message on a finished ask puts it back in the queue. Security definer because
-- signed-in users can't update operator_tasks; the trigger only ever re-queues an ask
-- that has finished, and only for a message Nads wrote.
create or replace function reopen_ask_on_reply()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  reopened uuid;
begin
  if new.author_operator then
    return new;
  end if;

  update operator_tasks
  set status = 'queued', claimed_at = null, finished_at = null, question = null
  where id = new.task_id
    and kind = 'ask'
    and status in ('done', 'needs_nads', 'failed')
  returning id into reopened;

  if reopened is not null then
    perform write_audit('ask_reopened', 'operator_tasks', reopened::text, null,
      jsonb_build_object('message_id', new.id));
  end if;

  return new;
end;
$$;

revoke execute on function reopen_ask_on_reply() from public, anon, authenticated;

create trigger task_messages_reopen_ask
  after insert on task_messages
  for each row execute function reopen_ask_on_reply();

-- The nav badge: asks waiting on Nads's answer.
create or replace function my_waiting_asks()
returns integer
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::integer from operator_tasks
  where kind = 'ask' and status = 'needs_nads' and is_director();
$$;


-- ================================================================ check: expect true, false, 1, 1, 3, 19

select to_regclass('public.allowed_signins') is not null as kurama_tables, to_regclass('public.campaigns') is not null as old_contentops_tables, (select count(*) from pg_proc where proname = 'ensure_profile') as sign_in_check, (select count(*) from pg_proc where proname = 'my_waiting_asks') as ask_box, (select count(*) from allowed_signins) as allow_list, (select count(*) from pillars) as pillars;
