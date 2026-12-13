# DripWorld

DripWorld is an isolated, synthetic recruiting simulation for the pinned Drip
v2 source. `browse` exercises the web UI through screenshots and input.
`run` simulates teammates without a browser; `stress dialer` targets the
dialer lane. Neither is a browser benchmark.

## Scripted desk: low-cost referral triage

With the sandbox prerequisites below and `DRIP_SOURCE` set, run
`node cli.ts desk --seed 1 --leads 1` from `dripworld/`, then `node cli.ts down`.
Desk reads 1–5 timed staff tips against published pages and uses the recruiter’s
MCP permissions to save matched contacts or candidates and source notes. It
doesn't send outreach, launch Chromium or call a model by default. This is a
scripted baseline, not a browser score or a claim that a company is hiring.

For optional text triage, stage `node cli.ts up --leads 5 --model NAME`, attach
a local chat-completions server on port 8080 as in Local vision below, then run
`docker exec "$(service world)" node /dw/image/run.ts desk`. Each matched lead
gets at most one save/skip decision. Inspect `run/desk.json` for calls, token
usage, outcomes and elapsed time excluding stack startup. Unknown costs are
null; `score.json` is separate. Remove the sidecar before `down`.

## Browse in a fresh sandbox

`browse` starts cold. The default goal is “You work at a staffing agency. Run
your desk.” There are no staff tips, assigned job descriptions, territories or
targets. Use `--goal` to override the brief for a custom run.

Use a disposable Daytona sandbox with Node 24, npm, Git, Docker with Compose
and a clean v2 checkout at the exact SHA in `pin.json`. From this repo's root:

```sh
cd dripworld
npm ci
export DRIP_SOURCE=/path/to/pinned/drip-v2
node cli.ts browse --seed 1 --seat human --driver manual --steps 40 --seconds 900
```

Leave this command running. Each start replaces `run/`. Browser runs skip
**WorkOS** entirely. A test fixture in the disposable build archive signs in
the seeded recruiter; there is no identity server, login step or change to
the original checkout.

- **Seat:** `human` means do the work directly in the UI without the Worker.
  `worker` means direct the in-app Worker through chat and approvals.
