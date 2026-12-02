-- Prelúdio da demo: recria no PGlite (Postgres no navegador) o mínimo do
-- Supabase que o esquema usa: papéis, auth.users e auth.uid().
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;

create schema if not exists auth;
create table if not exists auth.users (
  id    uuid primary key,
  email text
);
create or replace function auth.uid() returns uuid
language sql stable
as $$ select '00000000-0000-4000-8000-00000000d3e0'::uuid $$;

insert into auth.users (id, email) values ('00000000-0000-4000-8000-00000000d3e0', 'demo@exemplo.com')
on conflict do nothing;
