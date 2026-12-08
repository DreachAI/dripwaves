import type { Answer } from "./routes.ts";

function transient(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function request(url: string, init: RequestInit, signal: AbortSignal): Promise<Answer> {
  try {
    const response = await fetch(url, { ...init, signal });
    if (response.ok) return { status: "sent", code: response.status };
    return { status: transient(response.status) ? "busy" : "failed", code: response.status };
  } catch {
    return { status: "busy" };
  }
}
