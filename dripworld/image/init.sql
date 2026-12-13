create database dripdata;

-- This role can read across tenant policies, but is not a member of app and
-- cannot write tables or call app's privileged security-definer functions.
create role dw_score login nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
alter role dw_score set default_transaction_read_only = on;
grant usage on schema public to dw_score;
grant select on all tables in schema public to dw_score;
do $$
declare t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
  loop
    execute format('create policy dw_score_read on public.%I for select to dw_score using (true)', t.relname);
  end loop;
end $$;
