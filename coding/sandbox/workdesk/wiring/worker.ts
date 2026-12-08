import { bell, loop, wallClock, type Worker } from "@workdesk/base/loop";
import { openPool } from "@workdesk/base/pool";
import { door, LANES, ROUTES, type Door } from "./door.ts";

export interface Running {
  readonly door: Door;
  readonly worker: Worker;
  stop(): Promise<void>;
}

export async function start(dataDir?: string): Promise<Running> {
  const sql = await openPool(dataDir);
  const ring = bell();
  const worker: Worker = { sql, routes: ROUTES, lanes: LANES, clock: wallClock, bell: ring };
  const stopping = new AbortController();
  const looping = loop(worker, stopping.signal);
  return {
    door: door(sql, wallClock, ring),
    worker,
    stop: async () => {
      stopping.abort();
      await looping;
      await sql.close();
    },
  };
}
