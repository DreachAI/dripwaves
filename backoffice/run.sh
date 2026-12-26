#!/bin/bash
# usage: run.sh [sha on drip-v2 main]. Runs every case in firm.test.ts at that commit in one throwaway Daytona box.
# Exit 0 PASS, 1 FAIL (a result differs from expected.md), 2 HARNESS_ERROR (setup, or a commit this test does not fit).
set -euo pipefail
SIM=$(cd "$(dirname "$0")" && pwd)
REPO=$HOME/src/drip-v2
OUT=$(mktemp -d /tmp/backoffice-XXXXXX) || exit 2
BOX=$(basename "$OUT" | tr '[:upper:]' '[:lower:]')
SHA=${1:-} made=
exec 3>&1 >"$OUT/run.log" 2>&1

daytona() { env -i HOME="$HOME" PATH="$PATH" daytona-v0 "$@"; } # none of this server's environment
finish() {
  local left= verdict=HARNESS_ERROR code=2 blocked results= n result
  trap - EXIT
  set +e
  rm -f "$OUT/src.tgz"
  if [[ $made ]]; then
    left=" box=$BOX STILL EXISTS, delete it by hand"
    for _ in {1..10}; do
      daytona delete "$BOX"
      if [[ $(daytona info "$BOX" 2>&1) = *"Not Found"* ]]; then left= && break; fi
      sleep 3
    done
  fi
  for n in 1 2 3 4 5 6 7 9; do
    result=HARNESS_ERROR
    if grep -q "^KEN_FAIL case $n:" "$OUT/run.log"; then
      result=FAIL
    elif grep -qx "KEN_DONE case $n" "$OUT/run.log"; then
      result=PASS
    fi
    results+="case $n $result"$'\n'
  done
  if [[ $results = *FAIL* ]]; then
    verdict=FAIL code=1
  elif [[ ! $left && $results != *HARNESS_ERROR* ]] && grep -qx "KEN_PASS $SHA" "$OUT/run.log"; then
    verdict=PASS code=0
  fi
  blocked=$(sed -n "s/^KEN_BLOCKED //p" "$OUT/run.log")
  verdict+="${blocked:+ (BLOCKED: $blocked)} drip-v2=$SHA dripwaves=${SIM_SHA:-} ${SECONDS}s log=$OUT/run.log$left"
  echo "$results$verdict"
  echo "$results$verdict" >&3
  exit $code
}
trap finish EXIT

SIM_SHA=$(git -C "$SIM" describe --always --dirty --abbrev=40 --exclude='*')
git -C "$REPO" fetch --quiet origin main
SHA=${SHA:-$(git -C "$REPO" rev-parse origin/main)}
[[ $SHA =~ ^[0-9a-f]{40}$ ]] || { echo "not a full commit sha: $SHA"; exit 2; }
git -C "$REPO" merge-base --is-ancestor "$SHA" origin/main || { echo "not on drip-v2 main: $SHA"; exit 2; }
git -C "$REPO" archive --format=tar.gz -o "$OUT/src.tgz" --prefix=backoffice/test/ --add-file="$SIM/firm.test.ts" \
  --prefix= --add-file="$SIM/box.sh" "$SHA"
made=yes
daytona create --name "$BOX" --snapshot main --target us --auto-stop 30 --auto-delete 0 --ttl 90
daytona exec "$BOX" -- mkdir -p /work/repo
# Send the archive over ssh and check it arrived whole. The pause keeps the remote shell from reading it as commands.
{ echo "exec base64 -d > /work/src.tgz"; sleep 3; base64 "$OUT/src.tgz"; } | daytona ssh "$BOX"
daytona exec "$BOX" -- sha256sum /work/src.tgz | grep "$(sha256sum "$OUT/src.tgz" | cut -c1-64)"
daytona exec "$BOX" -- tar xzf /work/src.tgz -C /work/repo
daytona exec "$BOX" --timeout 900 -- bash /work/repo/box.sh "$SHA"
