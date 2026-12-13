import { createHash } from "node:crypto";
import type { TransactionSql } from "postgres";

const HOUR = 3_600_000;

// Inbox and timelines date incoming mail and notes by UUIDv7, not updated_at.
function stamp(person: string, kind: string, at: Date) {
  const time = at.getTime().toString(16).padStart(12, "0");
  const bits = createHash("sha256").update(`${person}:${kind}`).digest("hex");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${bits.slice(0, 3)}-8${bits.slice(3, 6)}-${bits.slice(6, 18)}`;
}

type Thread = {
  person_id: string; name: string; email: string; candidate: boolean; available: string | null;
  company_id: string | null; company: string | null; application_id: string | null;
  job_id: string | null; title: string | null;
};

export async function history(
  tx: TransactionSql, workspaceId: string, recruiterId: string, mailboxId: string,
  { epoch, warmEmails }: { epoch: string; warmEmails: string[] },
) {
  // Sample separately so a large bench cannot crowd out client and application threads.
  const people = await tx<Thread[]>`
    with recipients as (
      select p.id as person_id, p.name, i.handle as email, p.kind = 'candidate' as candidate,
        p.data->>'available_from' as available, c.id as company_id, c.name as company,
        a.id as application_id, j.id as job_id, j.title,
        row_number() over (partition by p.kind, a.id is null order by p.id) as n
      from person p
      join lateral (select handle from identity
        where workspace_id = p.workspace_id and person_id = p.id and kind = 'email'
          and handle = any(${warmEmails}::text[]) and status <> 'dead' and consent not in ('opted_out', 'never_message')
        order by handle limit 1) i on true
      left join lateral (select id, job_id from application
        where workspace_id = p.workspace_id and person_id = p.id and job_id is not null
          and kind <> 'suggested' and status not in ('rejected', 'withdrawn')
        order by id desc limit 1) a on p.kind = 'candidate'
      left join job j on j.workspace_id = p.workspace_id and j.id = a.job_id
      left join company c on c.workspace_id = p.workspace_id and c.id = coalesce(j.company_id, p.company_id)
      where p.workspace_id = ${workspaceId}::uuid and p.status in ('active', 'replied')
        and (a.id is null or j.status = 'open') and (p.kind = 'candidate' or c.kind = 'client')
    )
    select * from recipients where n <= 18 order by n, candidate desc, person_id`;
  if (!people.length) return;

  const at = (hours: number) => new Date(Date.parse(epoch) + hours * HOUR);
  const activity = [];
  const tasks = [];
  const profiles = [];
  let candidates = 0, clients = 0;
  for (const [index, p] of people.entries()) {
    const n = p.candidate ? candidates++ : clients++;
    const sent = at(-96 - (index * 47) % (p.application_id ? 44 : 576));
    const received = at(-12 - (index * 29) % 78);
    const noted = new Date(received.getTime() + 37 * 60_000);
    const day = p.available ?? at([3, 14, 7, 21, 1][n % 5] * 24).toISOString().slice(0, 10);
    const topic = p.title ?? (p.candidate ? "Your next assignment" : p.company ? `Hiring at ${p.company}` : "Hiring plans");
    const [question, reply, followUp] = p.candidate ? [
      ["When could you start?", `I can start ${day}, but I need Wednesdays off.`, "Check Wednesday coverage before submitting"],
      ["Can you still take a morning shift?", `Yes from ${day}. Earliest bus gets me there at 7:15.`, "Verify start time and transit options"],
      ["Are you open to a change?", "", "Try once more by email; old availability is stale"],
      ["How did the extension shake out?", `They renewed me. Please hold my resume until ${day}.`, "Keep on hold; check in after the extension"],
      ["What would make a move work?", `Could start ${day} if parking is covered. Is it?`, "Get parking costs in writing"],
    ][n % 5] : [
      ["Is the team still adding headcount?", "Only one seat now. Finance hasn't signed off on the second.", "Reconcile headcount with the intake notes"],
      ["Could we pencil in screens this week?", "", "Check with the coordinator before releasing interview holds"],
      ["Any feedback on the last slate?", "Strong technically. Can we see someone who's trained new hires?", "Look for mentoring experience in the shortlist"],
      ["Who should review the terms?", "Procurement first, please. The old rate sheet is out of date.", "Request current rate sheet before quoting"],
    ][n % 4];

    const links = { workspace_id: workspaceId, person_id: p.person_id, company_id: p.company_id,
      job_id: p.job_id, application_id: p.application_id };
    const message = stamp(p.person_id, "message", sent);
    const incoming = stamp(p.person_id, "reply", received);
    const proof = `<${message}@mail.example.test>`;
    const unread = !!reply && n % 3 === 2;
    activity.push({
      ...links, id: message, kind: "message", status: "sent", account_id: mailboxId, parent_id: null,
      handle: `${mailboxId}/${proof}`, due_at: sent, updated_at: sent,
      data: tx.json({ by: recruiterId, to: p.email, subject: topic, reason: null,
        body: `Hi ${p.name.split(" ")[0]},\n\n${question}` }),
    });
    if (reply) {
      activity.push({
        ...links, id: incoming, kind: "reply", status: "sent", account_id: mailboxId, parent_id: message,
        handle: `${mailboxId}:reply/<${incoming}@mail.example.test>`, due_at: null, updated_at: received,
        data: tx.json({ from: p.email, subject: `Re: ${topic}`, body: reply, answers: [proof],
          ...(unread ? {} : { read_at: noted.toISOString() }) }),
      });
    }
    profiles.push({
      id: p.person_id, due_at: reply ? received : null,
      data: {
        last_activity: { kind: reply ? "reply" : "message", activity_at: (reply ? received : sent).getTime() / 1000 },
        last_spoke: { by: recruiterId, spoke_at: (unread ? sent : noted).getTime() / 1000 },
        ...(reply && p.candidate ? { available_from: day } : {}),
      },
    });
    if (unread) continue;
    activity.push({
      ...links, id: stamp(p.person_id, "note", noted), kind: "note", status: "sent", account_id: recruiterId,
      parent_id: null, handle: null, due_at: null, updated_at: noted,
      data: tx.json({ body: `${topic}: ${followUp}.`, file: null }),
    });
    if (n % 7 === 5) continue;
    const overdue = index % 5 === 1 || index % 5 === 2;
    tasks.push({
      ...links, id: stamp(p.person_id, "task", noted), kind: "task", status: "scheduled", owner_id: recruiterId,
      due_at: overdue ? new Date(noted.getTime() + 8 * HOUR) : at(6 + index * 3), updated_at: noted,
      data: tx.json({ title: `${p.name}: ${followUp}`, body: topic, priority: overdue ? "high" : "medium",
        assigned_by: recruiterId }),
    });
  }
  // Match the pinned test_seed.sql: mailbox sync imports already-sent mail.
  await tx`select set_config('app.operation', 'messaging.receive', true)`;
  await tx`with added as (
      insert into activity ${tx(activity)} on conflict (id) do nothing returning person_id
    )
    update person p set data = p.data || v.data, due_at = v.due_at
    from jsonb_to_recordset(${tx.json(profiles)}::jsonb) v(id uuid, due_at timestamptz, data jsonb)
    where p.workspace_id = ${workspaceId}::uuid and p.id = v.id and v.id in (select person_id from added)`;
  if (tasks.length) await tx`insert into event ${tx(tasks)} on conflict (id) do nothing`;
}
