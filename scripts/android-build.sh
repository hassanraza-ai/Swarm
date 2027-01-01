#!/usr/bin/env bash
# Run in the generated Android project. Retry dependency throttling once.
set -euo pipefail
log=$(mktemp)
trap 'rm -f "$log"' EXIT
if bash gradlew --no-daemon assembleDebug 2>&1 | tee "$log"; then
  exit 0
else
  status=$?
fi
if ! grep -Eq 'Received status code 429 from server:|HTTP response code: 429' "$log"; then
  exit "$status"
fi
echo 'Gradle dependency downloads were rate limited. Waiting one minute before a single retry.'
sleep 60
bash gradlew --no-daemon assembleDebug
