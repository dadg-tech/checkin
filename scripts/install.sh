#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=0.8.0
fail() { echo "$*" >&2; exit 1; }

[[ $# -le 1 ]] || fail 'Expected at most one option.'
case ${1:-} in
  --version) echo "$version"; exit ;;
  --check|--source|'') ;;
  *) fail 'Usage: scripts/install.sh [--check|--source|--version]' ;;
esac

[[ ! -L .env && ( ! -e .env || -f .env ) ]] || fail 'Expected a regular .env file.'
command -v jq >/dev/null || fail 'Install jq to check the Compose configuration.'
compose=$(docker compose version --short) || fail 'Install Docker Compose 2.24+.'
[[ $compose =~ ^v?([0-9]+)\.([0-9]+) ]] || fail 'Cannot determine Docker Compose version.'
(( BASH_REMATCH[1] > 2 || (BASH_REMATCH[1] == 2 && BASH_REMATCH[2] >= 24) )) ||
  fail 'Upgrade Docker Compose to 2.24 or newer.'
engine=$(docker version --format '{{.Server.Version}}') || fail 'Start Docker and check daemon access.'
[[ $engine =~ ^([0-9]+)\. ]] || fail 'Cannot determine Docker Engine version.'
(( BASH_REMATCH[1] >= 28 )) || fail 'Upgrade Docker Engine to 28 or newer.'
if [[ -f .env ]]; then
  echo 'Keeping existing .env.'
else
  [[ ${1:-} != --check ]] || fail 'Missing .env. Run scripts/install.sh interactively for first setup.'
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

# Read Compose's effective values, including interpolation. Never print the environment.
if ! docker compose -f docker-compose.yml config --format json 2>/dev/null | jq -er '
  def trim: (. // "") | gsub("^\\s+|\\s+$"; "");
  .services.app.environment as $e |
  ([$e.TELEGRAM_OIDC_CLIENT_ID, $e.TELEGRAM_OIDC_CLIENT_SECRET, $e.TELEGRAM_OIDC_REDIRECT_URL]
    | map(trim | select(. != "")) | length) as $oidc |
  ([$e.DADG_ID_ISSUER, $e.DADG_ID_CLIENT_ID, $e.DADG_ID_REDIRECT_URL]
    | map(trim | select(. != "")) | length) as $dadg |
  ($e.TELEGRAM_BOT_TOKEN | trim) as $bot |
  ($e.OWNER_TELEGRAM_ID | trim) as $owner |
  ($e.WHITELIST_TELEGRAM_IDS | trim) as $whitelist |
  .volumes.garage.name as $volume |
  ($e.COOKIE_SECURE // "") as $cookie |
  (["", "1", "t", "T", "true", "True", "TRUE"] | index($cookie)) as $secure |
  (if ($secure == null and (["0", "f", "F", "false", "False", "FALSE"] | index($cookie)) == null) then
    error("Invalid COOKIE_SECURE boolean.")
  elif ($oidc > 0 and $oidc < 3) then
    error("Set TELEGRAM_OIDC_CLIENT_ID, TELEGRAM_OIDC_CLIENT_SECRET and TELEGRAM_OIDC_REDIRECT_URL together. See docs/auth.md.")
  elif ($dadg > 0 and $dadg < 3) then
    error("Set DADG_ID_ISSUER, DADG_ID_CLIENT_ID and DADG_ID_REDIRECT_URL together. See docs/auth.md.")
  elif ($e.LOCAL_LOGIN_KEY // "") != "" then
    if (($e.LOCAL_LOGIN_KEY | test("^[0-9a-fA-F]{64}$")) and
        $secure != null and
        $oidc == 0 and $dadg == 0 and $bot == "" and
        $owner == "" and $whitelist == "")
    then "personal key"
    else error("Check LOCAL_LOGIN_KEY, secure cookies and conflicting Telegram or DADG ID settings. See docs/auth.md.") end
  elif ($owner != "" and (($owner | test("^[1-9][0-9]*$")) | not)) then
    error("OWNER_TELEGRAM_ID must be a positive integer. See docs/auth.md.")
  elif $dadg == 3 then
    if $secure == null then
      error("Set COOKIE_SECURE=1 for DADG ID sign-in. See docs/auth.md.")
    elif ($bot != "" or $oidc == 3) then
      if ($owner | test("^[1-9][0-9]*$")) then "Telegram + DADG ID"
      else error("OWNER_TELEGRAM_ID is required when Telegram credentials are configured. See docs/self-host.md.") end
    else "DADG ID" end
  elif ($bot != "" or $oidc == 3) and ($owner | test("^[1-9][0-9]*$")) then "Telegram"
  else error("Configure a personal key, Telegram or DADG ID sign-in in .env. See docs/self-host.md.") end) as $mode |
  "Garage volume: \($volume). Sign-in: \($mode)."
'; then
  fail 'Configuration check failed. No services were started.'
fi
if [[ ${1:-} == --check ]]; then
  echo "Preflight passed for Check-in $version. No services were started."
  exit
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
