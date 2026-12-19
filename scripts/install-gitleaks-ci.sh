#!/usr/bin/env bash
# GitHub-hosted Linux x64 runners only.
set -euo pipefail
cd "${RUNNER_TEMP:?}"
archive=gitleaks_8.30.1_linux_x64.tar.gz
curl -fsSL --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/$archive" -o "$archive"
echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  $archive" | sha256sum -c -
mkdir -p scanner
tar -xzf "$archive" -C scanner gitleaks
echo "$RUNNER_TEMP/scanner" >> "$GITHUB_PATH"
