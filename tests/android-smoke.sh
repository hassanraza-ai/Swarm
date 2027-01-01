#!/usr/bin/env bash
# Use the real shell loop and UI parser against deterministic Android responses.
set -euo pipefail
source scripts/android-smoke.sh
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT

sleep() { :; }
tesseract() { echo "Connect your phone. Task link received."; }
adb() {
  case "$*" in
    "exec-out screencap -p") capture=$((capture + 1)); echo "$capture";;
    "shell rm -f /sdcard/screen.xml"|"shell uiautomator dump /sdcard/screen.xml") :;;
    "exec-out cat /sdcard/screen.xml")
      case "${screens[capture - 1]}" in
        stall|error)
          name='Pixel Launcher'
          if [[ "${screens[capture - 1]}" == error ]]; then name='Swarm HQ'; fi
          echo "<hierarchy><node package=\"android\" resource-id=\"android:id/alertTitle\" text=\"$name isn't responding\"/>
            <node package=\"android\" resource-id=\"android:id/aerr_wait\" text=\"Wait\" clickable=\"true\" enabled=\"true\" bounds=\"[12,350][302,420]\"/></hierarchy>";;
        linked) echo '<node package="ai.hassanraza.swarmhq" text="Connect your phone. Task link received."/>';;
        pairing) echo '<node package="ai.hassanraza.swarmhq" text="Connect your phone"/>';;
        webview) echo '<node package="ai.hassanraza.swarmhq" text=""/>';;
        dialog) echo '<node package="android" resource-id="android:id/alertTitle" text="Other dialog"/>';;
        *) exit 2;;
      esac;;
    "shell input tap 157 385") taps=$((taps + 1));;
    *) exit 2;;
  esac
}
scenario() {
  local expected=$1 status=$2 count=$3 capture=0 taps=0 result=0
  shift 3
  local screens=("$@")
  check_pairing "$expected" "$fixture/screen" >"$fixture/output" || result=$?
  if [[ "$result" -ne "$status" ]]; then cat "$fixture/output"; fi
  test "$result" -eq "$status"
  test "$taps" -eq "$count"
  test "$capture" -eq "${#screens[@]}"
  test "$(cat "$fixture/screen")" = "$capture"
}
scenario pairing 0 1 stall pairing
scenario linked 0 2 stall stall linked
scenario linked 0 3 stall stall stall webview
scenario linked 1 3 stall stall stall stall
scenario linked 1 1 stall error
scenario linked 1 0 dialog
scenario pairing 1 0 linked
echo 'Android launch scenarios passed'
