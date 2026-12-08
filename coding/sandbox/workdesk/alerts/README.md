# alerts

Which alert kinds reach each member, and the notices the loop sends them.

| Direction | Module or caller | Joining operations or contracts                                          |
| --------- | ---------------- | ------------------------------------------------------------------------ |
| Called by | `apps/web`       | `alerts.choose`, `alerts.raise`                                          |
| Called by | the worker       | route `activity.notice`: `alerts.send` → lane `notice` → `alerts.settle` |

## Rows

Choices live on `account.data.alert_kinds`. A notice is an `activity` row of kind `notice` with
`due_at` set while queued; `status` is `queued`, `sent` or `failed`.

## Why it is this way

- `alerts.choose` takes the set the member `seen` and the set they want. If the stored set is not the
  seen set someone else saved in between, it refuses `conflict`; if it already equals the wanted set it
  replays. That is the whole compare-and-set; no version column is needed because the door holds the
  workspace lock.
- `alerts.raise` inserts one notice per subscribed account with a single `insert … select`, so a
  workspace with many members costs one statement, and returns `dispatch: "activity.notice"` so the door
  rings the worker's bell after commit.
- The lane posts plain text with the member's handle in a header; a busy provider becomes
  `later("provider_busy")` and the loop moves `due_at` one minute out.
