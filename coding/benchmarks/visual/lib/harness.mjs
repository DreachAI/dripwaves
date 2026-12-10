/**
 * Shared real-browser verification harness for DripWaves Visual / UI Benchmark.
 *
 * Engine resolution order:
 *   1. Playwright / playwright-core (if installed locally or via NODE_PATH)
 *   2. Native Node 24 Chrome DevTools Protocol (CDP) against local Chromium/Chrome
 *
 * Always serves the target HTML over an ephemeral 127.0.0.1 HTTP server so
 * <script type="module"> executes cleanly without file:// CORS restrictions.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
].filter(Boolean);

export function findChromeBinary() {
  for (const bin of CHROME_CANDIDATES) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

const KEY_DEFS = {
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
};

function parseKeyCombo(combo) {
  const parts = combo.split('+');
  const mainKey = parts.pop();
  let modifiers = 0;
  for (const mod of parts) {
    const lower = mod.toLowerCase();
    if (lower === 'alt') modifiers |= 1;
    else if (lower === 'control' || lower === 'ctrl') modifiers |= 2;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') modifiers |= 4;
    else if (lower === 'shift') modifiers |= 8;
  }
  const def = KEY_DEFS[mainKey] || {
    key: mainKey,
    code: /^[a-zA-Z]$/.test(mainKey) ? `Key${mainKey.toUpperCase()}` : mainKey,
    keyCode: mainKey.length === 1 ? mainKey.toUpperCase().charCodeAt(0) : 0,
    text: modifiers === 0 && mainKey.length === 1 ? mainKey : undefined,
  };
  return { ...def, modifiers };
}

async function tryLoadPlaywright() {
  if (process.env.VISUAL_BENCH_FORCE_CDP === '1') return null;
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean);
  for (const modName of candidates) {
    try {
      const mod = await import(modName);
      if (mod?.chromium) return mod.chromium;
      if (mod?.default?.chromium) return mod.default.chromium;
    } catch {
      // Fall through
    }
  }
  return null;
}

class PlaywrightPageAdapter {
  constructor(browser, page) {
    this.browser = browser;
    this.page = page;
    this.engine = 'playwright';
    this._errors = [];
    page.on('pageerror', (err) => this._errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') this._errors.push(`console.error: ${msg.text()}`);
    });
  }

  getErrors() {
    return [...this._errors];
  }

  clearErrors() {
    this._errors = [];
  }

  async setViewport(width, height) {
    await this.page.setViewportSize({ width, height });
    await this.waitForRaf();
  }

  async goto(url) {
    this.clearErrors();
    await this.page.goto(url, { waitUntil: 'load' });
    await this.waitForRaf();
  }

  async evaluate(fn, ...args) {
    if (args.length === 0) return this.page.evaluate(fn);
    if (args.length === 1) return this.page.evaluate(fn, args[0]);
    return this.page.evaluate(({ fnSrc, evalArgs }) => {
      const compiled = (0, eval)(`(${fnSrc})`);
      return compiled(...evalArgs);
    }, { fnSrc: fn.toString(), evalArgs: args });
  }

  async click(selector) {
    await this.page.locator(selector).first().click({ timeout: 5000 });
    await this.waitForRaf();
  }

  async clickPoint(x, y) {
    await this.page.mouse.click(x, y);
    await this.waitForRaf();
  }

  async focus(selector) {
    await this.page.locator(selector).first().focus({ timeout: 5000 });
    await this.waitForRaf();
  }

  async fill(selector, value) {
    await this.page.locator(selector).first().fill(value, { timeout: 5000 });
    await this.waitForRaf();
  }

  async press(combo) {
    const normalized = combo.replace(/\bSpace\b/g, 'Space');
    await this.page.keyboard.press(normalized);
    await this.waitForRaf();
  }

  async waitFor(ms) {
    await new Promise((r) => setTimeout(r, ms));
  }

  async waitForRaf() {
    await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  }

  async screenshot(filePath) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await this.page.screenshot({ path: filePath, fullPage: false });
  }

  async close() {
    await this.browser.close();
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (ev) => reject(new Error(`CDP WebSocket error: ${ev?.message || 'failed'}`)));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
        if (msg.id !== undefined) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
            else entry.resolve(msg.result);
          }
        } else if (msg.method) {
          const set = this.listeners.get(msg.method);
          if (set) {
            for (const fn of set) fn(msg.params);
          }
        }
      });
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  off(method, fn) {
    this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

class CdpPageAdapter {
  constructor(proc, userDataDir, cdp) {
    this.proc = proc;
    this.userDataDir = userDataDir;
    this.cdp = cdp;
    this.engine = 'chrome-cdp';
    this._errors = [];
  }

  async init() {
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('DOM.enable');
    this.cdp.on('Runtime.exceptionThrown', (params) => {
      const d = params?.exceptionDetails;
      const text = d?.exception?.description || d?.text || 'Uncaught exception';
      this._errors.push(`pageerror: ${text}`);
    });
    this.cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const msg = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this._errors.push(`console.error: ${msg}`);
      }
    });
  }

  getErrors() {
    return [...this._errors];
  }

  clearErrors() {
    this._errors = [];
  }

  async setViewport(width, height) {
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 480,
    });
    await this.waitForRaf();
  }

  async goto(url) {
    this.clearErrors();
    const loaded = new Promise((resolve) => {
      const onLoad = () => {
        this.cdp.off('Page.loadEventFired', onLoad);
        resolve();
      };
      this.cdp.on('Page.loadEventFired', onLoad);
    });
    if (this._lastUrl === url) {
      await this.cdp.send('Page.reload', { ignoreCache: true });
    } else {
      this._lastUrl = url;
      await this.cdp.send('Page.navigate', { url });
    }
    await Promise.race([loaded, this.waitFor(4000)]);
    await this.waitForRaf();
  }

  async evaluate(fn, ...args) {
    const serializedArgs = JSON.stringify(args);
    const expression = `(${fn.toString()})(...${serializedArgs})`;
    const res = await this.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed';
      throw new Error(msg);
    }
    return res.result?.value;
  }

  async click(selector) {
    const pt = await this.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    }, selector);
    if (!pt || pt.w <= 0 || pt.h <= 0) {
      throw new Error(`Element not clickable or missing: ${selector}`);
    }
    await this.clickPoint(pt.x, pt.y);
  }

  async clickPoint(x, y) {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await this.waitForRaf();
  }

  async focus(selector) {
    const ok = await this.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el || typeof el.focus !== 'function') return false;
      el.focus();
      return true;
    }, selector);
    if (!ok) throw new Error(`Cannot focus selector: ${selector}`);
    await this.waitForRaf();
  }

  async fill(selector, value) {
    const ok = await this.evaluate((sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc?.set) desc.set.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, selector, value);
    if (!ok) throw new Error(`Cannot fill selector: ${selector}`);
    await this.waitForRaf();
  }

  async press(combo) {
    const { key, code, keyCode, modifiers, text } = parseKeyCombo(combo);
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
      text: text || '',
      unmodifiedText: text || '',
    });
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
    });
    await this.waitForRaf();
  }

  async waitFor(ms) {
    await new Promise((r) => setTimeout(r, ms));
  }

  async waitForRaf() {
    await this.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  }

  async screenshot(filePath) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(filePath, Buffer.from(data, 'base64'));
  }

  async close() {
    await Promise.race([this.cdp.send('Browser.close').catch(() => {}), this.waitFor(300)]);
    this.cdp.close();
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 600);
      this.proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    await fs.rm(this.userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function launchCdpPage() {
  const chrome = findChromeBinary();
  if (!chrome) {
    throw new Error('No Playwright package and no local Chrome/Chromium binary found (set CHROME_BIN or install playwright)');
  }
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drip-vis-chrome-'));
  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--no-first-run',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const port = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timed out: ${stderr}`)), 12000);
    const onData = (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    };
    proc.stderr.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = await listRes.json();
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill('SIGKILL');
    throw new Error('Failed to locate CDP page target');
  }

  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  const adapter = new CdpPageAdapter(proc, userDataDir, cdp);
  await adapter.init();
  return adapter;
}

export async function openPage() {
  const pwChromium = await tryLoadPlaywright();
  if (pwChromium) {
    const executablePath = findChromeBinary() || undefined;
    const browser = await pwChromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-gpu'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    return new PlaywrightPageAdapter(browser, page);
  }
  return launchCdpPage();
}

export async function startStaticServer(htmlPath) {
  const resolved = path.resolve(htmlPath);
  const rootDir = path.dirname(resolved);
  const entryName = path.basename(resolved);
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
  };

  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = reqPath === '/' ? entryName : reqPath.replace(/^\/+/, '');
      const full = path.resolve(rootDir, rel);
      const inside = path.relative(rootDir, full);
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export const helpers = {
  async noHorizontalOverflow(page) {
    const m = await page.evaluate(() => ({
      docScrollW: document.documentElement.scrollWidth,
      docClientW: document.documentElement.clientWidth,
      bodyScrollW: document.body.scrollWidth,
      innerW: window.innerWidth,
    }));
    const ok = m.docScrollW <= m.docClientW + 1 && m.bodyScrollW <= m.docClientW + 1;
    return { ok, detail: ok ? `scrollW=${m.docScrollW} <= clientW=${m.docClientW}` : `overflow: docScrollW=${m.docScrollW}, bodyScrollW=${m.bodyScrollW}, clientW=${m.docClientW}` };
  },

  async noSiblingOverlap(page, selector, tolerance = 1.5) {
    const res = await page.evaluate((sel, tol) => {
      const els = [...document.querySelectorAll(sel)].filter((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      });
      const rects = els.map((el, i) => {
        const r = el.getBoundingClientRect();
        return { i, text: (el.textContent || '').trim().slice(0, 28), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
      const overlaps = [];
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i];
          const b = rects[j];
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > tol && oy > tol) {
            overlaps.push(`${a.i}("${a.text}") vs ${b.i}("${b.text}") (${ox.toFixed(1)}x${oy.toFixed(1)})`);
          }
        }
      }
      return { count: rects.length, overlaps };
    }, selector, tolerance);
    const ok = res.count > 0 && res.overlaps.length === 0;
    return {
      ok,
      detail: res.count === 0 ? `no visible elements for ${selector}` : ok ? `${res.count} items, 0 overlaps` : `overlaps: ${res.overlaps.slice(0, 4).join('; ')}`,
    };
  },

  async noRegionOverlap(page, selA, selB, tolerance = 1.5) {
    const res = await page.evaluate((aSel, bSel, tol) => {
      const a = document.querySelector(aSel);
      const b = document.querySelector(bSel);
      if (!a || !b) return { missing: true };
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      return { missing: false, ox, oy, overlap: ox > tol && oy > tol };
    }, selA, selB, tolerance);
    if (res.missing) return { ok: false, detail: `missing ${selA} or ${selB}` };
    return {
      ok: !res.overlap,
      detail: res.overlap ? `${selA} overlaps ${selB} by ${res.ox.toFixed(1)}x${res.oy.toFixed(1)}px` : `${selA} and ${selB} disjoint`,
    };
  },

  async wcagContrast(page, selector, minRatio = 4.5) {
    const res = await page.evaluate((sel, minR) => {
      const parseRgba = (str) => {
        const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
        if (!m) return { r: 0, g: 0, b: 0, a: 0 };
        return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
      };
      const blendOver = (fg, bg) => {
        const a = fg.a + bg.a * (1 - fg.a);
        if (a === 0) return { r: 255, g: 255, b: 255, a: 1 };
        return {
          r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
          g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
          b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
          a,
        };
      };
      const effectiveBg = (el) => {
        const layers = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const c = parseRgba(getComputedStyle(cur).backgroundColor);
          if (c.a > 0) layers.push(c);
          if (c.a >= 0.999) break;
          cur = cur.parentElement;
        }
        let acc = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = layers.length - 1; i >= 0; i--) acc = blendOver(layers[i], acc);
        return acc;
      };
      const lum = ({ r, g, b }) => {
        const f = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (c1, c2) => {
        const l1 = lum(c1);
        const l2 = lum(c2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };

      const els = [...document.querySelectorAll(sel)].filter((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      });
      const failures = [];
      let minSeen = Infinity;
      for (const el of els) {
        const bg = effectiveBg(el);
        const fgRaw = parseRgba(getComputedStyle(el).color);
        const fg = fgRaw.a < 1 ? blendOver(fgRaw, bg) : fgRaw;
        const r = ratio(fg, bg);
        if (r < minSeen) minSeen = r;
        if (r < minR) {
          failures.push(`"${(el.textContent || '').trim().slice(0, 24)}"=${r.toFixed(2)}`);
        }
      }
      return { count: els.length, minSeen: Number.isFinite(minSeen) ? Number(minSeen.toFixed(2)) : 0, failures };
    }, selector, minRatio);
    const ok = res.count > 0 && res.failures.length === 0;
    return {
      ok,
      detail: res.count === 0 ? `no elements for ${selector}` : ok ? `${res.count} elements, min=${res.minSeen}:1 >= ${minRatio}:1` : `low contrast (<${minRatio}:1): ${res.failures.join(', ')}`,
    };
  },
};

export function parseCliArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--html') args.html = argv[++i];
    else if (a === '--out-dir') args.outDir = argv[++i];
    else if (a === '--task-id') args.taskId = argv[++i];
  }
  return args;
}

export async function runVerification(defaultTaskId, verifyFn) {
  const cli = parseCliArgs();
  const taskId = cli.taskId || defaultTaskId;
  if (!cli.html) {
    console.error('Usage: node verify.mjs --html <path> [--out-dir <dir>] [--task-id <id>]');
    process.exit(2);
  }
  const htmlPath = path.resolve(cli.html);
  const outDir = cli.outDir ? path.resolve(cli.outDir) : null;
  const checks = [];
  const screenshots = {};
  let page = null;
  let server = null;

  const check = (name, ok, detail = '') => {
    checks.push({ name, ok: Boolean(ok), detail: String(detail || '') });
  };

  try {
    server = await startStaticServer(htmlPath);
    page = await openPage();

    const saveScreenshot = async (kind) => {
      if (!outDir) return null;
      const suffix = kind === 'desktop' ? 'desktop_1440' : 'mobile_390';
      const file = path.join(outDir, `${taskId}_${suffix}.png`);
      await page.screenshot(file);
      screenshots[suffix] = file;
      return file;
    };

    await verifyFn({ page, url: server.url, check, saveScreenshot, helpers });

    const errors = page.getErrors();
    check('zero_console_and_page_errors', errors.length === 0, errors.length === 0 ? '0 errors' : errors.join(' | '));

    const passed = checks.length > 0 && checks.every((c) => c.ok);
    const result = {
      task_id: taskId,
      html: htmlPath,
      engine: page.engine,
      passed,
      passed_count: checks.filter((c) => c.ok).length,
      total_checks: checks.length,
      checks,
      screenshots,
    };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exitCode = passed ? 0 : 1;
  } catch (err) {
    const result = {
      task_id: taskId,
      html: htmlPath,
      engine: page?.engine || 'none',
      passed: false,
      passed_count: checks.filter((c) => c.ok).length,
      total_checks: checks.length + 1,
      error: err instanceof Error ? err.message : String(err),
      checks,
      screenshots,
    };
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exitCode = 1;
  } finally {
    if (page) await page.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }
}
