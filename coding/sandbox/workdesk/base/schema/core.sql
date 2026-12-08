-- Workdesk core schema: six tables, one tenant column, one queue shape.
-- Ids are UUIDv7 minted in SQL by uuidv7(), so they sort by time and no row carries created_at;
-- uuid_extract_timestamp(id) answers when a row was made. Every tenant row carries workspace_id.
-- Rows the loop runs live in a table with due_at: claim_due leases them by (workspace_id, due_at, kind),
-- a Later verdict moves due_at forward, a finished row sets due_at null. Kinds and statuses are text;
-- the module that owns the table owns the words. A receipt is unique per (workspace_id, kind, request_key):
-- the door's command replays, billing's holds and billing's usage share the table but never a namespace. Row-level security binds every statement run as role app
-- to the workspace named in app.workspace_id; the loop claims as the owner and binds per row.

create table workspace (
  id uuid primary key,
  name text not null,
  status text not null,
  data jsonb not null default '{}',
  updated_at timestamptz not null
);

create table account (
  id uuid primary key,
  workspace_id uuid not null references workspace (id),
  handle text not null,
  capabilities text[] not null default '{}',
  data jsonb not null default '{}',
  updated_at timestamptz not null
);
create unique index on account (workspace_id, handle);

create table order_item (
  id uuid primary key,
  workspace_id uuid not null references workspace (id),
  kind text not null,
  status text not null,
  revision int not null default 1,
  data jsonb not null default '{}',
  updated_at timestamptz not null
);
create index on order_item (workspace_id, status, id);

create table dispatch_job (
  id uuid primary key,
  workspace_id uuid not null references workspace (id),
  order_id uuid not null references order_item (id),
  kind text not null,
  status text not null,
  request_key text not null,
  due_at timestamptz,
  attempts int not null default 0,
  data jsonb not null default '{}',
  updated_at timestamptz not null
);
create unique index on dispatch_job (workspace_id, request_key);
create index on dispatch_job (workspace_id, due_at, kind) where due_at is not null;

create table activity (
  id uuid primary key,
  workspace_id uuid not null references workspace (id),
  account_id uuid not null references account (id),
  kind text not null,
  status text not null,
  due_at timestamptz,
  attempts int not null default 0,
  data jsonb not null default '{}',
  updated_at timestamptz not null
);
create index on activity (workspace_id, due_at, kind) where due_at is not null;

create table receipt (
  id uuid primary key,
  workspace_id uuid not null references workspace (id),
  kind text not null,
  request_key text not null,
  amount_usd numeric(12, 4) not null default 0,
  data jsonb not null default '{}',
  updated_at timestamptz not null
);
create unique index on receipt (workspace_id, kind, request_key);

create function claim_due(tbl text, kind text, take int, at timestamptz)
returns table (id uuid, workspace_id uuid, stamp text) language plpgsql as $$
begin
  return query execute format(
    'update %I t set due_at = $1 + interval ''5 minutes'', attempts = attempts + 1, updated_at = $1
     where t.id in (select d.id from %I d where d.kind = $2 and d.due_at <= $1
                    order by d.workspace_id, d.due_at, d.kind, d.id limit $3 for update skip locked)
     returning t.id, t.workspace_id, t.due_at::text', tbl, tbl) using at, kind, take;
end $$;

create function move_due(tbl text, row_id uuid, stamp text, until timestamptz) returns uuid language plpgsql as $$
declare moved uuid;
begin
  execute format('update %I set due_at = $3, updated_at = $3 where id = $1 and due_at = $2::timestamptz returning id', tbl)
    into moved using row_id, stamp, until;
  return moved;
end $$;

create role app;
grant usage on schema public to app;
grant select, insert, update, delete on all tables in schema public to app;

create function bound() returns uuid language sql stable as $$
  select nullif(current_setting('app.workspace_id', true), '')::uuid
$$;

do $$
declare t text;
begin
  for t in select table_name from information_schema.tables where table_schema = 'public' loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I for all to app using (%I = (select bound())) with check (%I = (select bound()))',
      t, case when t = 'workspace' then 'id' else 'workspace_id' end, case when t = 'workspace' then 'id' else 'workspace_id' end);
  end loop;
end $$;
