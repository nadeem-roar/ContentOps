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