- **Driver:** `manual` takes one action per screenshot from an operator or
  external agent. `vision` asks a local model for that action instead.
  `--mode rules` (default) scripts simulated providers, including Worker
  responses. See [local vision](#local-vision) to attach a model.
- **Budget:** by default, 40 decisions and 900 wall-clock seconds, including
  time spent deciding. Browser time advances in real time from near now with
  a one-day horizon. Keep the seed, goal, horizon and budgets fixed across seats.
- **Workspace:** `cold` (default) starts with an empty CRM and scores the run
  into `run/score.json` (publishing only the total to `run/watch/score.json`).
  Opt into a populated agency workspace with `browse --workspace agency` or
  `up --driver manual --workspace agency`. The default goal, login and browser
  driver are unchanged; instead of a benchmark score, agency runs write a
  private before/after report to `run/agency-outcome.json` and do not publish
  `run/watch/score.json`.

### Manual exchange

In another shell in `dripworld/`, wait for `run/exchange/request.json`.
Read the indicated JPEG, then atomically submit **one** `action.json` for
that run and step. This example switches to the search tab:

```sh
request() {
  observation=$(cat run/exchange/request.json) &&
    node -e 'const r=JSON.parse(process.argv[1]);
      console.log(r.step, r.goal, r.tab, `run/watch/${r.frame}.jpg`)' "$observation"
}
act() {
  node -e 'const fs=require("node:fs"), d="run/exchange/";
    const {run,step}=JSON.parse(process.argv[1]), action=JSON.parse(process.argv[2]);
    fs.writeFileSync(d+"action.tmp", JSON.stringify({run,step,action}));
    fs.renameSync(d+"action.tmp",d+"action.json")' "$observation" "$1"
}
request
act '{"op":"tab","index":1}'
```

Wait for a new step and repeat `request` before each `act`. Tab 0 starts on
Drip; tab 1 is synthetic web search. Use original **1280×800**
CSS pixel coordinates, not scaled viewer coordinates. For example, click a
visible field with `act '{"op":"click","x":420,"y":180}'`, then on separate
steps use `{"op":"type","text":"recruiter"}` and `{"op":"key","key":"Enter"}`.
Finish with `act '{"op":"done"}'`, then `node cli.ts down` after the run exits.
See [the action schema](browser/contract.ts) for allowed keys, scrolling,
dragging, tab controls and waits. Use only the screenshot and request metadata
to decide; no DOM, deep links, APIs, private files or viewer metrics.

### Watch or replay

Run `node viewer/server.ts` outside Compose and open its loopback URL.
Scrub the recording or select **Live** to follow new frames and pointer
events. Posted, Touches and Agreed count ledger events, not unique people.
The final total comes from scoring, not the driver's `done` action.
Pausing replay does not pause the benchmark or send browser input.
For remote runs, privately mirror only `run/watch/` to the same path in a
local checkout and run the viewer there. Screenshots can show typed text.
Never publish the viewer or share the entire `run/` directory.

## Checks

Run tests and builds in Daytona, not on the host.

```sh
cd dripworld
npm ci
npm run check
npm test
DW_BURST=2000 npm test
```

`DW_BURST=2000` scales a provider-only burst; it is **not** the real-lane
stack stress. Some tests are conditional on database, libfaketime or stack
configuration. To include the pinned dialer-lane test, set `DRIP_V2_DIR` to
the pinned v2 checkout with its dependencies installed. `DRIP_V2_ROOT` enables
the separate pinned Worker reply-parser test.

## Stack lifecycle

Instead of `DRIP_SOURCE`, pass `--source` to `up`, `browse`, `run` or `stress`.
The CLI builds images from a Git archive of the pin and records the source
and built image IDs in `run/image.json`; no image digest is assumed.

```sh
export DRIP_SOURCE=/path/to/pinned/drip-v2
node cli.ts up
node cli.ts down
node cli.ts run --mode rules --seed 1 --days 1
node cli.ts down
node cli.ts stress dialer --reps 3 --lines 5 --calls 2000 --chaos 0.2
node cli.ts down
```

`up` builds and starts the containers; `browse`, `run` and `stress` each start a fresh
stack and then invoke the world. Stop an existing stack before starting
another. `down` removes the Compose stack but leaves `run/`; the next start
replaces that directory. Run output may include `scenario.json`, `truth.jsonl`,
`score.json`, `agency-outcome.json` or `stress.json`; their presence or contents
do not by themselves prove acceptance.

For `run`, start with `--days 1`. The default 90-day run can take hours: the clock
preserves Drip's two-minute mailbox polls so it won't skip incoming replies.

## Local vision

Use `up --driver vision` to prepare the browser stack without starting the
benchmark. Set `MODEL_IMAGE` to an already loaded image containing the weights
and a server that accepts multimodal chat completions at
`http://127.0.0.1:8080/v1/chat/completions` and returns one JSON action as
message content. Replace `vision` in `DW_VISION_MODEL=vision` with the
served model ID. Host loopback is not reachable. From `dripworld/`:

```sh
node cli.ts up --driver vision --seat worker --mode rules
project=dripworld-$(printf %s "$(pwd -P)" | sha256sum | cut -c1-12)
service() { docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1"; }
docker run -d --pull=never --network "container:$(service postgres)" --name dw-local-model "${MODEL_IMAGE:?set MODEL_IMAGE}"
# Once the server is ready, use the existing stack, not another fresh browse:
docker exec -e DW_VISION_MODEL=vision "$(service world)" node /dw/image/run.ts browse
docker rm -f dw-local-model
node cli.ts down
```

### Non-browser `run` with a local model

For `--mode ai`, the server must serve the model IDs
requested by the Worker and actors on port 8080 (`/v1/chat/completions` and,
for Anthropic requests, `/v1/messages`). The server must map the `world`
alias for simulated people and the pinned Worker's provider model IDs to
local weights. DripWorld does not rewrite those IDs or translate protocols.
Use the same `project`, `service` and `MODEL_IMAGE` setup as above.

```sh
node cli.ts up --mode ai --days 1 --model-url http://127.0.0.1:8080/v1
docker run -d --pull=never --network "container:$(service postgres)" --name dw-local-model "${MODEL_IMAGE:?set MODEL_IMAGE}"
# Once the server is ready:
docker exec "$(service world)" node /dw/image/run.ts run
docker rm -f dw-local-model
node cli.ts down
```

Actors may fall back to rules. Paid upstream routing is disabled.

## Safety and limitations

Compose gives Postgres no external network and shares its loopback namespace
with the other services. Startup checks for external interfaces and routes.
Keep the generated `run/` directory private: it contains synthetic credentials,
private scenario truth and potentially model transcripts. Never use synthetic
email addresses or phone numbers externally, or supply production credentials.
Do not connect live farm or LinkedIn accounts. Discovery uses synthetic sources.

Raw SMTP/IMAP, InboxKit domain orders, Outlook DNS domain checks, WorkOS
sign-in and Twilio Voice WebRTC are outside this simulation. Stripe,
Recall, CRMs, job boards, Vertex, Qdrant and GPU recall are unconfigured.
