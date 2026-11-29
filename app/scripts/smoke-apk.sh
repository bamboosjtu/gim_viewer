#!/usr/bin/env bash
# Requires an explicitly selected disposable test emulator.
set -euo pipefail
: "${ANDROID_SERIAL:?Select a test emulator by serial}"
[[ "$ANDROID_SERIAL" == emulator-* ]] || { echo 'A disposable emulator is required' >&2; exit 1; }
apk=${1:?Pass the APK to launch}
adb -s "$ANDROID_SERIAL" install -r "$apk"
result=$(adb -s "$ANDROID_SERIAL" shell am start -S -W -n com.gimviewer.powerline/.MainActivity)
printf '%s\n' "$result"
grep -q 'Status: ok' <<< "$result"
adb -s "$ANDROID_SERIAL" shell pidof com.gimviewer.powerline >/dev/null
