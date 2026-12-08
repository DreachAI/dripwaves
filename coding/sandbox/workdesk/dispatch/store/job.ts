import type { Db } from "@workdesk/base/op";
import type { Claim } from "@workdesk/base/routes";
import { JOB_KIND, jobKey, type Job, type JobStatus } from "../contract.ts";

export function jobOf(db: Db, id: string): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    select id from dispatch_job where workspace_id = ${db.workspaceId}::uuid and id = ${id}::uuid`;
}

export function queueJob(db: Db, id: string, orderId: string): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    insert into dispatch_job (id, workspace_id, order_id, kind, status, request_key, due_at, updated_at)
    values (${id}::uuid, ${db.workspaceId}::uuid, ${orderId}::uuid, ${JOB_KIND}::text, 'queued', ${jobKey(orderId)}::text,
      ${db.now}::timestamptz, ${db.now}::timestamptz)
    on conflict (workspace_id, request_key) do nothing returning id`;
}

export function jobByClaim(db: Db, claim: Claim): Promise<Job[]> {
  return db.tx<Job>`
    select j.id, j.order_id as "orderId", j.status, j.attempts, w.data->>'webhook_url' as url
    from dispatch_job j join workspace w on w.id = j.workspace_id
    where j.workspace_id = ${db.workspaceId}::uuid and j.id = ${claim.id}::uuid
      and j.due_at = ${claim.stamp}::timestamptz for update of j`;
}

export function settleJob(db: Db, claim: Claim, status: JobStatus): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    update dispatch_job set status = ${status}::text, due_at = null, updated_at = ${db.now}::timestamptz
    where workspace_id = ${db.workspaceId}::uuid and id = ${claim.id}::uuid and due_at = ${claim.stamp}::timestamptz
    returning id`;
}
