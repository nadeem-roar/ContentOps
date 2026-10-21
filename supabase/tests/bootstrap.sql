-- Test-only stand-in for the parts of Supabase the migrations depend on.
-- Applied to a plain Postgres before supabase/migrations, never to a real project.
--
-- Mirrors three things that matter for permissions:
--   1. The anon / authenticated / service_role roles (service_role bypasses RLS).
--   2. auth.users and auth.uid(), which reads the JWT `sub` claim exactly as Supabase does.
--   3. Supabase's default privileges: new tables and functions in public are granted to the
--      API roles at creation, so the migrations' REVOKEs are tested against the real setup.

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text,
  raw_user_meta_data  jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now()
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid;
$$;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
