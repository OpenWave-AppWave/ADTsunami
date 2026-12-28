#!/usr/bin/env bash
# Every check of the current commit, side by side, on one image. A red check ends all of it, except that the end-to-end
# parts all run to their end first, so that one red run shows every red spec.
#   scripts/gate.sh            everything, the only form that ends with "GREEN <commit>"
#   scripts/gate.sh --part 2   the image and one part of the e2e specs (PARTS in e2e/playwright.config.ts) on its own
# It builds and tests a checkout of the commit beside this tree, which nobody edits. Each part has a stack of its own:
# Compose projects adtgate-1, -2, … on ports 13011, 13021, …; the database tests use the Postgres of adtgate-0. Nothing else
# on the machine is touched, and nothing of these is left behind. src/test/gate.test.ts runs it against stand-ins.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

PARTS=4
# Free memory (MB) this needs at the start, and free room (MB) on Docker's disk and on the tree's. The checkout there
# took 470 MB at the most with pnpm's store on the same disk, which it links from (375 of them for the traces of the tests
# that run); without that its packages add 820 MB.
NEEDS_MEMORY=9000 NEEDS_DOCKER=2500 NEEDS_HERE=1800
# A green run takes about 15 minutes. One that hangs must not keep the lock from the other projects.
LIMIT_MINUTES=45
# What the clean-up may take (seconds) before the gate does it itself, and ends red.
CLEAN_LIMIT=300
# The build cache on Docker's disk after a run, and what bringing it there may take (seconds).
CACHE_LEFT=3GB CACHE_LIMIT=60
# How often (seconds) the tree and the free memory are looked at.
LOOK=2
# What a job has (seconds) to end by itself before it is killed.
GRACE=2
# Shared by the end-to-end tests of every project on the machine, held until the last container is gone.
LOCK=${GATE_LOCK:-/run/lock/ocean-e2e.lock}
# While it waits for the lock it says every so many seconds who holds it.
TELL=180

# Who has the lock: the process that took it, or, when that one has gone, those that still have the file open and do not
# themselves wait for it. A process may end while it is looked for: one without a command has gone.
command_of() { tr '\0' ' ' 2>/dev/null <"/proc/$1/cmdline" | cut -c1-160; }
lock_holder() {
  local at locks owner waiting pid command named=
  # Device and inode, as /proc/locks writes them.
  at=$(printf '%02x:%02x:%s' $(stat -c '%Hd %Ld %i' "$LOCK"))
  locks=$(awk -v at="$at" '$2 == "->" && $7 == at { print "waits " $6 } $2 != "->" && $6 == at { print "holds " $5 }' /proc/locks)
  owner=$(sed -n 's/^holds //p' <<<"$locks" | head -1)
  command=$([ -z "$owner" ] || command_of "$owner")
  if [ -n "$command" ]; then echo "process $owner, $command"; return; fi
  # Whoever waits, and the shell that waits for it.
  waiting=" $$ $(for pid in $(sed -n 's/^waits //p' <<<"$locks"); do echo "$pid"; ps -o ppid= -p "$pid"; done | xargs) "
  for pid in $(find /proc/[0-9]*/fd -lname "$(realpath "$LOCK")" 2>/dev/null | cut -d/ -f3 | sort -un); do
    command=$(command_of "$pid")
    if [[ -n $command && $waiting != *" $pid "* ]]; then echo "process $pid, $command"; named=1; fi
  done
  if [ -z "$named" ]; then echo "nobody holds it any more"; fi
}
available() { awk '/^MemAvailable/ { print int($2 / 1024) }' /proc/meminfo; }
# In the tree the gate was started in: it still stands at the commit, with nothing changed or added.
unchanged() {
  local state
  state=$(git -C "$GATE_TREE" --no-optional-locks status --porcelain --untracked-files=all) &&
    [ -z "$state" ] && [ "$(git -C "$GATE_TREE" rev-parse HEAD)" = "$GATE_COMMIT" ] && return
  echo "RED: the tree is not exactly $GATE_COMMIT"
  return 1
}

