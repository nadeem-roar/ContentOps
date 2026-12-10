-- Kurama Step 2: run ONCE in the Supabase SQL Editor, after kurama_setup_once.sql (already done).
-- Paste the whole file and click Run. It adds Drive sync, reminders, recurring items and the import.
begin;

-- Kurama :: keeping item folders in step with the plan (spec Section 6).
--
-- An item's Drive folder is <person folder>/<YYYY>/<MM Month>/<item-slug>. When any input
-- to that path changes (assignee, dates, title), the item is flagged and the drive-sync
-- cron creates or moves the folder. The cron clears the flag once Drive matches.

alter table content_items
  add column drive_sync_needed  boolean not null default true,
  -- The item's Drafts/ folder, so the watcher can list many items' drafts in one call.
  add column drafts_folder_id   text,
  add column drive_last_scan_at timestamptz;

create index content_items_drive_sync_idx on content_items (drive_sync_needed) where drive_sync_needed;

create or replace function flag_drive_sync()
returns trigger
language plpgsql
as $$
begin
  if new.assignee_id  is distinct from old.assignee_id
     or new.delivery_due is distinct from old.delivery_due
     or new.publish_at   is distinct from old.publish_at
     or new.title        is distinct from old.title then
    new.drive_sync_needed := true;
  end if;
  return new;
end;
$$;

create trigger content_items_flag_drive_sync
  before update on content_items
  for each row execute function flag_drive_sync();


-- Kurama :: reminders (spec Section 7, Appendix B). Sent by the app, no AI.
--
-- Everything that decides WHO gets WHAT and WHEN lives here, so it can be tested. The
-- reminders cron only calls queue_due_reminders() and then posts whatever is pending to
-- Slack. Every message is a notifications row with a unique dedupe_key, so a retry or two
-- overlapping cron runs never send the same reminder twice.

-- Where links in messages point.
insert into settings (key, value) values
  ('app', jsonb_build_object('url', 'https://contentops-acd1.roarai.app'))
on conflict (key) do nothing;

create or replace function app_url()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select rtrim(coalesce((select value ->> 'url' from settings where key = 'app'), ''), '/');
$$;

-- 'Wed 17 Dec'
create or replace function reminder_date(d date)
returns text
language sql
immutable
as $$
  select case when d is null then 'soon' else to_char(d, 'FMDy FMDD Mon') end;
$$;

