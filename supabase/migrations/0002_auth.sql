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