# By Compose's label: needs none of its files, and touches nothing but adtgate-0 to -9 (or the one number given).
remove_stacks() {
  local kind id all force ids
  for kind in container volume network; do
    id=ID all= force=
    if [ "$kind" = container ]; then all=-a force=-fv; fi
    if [ "$kind" = volume ]; then id=Name; fi
    ids=$(timeout 60 docker "$kind" ls $all --filter label=com.docker.compose.project --format "{{.$id}} {{.Label \"com.docker.compose.project\"}}") || return
    ids=$(sed -nE "s/ adtgate-${1:-[0-9]}\$//p" <<<"$ids")
    if [ -n "$ids" ]; then timeout 120 docker "$kind" rm $force $ids || return; fi
  done
}
# The names of what a gate made and Docker still has, whatever its labels say; fails when Docker does not answer.
left_over() {
  timeout 60 docker ps -a --filter name=adtgate- --format 'container {{.Names}}' &&
    timeout 60 docker volume ls --filter name=adtgate- --format 'volume {{.Name}}' &&
    timeout 60 docker network ls --filter name=adtgate- --format 'network {{.Name}}' &&
    timeout 60 docker images adtgate-app --format 'image {{.Repository}}:{{.Tag}}'
}
# Everything a gate makes besides its logs; fails when something stays. The stacks go first and nothing is written before:
# a full disk must not keep them. `keep`: what red browsers saw goes to the logs, of the last two red runs only and without
# the working files Playwright leaves when it is ended.
remove_all() {
  local images left
  # Twice: Docker may still be making a container for a client that is gone.
  remove_stacks >/dev/null 2>&1
  remove_stacks >/dev/null 2>&1
  # By name: the same image may have a name of somebody else's too.
  images=$(timeout 60 docker images adtgate-app --format '{{.Repository}}:{{.Tag}}' 2>/dev/null)
  if [ -n "$images" ]; then timeout 60 docker image rm $images >/dev/null 2>&1; fi
  if [ "${1:-}" = keep ] && [ -d "$GATE_WORK/checkout/e2e/results" ]; then
    rm -rf "$GATE_WORK"/checkout/e2e/results/*/.playwright-artifacts-* 2>/dev/null
    cp -r "$GATE_WORK/checkout/e2e/results" "$LOGS/" 2>/dev/null
    ls -dt "$(dirname "$LOGS")"/adtgate-[0-9][0-9][0-9][0-9]-*/results 2>/dev/null | tail -n +3 | xargs -r rm -rf
  fi
  rm -rf "$GATE_WORK" 2>/dev/null
  left=$(left_over 2>/dev/null) && [ -z "$left" ] && [ ! -e "$GATE_WORK" ]
}
end_jobs() {
  local job signal alive
  for signal in TERM KILL; do
    alive=
    for job in "$@"; do if kill -"$signal" -- "-$job" 2>/dev/null; then alive=1; fi; done
    if [ -n "$alive" ]; then sleep "$GRACE"; fi
  done
}

# The other end of file descriptor 8: a process of its own that learns every job's group, and cleans up when the gate ends,
# also by `kill -9`. It holds the lock until then. Nothing that fails here may keep the rest from being removed.
if [ "${1:-}" = --clean-up-after ]; then
  set +e
  trap '' INT TERM HUP PIPE
  # Out of the checkout, which goes too.
  cd /
  jobs=() keep=keep low=$(available)
  while :; do
    if read -r -t "$LOOK" job; then
      if [ "$job" = green ]; then keep=; else jobs+=("$job"); fi
    elif (($? <= 128)); then
      break
    fi
    now=$(available)
    if ((now < low)); then low=$now; fi
  done
  end_jobs "${jobs[@]}"
  if remove_all "$keep"; then echo "$low" 2>/dev/null >"$LOGS/clean"; fi
  # Whatever comes of it, the run is what it was. Only the builder of this image: others belong to other projects. Without
  # the lock: when it is killed, `timeout` is gone before it is.
  timeout -k 5 "$CACHE_LIMIT" docker buildx --builder default prune -f --max-used-space "$CACHE_LEFT" >/dev/null 2>&1 9>&-
  exit
