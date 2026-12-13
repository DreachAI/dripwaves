import { setTimeout as wait } from "node:timers/promises";
import type { BrowserContext, Page } from "playwright";
import { actionSchema, SEARCH, type Action, type InputEvent, type Pointer, type View } from "./contract.ts";

export function controls(context: BrowserContext, app: string, emit: (event: InputEvent) => void) {
  const tabs: { page: Page; pointer: Pointer }[] = [];
  let current: (typeof tabs)[number];
  const room = () => tabs.length < 8;

  context.on("page", (page) => {
    if (!room()) {
      void page.close().catch(() => {});
      return;
    }
    const previous = current;
    const tab = { page, pointer: { x: 0, y: 0, down: false } };
    tabs.push(tab);
    current = tab;
    page.once("close", () => {
      const index = tabs.indexOf(tab);
      tabs.splice(index, 1);
      if (current === tab) current = tabs.includes(previous) ? previous : tabs[Math.max(0, index - 1)];
    });
  });

  function active(): Page {
    if (!current) throw new Error("No open tab");
    return current.page;
  }

  function view(): View {
    return { ...current.pointer, tab: tabs.indexOf(current), tabs: tabs.length };
  }

  async function act(action: Action): Promise<void> {
    actionSchema.parse(action);
    const { op } = action;
    if (op === "done") return;
    if (op === "new") {
      if (!room()) throw new Error("Tab limit reached");
      const page = await context.newPage();
      try {
        await page.goto(action.target === "app" ? app : SEARCH, { waitUntil: "domcontentloaded" });
      } catch (error) {
        await page.close().catch(() => {});
        throw error;
      }
    } else if (op === "tab") {
      if (!tabs[action.index]) throw new Error("Unknown tab");
      current = tabs[action.index];
    } else if (op === "close") {
      if (tabs.length <= 1) throw new Error("Cannot close the last tab");
      await active().close();
    }
    if (op === "new" || op === "tab" || op === "close") {
      await active().bringToFront();
      emit({ ...view(), op });
      return;
    }

    const tab = current;
    const { pointer, page: { mouse, keyboard } } = tab;
    function record(event: Pick<InputEvent, "op" | "count" | "dx" | "dy"> = {}) {
      const index = tabs.indexOf(tab);
      if (index !== -1) emit({ ...pointer, tab: index, tabs: tabs.length, op, ...event });
    }
    async function move(x: number, y: number) {
      const dx = x - pointer.x, dy = y - pointer.y;
      const steps = Math.max(pointer.down ? 2 : 1, Math.ceil(Math.hypot(dx, dy) / 80));
      for (let i = steps - 1; i >= 0; i--) {
        const next = { x: Math.round(x - dx * i / steps), y: Math.round(y - dy * i / steps) };
        await mouse.move(next.x, next.y);
        Object.assign(pointer, next);
        record({ op: "move" });
      }
    }

    if ("x" in action) await move(action.x, action.y);
    switch (op) {
      case "move": return;
      case "wheel":
        await mouse.wheel(action.dx, action.dy);
        return record({ dx: action.dx, dy: action.dy });
      case "type":
        await keyboard.insertText(action.text);
        return record({ count: action.text.length });
      case "key":
        await keyboard.press(action.key);
        return record({ count: 1 });
      case "wait":
        record();
        return wait(action.ms, undefined, { ref: false });
      case "drag":
      case "click":
      case "doubleClick":
        for (let clickCount = 1; clickCount <= (op === "doubleClick" ? 2 : 1); clickCount++) {
          await mouse.down({ clickCount });
          pointer.down = true;
          try {
            record();
            if (op === "drag") await move(action.toX, action.toY);
          } finally {
            await mouse.up({ clickCount }).catch(() => {});
            pointer.down = false;
            record();
          }
        }
    }
  }

  return { active, view, act };
}
