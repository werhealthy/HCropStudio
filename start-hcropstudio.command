#!/bin/bash
set -Eeuo pipefail

# HCropStudio macOS launcher.
# Funziona anche quando Automator non eredita il PATH del Terminale.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

export PATH="$HOME/.volta/bin:$HOME/.nodenv/shims:$HOME/.asdf/shims:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

# Supporto nvm.
export NVM_DIR="$HOME/.nvm"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1090
  . "$NVM_DIR/nvm.sh"
fi

# Automator spesso non carica il profilo della shell. Recupera Node dalla shell login.
if ! command -v node >/dev/null 2>&1; then
  LOGIN_NODE="$(/bin/zsh -lic 'command -v node' 2>/dev/null || true)"
  if [ -n "$LOGIN_NODE" ]; then
    export PATH="$(dirname "$LOGIN_NODE"):$PATH"
  fi
fi

LOG_DIR="$APP_DIR/workspace/logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/launcher-$(date '+%Y-%m-%d_%H-%M-%S').log"

exec > >(tee -a "$LOG_FILE") 2>&1

export HCROP_PORT="${HCROP_PORT:-4177}"
export HCROP_PLACEHOLDER="${HCROP_PLACEHOLDER:-IMAGE_PLACEHOLDER}"
export PHOTOSHOP_APP="${PHOTOSHOP_APP:-Adobe Photoshop 2026}"

URL="http://127.0.0.1:$HCROP_PORT"

fail() {
  echo ""
  echo "ERRORE: $1"
  echo "Log: $LOG_FILE"
  exit 1
}

echo "▶ HCropStudio"
echo "Cartella: $APP_DIR"
echo "Porta: $HCROP_PORT"
echo "Photoshop: $PHOTOSHOP_APP"
echo "Placeholder: $HCROP_PLACEHOLDER"
echo "Log: $LOG_FILE"
echo ""

if lsof -iTCP:"$HCROP_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "HCropStudio è già attivo. Apro il browser."
  open "$URL"
  exit 0
fi

command -v node >/dev/null 2>&1 || fail "Node.js non è disponibile. Apri il Terminale, esegui 'node -v' e verifica l'installazione di Node.js 20+."
command -v npm >/dev/null 2>&1 || fail "npm non è disponibile. Reinstalla Node.js o verifica il PATH."

echo "Node: $(node -v) ($(command -v node))"
echo "npm: $(npm -v) ($(command -v npm))"
echo ""

if [ ! -f "package.json" ]; then
  fail "package.json non trovato. Il launcher deve stare nella cartella principale di HCropStudio."
fi

if [ ! -d "node_modules" ]; then
  echo "Installo le dipendenze npm..."
  npm install
fi

echo "Creo la build dell'interfaccia..."
npm run build

(sleep 2 && open "$URL") &

echo "Avvio il server locale su $URL"
npm run start