-- Fills a rule's template for one item. `extra` supplies anything the item doesn't have
-- ({comment_excerpt}, and the Monday summary's {n}, {per_person_list}).
create or replace function render_reminder(rule_key text, p_item uuid, extra jsonb default '{}'::jsonb)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  body  text;
  i     content_items%rowtype;
  first text;
begin
  select template into body from reminder_rules where key = rule_key;
  if body is null then
    raise exception 'render_reminder: no rule %', rule_key;
  end if;

  if p_item is not null then
    select * into i from content_items where id = p_item;
    select coalesce(nullif(split_part(btrim(full_name), ' ', 1), ''), split_part(email, '@', 1))
      into first from profiles where id = i.assignee_id;

    body := replace(body, '{first_name}', coalesce(first, 'there'));
    body := replace(body, '{title}', i.title);
    body := replace(body, '{format}', coalesce(i.format, ''));
    body := replace(body, '{delivery_due}', reminder_date(i.delivery_due));
    body := replace(body, '{link}', app_url() || '/items/' || i.id);
  end if;

  body := replace(body, '{comment_excerpt}', coalesce(extra ->> 'comment_excerpt', ''));
  body := replace(body, '{n}', coalesce(extra ->> 'n', '0'));
  body := replace(body, '{per_person_list}', coalesce(extra ->> 'per_person_list', ''));
  body := replace(body, '{calendar_link}', app_url() || '/calendar');
  return body;
end;
$$;

-- Queues one reminder if its rule is on. Returns true if a new row was queued.
create or replace function enqueue_reminder(
  rule_key text, p_item uuid, p_to uuid, p_channel text, p_dedupe text, extra jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  rule reminder_rules%rowtype;
  n    integer;
begin
  select * into rule from reminder_rules where key = rule_key;
  if not found or not rule.enabled then
    return false;
  end if;

  insert into notifications (rule_id, item_id, to_profile_id, to_channel, body, dedupe_key)
  values (rule.id, p_item, p_to, p_channel, render_reminder(rule_key, p_item, extra), p_dedupe)
  on conflict (dedupe_key) do nothing;

  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- ---------------------------------------------------------------- event reminders

-- "Item assigned (with brief link)". Not during the sheet import or the backfill when a
-- person first signs in: those set kurama.importing, and nobody wants 40 DMs at once.
create or replace function remind_on_assign()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.assignee_id is null
     or new.status in ('live', 'cancelled')
     or coalesce(current_setting('kurama.importing', true), '') = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id then
    perform enqueue_reminder('assigned', new.id, new.assignee_id, null,
      'assigned:' || new.id || ':' || new.assignee_id);
  end if;
  return new;
end;
$$;

create trigger content_items_remind_on_assign
  after insert or update of assignee_id on content_items
  for each row execute function remind_on_assign();

-- "Changes requested (with comment)". Only creative feedback goes to the assignee; copy
-- feedback goes back to the Operator as a task (apply_approval).
create or replace function remind_on_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  assignee uuid;
  excerpt  text;
begin
  if new.decision <> 'changes_requested' or new.kind <> 'creative' then
    return new;
  end if;

  select assignee_id into assignee from content_items where id = new.item_id;
  if assignee is null then
    return new;
  end if;

  excerpt := btrim(regexp_replace(coalesce(new.comment, ''), '\s+', ' ', 'g'));
  if length(excerpt) > 200 then
    excerpt := left(excerpt, 197) || '...';
  end if;

  perform enqueue_reminder('changes', new.item_id, assignee, null, 'changes:' || new.id,
    jsonb_build_object('comment_excerpt', excerpt));
  return new;
end;
$$;

create trigger approvals_remind_on_changes
  after insert on approvals
  for each row execute function remind_on_changes();

-- ---------------------------------------------------------------- time reminders

-- Called by the reminders cron (service role) every 15 minutes. p_now is for tests.
-- Returns how many reminders it queued.
create or replace function queue_due_reminders(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  today   date := (p_now at time zone 'Australia/Sydney')::date;
  colombo timestamp := p_now at time zone 'Asia/Colombo';
  queued  integer := 0;
  i       record;
  week_n  integer;
  people  text;
  channel text;
begin
  perform set_config('kurama.actor', 'system', true);

  -- Anything still waiting after a day is stale (Slack was off, or a person has no Slack).
  update notifications set status = 'skipped', error = coalesce(error, 'expired')
  where status = 'pending' and created_at < p_now - interval '24 hours';

  -- Items whose creative isn't delivered yet: not in creative review, ready, live,
  -- cancelled or blocked.
  for i in
    select c.id, c.assignee_id, c.delivery_due,
           exists (select 1 from assets a where a.item_id = c.id) as has_upload
    from content_items c
    where c.assignee_id is not null
      and c.delivery_due is not null
      and (c.status in ('planned', 'drafting', 'in_production')
           or (c.status = 'your_review' and c.review_kind = 'copy'))
      and c.delivery_due between today - 7 and today + 3
  loop
    if i.delivery_due = today + 3 and not i.has_upload then
      queued := queued + enqueue_reminder('due_3d', i.id, i.assignee_id, null,
        'due_3d:' || i.id || ':' || i.delivery_due)::int;
    elsif i.delivery_due = today + 1 then
      queued := queued + enqueue_reminder('due_1d', i.id, i.assignee_id, null,
        'due_1d:' || i.id || ':' || i.delivery_due)::int;
    elsif i.delivery_due < today then
      -- Once per item and due date; only the past week, so an import of old work
      -- doesn't chase anyone for October.
      queued := queued + enqueue_reminder('overdue', i.id, i.assignee_id, null,
        'overdue:' || i.id || ':' || i.delivery_due)::int;
    end if;
  end loop;

  -- Monday from 9:00 Colombo: the team's week, to the marketing channel.
  if extract(isodow from colombo) = 1 and colombo::time >= time '09:00' then
    select count(*) into week_n
    from content_items
    where delivery_due between today and today + 6
      and status not in ('cancelled', 'live');

    select string_agg(name || ' ' || n, ', ' order by n desc, name) into people
    from (
      select coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), split_part(p.email, '@', 1)) as name,
             count(*) as n
      from content_items c join profiles p on p.id = c.assignee_id
      where c.delivery_due between today and today + 6
        and c.status not in ('cancelled', 'live')
      group by 1
    ) per_person;

    select value ->> 'channel' into channel from settings where key = 'slack';

    if channel is not null then
      queued := queued + enqueue_reminder('monday', null, null, channel,
        'monday:' || colombo::date,
        jsonb_build_object('n', week_n, 'per_person_list',
          case when people is null then '' else '(' || people || ').' end))::int;
    end if;
  end if;

  return queued;
end;
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'app_url()',
    'render_reminder(text, uuid, jsonb)',
    'enqueue_reminder(text, uuid, uuid, text, text, jsonb)',
    'remind_on_assign()',
    'remind_on_changes()',
    'queue_due_reminders(timestamptz)'
  ] loop
    execute format('revoke all on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', fn);
    end if;
  end loop;
