import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { CreateDecide, Decide, Intent } from "../contract.ts";
import { decideFor, react } from "./actors.ts";

// World AI: one local model call per stimulus that has a choice. The model picks among the
// permitted intents and writes the words; facts, timing and channel still come from the rules
// (`react`), so it can never grant what the private truth forbids. Every answer, including an
// invalid one (null), is cached by prompt hash in run/world-ai.jsonl, so a replay is identical.

const Answer = z.object({ intent: z.string(), body: z.string().trim().max(2000) });
type Answer = z.infer<typeof Answer>;

export const createDecide: CreateDecide = (config, scenario): Decide => {
  const rules = decideFor(scenario);
  if (config.mode !== "ai") return rules;
  mkdirSync(config.runDir, { recursive: true });
  const file = join(config.runDir, "world-ai.jsonl");
  const cache = new Map<string, Answer | null>();
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line) cache.set(JSON.parse(line).key, JSON.parse(line).answer);
    }
  }
  // Only a loopback model may be asked; with none configured, only recorded answers replay.
  const endpoint = config.model.kind === "local" ? new URL(config.model.url) : undefined;
  if (endpoint && !["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname)) {
    throw new Error("world AI model must be on loopback");
  }
  if (endpoint && !endpoint.pathname.endsWith("/chat/completions")) {
    endpoint.pathname = endpoint.pathname.replace(/\/$/, "") + "/chat/completions";
  }

  async function ask(prompt: string): Promise<Answer | null> {
    try {
      const response = await fetch(endpoint!, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "world",
          temperature: 0,
          seed: scenario.seed,
          messages: [
            { role: "system", content: "You play one person in a recruiting simulation. Answer only with JSON {\"intent\": string, \"body\": string}." },
            { role: "user", content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const reply = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      const content = reply.choices?.[0]?.message?.content ?? "";
      return Answer.parse(JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)));
    } catch {
      return null;
    }
  }

  return async (s, actor, allowed: Intent[]) => {
    if (allowed.length === 1) return rules(s, actor, allowed);
    const prompt = JSON.stringify({
      seed: scenario.seed,
      you: { name: actor.name, role: actor.role, company: scenario.companies.find((c) => c.id === actor.companyId)?.name ?? null, ...actor.private },
      stimulus: { seq: s.seq, at: s.at, channel: s.channel, kind: s.kind, thread: s.thread, body: s.body },
      permitted: allowed,
    });
    const key = createHash("sha256").update(prompt).digest("hex");
    let answer = cache.get(key);
    if (answer === undefined) {
      if (!endpoint) return rules(s, actor, allowed);
      answer = await ask(prompt);
      cache.set(key, answer);
      appendFileSync(file, JSON.stringify({ key, answer }) + "\n");
    }
    if (!answer || !allowed.includes(answer.intent as Intent)) return rules(s, actor, allowed);
    return [react(answer.intent as Intent, s, actor, scenario, answer.body || undefined)];
  };
};
