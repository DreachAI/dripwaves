import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium } from "playwright";
import { open } from "../browser/session.ts";
import type { RunConfig, WorldPorts } from "../contract.ts";

test("Chromium follows workspace redirects, streams chat and presses without reaching private services", {
  skip: !process.env.DW_CHROMIUM && !existsSync(chromium.executablePath()),
  timeout: 30_000,
}, async t => {
  const id = randomUUID();
  const home = `/${id}/home`;
  const leads = `/${id}/agents`;
  const agent = `${leads}/${randomUUID()}`;
  const other = randomUUID();
  const reads = [`${leads}.rsc`, `${agent}.rsc?tab=leads`, `${agent}/leads?q=acme`, `${agent}/sent`,
    `/${id}/hours`, `/${id}/placements/roster.rsc?day=2026-12-01`, `/${id}/reports/ats.rsc`,
    `/${id}/reports/ats/rows?before=1`, `/${id}/reports/${id}.rsc`,
    `/${id}/calls/recordings/rows`];
  const presses = [
    ["act", [id, "people.add", {}]], ["$$hoist_0", [id, "ats.submit", {}]],
    ["pitch", [id, randomUUID()]], ["startOptions", [id, "campaign", []]],
    ["createView", [id, { path: "candidates" }, { action: "create", name: "Bench", visibility: "private" }]],
    ["changeView", [id, { key: "account.views" }, { action: "save" }]],
    ["changeView", [id, { key: "workspace.views" }, { action: "save" }]],
    ["saveTaskLabels", [id, randomUUID(), 0, []]],
    ["setPersonField", [id, { person: [], company: [], job: [], application: [] },
      { id: randomUUID(), change: { kind: "column", id: randomUUID(), mode: "blank", text: "Availability" } }]],
  ] as const;
  const reached: string[] = [];
  const config = { publicUrl: "http://127.0.0.1:3100" } as RunConfig;
  const world = { scenario: { pages: [] }, now: () => new Date() } as unknown as WorldPorts;
  const before = { ...process.env };
  process.env.DW_BROWSER_TICKET = randomUUID();
  process.env.DW_BROWSER_EMAIL = "test.user@agency.example";
  t.after(() => { process.env = before; });

  let connections = 0;
  const privateService = createServer((_, res) => res.end());
  privateService.on("connection", () => connections++);
  privateService.listen(0, "127.0.0.1");
  await once(privateService, "listening");
  t.after(() => { privateService.close(); privateService.closeAllConnections(); });
  const address = privateService.address();
  assert.ok(address && typeof address !== "string");
  const hidden = `http://127.0.0.1:${address.port}`;
  const writes: string[] = [], leaked: string[] = [];
  const finished = Promise.withResolvers<void>();
  const popup = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  const restored = Promise.withResolvers<void>();
  let finishedLoading = false;
  const server = createServer(async (req, res) => {
    const path = req.url!;
    if (!req.headers.cookie?.includes("dw-browser=")) leaked.push("missing session");
    if (path === "/") return res.writeHead(307, { location: "/welcome" }).end();
    if (path === "/welcome") return res.writeHead(307, { location: home }).end();
    if (path === `${home}?bounce`) return res.writeHead(302, { location: hidden }).end();
    if (path === `${home}?internal`) return res.writeHead(307, { location: "/mcp" }).end();
    if (reads.includes(path) || path === `${leads}.rsc?new=1`) {
      reached.push(`${req.method} ${path}`);
      return res.end();
    }
    if (path === `/${id}/chats/live`) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: ready\n\n");
      return;
    }
    if (path === `${home}?popup`) {
      popup.resolve();
      return res.writeHead(302, { location: hidden }).end();
    }
    if (path === `${home}?allowed`)
      return res.writeHead(200, { "content-type": "text/html" }).end("<script>fetch('?opened')</script>Workspace");
    if (path === `${home}?opened`) {
      opened.resolve();
      return res.end();
    }
    if (path === home && req.method === "GET" && finishedLoading) {
      restored.resolve();
      return res.writeHead(200, { "content-type": "text/html" }).end("Restored");
    }
    if (path === home && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      writes.push(`${req.headers["rsc-action-id"]} ${body}`);
      return res.end();
    }
    if (path === `${home}?finished` || path === `${home}?egress`) {
      if (path.endsWith("?egress")) leaked.push("external fetch");
      finished.resolve();
      return res.end();
    }
    if (path !== home) {
      leaked.push(path);
      return res.end();
    }
    finishedLoading = true;
    res.writeHead(200, { "content-type": "text/html" }).end(`
      <style>button,a { position:fixed;top:0;width:95px;height:80px }</style>
      <button style="left:0" onclick="window.open('about:blank').location.replace(location.origin+location.pathname+'?popup')">blocked</button>
      <button style="left:100px" onclick="window.open('?allowed')">allowed</button>
      <a style="left:200px" href="/${id}/settings/profile">settings</a>
      <button style="left:300px" onclick="history.pushState({},'', '/${id}/senders')">route</button>
      <button style="left:400px" onclick="window.open()">blank</button>
      <script>
        const live = new EventSource('/${id}/chats/live');
        live.onmessage = async () => {
          live.close();
          const press = (action, args) => fetch(location.href, {
            method: 'POST', headers: {'rsc-action-id':'ab1234#'+action, 'x-dreach-press':'${id}', accept:'text/x-component'},
            body: JSON.stringify(args)
          });
          const [external] = await Promise.allSettled([
            fetch('https://egress.invalid/', {mode:'no-cors'}),
            ...${JSON.stringify(presses)}.map(([action,args]) => press(action,args)),
            ...['platform.key','platform.set','integrations.connect','messaging.connect','farm.run']
              .map(op => press('act', ['${id}',op,{}])),
            press('$$hoist_0', ['${id}','platform.key',{}]),
            press('changeView', ['${id}', {key:'account.seat'}, {}]),
            press('changeView', ['${other}', {key:'account.views'}, {}]),
            ...['saveSetting','saveDarkMode','inviteTeamMembers','buySeats','connectProvider',
                'connectZoho','connectPassword','connectPasswordRows','setSeatCap'].map(action => press(action,['${id}',{},{}])),
            fetch('${leads}.rsc?new=1', {
              method: 'POST', headers: {'rsc-action-id':'ab1234#find', 'x-dreach-read':'1', accept:'text/x-component'},
              body: JSON.stringify(['${id}', 'acme'])
            }),
            ...${JSON.stringify(reads)}.map(url => fetch(url)),
            ...['/mcp','/hooks/mail','/signin','/${id}/dialer/token','/${id}/settings/ai-agents.rsc',
                '/${id}/reports/${other}.rsc','/${id}/reports/rows','/${id}/reports/ats/export',
                '/${id}/reports/sonar','/${id}/payroll','/${id}/upload','/${id}/internal/linkedin',
                '/${id}/internal/leads.rsc','/${id}/%73ettings','?bounce','?internal','${hidden}'].map(url => fetch(url)),
            new Promise(resolve => {
              const socket = new WebSocket('${hidden.replace("http:", "ws:")}');
              socket.onclose = socket.onerror = resolve;
            })
          ]);
          await fetch(external.status === 'rejected' ? '?finished' : '?egress');
        };
      </script>`);
  });
  server.listen(3100, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const session = await open(config, world, () => {});
  t.after(() => session.close());
  await finished.promise;
  const first = await session.capture();
  assert.equal(first.tab, 0);
  assert.equal(first.tabs, 2);
  assert.equal(first.jpeg.readUInt16BE(0), 0xffd8);
  await session.act({ op: "click", x: 30, y: 30 });
  await popup.promise;
  const afterBlocked = await session.capture();
  assert.equal(afterBlocked.tab, 0);
  assert.equal(afterBlocked.tabs, 2);
  await session.act({ op: "click", x: 430, y: 30 });
  assert.equal((await session.capture()).tab, 0);
  await session.act({ op: "click", x: 230, y: 30 });
  assert.equal((await session.capture()).tab, 0);
  await session.act({ op: "click", x: 130, y: 30 });
  await opened.promise;
  assert.equal((await session.capture()).tab, 2);
  await session.act({ op: "close" });
  await session.act({ op: "tab", index: 0 });
  await session.act({ op: "click", x: 330, y: 30 });
  assert.equal((await session.capture()).tab, 0);
  await restored.promise;
  await session.act({ op: "tab", index: 1 });
  assert.equal((await session.capture()).tab, 1);
  await session.act({ op: "click", x: 400, y: 284 });
  await session.act({ op: "type", text: "hiring warehouse" });
  const typed = await session.capture();
  await session.act({ op: "key", key: "Enter" });
  const results = await session.capture();
  assert.equal(results.tab, 1);
  assert.ok(!results.jpeg.equals(typed.jpeg));
  assert.ok(results.jpeg.equals((await session.capture()).jpeg));
  await session.act({ op: "new", target: "search" });
  await session.act({ op: "click", x: 400, y: 284 });
  await session.act({ op: "type", text: "hiring warehouse" });
  await session.act({ op: "move", x: 0, y: 799 });
  await session.act({ op: "click", x: 890, y: 284 });
  assert.ok(results.jpeg.equals((await session.capture()).jpeg));
  assert.deepEqual(writes.sort(), presses.map(([action, args]) => `ab1234#${action} ${JSON.stringify(args)}`).sort());
  assert.deepEqual(reached.sort(), [...reads.map(path => `GET ${path}`), `POST ${leads}.rsc?new=1`].sort());
  assert.deepEqual(leaked, []);
  assert.equal(connections, 0);
});
