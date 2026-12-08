# wiring

Joins the modules into one door and one worker. Wiring holds no rules.

- `modules.ts` lists the modules in dependency order; `vitest.config.ts` and `style/audit.mjs` read it.
- `door.ts` merges every module's `operations`, `routes` and `lanes` and gives `apps/web` a `Door` whose
  `press(name, input, who, requestKey?)` runs `execute`; a plan's `dispatch` rings the worker's bell after
  commit.
- `worker.ts` opens the pool, starts `loop` with the wall clock, and returns `stop()`.
