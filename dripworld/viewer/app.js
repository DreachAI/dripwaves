const $ = id => document.getElementById(id);
const events = [];
const tail = () => events.at(-1);
const ended = () => tail()?.kind === "end";
const clock = ms => [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
  .map(n => String(n).padStart(2, "0")).join(":");
const stamp = ms => `${clock(ms)}.${String(ms % 1000).padStart(3, "0")}`;
const label = e => {
  if (["click", "doubleClick", "drag"].includes(e.op)) return `${e.op} ${e.down ? "↓" : "↑"}`;
  return e.op ?? e.kind;
};
let mode = "live", index = -1, position = 0, offline = false;
let requested, previousRow, animation, lastTick, fade;

function status() {
  const stop = { steps: "Step cap", time: "Time cap", done: "Done", cancelled: "Cancelled", error: "Error" };
  const state = offline ? "error" : !events.length ? "waiting" : ended() ? tail().status : mode;
  $("status").dataset.state = state;
  $("status").textContent = offline ? "Reconnecting" : ended() ? `Ended · ${stop[state] ?? state}` :
    ({ waiting: "Waiting", live: "Live", paused: "Paused", play: "Replay" })[state];
  $("edge").textContent = ended() ? "End" : "Live";
  $("edge").setAttribute("aria-pressed", String(mode === "live" && events.length > 0));
  const playing = events.length > 0 && mode !== "paused";
  $("play").setAttribute("aria-label", playing ? "Pause" : position >= tail()?.ms ? "Replay" : "Play");
  $("symbol").setAttribute("d", playing ? "M4 3h4v14H4zM12 3h4v14h-4z" : "M5 3v14l12-7z");
}

function notice(message, hint) {
  $("message").textContent = message;
  $("hint").textContent = hint;
  $("notice").hidden = false;
}

async function showFrame(frame) {
  if (requested?.frame === frame) return;
  const request = { frame };
  requested = request;
  $("overlay").hidden = true;
  if ($("image").hidden) notice("Loading frame…", "");
  const image = new Image();
  image.id = "image";
  image.alt = `Recorded browser viewport, frame ${frame}`;
  image.src = `/frames/${frame}.jpg`;
  try {
    await image.decode();
    if (requested !== request) return;
    request.ready = true;
    $("image").replaceWith(image);
    $("notice").hidden = true;
    $("overlay").hidden = events[index].tab !== events[index].frameTab;
  } catch {
    if (requested !== request) return;
    requested = undefined;
    $("image").hidden = true;
    notice(`Frame ${frame} unavailable`, "Select the event again to retry.");
  }
}

function place(element, e) {
  element.style.left = `${e.x / 1280 * 100}%`;
  element.style.top = `${e.y / 800 * 100}%`;
}

function inspect(i) {
  const e = events[i];
  index = i;
  showFrame(e.frame);
  if (requested.ready) $("overlay").hidden = e.tab !== e.frameTab;
  place($("pointer"), e);
  $("pointer").classList.toggle("down", e.down);
  $("tab").textContent = `Tab ${e.tab + 1} of ${e.tabs}`;
  $("frame").textContent = `Frame ${e.frame}`;
  $("steps").textContent = `${e.step} / ${events[0].options.steps}`;
  for (const name of ["posted", "touches", "agreed"]) $(name).textContent = e.stats?.[name] ?? "—";
  const extra = e.op === "wheel" ? `Δ ${e.dx}, ${e.dy}` : e.count != null ? `Count ${e.count}` : e.down ? "Down" : "Up";
  $("detail").textContent = `#${e.seq} · ${stamp(e.ms)} · ${label(e)}\nX ${e.x}   Y ${e.y}   ·   ${extra}`;
  $("prev").disabled = !i;
  $("next").disabled = i === events.length - 1;
  previousRow?.removeAttribute("aria-current");
  previousRow = e.row;
  if (e.row) {
    e.row.setAttribute("aria-current", "true");
    const list = $("events"), y = e.row.offsetTop - list.scrollTop;
    if (y < 0 || y + e.row.offsetHeight > list.clientHeight) list.scrollTop = e.row.offsetTop - list.clientHeight / 2;
  }
}

// Respect sequence order even for multiple input events in the same millisecond.
function seek(ms, exact) {
  position = ms;
  let i = exact ?? Math.max(index, 0);
  if (exact == null) {
    while (i > 0 && events[i].ms > ms) i--;
    while (events[i + 1]?.ms <= ms) i++;
  }
  if (index !== i || (!requested && exact != null)) inspect(i);
  $("seek").value = ms;
  $("time").textContent = clock(ms);
  const { press, tab } = events[i];
  const age = (ms - press?.ms) / 450;
  const ring = $("ring");
  fade?.cancel();
  fade = undefined;
  ring.hidden = !press || press.tab !== tab || age >= 1;
  if (!ring.hidden) {
    place(ring, press);
    ring.style.transform = `translate(-50%, -50%) scale(${0.5 + age})`;
    ring.style.opacity = 1 - age;
    if (ms === tail().ms && mode !== "paused") {
      fade = ring.animate([{ opacity: 1 - age }, { opacity: 0 }], { duration: 450 * (1 - age), fill: "forwards" });
    }
  }
}

function tick(now) {
  const rate = mode === "live" ? 1 : Number($("speed").value);
  seek(Math.min(tail().ms, position + Math.max(0, now - lastTick) * rate));
  lastTick = now;
  if (position < tail().ms) animation = requestAnimationFrame(tick);
  else if (ended()) changeMode("paused");
}

function changeMode(next) {
  cancelAnimationFrame(animation);
  mode = next;
  if (mode === "live") $("speed").value = "1";
  if (mode !== "paused" && position < tail().ms) {
    lastTick = performance.now();
    animation = requestAnimationFrame(tick);
  }
  status();
}

function selectEvent(i) {
  seek(events[i].ms, i);
  changeMode("paused");
}
$("prev").onclick = () => selectEvent(index - 1);
$("next").onclick = () => selectEvent(index + 1);
$("seek").oninput = e => {
  seek(e.target.valueAsNumber);
  changeMode("paused");
};
$("play").onclick = () => {
  if (mode !== "paused") return changeMode("paused");
  if (events[0].ms === tail().ms) return selectEvent(events.length - 1);
  if (position >= tail().ms) seek(events[0].ms, 0);
  changeMode("play");
};
$("speed").onchange = () => { if (mode === "live") changeMode("play"); };
$("edge").onclick = () => {
  seek(tail().ms);
  changeMode(ended() ? "paused" : "live");
};

function append(e) {
  const prev = tail();
  e.stats ??= prev?.stats;
  e.frameTab = e.kind === "frame" ? e.tab : prev?.frameTab ?? e.tab;
  e.press = e.down && !prev?.down ? { x: e.x, y: e.y, ms: e.ms, tab: e.tab } : prev?.press;
  const i = events.push(e) - 1;
  const row = document.createElement("button");
  const time = document.createElement("span"), step = document.createElement("span");
  time.textContent = stamp(e.ms);
  step.textContent = `S${e.step}`;
  row.append(time, label(e), step);
  row.onclick = () => selectEvent(i);
  $("events").append(row);
  e.row = row;
}

function ingest(batch, elapsed) {
  const first = !events.length;
  batch.forEach(append);
  const start = events[0], end = tail();
  if (first) {
    const { seat, driver, goal, seconds } = start.options;
    $("seat").textContent = `${seat} seat`;
    $("driver").textContent = driver;
    $("goal").textContent = goal;
    $("cap").textContent = clock(seconds * 1000);
    $("seek").min = start.ms;
    $("transport").disabled = false;
  }
  $("seek").max = end.ms;
  $("duration").textContent = clock(end.ms);
  $("next").disabled = false;
  const canvas = $("marks");
  canvas.width = canvas.clientWidth * devicePixelRatio;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#97afbb";
  for (const e of events) {
    if (e.kind !== "input" || e.op === "move") continue;
    const x = (e.ms - start.ms) / (end.ms - start.ms || 1);
    ctx.fillRect((8 + x * (canvas.clientWidth - 16)) * devicePixelRatio, 3, devicePixelRatio, 8);
  }
  if (mode === "live") {
    // Catch up across an idle decision without inventing intermediate coordinates.
    seek(first ? end.ms : Math.max(position, end.ms - elapsed));
    changeMode(ended() && position === end.ms ? "paused" : "live");
  } else if (mode === "play" && position < end.ms) changeMode("play");
  else if (ended()) changeMode("paused");
}

let lastPoll = performance.now();
async function poll() {
  try {
    const response = await fetch(`/events?after=${tail()?.seq ?? 0}`);
    const waiting = !events.length && response.status === 404;
    if (!response.ok && !waiting) throw new Error();
    const batch = waiting ? [] : await response.json();
    offline = false;
    if (batch.length) ingest(batch, performance.now() - lastPoll);
    lastPoll = performance.now();
    if (!events.length) notice("Waiting for the first frame", "Start a browser run to see the session here.");
  } catch {
    offline = true;
    if (!events.length) notice("Recording unavailable", "Check the local viewer server. Retrying automatically.");
  }
  status();
  if (!ended()) setTimeout(poll, offline ? 2000 : 300);
  else if (["error", "cancelled"].includes(tail().status)) $("score").textContent = "Not scored";
  else score();
}

async function score(retries = 12) {
  // Allow a minute for post-run scoring or watch directory sync.
  try {
    const response = await fetch("/score.json");
    const total = response.ok ? (await response.json()).total : tail().stats?.total;
    if (Number.isFinite(total)) {
      $("score").textContent = `Final score ${total}`;
      return;
    }
  } catch { /* The watch directory may still be syncing. */ }
  if (retries) setTimeout(score, 5000, retries - 1);
  else $("score").textContent = "Score unavailable";
}

poll();
