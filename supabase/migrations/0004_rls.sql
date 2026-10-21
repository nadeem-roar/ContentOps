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