end;
$$;


-- Kurama :: recurring items (spec Section 10.2), e.g. Fresh Creator Faces every Wednesday.
--
-- Each recurring item becomes one Planned content item per occurrence, created up to four
-- weeks ahead by materialize_recurring() (called from the reminders cron). From there the
-- Operator's auto-drafting picks it up like any other planned item.

-- Weekly rules only: that is every cadence in the plan ("every wed", "every fri",
-- "Mon/tue"). Anything else is refused rather than silently ignored.
alter table recurring_items
  add column publish_time time not null default '09:00',
  add column source_key   text unique,
  add constraint rrule_is_weekly
    check (rrule ~ '^FREQ=WEEKLY;BYDAY=(MO|TU|WE|TH|FR|SA|SU)(,(MO|TU|WE|TH|FR|SA|SU))*$');

comment on column recurring_items.rrule is 'FREQ=WEEKLY;BYDAY=WE (or MO,TU). Expanded by materialize_recurring().';

-- Which occurrence an item is, so a re-run never creates it twice.
alter table content_items add column recurrence_date date;
create unique index content_items_recurrence_once on content_items (recurring_item_id, recurrence_date);

-- d minus n business days (Mon–Fri).
create or replace function sub_business_days(d date, n integer)
returns date
language plpgsql
immutable
as $$
declare
  result date := d;
  left_  integer := greatest(n, 0);
begin
  while left_ > 0 loop
    result := result - 1;
    if extract(isodow from result) < 6 then
      left_ := left_ - 1;
    end if;
  end loop;
  return result;
end;
$$;

