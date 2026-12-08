import type { Db } from "@workdesk/base/op";
import type { Claim } from "@workdesk/base/routes";
import { NOTICE_KIND, type AlertKind, type ChoiceSet, type Notice, type NoticeStatus } from "../contract.ts";

export function lockChoices(db: Db): Promise<{ id: string; kinds: ChoiceSet }[]> {
  return db.tx<{ id: string; kinds: ChoiceSet }>`
    select id, coalesce(data->'alert_kinds', '[]'::jsonb) as kinds from account
    where workspace_id = ${db.workspaceId}::uuid and id = ${db.accountId}::uuid for update`;
}

export function saveChoices(db: Db, kinds: ChoiceSet): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    update account set data = data || ${JSON.stringify({ alert_kinds: kinds })}::jsonb, updated_at = ${db.now}::timestamptz
    where workspace_id = ${db.workspaceId}::uuid and id = ${db.accountId}::uuid returning id`;
}

export function insertNotices(db: Db, kind: AlertKind, text: string): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    insert into activity (id, workspace_id, account_id, kind, status, due_at, data, updated_at)
    select uuidv7(), a.workspace_id, a.id, ${NOTICE_KIND}::text, 'queued', ${db.now}::timestamptz,
      ${JSON.stringify({ alert_kind: kind, text })}::jsonb, ${db.now}::timestamptz
    from account a where a.workspace_id = ${db.workspaceId}::uuid and a.data->'alert_kinds' ? ${kind}::text
    returning id`;
}

export function noticeByClaim(db: Db, claim: Claim): Promise<Notice[]> {
  return db.tx<Notice>`
    select n.id, n.status, a.handle, w.data->>'notice_url' as url, n.data->>'text' as text
    from activity n join account a on a.id = n.account_id join workspace w on w.id = n.workspace_id
    where n.workspace_id = ${db.workspaceId}::uuid and n.id = ${claim.id}::uuid
      and n.due_at = ${claim.stamp}::timestamptz for update of n`;
}

export function settleNotice(db: Db, claim: Claim, status: NoticeStatus): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    update activity set status = ${status}::text, due_at = null, updated_at = ${db.now}::timestamptz
    where workspace_id = ${db.workspaceId}::uuid and id = ${claim.id}::uuid and due_at = ${claim.stamp}::timestamptz
    returning id`;
}
