import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";
import { uuid } from "../boot/seed.ts";
import type { RunConfig } from "../contract.ts";

const areas = ["bench", "mpc", "clients", "ats", "notes", "messages", "tasks", "lists", "sequences",
  "calls", "interviews", "meetings", "hotlist"] as const;
type Area = typeof areas[number];
type Row = { area: Area; source: string; id: string; state: string };

// One statement gives every board the same cutoff. Fail rather than compare two truncated sets.
export async function snapshot(config: RunConfig) {
  const url = new URL(config.databaseUrl);
  url.username = "dw_score";
  url.password = url.search = "";
  const sql = postgres(url.href, { max: 1, connection: { statement_timeout: 15_000, default_transaction_read_only: true } });
  try {
    const limit = 100_000;
    const workspace = uuid(config.seed, config.epoch, "workspace");
    const rows = await sql<Row[]>`
      with jobs as (
        select id, status, case when kind = 'campaign' then data->>'candidate_id' end as candidate
        from job where workspace_id = ${workspace}
      ), campaigns as (
        select c.id, c.status, md5(concat_ws(':', c.job_id, c.name, c.data)) as version,
          case when c.kind = 'list' then 'lists' when j.candidate is not null then 'mpc' else 'sequences' end as area
        from campaign c left join jobs j on j.id = c.job_id where c.workspace_id = ${workspace}
      ), hotlist as (
        select jsonb_path_query(data, '$.changes[*] ? (@.at == "answer").to.contacts[*].message_id') #>> '{}' as message_id
        from change where workspace_id = ${workspace} and op = 'ats.draft_hotlist'
      )
      select case when kind = 'candidate' then 'bench' else 'clients' end as area,
        'person' as source, id, concat_ws(':', kind, status, data->>'available_from') as state from person
        where workspace_id = ${workspace}
      union all select 'clients', 'company', id, kind || ':' || status from company where workspace_id = ${workspace}
      union all select 'clients', 'opportunity', id, status from opportunity where workspace_id = ${workspace}
      union all select 'clients', 'agreement', id, status from agreement where workspace_id = ${workspace}
      union all select case when candidate is not null then 'mpc' else 'ats' end,
        'job', id, concat_ws(':', status, candidate) from jobs
      union all select area, 'campaign', id, status || ':' || version from campaigns
      union all select c.area, 'enrollment', e.id, concat_ws(':', e.campaign_id, e.status, e.data->>'passed', e.data->>'step')
        from enrollment e join campaigns c on c.id = e.campaign_id where e.workspace_id = ${workspace}
      union all select case when a.kind = 'pitch' or j.candidate is not null then 'mpc' else 'ats' end,
        'application', a.id, concat_ws(':', a.kind, a.status, a.stage, a.data->'submittal'->>'at')
        from application a left join jobs j on j.id = a.job_id where a.workspace_id = ${workspace}
      union all select 'ats', 'placement', id, status from placement where workspace_id = ${workspace}
      union all select case when kind = 'note' then 'notes' when kind = 'call' then 'calls'
          when id::text in (select message_id from hotlist) then 'hotlist'
          when data->'candidate_ids'->>0 is not null then 'mpc' else 'messages' end,
        'activity', id, concat_ws(':', status, data->>'outcome') from activity
        where workspace_id = ${workspace} and kind in ('note', 'message', 'reply', 'call')
      union all select kind || 's', 'event', id, concat_ws(':', status, due_at, ends_at)
        from event where workspace_id = ${workspace} and kind in ('task', 'call', 'interview', 'meeting')
      limit ${limit + 1}`;
    if (rows.length > limit) throw new Error("Agency snapshot exceeds record limit");
    return new Map(rows.map(({ source, id, area, state }) => [`${source}:${id}`, { area, state }]));
  } finally {
    await sql.end();
  }
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

export function observed(baseline: Snapshot, current: Snapshot) {
  const counts = Object.fromEntries(areas.map(area => [area, { created: 0, changed: 0 }]));
  for (const [key, { area, state }] of current) {
    const prior = baseline.get(key);
    if (!prior) counts[area].created++;
    else if (prior.state !== state) counts[area].changed++;
  }
  return {
    description: "Observed net changes, not a grade. Includes automation; no recruiter attribution. Each surviving record counts at most once. Lists and sequences include enrollments. Candidate-linked sequences and pitch messages count under MPC. Calls include events and activity legs.",
    counts,
  };
}

export async function report(config: RunConfig, baseline: Snapshot) {
  const outcome = observed(baseline, await snapshot(config));
  await writeFile(join(config.runDir, "agency-outcome.json"), JSON.stringify(outcome, null, 2) + "\n", { mode: 0o600 });
  return outcome;
}
