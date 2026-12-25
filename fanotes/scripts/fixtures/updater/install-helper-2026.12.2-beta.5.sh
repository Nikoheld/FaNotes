#!/bin/sh
set -eu

parent_pid="$1"
target="$2"
staged="$3"
expected_sha="$4"
from_version="$5"
to_version="$6"
log_file="$7"
result_file="$8"
mode="${9:-relaunch}"
# Arguments 10 and up are the user's launch switches; they are repeated
# verbatim as separate words, never re-parsed by the shell.
if [ "$#" -ge 9 ]; then shift 9; else shift "$#"; fi
root="$(dirname -- "$result_file")"
self_test_file="$root/self-test.json"
lock_file="$root/install.lock"
# First action: tell the waiting app that this helper really runs.
printf '{"attempt":"%s","pid":%s}\n' "${FANOTES_HELPER_ATTEMPT:-}" "$$" >"$root/helper-started.json" 2>/dev/null || true

exec >>"$log_file" 2>&1
trap 'rm -f -- "$lock_file"' EXIT
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) FaNotes update helper started ($mode)"

case "$parent_pid" in *[!0-9]*|'') echo "invalid parent pid"; exit 10;; esac
case "$expected_sha" in *[!0-9a-f]*|'') echo "invalid checksum"; exit 11;; esac
case "$mode" in relaunch|quiet) ;; *) echo "invalid mode"; exit 9;; esac

write_result() {
  result_tmp="${result_file}.tmp.$$"
  printf '{"ok":%s,"version":"%s","fromVersion":"%s","mode":"%s","reason":"%s","at":"%s"}\n' "$1" "$to_version" "$from_version" "$mode" "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$result_tmp"
  mv -- "$result_tmp" "$result_file"
}

self_test() {
  rm -f -- "$self_test_file"
  if command -v timeout >/dev/null 2>&1; then
    FANOTES_SELF_TEST_FILE="$self_test_file" timeout 180 "$target" --fanotes-self-test --ozone-platform=headless >/dev/null 2>&1 </dev/null || return 1
  else
    FANOTES_SELF_TEST_FILE="$self_test_file" "$target" --fanotes-self-test --ozone-platform=headless >/dev/null 2>&1 </dev/null || return 1
  fi
  [ -f "$self_test_file" ] || return 1
  grep -qF "\"version\":\"$to_version\"" "$self_test_file" && grep -qF '"ok":true' "$self_test_file"
}

wait_count=0
while kill -0 "$parent_pid" 2>/dev/null; do
  wait_count=$((wait_count + 1))
  if [ "$wait_count" -gt 600 ]; then
    echo "application did not stop within 120 seconds"
    write_result false app-did-not-quit || true
    exit 12
  fi
  sleep 0.2
done

# Any failure before the swap leaves the installed version untouched: say why, drop the half-written copy and
# start the old version again (a quitting update must never make the app vanish). The original launcher
# (tar.gz or distro install migrated to a user AppImage) is the fallback when no target exists yet.
temporary="${target}.fanotes-new.$$"
backup="${target}.fanotes-backup"
fail() {
  fail_reason="$1"
  fail_code="$2"
  shift 2
  rm -f -- "$temporary"
  write_result false "$fail_reason" || true
  if [ "$mode" = relaunch ]; then
    launch="$target"
    if [ ! -x "$launch" ] || [ -L "$launch" ]; then launch="${FANOTES_FALLBACK_EXEC:-}"; fi
    if [ -n "$launch" ] && [ -x "$launch" ]; then "$launch" "$@" >/dev/null 2>&1 & fi
  fi
  exit "$fail_code"
}

if [ ! -f "$staged" ] || [ -L "$staged" ]; then
  echo "staged AppImage is missing or unsafe"
  fail staged-missing 13 "$@"
fi

actual_sha="$(sha256sum -- "$staged" | awk '{print $1}')" || actual_sha=""
if [ "$actual_sha" != "$expected_sha" ]; then
  echo "staged AppImage checksum mismatch"
  fail checksum 14 "$@"
fi

target_dir="$(dirname -- "$target")"
if ! mkdir -p -- "$target_dir"; then
  echo "could not create the install directory"
  fail install-dir 19 "$@"
fi
if [ -L "$target" ]; then
  echo "refusing to replace a symbolic link"
  fail symlink 15 "$@"
fi

rm -f -- "$temporary"
if ! cp -- "$staged" "$temporary"; then
  echo "could not copy the update next to the installed file (disk full or read-only?)"
  fail copy-failed 20 "$@"
fi
if ! chmod 0755 "$temporary"; then
  echo "could not make the update executable"
  fail copy-failed 20 "$@"
fi

copied_sha="$(sha256sum -- "$temporary" | awk '{print $1}')" || copied_sha=""
if [ "$copied_sha" != "$expected_sha" ]; then
  echo "copied AppImage checksum mismatch"
  fail checksum 16 "$@"
fi
# Make the new file durable before it replaces the old one.
if command -v sync >/dev/null 2>&1; then sync || true; fi

# The old file is kept as a hard link (or a copy), then replaced by one atomic rename: at every instant the target
# path holds either the old or the new complete file, even if the power fails in between.
had_previous=0
rm -f -- "$backup"
if [ -e "$target" ]; then
  if ! ln -- "$target" "$backup" 2>/dev/null; then
    if ! cp -p -- "$target" "$backup"; then
      echo "could not keep a backup of the installed version"
      fail backup-failed 21 "$@"
    fi
  fi
  had_previous=1
fi

if ! mv -f -- "$temporary" "$target"; then
  rm -f -- "$backup"
  echo "atomic replacement failed"
  fail replace-failed 17 "$@"
fi

healthy=0
if self_test; then
  healthy=1
  if [ "$mode" = relaunch ]; then
    write_result true installed
    "$target" "$@" --fanotes-updated-from="$from_version" >/dev/null 2>&1 &
    new_pid=$!
    sleep 8
    kill -0 "$new_pid" 2>/dev/null || healthy=0
  fi
fi

if [ "$healthy" -eq 1 ]; then
  if command -v sync >/dev/null 2>&1; then sync || true; fi
  rm -f -- "$backup" "$staged"
  write_result true installed
  echo "update to $to_version installed successfully"
  exit 0
fi

echo "the new version did not start; rolling back"
if [ "$had_previous" -eq 1 ] && [ -f "$backup" ]; then
  mv -f -- "$backup" "$target"
  write_result false self-test-failed
  if [ "$mode" = relaunch ]; then
    "$target" "$@" --fanotes-update-rollback="$to_version" >/dev/null 2>&1 &
  fi
else
  rm -f -- "$target"
  write_result false self-test-failed
  # First managed install failed: drop its launcher entry and start the original install again.
  if [ -n "${FANOTES_MANAGED_DESKTOP:-}" ] && grep -qF 'X-FaNotes-Managed=true' "$FANOTES_MANAGED_DESKTOP" 2>/dev/null; then rm -f -- "$FANOTES_MANAGED_DESKTOP"; fi
  if [ "$mode" = relaunch ] && [ -n "${FANOTES_FALLBACK_EXEC:-}" ] && [ -x "$FANOTES_FALLBACK_EXEC" ]; then
    "$FANOTES_FALLBACK_EXEC" "$@" >/dev/null 2>&1 &
  fi
fi
exit 18
