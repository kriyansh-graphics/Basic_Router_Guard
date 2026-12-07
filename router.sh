#!/usr/bin/env bash
# Router Guard control script.   ./router.sh help
cd "$(dirname "$0")" || exit 1

RUN=.run; LOGS=logs
mkdir -p "$RUN" "$LOGS"

running() { [ -f "$RUN/$1.pid" ] && kill -0 "$(cat "$RUN/$1.pid")" 2>/dev/null; }
script_for() { case "$1" in monitor) echo src/index.js ;; web) echo src/server.js ;; esac; }

start_one() {
  local name=$1
  if running "$name"; then echo "  $name: already running"; return; fi
  if [ -f "$LOGS/$name.log" ] && [ "$(wc -c < "$LOGS/$name.log")" -gt 5242880 ]; then
    tail -n 2000 "$LOGS/$name.log" > "$LOGS/$name.log.tmp" && mv "$LOGS/$name.log.tmp" "$LOGS/$name.log"
  fi
  nohup node "$(script_for "$name")" >> "$LOGS/$name.log" 2>&1 &
  echo $! > "$RUN/$name.pid"
  sleep 1
  if running "$name"; then echo "  $name: started"; else echo "  $name: FAILED - see: ./router.sh logs $name"; fi
}

stop_one() {
  local name=$1
  if running "$name"; then kill "$(cat "$RUN/$name.pid")" && echo "  $name: stopped"; else echo "  $name: not running"; fi
  rm -f "$RUN/$name.pid"
}

# run a setup command; if the monitor is running, restart it so it uses the new settings
setup_cmd() {
  node src/cli.js "$@" || exit $?
  case "$1" in
    connect|setup-router|reset-router)
      if running monitor; then echo "Restarting the monitor to use the new settings..."; stop_one monitor; start_one monitor; fi ;;
  esac
}

need_env() { [ -f .env ] || { echo "Not set up yet - run: bash install.sh"; exit 1; }; }

# add settings that newer versions introduced (existing values are never changed)
sync_env() { [ -f .env ] && node src/cli.js sync-env; }

case "$1" in
  start)
    need_env
    sync_env
    command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock   # keep the CPU awake
    if [ -n "$2" ]; then start_one "$2"; else start_one monitor; fi ;;   # the web pages are optional: ./router.sh start web
  stop)
    if [ -n "$2" ]; then stop_one "$2"; else stop_one monitor; stop_one web; fi
    command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock ;;
  restart)
    if [ -n "$2" ]; then stop_one "$2"; start_one "$2"
    else was_web=0; running web && was_web=1; stop_one monitor; stop_one web; start_one monitor; [ $was_web = 1 ] && start_one web; fi ;;
  status)
    for t in monitor web; do if running "$t"; then echo "  $t: running (pid $(cat "$RUN/$t.pid"))"; else echo "  $t: stopped"; fi; done ;;
  logs)
    tail -n 60 -f "$LOGS/${2:-monitor}.log" ;;
  dry-run)
    need_env
    echo "Dry run: reads router + database, changes nothing. Press Ctrl+C to stop."
    DRY_RUN=1 node src/index.js ;;
  connect|setup-router|show-router|reset-router)
    setup_cmd "$@" ;;
  update)
    git pull --ff-only && npm install --omit=dev --no-audit --no-fund && sync_env && "$0" restart ;;
  *)
    cat <<HELP
Usage: ./router.sh <command>

  start [web]      start the monitor (add "web" for the optional web pages on this phone)
  stop             stop everything
  restart          restart
  status           what is running
  logs [web]       live log
  dry-run          try the monitor without changing anything
  connect          link to the database (Vercel address + PIN)
  setup-router     choose router type, IP, password
  show-router      show saved router settings
  reset-router     erase router settings and enter them again
  update           get the latest code and restart
HELP
    [ -n "$1" ] && [ "$1" != help ] && exit 1 ;;
esac
