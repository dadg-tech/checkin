#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=0.2.0
fail() { echo "$*" >&2; exit 1; }

[[ $# -le 1 ]] || fail 'Expected at most one option.'
case ${1:-} in
  --version) echo "$version"; exit ;;
  --source|'') ;;
  *) fail 'Usage: scripts/install.sh [--source|--version]' ;;
esac

docker compose version >/dev/null || fail 'Install Docker with Compose 2.24+ first.'
[[ ! -L .env ]] || fail 'Refusing a symbolic link at .env.'
if [[ -f .env ]]; then
  echo 'Keeping existing .env. Check your authentication settings before exposing the app.'
else
  [[ -t 0 ]] || fail 'Run interactively or prepare a .env file first.'
  umask 077
  read -r -p 'Sign in using a personal key or Telegram? [key/telegram] ' method
  case $method in
    key|'')
      key=$(openssl rand -hex 32)
      config="LOCAL_LOGIN_KEY=$key"
      echo 'Find LOCAL_LOGIN_KEY in .env after setup. Store it in a password manager.'
      ;;
    telegram)
      read -r -p 'Public hostname, e.g. garage.example.org: ' domain
      [[ $domain =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || fail 'Expected a hostname without scheme, port or path.'
      callback=https://$domain/api/v1/auth/telegram/callback
      echo "Register this callback in BotFather: $callback"
      read -r -p 'Owner Telegram ID: ' owner
      [[ $owner =~ ^[1-9][0-9]*$ ]] || fail 'Expected a positive Telegram ID.'
      read -r -p 'OIDC client ID: ' client
      [[ $client =~ ^[A-Za-z0-9_-]+$ ]] || fail 'Invalid OIDC client ID.'
      read -rs -p 'OIDC client secret: ' secret
      echo
      read -rs -p 'Bot token: ' token
      echo
      [[ $secret =~ ^[A-Za-z0-9_+=./-]+$ && $token =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || fail 'Invalid credentials format.'
      config="APP_PUBLIC_URL=https://$domain
OWNER_TELEGRAM_ID=$owner
TELEGRAM_BOT_TOKEN=$token
TELEGRAM_OIDC_CLIENT_ID=$client
TELEGRAM_OIDC_CLIENT_SECRET=$secret
TELEGRAM_OIDC_REDIRECT_URL=$callback"
      ;;
    *) fail 'Choose key or telegram.' ;;
  esac
  (set -C; printf '%s\n' "$config" 'COOKIE_SECURE=1' 'DEV_ALLOW_BYPASS=0' >.env)
fi

if [[ ${1:-} == --source ]]; then
  docker compose -f docker-compose.yml up --build --wait
else
  docker compose -f docker-compose.yml -f - up --no-build --pull missing --wait <<YAML
services:
  app:
    image: ghcr.io/dadg-tech/checkin:$version
YAML
fi
echo 'Check-in is healthy. Open http://localhost:8080 on this machine or configure HTTPS using docs/self-host.md.'
