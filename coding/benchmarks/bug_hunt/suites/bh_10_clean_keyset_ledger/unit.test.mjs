import assert from "node:assert/strict";
import { Ledger } from "./src/ledger.ts";

const scope = { workspaceId: "w1", accountId: "receivables" };
const row = (id, postedAt, cents = 100) => ({ id, postedAt, cents, memo: "adjustment" });
function fixture() {
  const ledger = new Ledger();
  ledger.append(scope, row("b", 50, -40));
  ledger.append(scope, row("a", 50));
  ledger.append(scope, row("c", 10, -30));
  return ledger;
}

export default [
  ["timestamp ties paginate in posting id order", () => {
    const ledger = fixture();
    const first = ledger.page({ ...scope, limit: 1 });
    const second = ledger.page({ ...scope, limit: 2, cursor: first.nextCursor });
    assert.deepEqual([first.rows[0].id, ...second.rows.map((item) => item.id)], ["a", "b", "c"]);
    assert.equal(second.nextCursor, null);
  }],
  ["newer append does not shift a continuation", () => {
    const ledger = fixture();
    const token = ledger.page({ ...scope, limit: 1 }).nextCursor;
    ledger.append(scope, row("new", 100));
    assert.equal(ledger.page({ ...scope, cursor: token, limit: 1 }).rows[0].id, "b");
  }],
  ["totals are signed and page-local", () => assert.equal(fixture().page({ ...scope, limit: 2 }).pageNetCents, 60n)],
  ["zero limit gives empty rows, zero net and no continuation", () =>
    assert.deepEqual(fixture().page({ ...scope, limit: 0 }), { rows: [], nextCursor: null, pageNetCents: 0n })],
  ["separate scopes can have the same posting ID", () => {
    const ledger = fixture();
    const isolated = { ...scope, workspaceId: "w2" };
    ledger.append(isolated, row("a", 1, 500));
    assert.equal(ledger.page({ ...isolated, limit: 3 }).pageNetCents, 500n);
  }],
  ["token cannot be reused for another account", () => {
    const ledger = fixture();
    const token = ledger.page({ ...scope, limit: 1 }).nextCursor;
    assert.throws(() => ledger.page({ ...scope, accountId: "cash", cursor: token, limit: 10 }), /another scope/);
  }],
  ["repeated posting ids within one account are rejected", () =>
    assert.throws(() => fixture().append(scope, row("a", 70)), /duplicate/)],
  ["returned records are not references to stored entries", () => {
    const ledger = fixture();
    ledger.page({ ...scope, limit: 1 }).rows[0].cents = -40;
    assert.equal(ledger.page({ ...scope, limit: 1 }).pageNetCents, 100n);
  }],
];
