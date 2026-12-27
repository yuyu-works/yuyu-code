#!/bin/bash
# Photographs one part, scene by scene. A dead emulator is booted again and the scene tried once more. usage: run.sh <app.apk> <part>
set -u
HERE=$(cd "$(dirname "$0")" && pwd); APK=$1; PART=$2; SER=emulator-5554; PKG=com.anzhiyu.yuyucode.android; EMU=0
mkdir -p "$SHOTS"
say() { echo "== $* $(date +%T)"; }
A() { timeout "${LIMIT:-60}" adb -s $SER "$@"; }
alive() { [ "$EMU" != 0 ] && kill -0 "$EMU" 2>/dev/null && [ "$(LIMIT=15 A get-state 2>/dev/null)" = device ]; }
trap 'LIMIT=20 A logcat -d -b crash >"$SHOTS/crash.log" 2>/dev/null; [ "$EMU" = 0 ] || kill -9 "$EMU" 2>/dev/null' EXIT
python3 -I "$HERE/scenes.py" "$SHOTS/scenes"
boot() {
  [ "$EMU" = 0 ] || { kill -9 "$EMU" 2>/dev/null; wait "$EMU" 2>/dev/null; }
  pkill -9 -f qemu-system 2>/dev/null; adb kill-server 2>/dev/null; adb start-server
  # shellcheck disable=SC2086
  emulator -avd shots -port 5554 -no-window -no-audio -no-boot-anim -gpu ${GPU:-swiftshader_indirect} ${EXTRA:-} -no-snapshot >>"$SHOTS/emu.log" 2>&1 &
  EMU=$!
  for _ in $(seq 1 150); do
    [ "$(LIMIT=10 A shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
    kill -0 $EMU 2>/dev/null || { tail -20 "$SHOTS/emu.log"; return 1; }
    sleep 2
  done
  say booted "${GPU:-swiftshader_indirect}"
  # The setting that hides error dialogs counts from the next change of the configuration.
  A shell 'settings put global hide_error_dialogs 1; input keyevent 82; wm dismiss-keyguard; for k in window_animation_scale transition_animation_scale animator_duration_scale; do settings put global $k 0; done; settings put system screen_off_timeout 1800000; settings put system font_scale 1.0; wm size reset; wm density reset; cmd uimode night yes; sleep 2; cmd uimode night no; sleep 2'
  # The pictures stand at a fixed time in Shanghai; only root sets the clock.
  A root; sleep 3; LIMIT=60 A wait-for-device
  A shell 'settings put global auto_time 0; settings put global auto_time_zone 0; cmd alarm set-timezone Asia/Shanghai; setprop persist.sys.timezone Asia/Shanghai; date'
  A push "$SHOTS/scenes" /data/local/tmp/scenes 2>&1 | tail -1
  A shell chmod -R a+rX /data/local/tmp/scenes
  LIMIT=240 A install -r "$APK" 2>&1 | tail -1
  A shell pm grant $PKG android.permission.POST_NOTIFICATIONS
  # The app looks for a new version as it starts and would ask about one over the pictures. It is told that it just has.
  echo "<map><long name=\"last_check_ms\" value=\"$(date +%s)000\" /></map>" >"$SHOTS/checked.xml"
  A push "$SHOTS/checked.xml" /data/local/tmp/checked.xml >/dev/null
  A shell "chmod a+r /data/local/tmp/checked.xml; run-as $PKG mkdir -p shared_prefs; run-as $PKG cp /data/local/tmp/checked.xml shared_prefs/kettu_app_update_prefs.xml"
}
bad=0
for scene in $(python3 -I "$HERE/drive.py" list "$PART"); do
  for try in 1 2 3; do
    alive || boot || continue
    timeout 420 python3 -I "$HERE/drive.py" $SER "$scene" 2>&1 | tee -a "$SHOTS/drive-$PART.log" | grep -E 'NOT OPEN|Traceback|Error|hung|MISS|done|LOST'
    code=${PIPESTATUS[0]}; say "$scene try $try: $code"
    [ "$code" = 0 ] && break
    alive || { say "$scene lost its emulator"; [ "$try" = 3 ] && bad=1; continue; }
    bad=1; break
  done
done
find "$SHOTS/png" -size 0 -delete; ls "$SHOTS/png" | wc -l
exit $bad
