#!/usr/bin/env bash
set -euo pipefail

# On first boot the launcher can stall repeatedly. Only tap a verified Pixel
# Launcher Wait button. Each new attempt must get its own screenshot and XML.
check_pairing() {
  local expected=$1 image=$2 waited=0 screen text attempt
  for attempt in {1..12}; do
    sleep 3
    adb exec-out screencap -p > "$image"
    adb shell rm -f /sdcard/screen.xml
    if adb shell uiautomator dump /sdcard/screen.xml &&
       screen=$(adb exec-out cat /sdcard/screen.xml | python3 scripts/android-smoke.py); then
      if [[ "$screen" =~ ^wait\ ([0-9]+)\ ([0-9]+)$ ]]; then
        if (( waited >= 3 )); then
          echo '::error::Pixel Launcher is still unresponsive after three waits.'
          return 1
        fi
        waited=$(( waited + 1 ))
        echo "Pixel Launcher stalled. Choosing Wait ($waited/3) and checking a fresh screen."
        adb shell input tap "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
        continue
      elif [[ "$screen" == blocked ]]; then
        echo '::error::Unexpected Android error dialog. Leaving it visible for inspection.'
        return 1
      elif [[ "$screen" == "$expected" ]]; then
        echo "Verified $expected in the Android accessibility tree."
        return 0
      elif [[ "$screen" == linked && "$expected" == pairing ]]; then
        echo '::error::Unexpected task before opening a link.'
        return 1
      fi
    else
      continue
    fi
    text=$(tesseract "$image" stdout 2>/dev/null || true)
    if grep -iq 'connect your phone' <<<"$text"; then
      if grep -iq 'task link received' <<<"$text"; then
        [[ "$expected" == linked ]] || continue
      else
        [[ "$expected" == pairing ]] || continue
      fi
      echo "Verified $expected in the Android WebView screenshot."
      return 0
    fi
  done
  echo "::error::Missing $expected on the Android pairing screen."
  return 1
}

# The shell tests source the same check with a simulated adb.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi

stage='APK integrity'
trap 'echo "::error::Android test failed during $stage at line $LINENO"' ERR
apk=android/app/build/outputs/apk/debug/app-debug.apk
unzip -tq "$apk"
unzip -p "$apk" assets/capacitor.plugins.json | grep -F 'com.capacitorjs.plugins.app.AppPlugin' >/dev/null
unzip -p "$apk" assets/capacitor.plugins.json | grep SecureStorage >/dev/null
unzip -p "$apk" assets/capacitor.plugins.json | grep LocalNotificationsPlugin >/dev/null
tools="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -1)"
permissions=$("$tools/aapt" dump permissions "$apk")
grep -F android.permission.POST_NOTIFICATIONS <<<"$permissions" >/dev/null
if grep -Fq android.permission.SCHEDULE_EXACT_ALARM <<<"$permissions"; then
  echo "::error::Unexpected exact alarm permission"
  exit 1
fi
unzip -p "$apk" assets/public/index.html | grep Content-Security-Policy >/dev/null
"$tools/apksigner" verify "$apk"

if [[ "${1:-}" == verify ]]; then exit 0; fi

# Run on an ephemeral Linux worker with the Android SDK already configured.
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
stage='Android SDK image setup'
image='system-images;android-35;google_apis;x86_64'
sdkmanager 'emulator' "$image" </dev/null
export ANDROID_USER_HOME="$RUNNER_TEMP/swarm-android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p "$ANDROID_AVD_HOME"
avdmanager create avd -n swarm -k "$image" -d pixel_6 -p "$ANDROID_AVD_HOME/swarm.avd" <<< no
test -s "$ANDROID_AVD_HOME/swarm.avd/config.ini"
if [[ ! -s "$ANDROID_AVD_HOME/swarm.ini" ]]; then
  printf 'avd.ini.encoding=UTF-8\npath=%s/swarm.avd\ntarget=android-35\n' "$ANDROID_AVD_HOME" > "$ANDROID_AVD_HOME/swarm.ini"
fi
emulator -list-avds | grep -Fx swarm
stage='emulator startup'
adb start-server
emulator -avd swarm -no-window -no-snapshot -no-audio -gpu swiftshader -no-boot-anim -no-metrics >emulator.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..150}; do
  if ! kill -0 "$pid" 2>/dev/null; then
    tail -40 emulator.log
    echo "::error::Emulator stopped. $(grep -Ei 'ERROR|FATAL|PANIC' emulator.log | tail -1 | cut -c1-220 || true)"
    exit 1
  fi
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then break; fi
  sleep 2
done
stage='emulator readiness'
test "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1
# The software renderer competes with first-boot launcher setup on hosted
# workers. Keep the Pixel 6 aspect ratio and layout while drawing fewer pixels.
adb shell wm size 720x1600
adb shell wm density 280
stage=unlock
adb shell wm dismiss-keyguard || true
adb shell input keyevent 82
stage='APK installation'
for i in {1..5}; do
  if adb install -r "$apk" >install.log 2>&1; then break; fi
  sleep 5
done
if ! grep -q Success install.log; then
  echo "::error::APK installation failed. $(tail -1 install.log | cut -c1-240)"
  exit 1
fi
stage='app launch'
adb shell am start -W -n ai.hassanraza.swarmhq/.MainActivity
check_pairing pairing android-launch.png
stage='cold task link'
adb shell am force-stop ai.hassanraza.swarmhq
adb shell am start -W -a android.intent.action.VIEW -d 'swarmhq://task/663ad637-4c38-477e-80bc-02ef17aa7af8/1aef2986-bf8c-4c5b-98fd-d134c67f69a0/csv-1' ai.hassanraza.swarmhq
check_pairing linked android-link.png
