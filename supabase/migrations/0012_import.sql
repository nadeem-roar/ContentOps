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
