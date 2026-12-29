#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if [ "$#" -eq 0 ]; then
  set -- checkin-fuel checkin-watch checkin-notice checkin-widget
fi
for name do
  case "$name" in
    checkin-fuel|checkin-watch|checkin-notice|checkin-widget) ;;
    *) printf 'Unknown shortcut: %s\n' "$name" >&2; exit 1 ;;
  esac
  mkdir "$tmp/$name"
  cp "integrations/$name.cherri" "$tmp/$name/"
  (
    cd "$tmp/$name"
    cherri "$name.cherri" --skip-sign
    plutil -lint ./*_unsigned.shortcut
    shortcuts sign --mode anyone --input ./*_unsigned.shortcut --output "$name.shortcut"
  )
  install -m 644 "$tmp/$name/$name.shortcut" "web/public/$name.shortcut"
done
