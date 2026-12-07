#!/usr/bin/env bash
# Deploy idempotente do Worker (rodar no WSL, fora de /mnt/c).
# Uso:
#   scripts/deploy.sh                 # sync + typecheck + testes + deploy
#   scripts/deploy.sh --versions      # lista versoes deployadas
#   scripts/deploy.sh --rollback [id] # reverte para a versao anterior (ou id informado)
#   WORKER_URL=... TELEGRAM_BOT_TOKEN=... WEBHOOK_SECRET=... scripts/deploy.sh --webhook
#
# Variaveis opcionais:
#   SRC   diretorio fonte (default: raiz do repo)
#   DEST  diretorio de trabalho no WSL (default: ~/notif)
set -euo pipefail

SRC="${SRC:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
DEST="${DEST:-$HOME/notif}"
WORKER_URL="${WORKER_URL:-https://notifications.sky-rel-9ae.workers.dev}"

mkdir -p "$DEST"

echo "==> sync $SRC -> $DEST"
rsync -a --delete \
  --exclude=node_modules --exclude=.wrangler --exclude=.git \
  "$SRC/" "$DEST/"

cd "$DEST"
[ -d node_modules ] || npm ci || npm install

WRANGLER=(node node_modules/wrangler/bin/wrangler.js)

if [ "${1:-}" = "--versions" ]; then
  CI=1 "${WRANGLER[@]}" versions list
  exit 0
fi

if [ "${1:-}" = "--rollback" ]; then
  if [ -n "${2:-}" ]; then
    CI=1 "${WRANGLER[@]}" rollback --version-id "$2"
  else
    # sem id: deixa o wrangler resolver a versão anterior
    CI=1 "${WRANGLER[@]}" rollback
  fi
  exit 0
fi

echo "==> typecheck"
npm run typecheck

echo "==> testes"
npm test

echo "==> deploy"
CI=1 node node_modules/wrangler/bin/wrangler.js deploy

if [ "${WEBHOOK_SECRET:-}" ]; then
  echo "==> secret do webhook"
  printf '%s' "$WEBHOOK_SECRET" | node node_modules/wrangler/bin/wrangler.js secret put TELEGRAM_WEBHOOK_SECRET
fi

if [ "${1:-}" = "--webhook" ]; then
  : "${TELEGRAM_BOT_TOKEN:?defina TELEGRAM_BOT_TOKEN}"
  : "${WEBHOOK_SECRET:?defina WEBHOOK_SECRET}"
  echo "==> registrando webhook"
  curl -fsS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
    -d "url=${WORKER_URL}/webhook" \
    -d "secret_token=${WEBHOOK_SECRET}" >/dev/null
  echo "webhook ok: ${WORKER_URL}/webhook"
fi

echo "==> health"
curl -fsS "$WORKER_URL/health" || true
echo