-- Creates the occurrences of every active recurring item from tomorrow to horizon_days
-- ahead (Sydney dates). Returns how many items it created. p_today is for tests.
create or replace function materialize_recurring(p_today date default null, horizon_days integer default 28)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  today   date := coalesce(p_today, (now() at time zone 'Australia/Sydney')::date);
  r       recurring_items%rowtype;
  d       date;
  days    text[];
  codes   constant text[] := array['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  created integer := 0;
  n       integer;
begin
  perform set_config('kurama.actor', 'system', true);

  if horizon_days < 1 or horizon_days > 90 then
    raise exception 'materialize_recurring: horizon must be 1–90 days';
  end if;

  for r in select * from recurring_items where active loop
    days := string_to_array(split_part(r.rrule, 'BYDAY=', 2), ',');

    for d in select generate_series(today + 1, today + horizon_days, interval '1 day')::date loop
      continue when not (codes[extract(isodow from d)::int] = any(days));

      insert into content_items
        (title, pillar_id, format, channels, assignee_id, publish_at, delivery_due,
         recurring_item_id, recurrence_date)
      values (
        r.title || ' · ' || to_char(d, 'FMDD Mon'),
        r.pillar_id, r.format, r.channels, r.assignee_id,
        (d + r.publish_time) at time zone 'Australia/Sydney',
        sub_business_days(d, r.lead_days),
        r.id, d
      )
      on conflict (recurring_item_id, recurrence_date) do nothing;

      get diagnostics n = row_count;
      created := created + n;
    end loop;
  end loop;

  return created;
end;
$$;

revoke all on function materialize_recurring(date, integer) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function materialize_recurring(date, integer) from anon, authenticated;
  end if;
end;
$$;


-- Kurama :: the one-off import from "CF Content Calendar 2026" (spec Section 10.1).
--
-- Reading the sheet is messy (header rows differ per tab, "Column 7" is the assignee on
-- DEC, dates come as "3/12", "8th Jan" or "13 jan"), so whoever reads it normalises each
-- row first. This function is the strict half: it checks every row, writes what is valid,
-- and returns a report listing every row it refused and why. Nothing is guessed here.
--
-- Safe to re-run: rows are keyed on source_key. A re-run updates items that are still
-- Planned and leaves anything that has moved on in Kurama alone.

-- Names used in the sheet → sign-in email. Items for someone who hasn't signed in yet are
-- left unassigned and picked up when they first sign in (assign_imported_items below).
insert into settings (key, value) values
  ('import_assignees', jsonb_build_object(
     'ayesha',   'ayesha.w@creatorflow.com.au',
     'achintha', 'achintha@creatorflow.com.au',
     'janith',   'janith@roar.global',
     'nadeem',   'nadeem@creatorflow.com.au',
     'nads',     'nadeem@creatorflow.com.au'
  ))
on conflict (key) do nothing;

-- TOP-RATED and TESTIMONIAL rows: the reviews and quotes those posts are built from.
create table reference_rows (
  id          uuid primary key default gen_random_uuid(),
  source_key  text not null unique,
  tab         text not null,
  row_number  integer,
  cells       jsonb not null,
  created_at  timestamptz not null default now()
);

alter table reference_rows enable row level security;
create policy "director reference rows" on reference_rows for select using (is_director());

create or replace function op_import_content_rows(rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r          jsonb;
  v_key      text;
  v_kind     text;
  status_raw text;
  st         item_status;
  pub        date;
  due        date;
  who        text;
  v_email    text;
  person     uuid;
  pillar     uuid;
  aliases    jsonb := coalesce((select value from settings where key = 'import_assignees'), '{}'::jsonb);
  inserted   boolean;
  copy_text  text;
  caption    text;
  n_ins      integer := 0;
  n_upd      integer := 0;
  n_same     integer := 0;
  n_ref      integer := 0;
  n_rec      integer := 0;
  rejected   jsonb := '[]'::jsonb;
  warnings   jsonb := '[]'::jsonb;
  by_tab     jsonb := '{}'::jsonb;
  report     jsonb;
begin
  perform op_begin();
  perform set_config('kurama.importing', 'on', true);

  if jsonb_typeof(rows) <> 'array' then
    raise exception 'op_import_content_rows: rows must be a JSON array';
  end if;

  for r in select * from jsonb_array_elements(rows) loop
    v_key  := nullif(btrim(r ->> 'source_key'), '');
    v_kind := coalesce(r ->> 'kind', 'item');

    begin
      if v_key is null then
        raise exception 'missing source_key';
      end if;

      by_tab := jsonb_set(by_tab, array[coalesce(r ->> 'tab', '?')],
        to_jsonb(coalesce((by_tab ->> coalesce(r ->> 'tab', '?'))::int, 0) + 1));

      -- ------------------------------------------------ reference rows
      if v_kind = 'reference' then
        insert into reference_rows (source_key, tab, row_number, cells)
        values (v_key, coalesce(r ->> 'tab', '?'), (r ->> 'row')::int, coalesce(r -> 'raw', '{}'::jsonb))
        on conflict (source_key) do update set cells = excluded.cells;
        n_ref := n_ref + 1;
        continue;
      end if;

      -- ------------------------------------------------ shared: assignee and pillar
      who := lower(btrim(coalesce(r ->> 'assignee', '')));
      v_email := null;
      person := null;
      if who <> '' then
        v_email := aliases ->> split_part(who, ' ', 1);
        if v_email is null then
          raise exception 'unknown assignee "%"', r ->> 'assignee';
        end if;
        select id into person from profiles where profiles.email = v_email;
      end if;

      select p.id into pillar
      from pillars p
      where p.active and nullif(btrim(r ->> 'pillar'), '') is not null
        and strpos(lower(r ->> 'pillar'), lower(p.name)) > 0
      -- Longest name first; among same-named pillars (Promo campaigns: BFCM, Holiday-based...)
      -- the one whose sub-type the text also mentions.
      order by length(p.name) desc,
               (p.sub_type is not null and strpos(lower(r ->> 'pillar'), lower(p.sub_type)) > 0) desc,
               p.sub_type nulls first
      limit 1;

      if pillar is null and nullif(btrim(r ->> 'pillar'), '') is not null then
        warnings := warnings || jsonb_build_object('source_key', v_key, 'warning', 'no pillar matched "' || (r ->> 'pillar') || '"');
      end if;

      -- ------------------------------------------------ recurring entries
      if v_kind = 'recurring' then
        insert into recurring_items (source_key, title, pillar_id, format, channels, rrule, assignee_id)
        values (
          v_key,
          coalesce(nullif(btrim(r ->> 'title'), ''), 'Untitled'),
          pillar,
          coalesce(nullif(btrim(r ->> 'format'), ''), 'static'),
          coalesce(array(select jsonb_array_elements_text(r -> 'channels')), '{}'),
          r ->> 'rrule',
          person
        )
        on conflict (source_key) do update set
          title = excluded.title, pillar_id = excluded.pillar_id, format = excluded.format,
          channels = excluded.channels, rrule = excluded.rrule, assignee_id = excluded.assignee_id;
        n_rec := n_rec + 1;
        continue;
      end if;

      -- ------------------------------------------------ items
      if nullif(btrim(r ->> 'title'), '') is null then
        raise exception 'missing title';
      end if;

      status_raw := lower(btrim(coalesce(r ->> 'status', '')));
      st := case
        when status_raw in ('', 'not started', 'planned', 'to do', 'todo') then 'planned'
        when status_raw in ('in-progress', 'in progress', 'on revisions', 'revisions', 'in production') then 'in_production'
        when status_raw in ('done', 'published', 'posted', 'live') then 'live'
        when status_raw in ('paused', 'on hold', 'blocked') then 'blocked'
        when status_raw in ('cancelled', 'canceled') then 'cancelled'
        else null
      end;
      if st is null then
        raise exception 'unknown status "%"', r ->> 'status';
      end if;

      -- ISO dates only: the reader has already turned "8th Jan" into 2026-01-08.
      pub := nullif(r ->> 'publish_date', '')::date;
      due := nullif(r ->> 'delivery_date', '')::date;

      if st = 'planned' and pub is null and due is null then
        warnings := warnings || jsonb_build_object('source_key', v_key, 'warning', 'no publish or delivery date');
      end if;
      if v_email is not null and person is null then
        warnings := warnings || jsonb_build_object('source_key', v_key,
          'warning', 'assignee ' || v_email || ' has not signed in yet; assigned when they do');
      end if;

      copy_text := nullif(btrim(r ->> 'copy'), '');
      caption   := nullif(btrim(r ->> 'caption'), '');

      insert into content_items
        (title, pillar_id, format, channels, publish_at, delivery_due, assignee_id, status, blocked_reason,
         brief, approved_copy, approved_meta, links, source_sheet_ref)
      values (
        btrim(r ->> 'title'),
        pillar,
        coalesce(nullif(btrim(r ->> 'format'), ''), 'static'),
        coalesce(array(select jsonb_array_elements_text(r -> 'channels')), '{}'),
        case when pub is not null then (pub + time '09:00') at time zone 'Australia/Sydney' end,
        due,
        person,
        st,
        case when st = 'blocked' then 'Paused in the content calendar' end,
        -- Live work keeps its copy as the approved copy; anything still to make carries
        -- the sheet's copy into the brief, for the Operator to draft from.
        case when st = 'live' then null
             else nullif(concat_ws(E'\n\n', copy_text, 'Caption: ' || caption), '') end,
        case when st = 'live' then copy_text end,
        case when st = 'live' and caption is not null then jsonb_build_object('caption', caption) end,
        case when nullif(btrim(r ->> 'link'), '') is not null
             then jsonb_build_object('canva', btrim(r ->> 'link')) else '{}'::jsonb end,
        jsonb_build_object('key', v_key, 'tab', r ->> 'tab', 'row', r -> 'row',
                           'assignee_email', v_email, 'raw', r -> 'raw')
      )
      on conflict ((source_sheet_ref ->> 'key')) where source_sheet_ref ? 'key'
      do update set
        title = excluded.title, pillar_id = excluded.pillar_id, format = excluded.format,
        channels = excluded.channels, publish_at = excluded.publish_at,
        delivery_due = excluded.delivery_due, assignee_id = excluded.assignee_id,
        status = excluded.status, blocked_reason = excluded.blocked_reason, brief = excluded.brief, approved_copy = excluded.approved_copy,
        approved_meta = excluded.approved_meta, links = excluded.links,
        source_sheet_ref = excluded.source_sheet_ref
      where content_items.status = 'planned'
      returning (xmax = 0) into inserted;

      if inserted is null then
        n_same := n_same + 1;
      elsif inserted then
        n_ins := n_ins + 1;
      else
        n_upd := n_upd + 1;
      end if;
      inserted := null;

    exception when others then
      rejected := rejected || jsonb_build_object(
        'source_key', v_key, 'tab', r ->> 'tab', 'row', r -> 'row',
        'title', r ->> 'title', 'reason', sqlerrm);
    end;
  end loop;

  report := jsonb_build_object(
    'inserted', n_ins, 'updated', n_upd, 'unchanged', n_same,
    'recurring', n_rec, 'references', n_ref,
    'rejected_count', jsonb_array_length(rejected),
    'by_tab', by_tab, 'rejected', rejected, 'warnings', warnings);

  perform write_audit('op_import_content_rows', 'content_items', null, null,
    report - 'rejected' - 'warnings');
  perform set_config('kurama.importing', '', true);
  return report;
end;
$$;

-- Imported items for someone who hadn't signed in yet: assign them on their first
-- sign-in. Quietly (kurama.importing), so they don't get a DM per item at once.
create or replace function assign_imported_items()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('kurama.importing', 'on', true);
  update content_items
  set assignee_id = new.id
  where assignee_id is null
    and source_sheet_ref ->> 'assignee_email' = new.email;
  perform set_config('kurama.importing', '', true);
  return new;
end;
$$;

create trigger profiles_assign_imported_items
  after insert on profiles
  for each row execute function assign_imported_items();

revoke all on function op_import_content_rows(jsonb) from public;
revoke all on function assign_imported_items() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function op_import_content_rows(jsonb) from anon, authenticated;
    revoke all on function assign_imported_items() from anon, authenticated;
  end if;
end;
$$;


commit;

-- Check: expect true, true, true, true, 6
select to_regclass('public.reference_rows') is not null as import_ready, exists(select 1 from pg_proc where proname='queue_due_reminders') as reminders_ready, exists(select 1 from pg_proc where proname='materialize_recurring') as recurring_ready, exists(select 1 from information_schema.columns where table_name='content_items' and column_name='drafts_folder_id') as drive_sync_ready, (select count(*) from reminder_rules) as reminder_rules;
