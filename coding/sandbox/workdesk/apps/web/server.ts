import { Who } from "@workdesk/base/contract";
import { refuse } from "@workdesk/base/op";
import type { Door } from "@workdesk/wiring/door";
import { render } from "./view.ts";

const OPS_PATH = "/ops/";

export async function handle(door: Door, request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method !== "POST" || !pathname.startsWith(OPS_PATH)) return render(refuse("invalid_input"));
  const who = Who.safeParse({
    kind: "user",
    handle: request.headers.get("x-workdesk-handle"),
    workspaceId: request.headers.get("x-workdesk-workspace"),
  });
  if (!who.success) return render(refuse("unauthenticated"));
  const input: unknown = await request.json().catch(() => null);
  const key = request.headers.get("idempotency-key") ?? undefined;
  return render(await door.press(pathname.slice(OPS_PATH.length), input, who.data, key));
}
