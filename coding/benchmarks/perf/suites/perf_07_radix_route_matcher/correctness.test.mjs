import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { RouteMatcher, matchRoutesBatch } = mod;

assert.equal(typeof RouteMatcher, "function");
assert.equal(typeof matchRoutesBatch, "function");

const m = new RouteMatcher();
m.add("GET", "/", "root");
m.add("GET", "/users/:id", "user_by_id");
m.add("GET", "/users/me", "user_me");
m.add("GET", "/users/:id/posts/:postId", "user_post");
m.add("POST", "/users/:id", "update_user");
m.add("GET", "/files/*filepath", "files_wild");
m.add("GET", "/files/public/logo.png", "files_logo");

// Root & trailing slash & query string stripping
assert.deepEqual(m.match("GET", "/"), { routeId: "root", params: {} });
assert.deepEqual(m.match("GET", "/?a=1"), { routeId: "root", params: {} });

// Static beats param regardless of registration order
assert.deepEqual(m.match("GET", "/users/me"), { routeId: "user_me", params: {} });
assert.deepEqual(m.match("GET", "/users/me/?foo=bar"), { routeId: "user_me", params: {} });
assert.deepEqual(m.match("GET", "/users/42"), { routeId: "user_by_id", params: { id: "42" } });
assert.deepEqual(m.match("POST", "/users/42"), { routeId: "update_user", params: { id: "42" } });
assert.equal(m.match("DELETE", "/users/42"), null);

// Nested params
assert.deepEqual(m.match("GET", "/users/42/posts/99?sort=asc"), {
  routeId: "user_post",
  params: { id: "42", postId: "99" },
});

// Wildcard & static over wildcard
assert.deepEqual(m.match("GET", "/files/public/logo.png"), { routeId: "files_logo", params: {} });
assert.deepEqual(m.match("GET", "/files/a/b/c.txt"), {
  routeId: "files_wild",
  params: { filepath: "a/b/c.txt" },
});

// Backtracking from static branch to param branch
m.add("GET", "/orgs/special/billing", "org_special_billing");
m.add("GET", "/orgs/:orgId/members", "org_members");
assert.deepEqual(m.match("GET", "/orgs/special/members"), {
  routeId: "org_members",
  params: { orgId: "special" },
});

// Batch helper
const batch = matchRoutesBatch(
  [
    { method: "GET", pattern: "/health", routeId: "health" },
    { method: "GET", pattern: "/items/:id", routeId: "item" },
  ],
  [
    { method: "GET", path: "/health" },
    { method: "GET", path: "/items/abc" },
    { method: "GET", path: "/nope" },
  ]
);
assert.deepEqual(batch, [
  { routeId: "health", params: {} },
  { routeId: "item", params: { id: "abc" } },
  null,
]);

console.log(`PASS perf_07_radix_route_matcher (${path.basename(target)})`);
