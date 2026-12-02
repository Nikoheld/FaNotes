#!/usr/bin/env bash
# PDF scroll benchmark for the FaNotes tablet app on an emulator (or a rooted test device). Manual, not in CI:
# CI has no emulator. See android/PERFORMANCE.md, "PDF scrolling".
#
#   android/scripts/pdf-perf/bench.sh <signed release apk> <out dir> [--check]
#
# Needs: adb on PATH (or $ADB), python3 with Pillow, a device whose adbd can run as root (google_apis emulator
# images can) at $SERIAL (default emulator-5586). Everything it opens is generated here: a 200-page text PDF, a
# 200-page scanned PDF and a 30-page PDF with ~3,000 ink strokes in FaNotes' own .famd format. It replaces the
# app's data on that device.
#
# Per PDF it records: time from tapping the note to the first page on screen (logcat "pdf-perf first-page" in
# builds that log it, else the first texture upload of a page-sized bitmap in an atrace), frame-time percentiles
# and the share of frames over 16 ms for a steady scroll (dumpsys gfxinfo), GCs during the scroll (atrace dalvik),
# peak PSS / Java heap / graphics while scrolling (dumpsys meminfo) and the frames of a pinch zoom. An emulator
# without a host GPU spends ~30 ms per frame in eglSwapBuffers whatever the app draws (a stock Settings scroll has a
# p50 of ~30 ms there), so the report also gives the app's own work per frame from the trace: UI thread
# (Choreographer#doFrame without the wait for the render thread) and render thread (DrawFrame without the swap).
# With --check it fails when a result is worse than the limits in limits.json.
set -euo pipefail
APK="$1"
OUT="$2"
CHECK="${3:-}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SERIAL="${SERIAL:-emulator-5586}"
ADB="${ADB:-adb} -s $SERIAL"
PKG=ch.fasrv.fanotes
SWIPES="${SWIPES:-24}"
mkdir -p "$OUT"
FIX="$OUT/fixtures"
mkdir -p "$FIX"

[ -f "$FIX/text-200.pdf" ] || python3 -I "$HERE/make_pdfs.py" "$FIX"
[ -f "$FIX/ink-30.famd" ] || python3 -I "$HERE/make_ink.py" "$FIX/ink-30.famd" 30 100 >/dev/null
read -r W H < <($ADB shell wm size | awk -F'[ x]' '/Physical/{print $3, $4}')
read -r STEP STEPS < <(python3 -I "$HERE/make_pinch.py" "$FIX" "$W" "$H")

$ADB root >/dev/null
sleep 2
# No network: no update prompt, no sync during the measurement.
$ADB shell svc wifi disable || true
$ADB shell svc data disable || true
$ADB install -r "$APK" >/dev/null
$ADB shell pm clear $PKG >/dev/null
# First start creates the app's folders (and the default vault).
$ADB shell am start -W -n $PKG/.MainActivity >/dev/null
sleep 4
$ADB shell am force-stop $PKG
VAULT=/data/data/$PKG/files/vault
$ADB shell mkdir -p $VAULT/Perf
for f in text-200.pdf scan-200.pdf ink-30.pdf ink-30.famd; do $ADB push "$FIX/$f" $VAULT/Perf/$f >/dev/null; done
OWNER=$($ADB shell stat -c %u /data/data/$PKG)
$ADB shell chown -R "$OWNER:$OWNER" /data/data/$PKG/files
$ADB shell restorecon -R /data/data/$PKG/files >/dev/null
$ADB push "$FIX/pinch.bin" /data/local/tmp/pinch.bin >/dev/null
$ADB push "$FIX/pinch-up.bin" /data/local/tmp/pinch-up.bin >/dev/null
TOUCH=$($ADB shell getevent -pl 2>/dev/null | awk '/add device/{dev=$4} /ABS_MT_POSITION_X/{print dev; exit}')

# Opens the app on a note: the app reopens its last note at start, so the note is written into its settings.
start_on() {
  $ADB shell am force-stop $PKG
  printf '%s\n' "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>" "<map>" \
    "<string name=\"desk-settings\">welcomed=yes&#10;last-open=Perf/$1.pdf</string>" "</map>" > "$OUT/prefs.xml"
  $ADB push "$OUT/prefs.xml" /data/data/$PKG/shared_prefs/fanotes.xml >/dev/null
  $ADB shell chown "$OWNER:$OWNER" /data/data/$PKG/shared_prefs/fanotes.xml
  $ADB shell restorecon /data/data/$PKG/shared_prefs/fanotes.xml >/dev/null 2>&1 || true
}

for NOTE in text-200 scan-200 ink-30; do
  echo "== $NOTE"
  R="$OUT/$NOTE"
  mkdir -p "$R"
  start_on "$NOTE"
  # Open: a cold start straight into the note, traced until the first page is on screen.
  $ADB shell atrace --async_start -b 65536 -a $PKG gfx view dalvik am sched >/dev/null
  sleep 1
  $ADB shell am start -W -n $PKG/.MainActivity | grep TotalTime > "$R/am-start.txt" || true
  sleep 10
  $ADB shell atrace --async_stop > "$R/open.atrace" 2>/dev/null || true
  sleep 2
  PID=$($ADB shell pidof $PKG || true)
  if [ -z "$PID" ]; then
    echo "  the app is not running after the start (crash?); last crash:" >&2
    $ADB logcat -d -b crash | grep -E "FATAL|Exception" | tail -3 >&2 || true
    exit 1
  fi
  # Steady scroll: fixed swipes down the PDF (1200 px in 400 ms each, ~3,000 px/s), gfxinfo and a GC trace.
  $ADB shell dumpsys gfxinfo $PKG reset >/dev/null
  $ADB shell atrace --async_start -b 65536 gfx view dalvik >/dev/null
  : > "$R/meminfo.txt"
  for i in $(seq 1 "$SWIPES"); do
    $ADB shell input swipe $((W / 2)) $((H * 3 / 4)) $((W / 2)) $((H * 3 / 4 - 1200)) 400
    if [ $((i % 4)) -eq 0 ]; then $ADB shell dumpsys meminfo $PKG | grep -E "TOTAL PSS|Java Heap|Native Heap|Graphics|TOTAL:" >> "$R/meminfo.txt"; fi
  done
  $ADB shell dumpsys gfxinfo $PKG > "$R/scroll.gfxinfo"
  $ADB shell atrace --async_stop > "$R/scroll.atrace" 2>/dev/null || true
  # Pinch zoom in and out at the same place, one step per ~16 ms.
  $ADB shell dumpsys gfxinfo $PKG reset >/dev/null
  $ADB shell "for i in \$(seq 0 $((STEPS - 1))); do dd if=/data/local/tmp/pinch.bin of=$TOUCH bs=$STEP skip=\$i count=1 2>/dev/null; sleep 0.016; done; cat /data/local/tmp/pinch-up.bin > $TOUCH"
  sleep 3
  $ADB shell dumpsys gfxinfo $PKG > "$R/pinch.gfxinfo"
  echo "$PID" > "$R/pid"
done
$ADB shell am force-stop $PKG
python3 -I "$HERE/report.py" "$OUT" ${CHECK:+--check "$HERE/limits.json"}
