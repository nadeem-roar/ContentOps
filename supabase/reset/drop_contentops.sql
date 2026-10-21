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
