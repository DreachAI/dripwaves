import type { Usd } from "@workdesk/base/contract";
import type { Db } from "@workdesk/base/op";
import type { Funds, ReceiptKind } from "../contract.ts";

export function fundsOf(db: Db): Promise<Funds[]> {
  return db.tx<Funds>`
    select w.data->>'balance_usd' as "balanceUsd",
      coalesce((select to_char(sum(r.amount_usd), 'FM999999990.0000') from receipt r
                where r.workspace_id = w.id and r.kind = 'hold'), '0.0000') as "heldUsd"
    from workspace w where w.id = ${db.workspaceId}::uuid`;
}

export function receiptOf(db: Db, kind: ReceiptKind, key: string): Promise<{ id: string; amount_usd: string }[]> {
  return db.tx<{ id: string; amount_usd: string }>`
    select id, to_char(amount_usd, 'FM999999990.0000') as amount_usd from receipt
    where workspace_id = ${db.workspaceId}::uuid and kind = ${kind}::text and request_key = ${key}::text`;
}

export function insertReceipt(
  db: Db,
  kind: ReceiptKind,
  key: string,
  amountUsd: Usd,
  data: Readonly<Record<string, string>>,
): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    insert into receipt (id, workspace_id, kind, request_key, amount_usd, data, updated_at)
    values (uuidv7(), ${db.workspaceId}::uuid, ${kind}::text, ${key}::text, ${amountUsd}::numeric,
      ${JSON.stringify(data)}::jsonb, ${db.now}::timestamptz)
    on conflict (workspace_id, kind, request_key) do nothing returning id`;
}

export function releaseHold(db: Db, key: string, amountUsd: Usd): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    update receipt set amount_usd = greatest(amount_usd - ${amountUsd}::numeric, 0), updated_at = ${db.now}::timestamptz
    where workspace_id = ${db.workspaceId}::uuid and request_key = ${key}::text and kind = 'hold' returning id`;
}

export function setBalance(db: Db, balanceUsd: Usd): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    update workspace set data = data || ${JSON.stringify({ balance_usd: balanceUsd })}::jsonb, updated_at = ${db.now}::timestamptz
    where id = ${db.workspaceId}::uuid returning id`;
}