fi

SECOND_HALF=
if [ "${1:-}" = --in-checkout ]; then
  SECOND_HALF=1
  shift
  [ "$PWD" = "${GATE_WORK:?}/checkout" ] || { echo "RED: --in-checkout is for the gate itself"; exit 2; }
fi
ONLY=
if [ "${1:-}" = --part ]; then
  ONLY=${2:-}
  [[ $ONLY =~ ^[1-9]$ ]] && ((ONLY <= PARTS)) || { echo "RED: --part takes 1 to $PARTS"; exit 2; }
fi

# First half, in the tree: take the lock, check out the commit and go on with its own copy of this script.
if [ -z "$SECOND_HALF" ]; then
  exec 9>"$LOCK"
  if ! flock -n 9; then
    while :; do
      echo "waiting for $LOCK since $((SECONDS / 60)) min, held by: $(exec 9>&-; lock_holder || true)"
      flock -w "$TELL" 9 && break
      # 1 is the end of the wait, anything else a lock that cannot be had.
      [ $? = 1 ] || { echo "RED: cannot take $LOCK"; exit 1; }
    done
  fi
  GATE_COMMIT=$(git rev-parse HEAD) GATE_TREE=$PWD GATE_WORK=$(dirname "$PWD")/.adtgate
  export GATE_COMMIT GATE_TREE GATE_WORK
  unchanged || exit 1

  LOGS=$(mktemp -d "${TMPDIR:-/tmp}/adtgate-$(date +%m%d-%H%M)-${GATE_COMMIT:0:8}-XXX")
  export LOGS
  # The last few runs are enough.
  ls -dt "$(dirname "$LOGS")"/adtgate-[0-9][0-9][0-9][0-9]-* | tail -n +7 | xargs -r rm -rf
  # Left by a gate the machine went down with.
  remove_all || { echo "RED: an earlier gate left what cannot be removed:" $(left_over 2>&1); exit 1; }

  room() {
    local free
    free=$(df --output=avail -m "$1" | tail -1)
    ((free >= $2)) || { echo "RED: $1 has $((free)) MB free and the gate needs $2: make room first"; exit 1; }
  }
  room "$(docker info -f '{{.DockerRootDir}}')" "$NEEDS_DOCKER"
  room . "$NEEDS_HERE"
  (($(available) >= NEEDS_MEMORY)) || { echo "RED: $(available) MB of memory free and the gate needs $NEEDS_MEMORY"; exit 1; }

  mkdir -p "$GATE_WORK/checkout" "$GATE_WORK/tmp"
  git archive "$GATE_COMMIT" | tar -x -C "$GATE_WORK/checkout"
  exec "$GATE_WORK/checkout/scripts/gate.sh" --in-checkout "$@"
fi

# Second half, in the checkout. This run's own secrets, and nothing of a developer's .env: Compose reads none, the database
# tests an empty one. Everything temporary goes away with the checkout.
export APP_IMAGE=adtgate-app:$GATE_COMMIT TMPDIR=$GATE_WORK/tmp
export COMPOSE_DISABLE_ENV_FILE=1 COMPOSE_FILE=compose.yaml:compose.dev.yaml:scripts/gate.compose.yaml NEXT_TELEMETRY_DISABLED=1
unset BASE_URL OCEAN_TEST_HOSTS OCEAN_TEST_BASE_URL RECORDINGS_DIR
POSTGRES_PASSWORD=$(openssl rand -hex 16) BETTER_AUTH_SECRET=$(openssl rand -base64 32) ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)
export POSTGRES_PASSWORD BETTER_AUTH_SECRET ENCRYPTION_KEYS
: >.env

