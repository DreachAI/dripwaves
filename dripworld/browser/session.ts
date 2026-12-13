import { once } from "node:events";
import { createServer, request } from "node:http";
import { chromium, type Page, type Request } from "playwright";
import type { RunConfig, WorldPorts } from "../contract.ts";
import { publicWeb } from "../world/providers/web.ts";
import { HEIGHT, WIDTH, type InputEvent, type Session } from "./contract.ts";
import { controls } from "./input.ts";
import { login } from "./login.ts";

const id = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
// The customer-facing Leads board is /agents. /internal/leads is the staff Lead store.
const screen = new RegExp(`^/(${id})(?:/(?:home|alerts|calendar|candidates|contacts|context|hours|inbox|tasks|chats/pane|calls(?:/recordings)?|placements/roster|reports/(?:ats|\\1)|(?:agents|companies|jobs|placements)(?:/${id})?|people/${id}))?/?$`);
// Own-workspace reports render inline. /reports/rows lists workspaces for staff.
const feed = new RegExp(`^/${id}/(?:chats/live|(?:candidates|contacts|companies|inbox|jobs|placements|reports/ats|tasks|timeline|calls(?:/recordings)?)/rows|inbox/thread|jobs/${id}/(?:rows|tasks|drafts)|agents/${id}/(?:leads|sent)|companies/${id}/(?:contacts|jobs|placements)|people/${id}/(?:photo|references))$`);
const chat = new RegExp(`^/${id}/chats$`);
const asset = /^\/(?:(?:assets|fonts|logos)\/[\w./-]+|dreach-drop\.svg|dialer-(?:pickup|ringback)\.wav)$/;
const sensitive = new Set([
  "saveSetting", "saveDarkMode",
  "inviteTeamMembers", "buySeats", "connectProvider", "connectZoho", "connectPassword", "connectPasswordRows",
  "setSeatCap", "saveLeadEdit", "removeLeadModel", "saveNotetaker", "saveBookingOffers", "leave",
]);

function documentPath(path: string) {
  return path === "/" || path === "/welcome" || screen.test(path);
}

function allowedPost(req: Request, path: string) {
  const headers = req.headers();
  if (req.method() !== "POST" || req.isNavigationRequest()) return false;
  if (chat.test(path)) return headers["content-type"]?.startsWith("multipart/form-data;");
  // React Router posts writes to location.href, not the .rsc URL used for reads.
  const action = /^[0-9a-f]+#(\w+|\$\$hoist_\d+)$/.exec(headers["rsc-action-id"] ?? "")?.[1];
  const workspace = screen.exec(path.replace(/_?\.rsc$/, ""))?.[1];
  if (!workspace || !action || sensitive.has(action) ||
      !(headers["x-dreach-press"] || headers["x-dreach-read"] === "1")) return false;
  if (!headers["content-type"]?.startsWith("text/plain")) return false;
  const args: unknown = JSON.parse(req.postData() ?? "");
  if (!Array.isArray(args)) return false;
  // These adapters fix their own setting except changeView, which takes its key from the bound view.
  if (["createView", "changeView", "setPersonField", "saveTaskLabels"].includes(action) && args[0] !== workspace) return false;
  if (action === "changeView" && !["account.views", "workspace.views"].includes(args[1]?.key)) return false;
  return !/"(?:platform\.(?:key|privacy|buy_seats|invite|set)|(?:integrations|messaging)\.(?:connect|disconnect|connect_offer)|dialer\.(?:connect|buy_number)|farm\.\w+)"/.test(JSON.stringify(args));
}

