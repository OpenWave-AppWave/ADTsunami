#!/usr/bin/env bash
# Every check of the current commit, side by side; the first failure ends all of it red.
#   scripts/gate.sh            everything, the only form that ends with "GREEN <commit>"
#   scripts/gate.sh --part 2   the image and one part of the e2e specs (PARTS in e2e/playwright.config.ts) on its own
# Each part has a stack of its own: Compose projects adtgate-1, -2, … on ports 13011, 13021, …; the database tests use
# the Postgres of adtgate-0. Nothing else on the machine is touched, and nothing of these is left behind.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

PARTS=4
# Free memory (MB) this needs at the start, and free room (MB) on Docker's disk and on this one.
NEEDS_MEMORY=9000 NEEDS_DOCKER=2500 NEEDS_HERE=700
# Shared by the end-to-end tests of every project on the machine, held until the last container is gone.
LOCK=${GATE_LOCK:-/run/lock/ocean-e2e.lock}

available() { awk '/^MemAvailable/ { print int($2 / 1024) }' /proc/meminfo; }

# The project, ports and address of a stack, for Compose and the specs alike.
stack() {
  export COMPOSE_PROJECT_NAME=adtgate-$1 E2E_PART=$1 WEB_PORT=130${1}1 FAKE_ADS_PORT=130${1}2 IMAPS_PORT=130${1}4 DB_PORT=130${1}5 GATE_SUBNET=10.213.$1.0/24
  export BETTER_AUTH_URL=http://localhost:$WEB_PORT DATABASE_URL=postgres://adtsunami:$POSTGRES_PASSWORD@127.0.0.1:$DB_PORT/adtsunami
}
remove_stacks() {
  local n
  for n in $({ seq 0 "$PARTS"; docker compose ls -aq | sed -nE 's/^adtgate-([0-9]+)$/\1/p'; } | sort -u); do
    (stack "$n"; docker compose down -v --remove-orphans -t 1) &
  done
  wait
}

# The other end of file descriptor 8: a process of its own that learns every job's group, and cleans up when the gate ends,
# also by `kill -9`. It holds the lock until then.
if [ "${1:-}" = --clean-up-after ]; then
  trap '' INT TERM HUP
  jobs=() low=$(available)
  while :; do
    if read -r -t 2 job; then jobs+=("$job"); elif (($? <= 128)); then break; fi
    now=$(available)
    if ((now < low)); then low=$now; fi
  done
  echo "$low" >"$LOGS/memory"
  for signal in TERM KILL; do
    for job in "${jobs[@]}"; do kill -$signal -- "-$job" 2>/dev/null && alive=1 || true; done
    if [ -n "${alive:-}" ]; then sleep 3; fi
  done
  # Twice: Docker may still have been making a container for a client that is gone.
  { remove_stacks; remove_stacks; docker image rm -f "$APP_IMAGE"; } >"$LOGS/clean-up.log" 2>&1 || true
  exit
fi

ONLY=
if [ "${1:-}" = --part ]; then
  ONLY=${2:-}
  [[ $ONLY =~ ^[1-9]$ ]] && ((ONLY <= PARTS)) || { echo "RED: --part takes 1 to $PARTS"; exit 2; }
fi

exec 9>"$LOCK"
flock -n 9 || { echo "waiting for $LOCK"; flock 9; }
SECONDS=0

COMMIT=$(git rev-parse HEAD)
unchanged() { [ -z "$(git status --porcelain)" ] && [ "$(git rev-parse HEAD)" = "$COMMIT" ] || { echo "RED: the tree is not exactly $COMMIT"; exit 1; }; }
unchanged

export LOGS=${TMPDIR:-/tmp}/adtgate-$COMMIT APP_IMAGE=adtgate-app:$COMMIT
rm -rf "$LOGS"; mkdir -p "$LOGS"
# Nothing of a developer's .env gets in: this run's own secrets, and Compose does not read the file.
export COMPOSE_DISABLE_ENV_FILE=1 COMPOSE_FILE=compose.yaml:compose.dev.yaml:scripts/gate.compose.yaml NEXT_TELEMETRY_DISABLED=1
unset BASE_URL OCEAN_TEST_HOSTS OCEAN_TEST_BASE_URL
POSTGRES_PASSWORD=$(openssl rand -hex 16) BETTER_AUTH_SECRET=$(openssl rand -base64 32) ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)
export POSTGRES_PASSWORD BETTER_AUTH_SECRET ENCRYPTION_KEYS

# Left by a gate the machine went down with.
remove_stacks >"$LOGS/clean-up.log" 2>&1

