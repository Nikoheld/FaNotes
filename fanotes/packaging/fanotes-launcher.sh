#!/bin/bash
set -euo pipefail
extra_args=()
# --- FaNotes display mode: generated from electron/display-mode.cjs, do not edit by hand ---
fanotes_state_dir="${FANOTES_CONFIG_DIR:-${XDG_CONFIG_HOME:-${HOME:-/nonexistent}/.config}/FaNotes}"
fanotes_hyprland() { [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" || "${XDG_CURRENT_DESKTOP:-}" == *[Hh]yprland* ]]; }
fanotes_pen_present() { grep -qiE '^N: Name=.*(wacom|stylus|\bpen\b|digitizer|xp-?pen|huion|gaomon|veikk|ugee|n-?trig|cintiq|intuos|tablet)' "${FANOTES_PROC_ROOT:-/proc}/bus/input/devices" 2>/dev/null; }
fanotes_state_word() { local f="$fanotes_state_dir/$1"; [[ -f "$f" && ! -L "$f" ]] && head -c 64 "$f" 2>/dev/null | head -n 1 | tr -d '\r'; }
fanotes_pick_display() {
  local arg want="" setting trial pid at now from_env=0
  for arg in "$@"; do
    case "$arg" in
      --ozone-platform=headless|--ozone-platform-hint=headless) echo headless; return ;;
      --ozone-platform=x11|--ozone-platform=wayland) echo cli; return ;;
    esac
  done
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
      trial="$(fanotes_state_word display-trial)"
      if [[ -n "$trial" ]]; then
        read -r _ pid at <<<"$trial"
        now="$(date +%s)"
        if [[ ! "$pid" =~ ^[0-9]+$ ]] || ! kill -0 "$pid" 2>/dev/null || (( now - ${at:-0} > 600 )); then
          mkdir -p "$fanotes_state_dir" 2>/dev/null && { rm -f "$fanotes_state_dir/display-trial"; echo "1 $now" > "$fanotes_state_dir/display-failed"; } 2>/dev/null
          want=x11
        fi
      fi
    fi
  fi
  echo "$want"
}
fanotes_display="$(fanotes_pick_display "$@" 2>/dev/null || echo x11)"
fanotes_trial_file="$fanotes_state_dir/display-trial"
case "$fanotes_display" in
  headless|cli) exec "/opt/fanotes/fanotes" ${extra_args[@]+"${extra_args[@]}"} "$@" ;;
  wayland)
    if mkdir -p "$fanotes_state_dir" 2>/dev/null && echo "wayland $$ $(date +%s)" > "$fanotes_trial_file" 2>/dev/null; then
      fanotes_rc=0
      export ELECTRON_OZONE_PLATFORM_HINT=wayland FANOTES_DISPLAY_APPLIED=1
      "/opt/fanotes/fanotes" --ozone-platform=wayland --ozone-platform-hint=wayland ${extra_args[@]+"${extra_args[@]}"} "$@" &
      fanotes_child=$!
      trap 'kill -TERM "$fanotes_child" 2>/dev/null' TERM INT HUP
      while true; do
        wait "$fanotes_child" && fanotes_rc=0 || fanotes_rc=$?
        kill -0 "$fanotes_child" 2>/dev/null || break
      done
      trap - TERM INT HUP
      if [[ -f "$fanotes_trial_file" ]]; then
        # The window never showed. A crash or abort means native Wayland does not work here: remember it and start again on X11.
        rm -f "$fanotes_trial_file"
        if (( (fanotes_rc >= 1 && fanotes_rc <= 127) || fanotes_rc == 133 || fanotes_rc == 134 || fanotes_rc == 139 )); then
          echo "1 $(date +%s)" > "$fanotes_state_dir/display-failed" 2>/dev/null || true
          echo "FaNotes: the native Wayland start failed (exit $fanotes_rc); starting on X11. Set FANOTES_OZONE_PLATFORM=wayland to try again." >&2
          export ELECTRON_OZONE_PLATFORM_HINT=x11 FANOTES_DISPLAY_APPLIED=1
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
