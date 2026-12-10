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
