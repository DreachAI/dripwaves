import { z } from "zod";
import { planned, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { AlertKind, NOTICE_DUE, TEXT_MAX } from "../contract.ts";
import { insertNotices } from "../store/alert.ts";

const RaiseInput = z.object({ kind: AlertKind, text: z.string().min(1).max(TEXT_MAX) }).strict();
type RaiseInput = z.infer<typeof RaiseInput>;

interface RaisePlan {
  readonly status: "raised";
  readonly notices: number;
  readonly dispatch: typeof NOTICE_DUE;
}

function read(): Promise<null> {
  return Promise.resolve(null);
}

function decide(): Verdict<RaisePlan> {
  return { status: "raised", notices: 0, dispatch: NOTICE_DUE };
}

async function write(db: Db, verdict: Verdict<RaisePlan>, input: RaiseInput): Promise<Verdict<RaisePlan>> {
  if (!planned(verdict)) return verdict;
  const rows = await insertNotices(db, input.kind, input.text);
  return { ...verdict, notices: rows.length };
}

export const raise: Op<RaiseInput, null, RaisePlan> = {
  name: "alerts.raise",
  capability: "alerts.write",
  input: RaiseInput,
  read,
  decide,
  write,
};
