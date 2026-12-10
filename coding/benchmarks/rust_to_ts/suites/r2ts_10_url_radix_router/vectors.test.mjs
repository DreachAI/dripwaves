import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { createRouter } = await import(target);

function mustInsert(r, method, pattern, id) {
  const res = r.insert(method, pattern, id);
  assert.equal(res.ok, true, `expected ok insert ${method} ${pattern}, got ${JSON.stringify(res)}`);
}

test("matches root and static routes exactly", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/", "root");
  mustInsert(r, "GET", "/health", "health");
  mustInsert(r, "GET", "/api/v1/users", "users");

  assert.deepEqual(r.matchRoute("GET", "/"), { kind: "Matched", handlerId: "root", params: new Map() });
  assert.deepEqual(r.matchRoute("GET", "/health"), { kind: "Matched", handlerId: "health", params: new Map() });
  assert.deepEqual(r.matchRoute("GET", "/api/v1/users"), { kind: "Matched", handlerId: "users", params: new Map() });
  assert.deepEqual(r.matchRoute("GET", "/health/"), { kind: "NotFound" });
});

test("enforces Static > Param > Wildcard priority regardless of insertion order", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/files/*rest", "wild");
  mustInsert(r, "GET", "/files/:id", "param");
  mustInsert(r, "GET", "/files/latest", "static");

  assert.equal(r.matchRoute("GET", "/files/latest").handlerId, "static");
  const p = r.matchRoute("GET", "/files/42");
  assert.equal(p.handlerId, "param");
  assert.deepEqual(p.params, new Map([["id", "42"]]));
  const w = r.matchRoute("GET", "/files/a/b/c.txt");
  assert.equal(w.handlerId, "wild");
  assert.deepEqual(w.params, new Map([["rest", "a/b/c.txt"]]));
});

test("backtracks from static branch to param branch when deeper static fails", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/admin/users", "admin_users");
  mustInsert(r, "GET", "/:org/settings", "org_settings");

  const res = r.matchRoute("GET", "/admin/settings");
  assert.equal(res.kind, "Matched");
  assert.equal(res.handlerId, "org_settings");
  assert.deepEqual(res.params, new Map([["org", "admin"]]));
});

test("backtracks from param branch to wildcard branch when deeper param fails", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/:a/fixed", "param_fixed");
  mustInsert(r, "GET", "/*catchall", "catchall");

  const m1 = r.matchRoute("GET", "/foo/fixed");
  assert.equal(m1.handlerId, "param_fixed");
  assert.deepEqual(m1.params, new Map([["a", "foo"]]));

  const m2 = r.matchRoute("GET", "/foo/other");
  assert.equal(m2.handlerId, "catchall");
  assert.deepEqual(m2.params, new Map([["catchall", "foo/other"]]));
});

test("strips query strings before matching", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/users/:id", "get_user");
  const m = r.matchRoute("GET", "/users/123?expand=true&sort=asc");
  assert.equal(m.kind, "Matched");
  assert.equal(m.handlerId, "get_user");
  assert.deepEqual(m.params, new Map([["id", "123"]]));
});

test("extracts multiple params in sorted deterministic key order", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/orgs/:zOrg/repos/:aRepo/issues/:num", "issue");
  const m = r.matchRoute("GET", "/orgs/drip/repos/bench/issues/33");
  assert.equal(m.kind, "Matched");
  assert.deepEqual(Array.from(m.params.entries()), [
    ["aRepo", "bench"],
    ["num", "33"],
    ["zOrg", "drip"],
  ]);
});

test("returns MethodNotAllowed with canonically sorted allowed methods", () => {
  const r = createRouter();
  mustInsert(r, "POST", "/items/:id", "post_item");
  mustInsert(r, "DELETE", "/items/:id", "del_item");
  mustInsert(r, "GET", "/items/*rest", "get_wild");

  // PUT matches neither POST/DELETE on :id nor GET on *rest, but all 3 are allowed!
  assert.deepEqual(r.matchRoute("PUT", "/items/9"), {
    kind: "MethodNotAllowed",
    allowed: ["DELETE", "GET", "POST"],
  });
});

test("method-specific matching backtracks from static POST to param GET", () => {
  const r = createRouter();
  mustInsert(r, "POST", "/users/new", "create_user");
  mustInsert(r, "GET", "/users/:id", "get_user");

  const m = r.matchRoute("GET", "/users/new");
  assert.equal(m.kind, "Matched");
  assert.equal(m.handlerId, "get_user");
  assert.deepEqual(m.params, new Map([["id", "new"]]));
});

test("wildcard matches empty trailing segment /files/ but not /files", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/files/*path", "files");
  assert.deepEqual(r.matchRoute("GET", "/files"), { kind: "NotFound" });
  const m = r.matchRoute("GET", "/files/");
  assert.equal(m.kind, "Matched");
  assert.deepEqual(m.params, new Map([["path", ""]]));
});

test("param does not match empty segment from double slash", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/users/:id/profile", "profile");
  assert.deepEqual(r.matchRoute("GET", "/users//profile"), { kind: "NotFound" });
});

test("rejects invalid paths, empty param/wildcard names, and non-terminal wildcards", () => {
  const r = createRouter();
  assert.deepEqual(r.insert("GET", "no-leading-slash", "h"), { ok: false, error: "InvalidPath" });
  assert.deepEqual(r.insert("GET", "/users/:", "h"), { ok: false, error: "EmptyParamName" });
  assert.deepEqual(r.insert("GET", "/files/*", "h"), { ok: false, error: "EmptyParamName" });
  assert.deepEqual(r.insert("GET", "/files/*path/more", "h"), { ok: false, error: "WildcardNotTerminal" });
  assert.deepEqual(r.insert("GET", "/a:b/c", "h"), { ok: false, error: "InvalidPath" });
});

test("rejects duplicate param names within same route", () => {
  const r = createRouter();
  assert.deepEqual(r.insert("GET", "/:id/items/:id", "h"), {
    ok: false,
    error: "DuplicateParamName",
  });
  assert.deepEqual(r.insert("GET", "/:id/*id", "h"), {
    ok: false,
    error: "DuplicateParamName",
  });
});

test("rejects conflicting param or wildcard names at the same tree position", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/users/:id/posts", "posts");
  assert.deepEqual(r.insert("GET", "/users/:userId/comments", "comments"), {
    ok: false,
    error: "ParamNameConflict",
  });
  mustInsert(r, "GET", "/static/*path", "s1");
  assert.deepEqual(r.insert("POST", "/static/*filepath", "s2"), {
    ok: false,
    error: "ParamNameConflict",
  });
});

test("rejects duplicate route registration for same method and path", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/ping", "p1");
  assert.deepEqual(r.insert("GET", "/ping", "p2"), { ok: false, error: "DuplicateRoute" });
  mustInsert(r, "POST", "/ping", "p3");

  mustInsert(r, "GET", "/raw/*p", "w1");
  assert.deepEqual(r.insert("GET", "/raw/*p", "w2"), { ok: false, error: "DuplicateRoute" });
});

test("returns NotFound for request paths missing leading slash", () => {
  const r = createRouter();
  mustInsert(r, "GET", "/a", "a");
  assert.deepEqual(r.matchRoute("GET", "a"), { kind: "NotFound" });
  assert.deepEqual(r.matchRoute("GET", ""), { kind: "NotFound" });
});
