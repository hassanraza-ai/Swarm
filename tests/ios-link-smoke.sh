#!/bin/bash
set -euo pipefail
root="$PWD"
tmp=$(mktemp -d)
trap 'cd "$root" && python3 -c "import shutil, sys; shutil.rmtree(sys.argv[1])" "$tmp"' EXIT
cd "$tmp"
mkdir artifacts
export DEVICE=test PATH="$tmp:$PATH"
cat > xcodebuild <<'STUB'
#!/bin/bash
set -eu
echo launch >> count
mkdir artifacts/TaskLinks.xcresult
if [[ "$MODE" == pass || ( "$MODE" == recover && -d artifacts/Activation.xcresult ) ]]; then exit 0; fi
if [[ "$MODE" != build ]]; then echo SWARM_PAIRING_ACTIVATION_STARTED; fi
if [[ "$MODE" == link ]]; then echo SWARM_PAIRING_ACTIVATION_FINISHED; fi
if [[ "$MODE" != assertion ]]; then
  echo 'error: -[TaskLinks.TaskLinks testUnpairedTaskLink] : Failed to launch ai.hassanraza.swarmhq: Timed out attempting to launch app.'
fi
exit 65
STUB
chmod +x xcodebuild
check_run() {
  mkdir "$1"
  (
    cd "$1"
    mkdir artifacts
    status=0
    MODE=$1 bash "$root/scripts/ios-link-smoke.sh" || status=$?
    [[ $status == "$2" && $(wc -l < count) -eq $3 && -d artifacts/TaskLinks.xcresult ]]
  )
}
check_run pass 0 1
check_run recover 0 2
check_run persistent 65 2
check_run assertion 1 1
check_run link 1 1
check_run build 1 1
echo 'Verified iOS activation retry limits and failure handling'
