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