// Chromium follows redirects without calling Playwright's route handler again.
// Keep the browser behind a loopback-only forwarder, including popup, speculative
// and redirected requests. Stream responses so the Worker's EventSource stays live.
async function forwarder(app: string) {
  const server = createServer((req, res) => {
    // A blocked navigation must not replace a good document with a 403.
    const deny = () => res.writeHead(req.headers["sec-fetch-mode"] === "navigate" ? 204 : 403).end();
    if (!req.url?.startsWith(`${app}/`) || !URL.canParse(req.url)) return deny();
    const url = new URL(req.url);
    if (url.origin !== app || req.headers.host !== url.host) return deny();
    const path = url.pathname;
    if (req.method === "GET") {
      const resource = asset.test(path) || feed.test(path) ||
        (path.endsWith(".rsc") && documentPath(path.replace(/_?\.rsc$/, "")));
      if (!documentPath(path) && (!resource || req.headers["sec-fetch-mode"] === "navigate")) return deny();
    } else if (req.method !== "POST" || req.headers.origin !== app ||
        !(screen.test(path.replace(/_?\.rsc$/, "")) || chat.test(path))) {
      return deny();
    }
    const upstream = request(url, { method: req.method, headers: req.headers }, (reply) => {
      const location = reply.headers.location;
      if (location) {
        const target = URL.parse(location, url);
        if (req.method !== "GET" || target?.origin !== app || target.username || target.password ||
            !documentPath(target.pathname)) {
          reply.destroy();
          return deny();
        }
        reply.headers.location = target.href;
      }
      res.writeHead(reply.statusCode!, reply.headers);
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on("connect", (_, socket) => socket.destroy());
  server.on("upgrade", (_, socket) => socket.destroy());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

export async function open(config: RunConfig, world: WorldPorts,
  emit: (event: InputEvent) => void): Promise<Session> {
  const app = config.publicUrl;
  if (app !== "http://127.0.0.1:3100") throw new Error("Expected loopback web app");
  const proxy = await forwarder(app);
  try {
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Missing browser proxy");
    const browser = await chromium.launch({
      executablePath: process.env.DW_CHROMIUM,
      args: [`--proxy-server=http://127.0.0.1:${address.port}`, "--proxy-bypass-list=<-loopback>",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-quic",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    browser.once("disconnected", () => {
      proxy.close();
      proxy.closeAllConnections();
    });
    try {
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1,
        acceptDownloads: false, serviceWorkers: "block",
      });
      await login(context, config);
      await context.routeWebSocket(/.*/, socket => socket.close());
      await context.route(/.*/, async route => {
        try {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin === app && !url.username && !url.password &&
              (req.method() === "GET" || allowedPost(req, url.pathname)))
            return await route.continue();
          if (url.origin !== app && url.protocol === "https:" && req.method() === "GET" && req.isNavigationRequest()) {
            const page = publicWeb(url, world);
            return await route.fulfill({
              status: page.status, body: await page.text(), headers: Object.fromEntries(page.headers),
            });
          }
        } catch { /* malformed or cancelled request */ }
        await route.abort().catch(() => {});
      });
      const input = controls(context, app, emit);
      await input.act({ op: "new", target: "app" });
      await input.act({ op: "new", target: "search" });
      await input.act({ op: "tab", index: 0 });
      const safe = new WeakMap<Page, string>();
      let previous = input.active();
      function visible(page: Page) {
        const url = URL.parse(page.url());
        return url?.protocol === "https:" || (url?.origin === app && documentPath(url.pathname));
      }
      for (const page of context.pages()) if (visible(page)) safe.set(page, page.url());
      return {
        async act(action) {
          const page = input.active();
          const followsLink = action.op === "click" || action.op === "doubleClick" ||
            (action.op === "key" && action.key === "Enter");
          if (!followsLink || !page.url().startsWith("https:")) return input.act(action);
          // Raw mouse/keyboard input doesn't wait for a public link or search
          // form to navigate. Capturing mid-commit can stall Chromium for 30s.
          const loaded = Promise.withResolvers<void>();
          const finish = () => loaded.resolve();
          page.once("domcontentloaded", finish);
          page.once("close", finish);
          let timer: NodeJS.Timeout | undefined;
          try {
            await input.act(action);
            timer = setTimeout(finish, 300);
            await loaded.promise;
          } finally {
            clearTimeout(timer);
            page.off("domcontentloaded", finish);
            page.off("close", finish);
          }
        },
        async capture() {
          for (;;) {
            const page = input.active();
            if (!page.url() || page.url() === "about:blank")
              await page.waitForURL(url => url.href !== "about:blank", { waitUntil: "commit", timeout: 750 }).catch(() => {});
            if (page.isClosed()) continue;
            if (!visible(page)) {
              const last = safe.get(page);
              if (!last && input.view().tabs > 1) {
                await page.close();
                const index = context.pages().indexOf(previous);
                if (index >= 0) await input.act({ op: "tab", index });
              } else {
                await page.goto(last ?? app, { waitUntil: "domcontentloaded" });
                if (!visible(page)) throw new Error("Failed to restore browser view");
              }
              continue;
            }
            const jpeg = await page.screenshot({ type: "jpeg", quality: 85, scale: "css" }).catch(error => {
              if (!page.isClosed()) throw error;
            });
            if (!jpeg) continue;
            if (page !== input.active() || !visible(page)) continue;
            safe.set(page, page.url());
            previous = page;
            return { ...input.view(), jpeg };
          }
        },
        close: () => browser.close(),
      };
    } catch (error) {
      await browser.close();
      throw error;
    }
  } catch (error) {
    proxy.close();
    throw error;
  }
}
