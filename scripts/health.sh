#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 2 ]]; then
  echo "Usage: scripts/health.sh [encrypted-archive [age-identity-file]]" >&2
  exit 2
fi
archive=${1:-}
key=${2:-}
root=$(cd "$(dirname "$0")/.." && pwd)
container=$(docker compose -f "$root/deploy/docker-compose.yml" ps -q app)
[[ -n $container ]] || { echo 'App: not running' >&2; exit 1; }
image=$(docker inspect --format '{{.Image}}' "$container")
docker inspect --format 'App: {{.Config.Image}} ({{.State.Status}}), restarts: {{.RestartCount}}' "$container"
docker exec "$container" sh -ec '
  curl -fsS --max-time 5 http://127.0.0.1:8080/api/v1/health >/dev/null
  echo "HTTP: reachable"
  curl -fsS --max-time 5 http://127.0.0.1:8080/api/v1/ready >/dev/null
  echo "SQLite: ready"
  test -s "$DATA_DIR/checkin.sqlite"
  test -w "$DATA_DIR"
  echo "Database: present, data directory writable"
  df -Pk "$DATA_DIR" | awk "NR==2 {print \"Storage: \" \$4 \" KiB available, \" \$5 \" used\"; if (\$4 == 0) exit 1}"
  if test -s "$DATA_DIR/account-deletions.json"; then
    echo "Deletion registry: present"
  else
    echo "Deletion registry: absent (required for restore)"
  fi
'
if [[ -z $archive ]]; then
  echo 'Backup: not checked'
  exit 0
fi
[[ -f $archive && -s $archive ]] || { echo 'Backup: missing or empty' >&2; exit 1; }
modified=$(stat -c %Y "$archive" 2>/dev/null || stat -f %m "$archive")
age=$(( $(date +%s) - modified ))
echo "Backup: file modified $((age / 3600)) hours ago"
if [[ -n $key ]]; then
  [[ -f $key && -s $key ]] || { echo 'Identity file missing or empty' >&2; exit 1; }
  # Pass the identity through stdin to the isolated verifier, never to the live app.
  bytes=$(wc -c < "$key" | tr -d '[:space:]')
  cat "$key" "$archive" | docker run --rm -i --network none --read-only \
    --volumes-from "$container:ro" --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777 \
    --entrypoint sh "$image" -ec '
      umask 077
      registry="$DATA_DIR/account-deletions.json"
      test -s "$registry" || { echo "Current deletion registry required" >&2; exit 1; }
      export DATA_DIR=/tmp/garage CHECKIN_BACKUP_IDENTITY_FILE=/tmp/identity
      dd bs=1 count="$1" of="$CHECKIN_BACKUP_IDENTITY_FILE" status=none
      checkin restore --deletion-registry "$registry" -
      checkin migrate
    ' verify "$bytes"
  echo 'Recovery: isolated restore and migration passed'
else
  echo 'Recovery: not tested (provide the age identity file to verify)'
fi
if (( age < 0 || age > 86400 )); then
  echo 'Backup: file timestamp outside the last 24 hours' >&2
  exit 1
fi
