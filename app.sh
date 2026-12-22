#!/usr/bin/env bash
# Runs everything Humanoit needs on this computer: the editor, Companion and
# one MCP server shared by every assistant.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

run=output/run
url=http://127.0.0.1:5848/editor
services=(editor companion mcp)
declare -A port=([editor]=5848 [companion]=5868 [mcp]=5869)
declare -A script=([editor]=scripts/start-editor.mjs [companion]=companion/main.mjs [mcp]=mcp/shared.mjs)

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
  local name pid
  for name in "${services[@]}"; do
    if pid_of "$name" >/dev/null; then
      echo "$name: already running"
      continue
    fi
    if listening "$name"; then
      echo "$name: port ${port[$name]} belongs to another process. See: ss -ltnp 'sport = :${port[$name]}'" >&2
      exit 1
    fi
    setsid node "${script[$name]}" >"$run/$name.log" 2>&1 </dev/null &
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
  echo "Open $url"
}

stop() {
  local name pid
  for name in mcp companion editor; do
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
  for name in "${services[@]}"; do
    if pid=$(pid_of "$name") && listening "$name"; then
      echo "$name: running, port ${port[$name]}, PID $pid"
    else
      echo "$name: stopped"
      failed=1
    fi
  done
  return "$failed"
}

case ${1:-start} in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) status ;;
  logs) tail -n 50 -F "$run"/*.log ;;
  *) echo "Usage: ./app.sh [start|stop|restart|status|logs]" >&2; exit 2 ;;
esac
