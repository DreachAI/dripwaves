import type { Db, Page } from "@workdesk/base/op";
import type { Order, OrderData, OrderKind, OrderStatus } from "../contract.ts";

export function insertOrder(db: Db, id: string, kind: OrderKind, data: OrderData): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    insert into order_item (id, workspace_id, kind, status, data, updated_at)
    values (${id}::uuid, ${db.workspaceId}::uuid, ${kind}::text, 'open', ${JSON.stringify(data)}::jsonb, ${db.now}::timestamptz)
    on conflict (id) do nothing returning id`;
}

export function lockOrder(db: Db, id: string): Promise<Order[]> {
  return db.tx<Order>`
    select id, kind, status, revision, data from order_item
    where workspace_id = ${db.workspaceId}::uuid and id = ${id}::uuid for update`;
}

export function moveOrder(db: Db, id: string, revision: number, status: OrderStatus): Promise<{ id: string }[]> {
  return db.tx<{ id: string }>`
    update order_item set status = ${status}::text, revision = revision + 1, updated_at = ${db.now}::timestamptz
    where workspace_id = ${db.workspaceId}::uuid and id = ${id}::uuid and revision = ${revision}::int
    returning id`;
}

export function pageOrders(db: Db, page: Page, status: OrderStatus | null): Promise<Order[]> {
  return db.tx<Order>`
    select id, kind, status, revision, data from order_item
    where workspace_id = ${db.workspaceId}::uuid and id < ${page.before}::uuid
      and (${status}::text is null or status = ${status}::text)
    order by id desc limit ${page.take + 1}::int`;
}
