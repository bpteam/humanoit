#!/usr/bin/env bash
# Runs everything Humanoit needs on this computer: Companion and up to five
# pairs of an editor and an MCP server. Pair N adds (N-1)*10000 to the ports.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

run=output/run
max=5
services=(editor companion mcp)
declare -A port=([editor]=5848 [companion]=5868 [mcp]=5869)
declare -A script=([editor]=scripts/start-editor.mjs [companion]=companion/main.mjs [mcp]=mcp/shared.mjs)
declare -A args=()
for ((n = 2; n <= max; n++)); do
  shift_by=$(((n - 1) * 10000))
  services+=("editor-$n" "mcp-$n")
  port[editor-$n]=$((5848 + shift_by))
  port[mcp-$n]=$((5869 + shift_by))
  script[editor-$n]=scripts/start-editor.mjs
  script[mcp-$n]=mcp/shared.mjs
  # The first editor builds the site. The others serve the same files.
  args[editor-$n]="--preview --port ${port[editor-$n]}"
  args[mcp-$n]="http://127.0.0.1:${port[editor-$n]} ${port[mcp-$n]}"
done

# Companion serves this folder, so the browser never asks to pick one.
export HUMANOIT_PROJECTS=${HUMANOIT_PROJECTS:-$HOME/Humanoit/Projects}

listening() { (exec 3<>"/dev/tcp/127.0.0.1/${port[$1]}") 2>/dev/null; }

# Print the PID only if it is still our process, not a reused number.
pid_of() {
  local pid
  pid=$(cat "$run/$1.pid" 2>/dev/null) || return 1
  [[ $(tr '\0' ' ' 2>/dev/null <"/proc/$pid/cmdline") == "node ${script[$1]} "* ]] || return 1
  echo "$pid"
}

# The highest pair started and not stopped, so restart brings back the same set.
started() {
  local n
  for ((n = max; n > 1; n--)); do
    if [[ -e $run/editor-$n.pid || -e $run/mcp-$n.pid ]]; then break; fi
  done
  echo "$n"
}

prepare() {
  local major minor
  IFS=. read -r major minor _ < <(node -p process.versions.node)
  if ((major < 22 || (major == 22 && minor < 12))); then
    echo "Node.js 22.12 or newer is required." >&2
    exit 1
  fi
  [[ -d node_modules ]] || npm ci
  # Asks for the folder and the publisher terms, then writes .env.local.
  grep -qs '^HUMANOIT_PREVIEW_HOME=' .env.local || npm run setup:local
  mkdir -p "$run" "$HUMANOIT_PROJECTS"
  # Codex and Claude find skills in their own folders. Links keep one source.
  local dir skill
  for dir in .agents/skills .claude/skills; do
    mkdir -p "$dir"
    for skill in skills/humanoit-*; do ln -sfn "../../$skill" "$dir/${skill##*/}"; done
    ln -sfn ../../mcp "$dir/humanoit"
  done
}

start() {
  prepare
  local name pid n
  # Companion and pair 1, then two services for each further pair.
  for name in "${services[@]:0:$((1 + 2 * $1))}"; do
    if pid_of "$name" >/dev/null; then
      echo "$name: already running"
      continue
    fi
    if listening "$name"; then
      echo "$name: port ${port[$name]} belongs to another process. See: ss -ltnp 'sport = :${port[$name]}'" >&2
      exit 1
    fi
    # shellcheck disable=SC2086
    setsid node "${script[$name]}" ${args[$name]:-} >"$run/$name.log" 2>&1 </dev/null &
    pid=$!
    echo "$pid" >"$run/$name.pid"
    echo "$name: starting"
    # The editor builds before it listens.
    for ((i = 0; i < 360; i++)); do
      if listening "$name"; then break; fi
      if ! kill -0 "$pid" 2>/dev/null; then break; fi
      sleep 0.5
    done
    if ! listening "$name"; then
      echo "$name: failed to start" >&2
      tail -n 20 "$run/$name.log" >&2
      exit 1
    fi
  done
  status
  for ((n = 1; n <= $(started); n++)); do
    echo "Pair $n: http://127.0.0.1:$((5848 + (n - 1) * 10000))/editor"
  done
}

stop() {
  local name pid i n
  for ((n = ${#services[@]} - 1; n >= 0; n--)); do
    name=${services[n]}
    if pid=$(pid_of "$name"); then
      kill "$pid"
      for ((i = 0; i < 40; i++)); do kill -0 "$pid" 2>/dev/null || break; sleep 0.25; done
      if kill -0 "$pid" 2>/dev/null; then
        echo "$name: still finishing, PID $pid" >&2
        exit 1
      fi
      echo "$name: stopped"
    fi
    rm -f "$run/$name.pid"
  done
}

status() {
  local name pid failed=0
  for name in "${services[@]:0:$((1 + 2 * $(started)))}"; do
    if pid=$(pid_of "$name") && listening "$name"; then
      echo "$name: running, port ${port[$name]}, PID $pid"
    else
      echo "$name: stopped"
      failed=1
    fi
  done
  return "$failed"
}

pairs=${2:-$(started)}
if [[ ! $pairs =~ ^[1-$max]$ ]]; then
  echo "The number of pairs must be from 1 to $max." >&2
  exit 2
fi

case ${1:-start} in
  start) start "$pairs" ;;
  stop) stop ;;
  restart) stop; start "$pairs" ;;
  status) status ;;
  logs) tail -n 50 -F "$run"/*.log ;;
  *) echo "Usage: ./app.sh [start [pairs]|stop|restart [pairs]|status|logs]" >&2; exit 2 ;;
esac
