import type { World } from "@drip/base/testkit/world";

/**
 * Transactional, shard-local write meter. One key per table/backend/verb, never
 * per business row. Unlike a sequence, a rolled-back press leaves no count.
 * Independent connections do not take a shared counter lock during a race.
 */
export async function trackEffects({ admin }: World) {
  await admin.unsafe(`
    create schema sim_effect;
    create table sim_effect.tally (
      relation oid, backend integer, verb text, rows bigint not null,
      primary key (relation, backend, verb)
    );
    create function sim_effect.note() returns trigger language plpgsql
    security definer set search_path = pg_catalog as $$
    declare touched bigint;
    begin
      if TG_OP = 'UPDATE' then
        select count(*) into touched from (
          select to_jsonb(v) from prior v except all select to_jsonb(v) from affected v
        ) changed;
      else
        select count(*) into touched from affected;
      end if;
      if touched > 0 then
        insert into sim_effect.tally values (TG_RELID, pg_backend_pid(), TG_OP, touched)
        on conflict (relation, backend, verb) do update
          set rows = sim_effect.tally.rows + excluded.rows;
      end if;
      return null;
    end $$;
    do $$
    declare t record;
    begin
      for t in select tablename from pg_tables where schemaname = 'public' loop
        execute format('create trigger sim_insert after insert on public.%I
          referencing new table as affected for each statement execute function sim_effect.note()', t.tablename);
        execute format('create trigger sim_update after update on public.%I
          referencing old table as prior new table as affected for each statement execute function sim_effect.note()', t.tablename);
        execute format('create trigger sim_delete after delete on public.%I
          referencing old table as affected for each statement execute function sim_effect.note()', t.tablename);
      end loop;
    end $$;
  `);
}

export function effects({ admin }: World) {
  return admin<{ relation: string; verb: string; rows: string }[]>`
    select relation::regclass::text, verb, sum(rows)::text as rows
    from sim_effect.tally group by relation, verb order by relation, verb`;
}