room() {
  local free
  free=$(df --output=avail -m "$1" | tail -1)
  ((free >= $2)) || { echo "RED: $1 has $((free)) MB free and the gate needs $2: make room first"; exit 1; }
}
room "$(docker info -f '{{.DockerRootDir}}')" "$NEEDS_DOCKER"
room . "$NEEDS_HERE"
(($(available) >= NEEDS_MEMORY)) || { echo "RED: $(available) MB of memory free and the gate needs $NEEDS_MEMORY"; exit 1; }

exec 8> >(exec setsid "$PWD/scripts/gate.sh" --clean-up-after)
CLEANER=$!
finish() {
  local code=$?
  # Bash would name every job that is ended now.
  exec 8>&- 2>/dev/null
  wait "$CLEANER" || true
  echo "$((SECONDS / 60)) min $((SECONDS % 60)) s, at least $(<"$LOGS/memory") MB of memory stayed free, logs in $LOGS"
  exit "$code"
}
trap finish EXIT
trap 'echo "RED: interrupted"; exit 130' INT TERM HUP

# Every job is a process group of its own, so that all it started ends with it.
set -m
declare -A name=() began=()
run() {
  local job=$1
  shift
  (exec 8>&- 9>&-; trap - INT TERM HUP EXIT; "$@") </dev/null >"$LOGS/$job.log" 2>&1 &
  echo $! >&8
  name[$!]=$job began[$!]=$SECONDS
}

database() {
  stack 0
  docker compose up -d --wait db
  pnpm test:db --sequence.shuffle.files --sequence.seed="$SEED" --reporter=default --reporter=json --outputFile.json="$LOGS/database.json"
  VITEST_DB=1 pnpm exec vitest list --config src/test/vitest.config.mts --no-static-parse --json="$LOGS/database-listed.json"
  node scripts/gate-check.mjs vitest "$LOGS/database-listed.json" "$LOGS/database.json"
  docker compose down -v -t 1
}
image() { docker build --iidfile "$LOGS/image.id" -t "$APP_IMAGE" .; }
# What all parts together must have run, read without them.
listed() { E2E_PART=$ONLY pnpm exec playwright test -c e2e/playwright.config.ts --list --reporter=json >"$LOGS/listed.json"; }
part() {
  stack "$1"
  trap 'docker compose logs --no-color --timestamps >"$LOGS/stack-$E2E_PART.log" 2>&1' EXIT
  docker compose up -d --wait --no-build
  local id
  for id in $(docker compose ps -q web worker); do
    [ "$(docker inspect -f '{{.Image}}' "$id")" = "$(<"$LOGS/image.id")" ] || { echo "another image than the one built here"; exit 1; }
  done
  PLAYWRIGHT_JSON_OUTPUT_NAME=$LOGS/part-$1.json pnpm test:e2e --reporter=list,json --retries=0 --max-failures=1 --forbid-only
}

# The order in which a job's files began, also of a red one: with it a run can be repeated.
order() {
  local kind=playwright
  if [ "$1" = database ]; then kind=vitest; fi
  if [ -s "$LOGS/$1.json" ]; then node scripts/gate-check.mjs "$kind" order "$LOGS/$1.json" | tee "$LOGS/$1.order" | sed 's/^/     order: /'; fi
}
# Another order of the database tests with every commit, the same one for the same commit.
SEED=$((16#${COMMIT:0:7}))

echo "$COMMIT, database tests in the order of seed $SEED"
run image image
run listed listed
# Some unit tests measure time, and browsers on a busy machine see pages before they answer: the unit tests share the
# processors with the build alone, the parts with nothing.
if [ -z "$ONLY" ]; then run unit pnpm test; fi

while ((${#name[@]})); do
  code=0
  wait -n -p pid "${!name[@]}" || code=$?
  job=${name[$pid]} took=$((SECONDS - began[$pid]))
  unset "name[$pid]"
  if ((code)); then
    tail -n 60 "$LOGS/$job.log"
    order "$job"
    echo "RED: $job after $took s (exit code $code)"
    exit 1
  fi
  echo "ok   $job, $took s"
  if [[ $job = database || $job = part-* ]]; then order "$job"; fi
  if [ "$job" = unit ]; then
    run types pnpm typecheck
    run lint pnpm lint
    run database database
  fi
  if ((${#name[@]} == 0)) && [ -z "${PARTS_RUN:-}" ]; then
    PARTS_RUN=1
    echo "     every part on $(<"$LOGS/image.id")"
    for n in ${ONLY:-$(seq "$PARTS")}; do run "part-$n" part "$n"; done
  fi
done

node scripts/gate-check.mjs playwright "$LOGS/listed.json" "$LOGS"/part-*.json || { echo "RED: the parts did not run exactly what is listed"; exit 1; }
unchanged
if [ -n "$ONLY" ]; then echo "part $ONLY passed; the gate is all of them"; else echo "GREEN $COMMIT"; fi
