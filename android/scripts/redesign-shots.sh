#!/bin/sh
# Renders the redesign screenshots (RedesignShotBase subclasses) on the synthetic demo day, Tue 15 Dec 2026 09:38 Zurich.
# Usage: android/scripts/redesign-shots.sh <out-dir> [gradle test filter, e.g. --tests '*HeuteShot*']
# Needs faketime. Tests read only fixture files; nothing reaches the network.
set -e
OUT=$(realpath -m "${1:?out dir}"); shift
mkdir -p "$OUT"
cd "$(dirname "$0")/.."
export TZ=Europe/Zurich KANTI_SHOT_DIR="$OUT"
faketime -f "@2026-12-15 09:37:00" ./gradlew -q --offline --no-daemon :companion:testDebugUnitTest "$@"
