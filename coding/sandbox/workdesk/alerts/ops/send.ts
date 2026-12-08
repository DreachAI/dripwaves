import { refuse, type Db, type Op, type Verdict } from "@workdesk/base/op";
import { Claim } from "@workdesk/base/routes";
import type { Notice, NoticePlan } from "../contract.ts";
import { noticeByClaim } from "../store/alert.ts";

async function read(db: Db, claim: Claim): Promise<Notice | null> {
  const [notice] = await noticeByClaim(db, claim);
  return notice ?? null;
}

function decide(facts: Notice | null): Verdict<NoticePlan> {
  if (!facts) return refuse("lost_claim");
  return {
    status: "sending",
    lane: "notice",
    noticeId: facts.id,
    handle: facts.handle,
    url: facts.url,
    text: facts.text,
  };
}

function write(_db: Db, verdict: Verdict<NoticePlan>): Promise<Verdict<NoticePlan>> {
  return Promise.resolve(verdict);
}

export const send: Op<Claim, Notice, NoticePlan> = {
  name: "alerts.send",
  capability: "alerts.write",
  workerOnly: true,
  input: Claim,
  read,
  decide,
  write,
};
