# apps/web

A thin adapter from an HTTP request to a press and from a verdict to a response. It holds no rules, no
SQL and no network client.

`POST /ops/<module>.<verb>` with headers `x-workdesk-workspace`, `x-workdesk-handle` and an optional
`idempotency-key`, and a JSON body, becomes `door.press(name, body, who, key)`. `view.ts` maps a plan to
`200`, `later` to `503` with `retry-after`, and a refusal to a status by reason (`400`, `401`, `403`,
`404`, `409`, else `422`). Any runtime that speaks web `Request`/`Response` can host `handle`.
