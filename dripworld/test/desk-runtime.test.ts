import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { configOf, deskOf, main } from "../cli.ts";
import type { NewLedgerEntry, WorldPorts } from "../contract.ts";
import { generateCompact } from "../scenario/generate.ts";
import { deskStaff, door, mintAt, referralLine } from "../world/teammates.ts";

test("desk and staged up accept one to five leads without enabling Worker models or browser seats", async () => {
  assert.deepEqual(deskOf({}), { leads: 1, model: null });
  assert.deepEqual(deskOf({ model: "local" }), { leads: 1, model: "local" });
  await assert.rejects(main(["up", "--model", " "]), /invalid model/);
  assert.deepEqual(deskOf({ leads: "5", model: "local" }), { leads: 5, model: "local" });
  for (const action of ["desk", "up"]) {
    for (const leads of ["0", "6", "1.5"]) await assert.rejects(main([action, "--leads", leads]), /invalid leads/);
    for (const flag of ["--driver", "--mode", "--model-url"]) {
      await assert.rejects(main([action, "--leads", "1", flag, "ai"]), /unknown option/);
    }
  }
});

test("direct Docker builds default to Chromium unless explicitly disabled", () => {
  const dockerfile = readFileSync(new URL("../image/Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /^ARG BROWSER=true$/m);
  assert.match(dockerfile, /if \[ "\$BROWSER" = true \]; then[^;]*playwright install/);
});

test("desk accelerates only the earliest timed staff referrals and exposes no private fields", () => {
  const { seed, epoch, days } = configOf({});
  const scenario = generateCompact(seed, epoch, days);
  const [owner] = scenario.agency.teammates;
  const [first, second] = scenario.referrals;
  first.at = epoch;
  scenario.referrals.reverse();
  scenario.referrals.unshift({ ...first, from: owner.id }, { ...first, to: owner.id });
  const ledger: NewLedgerEntry[] = [];
  const ports = { scenario, now: () => new Date(epoch), ledger(entry) { ledger.push(entry); } } as WorldPorts;
  assert.deepEqual(deskStaff(ports, 2), [first, second].map((ref) => ({
    line: referralLine(ref, scenario.agency.teammates), hint: ref.hint, kind: ref.kind,
  })));
  assert.deepEqual(ledger.flatMap((e) => e.kind === "referral" && e.data.phase === "posted" ? [e.data.referralId] : []),
    [first.id, second.id]);
  assert.deepEqual(ledger.flatMap((e) => e.kind === "provider" && e.data.op === "referral.accelerated" ? [e.data.referralId] : []),
    [second.id]);
  const id = mintAt(ports)("save");
  assert.equal(parseInt(id.replaceAll("-", "").slice(0, 12), 16), Date.parse(epoch));
  assert.equal(id[14], "7");
});

test("the MCP door never follows a redirect or swallows desk cancellation", async (t) => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    res.writeHead(307, { location: "/other" }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const controller = new AbortController();
  const call = door(`http://127.0.0.1:${address.port}`, "test", controller.signal);
  assert.equal((await call("search", {})).ok, false);
  controller.abort();
  await assert.rejects(call("search", {}), { name: "AbortError" });
  assert.deepEqual(paths, ["/mcp"]);
});
