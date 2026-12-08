import { z } from "zod";
import type { Plan } from "@workdesk/base/op";

const ALERT_KINDS = ["order_opened", "order_moved", "dispatch_failed"] as const;
export const AlertKind = z.enum(ALERT_KINDS);
export type AlertKind = z.infer<typeof AlertKind>;
export const ChoiceSet = z
  .array(AlertKind)
  .max(ALERT_KINDS.length)
  .refine((kinds) => new Set(kinds).size === kinds.length, "each kind once");
export type ChoiceSet = z.infer<typeof ChoiceSet>;

export const TEXT_MAX = 500;
export const NOTICE_KIND = "notice";
export const NOTICE_DUE = "activity.notice";

export type NoticeStatus = "queued" | "sent" | "failed";

export interface Notice {
  readonly id: string;
  readonly status: NoticeStatus;
  readonly handle: string;
  readonly url: string;
  readonly text: string;
}

export interface NoticePlan extends Plan {
  readonly status: "sending";
  readonly lane: "notice";
  readonly noticeId: string;
  readonly handle: string;
  readonly url: string;
  readonly text: string;
}

export function sameChoices(left: ChoiceSet, right: ChoiceSet): boolean {
  const chosen = new Set(right);
  return new Set(left).size === chosen.size && left.every((kind) => chosen.has(kind));
}
