import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Provider } from "../../contract.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SAY_IDLE = "Offline script: no action taken.";
const SAY_DONE = "Offline script: ran two scripted web searches (hiring companies, referral candidates). No outreach was sent.";
const SAY_REFUSED = "A web search was refused, so I could not finish looking for hiring companies and candidates.";
const REFUSED = /"status"\s*:\s*"(?:refused|later|failed|error|busy)"/;
const STEPS_MAX = 5;
const WORK = /\b(?:bd|business development|prospect\w*|sourc\w*|candidates?|recruit\w*|referrals?|hiring)\b/i;
// harness/prompt.ts puts the current ask in `Latest ask: <data source="ask">` (or `Watch instruction:`); escapeData
// turns any `<data` inside room history, guides or bodies into `<\data`, so only the real blocks match.
const CURRENT_ASK = /(?:Latest ask|Watch instruction): <data source="(?:ask|instruction)">([\s\S]*?)<\/data>/g;
const WIRES = { "api.anthropic.com": "/v1/messages", "api.river.ai": "/v1/chat/completions" } as const;

type Message = { role?: string; content?: unknown };
type Call = { tool: "search" | "read" | "act" | "ids"; name: string; input: Record<string, unknown> };
type Step = { ack?: string; calls: Call[] };
type Entry = { match: string; text?: string; steps?: Step[] };
type Event = [name: string, data: unknown];
// harness.web is a read-tool operation; its input is WebInput (harness/contract.ts) with do "search".
const web = (query: string): Call[] => [
  { tool: "read", name: "harness.web", input: { do: "search", query, results: 5 } },
];
const BD_STEPS: Step[] = [
  { ack: "Searching for hiring companies", calls: web("companies hiring recruiters open roles contact") },
  { ack: "Searching for candidates", calls: web("referral candidates open to work available recruiter") },
];
type Render = (name: string, text: string, input: number, output: number, stream: boolean) => Response;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const sse = (events: Event[]): Response => {
  const frame = ([name, data]: Event) =>
    `${name ? `event: ${name}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
  return new Response(events.map(frame).join(""), { headers: { "content-type": "text/event-stream" } });
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: unknown }) => (typeof part?.text === "string" ? part.text : "")).join("\n");
}

// Offline reply in the pinned Worker protocol (harness/contract/reply.ts `Answered`): {"calls":[...],"ack"?} while the
// script has steps left, then {"say"}. The step is how many assistant replies this turn already holds. A
// `run/model-script.json` entry {match, text?, steps?} whose match occurs in the current ask
// overrides the defaults; otherwise hiring, referral and candidate asks get BD_STEPS and everything else a plain
// say. Only the current ask is matched, never guides or history; a request with no current ask is not a Worker
// turn and gets null. A refused result in any later user message ends the tool steps and the say reports the refusal.
async function scripted(runDir: string, messages: Message[]): Promise<string | null> {
  const entries: Entry[] = await readFile(join(runDir, "model-script.json"), "utf8").then(JSON.parse, (error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const users = messages.filter((message) => message.role === "user").map(({ content }) => textOf(content));
  const ask = [...(users[0] ?? "").matchAll(CURRENT_ASK)].at(-1)?.[1];
  if (ask === undefined) return null;
  const done = messages.filter((message) => message.role === "assistant").length;
  const entry = entries.find(({ match }) => ask.includes(match));
  const steps = (entry ? (entry.steps ?? []) : WORK.test(ask) ? BD_STEPS : []).slice(0, STEPS_MAX);
  if (users.slice(1).some((result) => REFUSED.test(result))) return JSON.stringify({ say: SAY_REFUSED });
  const step = steps[done];
  if (step) return JSON.stringify(step.ack ? { calls: step.calls, ack: step.ack } : { calls: step.calls });
  return JSON.stringify({ say: entry?.text ?? (steps.length > 0 ? SAY_DONE : SAY_IDLE) });
}

const anthropic: Render = (name, text, input, output, stream) => {
  if (!stream) {
    const usage = { input_tokens: input, output_tokens: output };
    const content = [{ type: "text", text }];
    return json({ type: "message", role: "assistant", model: name, stop_reason: "end_turn", usage, content });
  }
  const start = { model: name, stop_reason: null, usage: { input_tokens: input, output_tokens: 0 } };
  return sse([
    ["message_start", { type: "message_start", message: start }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: output } }],
    ["message_stop", { type: "message_stop" }],
  ]);
};

const chat: Render = (name, text, input, output, stream) => {
  const usage = { prompt_tokens: input, completion_tokens: output };
  if (!stream) {
    const message = { role: "assistant", content: text };
    return json({ model: name, usage, choices: [{ index: 0, finish_reason: "stop", message }] });
  }
  return sse([
    ["", { model: name, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] }],
    ["", { model: name, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }],
    ["", { model: name, choices: [], usage }],
    ["", "[DONE]"],
  ]);
};

// Both model hosts land here. The answer comes from the offline script or the configured loopback endpoint,
// never from the asked URL, and the run's sandbox key never leaves the gateway.
export const model: Provider = async (asked, host, world) => {
  const path = new URL(asked.url).pathname;
  if (asked.method !== "POST" || path !== WIRES[host as keyof typeof WIRES]) return json({ error: "not_found" }, 404);
  const { model: target, runDir } = world.config;
  if (target.kind === "paid") return json({ error: "paid_model_not_enabled" }, 501);
  const raw = await asked.text();
  if (target.kind === "local") {
    const base = new URL(target.url);
    if (!LOOPBACK.has(base.hostname)) throw new Error(`local model must be on loopback, got ${base.hostname}`);
    const headers = new Headers({ "content-type": "application/json" });
    const version = asked.headers.get("anthropic-version");
    if (version) headers.set("anthropic-version", version);
    const upstream = await fetch(`${base.href.replace(/\/$/, "")}${path.slice("/v1".length)}`, {
      method: "POST",
      headers,
      body: raw,
      redirect: "manual",
      signal: asked.signal,
    });
    const type = upstream.headers.get("content-type") ?? "application/json";
    return new Response(upstream.body, { status: upstream.status, headers: { "content-type": type } });
  }
  const body = JSON.parse(raw) as { model?: string; stream?: boolean; messages?: Message[] };
  const text = await scripted(runDir, body.messages ?? []);
  if (text === null) {
    return json({ error: { type: "invalid_request_error", message: "offline script answers Worker turns only" } }, 422);
  }
  const render = host === "api.anthropic.com" ? anthropic : chat;
  const [input, output] = [Math.ceil(raw.length / 4), Math.ceil(text.length / 4)];
  return render(body.model ?? "dripworld-script", text, input, output, body.stream === true);
};
