#!/bin/bash
# Retry only an XCTest activation timeout before any task link was sent.
set -euo pipefail
: "${DEVICE:?Expected an iPhone simulator}"
results=artifacts/TaskLinks.xcresult
log=artifacts/activation.log
run_test() {
  xcodebuild test-without-building -project ios/App/Smoke.xcodeproj -scheme TaskLinks \
    -destination "platform=iOS Simulator,id=$DEVICE" -parallel-testing-enabled NO \
    -derivedDataPath artifacts/ios -resultBundlePath "$results"
}
if run_test 2>&1 | tee "$log"; then exit 0; fi
# Do not retry a failed assertion, a link timeout or an unrelated build error.
if grep -Fq 'SWARM_PAIRING_ACTIVATION_STARTED' "$log" &&
   ! grep -Fq 'SWARM_PAIRING_ACTIVATION_FINISHED' "$log" &&
   grep -Fq 'testUnpairedTaskLink] : Failed to launch ai.hassanraza.swarmhq: Timed out attempting to launch app.' "$log"; then
  echo '::warning::XCTest could not activate Swarm before the task link. Retrying once.'
  if [[ -d "$results" ]]; then mv "$results" artifacts/Activation.xcresult; fi
  run_test
else
  exit 1
fi
