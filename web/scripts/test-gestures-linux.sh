#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

version=$(node -p 'require("@playwright/test/package.json").version')
image="mcr.microsoft.com/playwright:v$version-noble"
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
arch=$(docker image inspect "$image" --format '{{.Architecture}}')
out="$PWD/.e2e-bin/linux-gestures"
mkdir -p "$out"
suite=gestures
build=yes
for option in "$@"; do
  case "$option" in
    --ui) suite=ui ;;
    --reuse-dist) build=no ;;
    *) echo "Unknown option: $option" >&2; exit 2 ;;
  esac
done
if [ "$build" = yes ]; then
  GOMAXPROCS=1 RAYON_NUM_THREADS=1 npm run build
fi
test -f dist/index.html || { echo 'Run npm run build first.' >&2; exit 1; }
(cd ../server && GOOS=linux GOARCH="$arch" CGO_ENABLED=0 go build -p 1 -o "$out/server" ./cmd/server)

# Keep the loopback API local. A disconnected browser triggers offline mode.
docker run --rm --cpus=1 --memory=1536m --memory-swap=1536m --shm-size=256m \
  -v "$PWD/node_modules:/web/node_modules:ro" -v "$PWD/dist:/web/dist:ro" \
  -v "$PWD/e2e:/web/e2e:ro" -v "$PWD/playwright.config.ts:/web/playwright.config.ts:ro" \
  -v "$PWD/package.json:/web/package.json:ro" -v "$out:/out" \
  -e SUITE="$suite" -e CI=true -e CHECKIN_E2E_BINARY=/out/server -w /web "$image" sh -c '
    if [ "$SUITE" = ui ]; then
      exec node node_modules/@playwright/test/cli.js test interface.spec.ts motion.spec.ts legacy-theme.spec.ts \
        --workers=1 --reporter=line --output=/out/ui
    fi
    status=0
    run_test() {
      node node_modules/@playwright/test/cli.js test "$1" --grep "$2" --project="$3" \
        --workers=1 --reporter=line --output="/out/$3" || status=1
    }
    run_test motion.spec.ts "touch gestures keep car and month" chromium-320
    run_test interface.spec.ts "composer grip cancels" webkit-390
    exit "$status"
  '
