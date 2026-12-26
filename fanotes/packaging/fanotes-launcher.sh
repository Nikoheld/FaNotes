#!/bin/bash
set -euo pipefail
if [[ -n "${ELECTRON_RUN_AS_NODE:-}" ]]; then exec "/opt/fanotes/fanotes" "$@"; fi
for arg in "$@"; do
  [[ "$arg" == --mcp ]] || continue
  fanotes_asar="$(dirname "/opt/fanotes/fanotes")/resources/app.asar"
  if [[ -f "$fanotes_asar" ]]; then ELECTRON_RUN_AS_NODE=1 exec "/opt/fanotes/fanotes" "$fanotes_asar/electron/fanotes-mcp.cjs" "$@"; fi
  break
done
extra_args=()
# --- FaNotes display mode: generated from electron/display-mode.cjs, do not edit by hand ---
fanotes_state_dir="${FANOTES_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME:-/nonexistent}/.config}/FaNotes}"
fanotes_hyprland() { [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" || "${XDG_CURRENT_DESKTOP:-}" == *[Hh]yprland* ]]; }
fanotes_pen_present() { grep -i '^N: Name=' "${FANOTES_PROC_ROOT:-/proc}/bus/input/devices" 2>/dev/null | grep -iE 'wacom|stylus|\bpen\b|digitizer|xp-?pen|huion|gaomon|veikk|ugee|n-?trig|cintiq|intuos|tablet' | grep -ivE 'touchpad|trackpad|keyboard|mouse|consumer control|system control|power button|video bus|speaker|headphone|webcam|camera|tablet[ _-]?mode|mode switch|switch|lid' | grep -q .; }
fanotes_state_word() { local f="$fanotes_state_dir/$1"; [[ -f "$f" && ! -L "$f" ]] && head -c 64 "$f" 2>/dev/null | head -n 1 | tr -d '\r'; }
fanotes_pick_display() {
  local arg want="" setting trial pid at now from_env=0 windowless=0
  for arg in "$@"; do
    case "$arg" in
      --mcp|--background-update|--search|--os-search-service|--fanotes-self-test|--search=*) windowless=1 ;;
      --ozone-platform=headless|--ozone-platform-hint=headless) echo headless; return ;;
      --ozone-platform=x11|--ozone-platform=wayland) echo cli; return ;;
    esac
  done
  # No window, no trial: exactly the start from before native Wayland existed.
  if [[ "$windowless" == 1 ]]; then echo x11; return; fi
  if [[ -z "${WAYLAND_DISPLAY:-}" ]]; then echo x11; return; fi
  want="${FANOTES_OZONE_PLATFORM:-}"
  [[ "$want" == wayland ]] && from_env=1
  if [[ "$want" != x11 && "$want" != wayland && "$want" != auto ]]; then
    setting="$(fanotes_state_word display-mode)"
    want="auto"
    [[ "$setting" == x11 || "$setting" == wayland ]] && want="$setting"
  fi
  if [[ "$want" == auto ]]; then
    if fanotes_hyprland; then
      if fanotes_pen_present; then want=x11; else want=wayland; fi
    else want=x11; fi
  fi
  if [[ "$want" == wayland ]]; then
    if [[ "$from_env" != 1 && -n "$(fanotes_state_word display-failed)" ]]; then want=x11
    else
      # One trial file per launcher: a start that runs right now, or that ended a moment ago, is another window opening.
      now="$(date +%s)"
      for f in "$fanotes_state_dir"/display-trial.*; do
        [[ -f "$f" && ! -L "$f" ]] || continue
        trial="$(head -c 64 "$f" 2>/dev/null | head -n 1 | tr -d '\r')"
        read -r _ pid at <<<"$trial"
        [[ "$pid" =~ ^[0-9]+$ && "$at" =~ ^[0-9]+$ ]] || { rm -f "$f" 2>/dev/null; continue; }
        if kill -0 "$pid" 2>/dev/null; then
          (( now - at > 600 )) || continue
        else
          (( now - at > 30 )) || continue
        fi
        rm -f "$f" 2>/dev/null
        mkdir -p "$fanotes_state_dir" 2>/dev/null && echo "1 $now" > "$fanotes_state_dir/display-failed" 2>/dev/null
        want=x11
      done
    fi
  fi
  echo "$want"
}
fanotes_display="$(fanotes_pick_display "$@" 2>/dev/null || echo x11)"
fanotes_trial_file="$fanotes_state_dir/display-trial.$$"
case "$fanotes_display" in
  headless|cli) exec "/opt/fanotes/fanotes" ${extra_args[@]+"${extra_args[@]}"} "$@" ;;
  wayland)
    if mkdir -p "$fanotes_state_dir" 2>/dev/null && echo "wayland $$ $(date +%s)" > "$fanotes_trial_file" 2>/dev/null; then
      fanotes_rc=0
      export ELECTRON_OZONE_PLATFORM_HINT=wayland FANOTES_DISPLAY_APPLIED=1 FANOTES_TRIAL_FILE="$fanotes_trial_file"
      "/opt/fanotes/fanotes" --ozone-platform=wayland --ozone-platform-hint=wayland ${extra_args[@]+"${extra_args[@]}"} "$@" <&0 &
      fanotes_child=$!
      trap 'kill -TERM "$fanotes_child" 2>/dev/null' TERM INT HUP
      while true; do
        wait "$fanotes_child" && fanotes_rc=0 || fanotes_rc=$?
        kill -0 "$fanotes_child" 2>/dev/null || break
      done
      trap - TERM INT HUP
      if [[ -f "$fanotes_trial_file" ]]; then
        # The window never showed. A crash or abort means native Wayland does not work here: remember it and start again on X11.
        fanotes_gaveup=0
        grep -q '^gaveup' "$fanotes_trial_file" 2>/dev/null && fanotes_gaveup=1
        rm -f "$fanotes_trial_file"
        if [[ "$fanotes_gaveup" == 1 ]] || (( (fanotes_rc >= 1 && fanotes_rc <= 127) || fanotes_rc == 133 || fanotes_rc == 134 || fanotes_rc == 139 )); then
          echo "1 $(date +%s)" > "$fanotes_state_dir/display-failed" 2>/dev/null || true
          echo "FaNotes: the native Wayland start failed (exit $fanotes_rc); starting on X11. Set FANOTES_OZONE_PLATFORM=wayland to try again." >&2
          export ELECTRON_OZONE_PLATFORM_HINT=x11 FANOTES_DISPLAY_APPLIED=1
          unset FANOTES_TRIAL_FILE
          exec "/opt/fanotes/fanotes" --ozone-platform=x11 --ozone-platform-hint=x11 ${extra_args[@]+"${extra_args[@]}"} "$@"
        fi
      fi
      exit "$fanotes_rc"
    fi
    export ELECTRON_OZONE_PLATFORM_HINT=wayland FANOTES_DISPLAY_APPLIED=1
    exec "/opt/fanotes/fanotes" --ozone-platform=wayland --ozone-platform-hint=wayland ${extra_args[@]+"${extra_args[@]}"} "$@" ;;
  *)
    export ELECTRON_OZONE_PLATFORM_HINT=x11 FANOTES_DISPLAY_APPLIED=1
    exec "/opt/fanotes/fanotes" --ozone-platform=x11 --ozone-platform-hint=x11 ${extra_args[@]+"${extra_args[@]}"} "$@" ;;
esac
# --- end of the display mode launcher ---
