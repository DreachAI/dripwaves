# DripWorld

DripWorld is an isolated, synthetic recruiting simulation for the pinned Drip
v2 source. The stack and its components are under development: a full-stack
golden run and dialer stress acceptance have **not been demonstrated**.

## Checks

Run tests and builds in Daytona, not on the host. Node 24, npm, Git and Docker
with Compose are required for the stack.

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

The CLI requires a clean tracked v2 checkout at the exact full SHA in
`pin.json`. Set `DRIP_SOURCE` or pass `--source` to `up`, `run` or `stress`.
The CLI builds images from a Git archive of that commit and records the source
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

`up` builds and starts the containers; `run` and `stress` each start a fresh
stack and then invoke the world. Stop an existing stack before starting
another. `down` removes the Compose stack but leaves `run/`; the next start
replaces that directory. Run output may include `scenario.json`, `truth.jsonl`,
`score.json` or `stress.json`; their presence or contents do not by themselves
prove acceptance.

Start with `--days 1`. The default 90-day run can take hours: the clock
preserves Drip's two-minute mailbox polls so it won't skip incoming replies.

Rules mode uses scripted actors and a scripted Worker search, not a learned
model or proof that Drip can complete a placement.

### Run with a local model

Use `up` first so you can attach a **preloaded** model server before the
simulation starts. Its image must include the weights and serve the model IDs
requested by the Worker and actors on port 8080 (`/v1/chat/completions` and,
for Anthropic requests, `/v1/messages`). The server must map the `world`
alias for simulated people and the pinned Worker's provider model IDs to
local weights. DripWorld does not rewrite those IDs or translate protocols.
Host loopback is not reachable.

```sh
node cli.ts up --mode ai --days 1 --model-url http://127.0.0.1:8080/v1
project=dripworld-$(printf %s "$(pwd -P)" | sha256sum | cut -c1-12)
service() { docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1"; }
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

Raw SMTP/IMAP, InboxKit domain orders, Outlook DNS domain checks, browser and
WorkOS sign-in, and Twilio Voice WebRTC are outside this simulation. Stripe,
Recall, CRMs, job boards, Vertex, Qdrant and GPU recall are unconfigured.