groups=()
mkfifo "$GATE_WORK/jobs"
setsid "$PWD/scripts/gate.sh" --clean-up-after <"$GATE_WORK/jobs" &
CLEANER=$!
exec 8>"$GATE_WORK/jobs"
VERDICT=
finish() {
  local code=$?
  # Nothing that fails here may keep the rest from being done.
  set +e
  trap '' INT TERM HUP PIPE
  cd /
  if ((code == 0)); then echo green >&8 || true; fi
  # Bash would name every job that is ended now.
  exec 8>&- 2>/dev/null
  # Not with `wait`, which knows no limit.
  local until=$((SECONDS + CLEAN_LIMIT))
  while kill -0 "$CLEANER" 2>/dev/null && ((SECONDS < until)); do sleep 0.2; done
  # Written last, once nothing is left.
  if [ ! -e "$LOGS/clean" ]; then
    echo "RED: the clean-up failed or was stopped, trying once more"
    code=1
    kill -KILL "$CLEANER" 2>/dev/null
    end_jobs "${groups[@]}"
    remove_all keep || echo "RED: still there:" $(left_over 2>&1) $(ls -d "$GATE_WORK" 2>/dev/null)
  fi
  echo "$((SECONDS / 60)) min $((SECONDS % 60)) s, at least $(cat "$LOGS/clean" || echo '?') MB of memory stayed free, logs in $LOGS"
  # The paths the reporter printed went with the checkout.
  local traces=("$LOGS"/results/*/*/trace.zip)
  if [ -e "${traces[0]}" ]; then echo "traces of red tests: ${#traces[@]} in $LOGS/results, to open one: npx playwright show-trace ${traces[0]}"; fi
  if ((code == 0)); then echo "$VERDICT"; fi
  exit "$code"
}
trap finish EXIT
trap 'echo "RED: interrupted"; exit 130' INT TERM HUP
trap 'exit 1' PIPE

# Every job is a process group of its own, so that all it started ends with it.
set -m
declare -A name=() began=()
run() {
  local job=$1
  shift
  (exec 8>&- 9>&-; trap - INT TERM HUP PIPE EXIT; "$@") </dev/null >"$LOGS/$job.log" 2>&1 &
  groups+=($!)
  echo $! >&8
  name[$!]=$job began[$!]=$SECONDS
}

# The project, ports and address of a stack, for Compose and the specs alike.
stack() {
  export COMPOSE_PROJECT_NAME=adtgate-$1 E2E_PART=$1 WEB_PORT=130${1}1 FAKE_ADS_PORT=130${1}2 IMAPS_PORT=130${1}4 DB_PORT=130${1}5 GATE_SUBNET=10.213.$1.0/24
  export BETTER_AUTH_URL=http://localhost:$WEB_PORT DATABASE_URL=postgres://adtsunami:$POSTGRES_PASSWORD@127.0.0.1:$DB_PORT/adtsunami
}
VITEST=(pnpm exec vitest list --config src/test/vitest.config.mts --no-static-parse)
unit() { pnpm test --maxWorkers=8 --allowOnly=false --reporter=default --reporter=json --outputFile.json="$LOGS/unit.json"; }
unit_check() {
  "${VITEST[@]}" --json="$LOGS/unit-listed.json"
  node scripts/gate-check.mjs vitest "$LOGS/unit-listed.json" "$LOGS/unit.json"
}
database() {
  stack 0
  docker compose up -d --wait db
  pnpm test:db --allowOnly=false --sequence.shuffle.files --sequence.seed="$SEED" --reporter=default --reporter=json --outputFile.json="$LOGS/database.json"
  VITEST_DB=1 "${VITEST[@]}" --json="$LOGS/database-listed.json"
  node scripts/gate-check.mjs vitest "$LOGS/database-listed.json" "$LOGS/database.json"
  remove_stacks 0
}
image() { docker build --iidfile "$LOGS/image.id" -t "$APP_IMAGE" .; }
# What all parts together must have run, read without them.
listed() { E2E_PART='' pnpm exec playwright test -c e2e/playwright.config.ts --list --reporter=json >"$LOGS/listed.json"; }
part() {
  stack "$1"
  trap 'docker compose logs --no-color --timestamps >"$LOGS/stack-$E2E_PART.log" 2>&1' EXIT
  docker compose up -d --wait --no-build
  local ids used specs red=
  ids=$(docker compose ps -q web worker)
  used=$(docker inspect -f '{{.Image}}' $ids)
  # Two containers, both of the image built here.
  [ "$used" = "$(printf '%s\n%s' "$(<"$LOGS/image.id")" "$(<"$LOGS/image.id")")" ] || { echo "not two containers of the image built here: $used"; exit 1; }
  # The parallel specs (0) go before the first part, on its stack.
  for specs in $([ "$1" = 1 ] && echo 0) "$1"; do
    E2E_PART=$specs PLAYWRIGHT_JSON_OUTPUT_NAME=$LOGS/part-$specs.json \
      node scripts/own-network.mjs "$WEB_PORT,$FAKE_ADS_PORT,$IMAPS_PORT" pnpm test:e2e --reporter=list,json --retries=0 --forbid-only --trace=retain-on-failure || red=1
  done
  [ -z "$red" ]
}
# Ends only when somebody changes the tree under the gate, or the time is over.
watch_run() {
  while ((SECONDS < LIMIT_MINUTES * 60)); do
    unchanged || exit 1
    sleep "$LOOK"
  done
  echo "RED: not done after $LIMIT_MINUTES minutes"
  exit 1
}

