#!/usr/bin/env bash
set -euo pipefail
apk=android/app/build/outputs/apk/debug/app-debug.apk
unzip -tq "$apk"
unzip -p "$apk" assets/capacitor.plugins.json | grep -q SecureStorage
unzip -p "$apk" assets/public/index.html | grep -q Content-Security-Policy
"$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -1)/apksigner" verify "$apk"

# This runs on an ephemeral Linux CI worker with Android SDK tools installed.
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
image='system-images;android-35;google_apis;x86_64'
sdkmanager "$image" </dev/null
echo no | avdmanager create avd -n swarm -k "$image" -d pixel_6
emulator -avd swarm -no-window -no-snapshot -no-audio -gpu swiftshader_indirect -no-boot-anim >emulator.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..120}; do
  kill -0 "$pid" || { tail -40 emulator.log; exit 1; }
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; then break; fi
  sleep 2
done
adb shell input keyevent 82
adb install "$apk"
adb shell am start -W -n ai.hassanraza.swarmhq/.MainActivity
for i in {1..15}; do
  sleep 2
  adb shell uiautomator dump /sdcard/screen.xml || continue
  adb exec-out screencap -p > android-launch.png
  if adb exec-out cat /sdcard/screen.xml | grep -i 'Connect your phone' >/dev/null; then
    echo 'The Android WebView rendered the Swarm pairing screen.'
    exit 0
  fi
done
adb logcat -d -s Capacitor/Console AndroidRuntime | tail -80
exit 1
