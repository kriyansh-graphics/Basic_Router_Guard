#!/usr/bin/env bash
# One-time setup. Run inside the project folder:   bash install.sh
set -e
cd "$(dirname "$0")"

IN_TERMUX=0
case "${PREFIX:-}" in *com.termux*) IN_TERMUX=1 ;; esac

echo "== Router Guard setup =="

if [ "$IN_TERMUX" = 1 ]; then
  echo "-> Installing Node.js, git and Termux:API tools (skips what is present)..."
  pkg install -y nodejs git termux-api
else
  command -v node >/dev/null 2>&1 || { echo "Node.js 18+ is required: https://nodejs.org"; exit 1; }
fi

echo "-> Installing packages..."
npm install --omit=dev --no-audit --no-fund

chmod +x router.sh

# Questions are asked only for what is still missing, so this is safe to run again.
node src/cli.js sync-env
node src/cli.js connect --if-missing
node src/cli.js setup-router --if-missing

if [ "$IN_TERMUX" = 1 ]; then
  mkdir -p "$HOME/.termux/boot"
  cat > "$HOME/.termux/boot/router-guard.sh" <<BOOT
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
cd "$(pwd)" && ./router.sh start
BOOT
  chmod +x "$HOME/.termux/boot/router-guard.sh"
  echo "-> Auto-start after reboot prepared (install the 'Termux:Boot' app and open it once)."
fi

cat <<DONE

All set.
  Try it safely first :  ./router.sh dry-run
  Start for real      :  ./router.sh start
  Status / logs       :  ./router.sh status   |   ./router.sh logs
  Change router later :  ./router.sh reset-router
DONE