# The order in which the files of a report began, also of a red one: with it a run can be repeated.
order() {
  local report
  for report in "$@"; do
    if [ -s "$LOGS/$report.json" ]; then
      echo "     order of $report: $(node scripts/gate-check.mjs "$([ "$report" = database ] && echo vitest || echo playwright)" order "$LOGS/$report.json")"
    fi
  done
}
# Another order of the database tests with every commit, the same one for the same commit.
SEED=$((16#${GATE_COMMIT:0:7}))

echo "$GATE_COMMIT, database tests in the order of seed $SEED"
run watch watch_run
run install pnpm install --frozen-lockfile --prefer-offline

red=()
while ((${#name[@]} > 1)); do
  # Not `wait -n`: Bash 5.2 sometimes loses a job that ends together with another, and then waits for the watch alone.
  pid=
  while [ -z "$pid" ]; do
    for job in "${!name[@]}"; do if ! kill -0 "$job" 2>/dev/null; then pid=$job; break; fi; done
    [ -n "$pid" ] || sleep 0.2
  done
  code=0
  wait "$pid" || code=$?
  job=${name[$pid]} took=$((SECONDS - began[$pid]))
  unset "name[$pid]"
  if ((code)); then
    # What failed stands between the progress and the count.
    if [[ $job = part-* ]]; then sed -n '/^  1) /,/ passed (/p' "$LOGS/$job.log"; else tail -n 60 "$LOGS/$job.log"; fi
    echo "RED: $job after $took s (exit code $code)"
    red+=("$job")
  else
    echo "ok   $job, $took s"
  fi
  case $job in
    part-1) order part-0 part-1 ;;
    part-* | database) order "$job" ;;
  esac
  if ((code)) && [[ $job != part-* ]]; then exit 1; fi
  # Some unit tests measure time, and browsers on a busy machine see pages before they answer: both have the processors to
  # themselves, the unit tests first and the parts last.
  if [ "$job" = install ]; then
    if [ -n "$ONLY" ]; then
      run image image
    else
      run listed listed
      run unit unit
    fi
  fi
  if [ "$job" = unit ]; then
    run image image
    run unit-check unit_check
    run types pnpm typecheck
    run lint pnpm lint
    run database database
  fi
  if ((${#name[@]} == 1)) && [ -z "${PARTS_RUN:-}" ]; then
    PARTS_RUN=1
    echo "     every part on $(<"$LOGS/image.id")"
    for n in ${ONLY:-$(seq "$PARTS")}; do run "part-$n" part "$n"; done
  fi
done

if [ -z "$ONLY" ]; then
  node scripts/gate-check.mjs playwright "$LOGS/listed.json" "$LOGS"/part-*.json || { echo "RED: the parts did not run exactly what is listed"; red+=(check); }
fi
unchanged || red+=(tree)
if ((${#red[@]})); then echo "RED: ${red[*]}"; exit 1; fi
if [ -n "$ONLY" ]; then VERDICT="part $ONLY passed; the gate is all of them"; else VERDICT="GREEN $GATE_COMMIT"; fi
