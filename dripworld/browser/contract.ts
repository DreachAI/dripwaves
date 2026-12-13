import { z } from "zod";

export const WIDTH = 1280, HEIGHT = 800, SEARCH = "https://search.test/";

export type Browse = {
  seat: "human" | "worker";
  driver: "manual" | "vision";
  goal: string;
  steps: number;
  seconds: number;
};

const x = z.int().min(0).lt(WIDTH);
const y = z.int().min(0).lt(HEIGHT);
const key = z.enum([
  "Enter", "Shift+Enter", "Tab", "Shift+Tab", "Escape", "Space", "Backspace", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown",
  "Control+a", "Control+z", "Control+Shift+z",
]);

export const actionSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("move"), x, y }),
  z.strictObject({ op: z.literal("click"), x, y }),
  z.strictObject({ op: z.literal("doubleClick"), x, y }),
  z.strictObject({ op: z.literal("drag"), x, y, toX: x, toY: y }),
  z.strictObject({ op: z.literal("wheel"), x, y, dx: z.int(), dy: z.int() }),
  z.strictObject({ op: z.literal("type"), text: z.string().min(1).max(4096) }),
  z.strictObject({ op: z.literal("key"), key }),
  z.strictObject({ op: z.literal("tab"), index: z.int().nonnegative() }),
  z.strictObject({ op: z.literal("new"), target: z.enum(["app", "search"]) }),
  z.strictObject({ op: z.literal("close") }),
  z.strictObject({ op: z.literal("wait"), ms: z.int().min(1).max(5000) }),
  z.strictObject({ op: z.literal("done") }),
]);
export type Action = z.infer<typeof actionSchema>;

export type Pointer = { x: number; y: number; down: boolean };
export type View = Pointer & { tab: number; tabs: number };
export type Observation = View & Browse & {
  run: string;
  step: number;
  width: number;
  height: number;
  jpeg: Buffer;
  frame: number;
};
export type Stats = { posted: number; touches: number; agreed: number; total?: number };
export type WatchEvent = View & {
  seq: number;
  ms: number;
  kind: "start" | "frame" | "input" | "end";
  frame: number;
  step: number;
  op?: Action["op"];
  count?: number;
  dx?: number;
  dy?: number;
  status?: string;
  stats?: Stats;
  options?: Browse;
};
export type InputEvent = View & Pick<WatchEvent, "op" | "count" | "dx" | "dy">;
export interface Session {
  capture(): Promise<View & { jpeg: Buffer }>;
  act(action: Action): Promise<void>;
  close(): Promise<void>;
}
export type Summary = { status: string; steps: number };
