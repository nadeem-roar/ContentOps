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
