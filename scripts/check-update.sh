#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
current=${1:-$(scripts/install.sh --version)}
if [[ $# -gt 1 || ! $current =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: scripts/check-update.sh [vMAJOR.MINOR.PATCH]" >&2
  exit 2
fi
# Include public beta releases. Compare numeric components, never tag strings.
latest=$(curl -qfsS --max-time 20 'https://api.github.com/repos/dadg-tech/checkin/releases?per_page=100' |
  jq -er --arg current "${current#v}" '
    def version: split(".") | map(tonumber);
    [.[] | select(.draft == false) | .tag_name | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))]
    | if length == 0 then error("No versioned releases found")
      else map(select((.[1:] | version) > ($current | version))) | max_by(.[1:] | version) // ""
      end')
if [[ -n $latest ]]; then
  echo "Update available for $current: https://github.com/dadg-tech/checkin/releases/tag/$latest"
else
  echo "No newer release found for $current."
fi
