# FaNotes on Hyprland

What is supported, what FaNotes does by itself, the window rules worth having, and how to test. Checked against Hyprland 0.57.2 and Electron 43 (Chromium 150).

## Display system: Wayland or X11

FaNotes can run as a native Wayland client or through XWayland (X11). Chromium chooses this before any JavaScript runs, so the choice is made by the launcher (`AppRun` of the AppImage, `/usr/bin/fanotes` of the Arch package; one generated script, `electron/display-mode.cjs`). A start without the launcher (`electron .`, a bare binary) restarts once with the right flags.

| Setting (Settings > Darstellung > Anzeigesystem) | What starts |
| --- | --- |
| Automatisch (default) | Hyprland without a pen: **Wayland**. Hyprland with a pen or tablet found in `/proc/bus/input/devices`: **X11**, until pen input on Wayland is confirmed on real hardware (one constant, `AUTO_HYPRLAND_WITH_PEN` in `display-mode.cjs`). GNOME, KDE, Sway and every X11 session: X11, as before. |
| Wayland | Wayland on any Wayland session. |
| X11 | XWayland. |

Overrides, strongest first: a `--ozone-platform=...` on the command line, `FANOTES_OZONE_PLATFORM=x11|wayland|auto`, the setting. `--ozone-platform=headless` (the background updater) is never touched.

**It cannot lock you out.** A native Wayland start is a trial until the page of its main window has loaded or the window has been painted (a window that the compositor has not mapped yet, on a hidden special workspace or a locked session, counts as working: FaNotes never restarts under a person who can already be using it). If the process dies, never creates a window within 25 s, or loses its GPU process before that, the launcher that is still waiting starts X11 itself and writes `display-failed` (the app gives up with exit code 75; the AppImage's mount may be gone by the time a self-restart would run, so the app never restarts itself under the launcher). A start without the launcher (`electron .`) restarts itself. The next starts stay on X11 until the Electron version changes or you choose a mode again (the setting card then offers "Wayland erneut versuchen"). `FANOTES_OZONE_PLATFORM=wayland` tries again for one start and falls back again if it still fails.

Several starts at the same time (three `.md` files opened from a file manager) never disturb each other: every launcher writes its own `display-trial.<pid>`, and only the instance that holds the single-instance lock settles it. A trial of a start that ended less than 30 s ago is no failure. Pen detection is one rule in JS and bash (`PEN_DEVICE_PATTERN`/`NOT_A_PEN_PATTERN` in `display-mode.cjs`): touchpads, mice, keyboards and the "Tablet Mode Switch" of a convertible are no pen. If the start command names `--ozone-platform` (a desktop entry, an alias), it decides, and the settings card says so.

State files, in `~/.config/FaNotes/`: `display-mode` (auto, x11 or wayland), `display-trial.<pid>` (only while that Wayland start is unconfirmed), `display-failed`.

### Why X11 was the default, and what changed

Git history: `ee22a43a4` and `c50cb689d` (2026-08-17/18) moved Linux to X11 "so pen and trackpad share one seat" after native Wayland left the trackpad dead after pen use and gave ghost lines. Since then nothing re-tested Wayland. Chromium 150 (Electron 43) implements `zwp_tablet_v2` (pressure, tilt, eraser, proximity, buttons), `wp_fractional_scale_v1`, `wp_viewporter`, `wp_cursor_shape_v1`, `zwp_text_input_v3`, `zwp_pointer_gestures_v1`, `xdg_toplevel_drag_v1`, `xdg_activation_v1` and primary selection. On the X11 side the problem is structural: XWayland windows are scaled by the compositor (soft at 1.25 / 1.5 / 1.6, see below), clipboard and drag and drop pass through an X11 bridge, the compositor cannot tell an XWayland window it is hidden, and the old workaround `force_zero_scaling` makes every X11 app render unscaled.

What is proven and what is not: see "Measured" below. Pen pressure, tilt, eraser and palm on a real Wayland session **could not be simulated** (a headless compositor has no tablet device). That is why the default for a pen laptop is still X11 and Wayland is one click away.

### Scale

* Wayland: nothing to configure. Chromium scales through fractional-scale and viewporter; the window follows the monitor it is on (two monitors with different scale: the window re-renders when it moves).
* X11 (XWayland) on a scaled monitor: Hyprland upscales the window (soft). `xwayland { force_zero_scaling = true }` makes it sharp, and FaNotes then renders at the focused monitor's scale itself (`hyprctl -j monitors`, override `FANOTES_DEVICE_SCALE`). FaNotes asks the running Hyprland (`hyprctl -j getoption xwayland:force_zero_scaling`), so it also works with `hyprland.lua` (Hyprland 0.55+), with `require`d Lua modules and with `hyprctl keyword`. The settings card shows the line once, with a copy button, when it would help.

```lua
-- hyprland.lua
hl.config({ xwayland = { force_zero_scaling = true } })
```

```ini
# hyprland.conf (before 0.55)
xwayland {
  force_zero_scaling = true
}
```

## Window rules

All FaNotes windows have the class (Wayland app id) `fanotes`. The book pop-out is titled `Buch` (German), `Book`, `Livre` or `Libro`. FaNotes has no title bar of its own on Linux (the compositor owns the frame), so there are no minimise or maximise buttons to hide.

In a Hyprland session the window minimum is **560x420** and the page follows it (elsewhere 940x640), so a half or a quarter tile of a 1080p screen shows the whole app, status bar included.

Syntax for Hyprland 0.55 and newer (`hyprland.lua`; checked with `Hyprland --verify-config` on 0.57.2):

```lua
-- The book pop-out floats, centred, next to your notes. Remove this rule to tile it instead.
hl.window_rule({
  name   = "fanotes-book-popout",
  match  = { class = "^fanotes$", title = "^(Buch|Book|Livre|Libro)$" },
  float  = true,
  center = true,
  size   = { 980, 1000 },
})
-- No rounded corners on tiles, so the corners of the note canvas stay square.
hl.window_rule({
  name     = "fanotes-square-tiles",
  match    = { class = "^fanotes$", float = false },
  rounding = 0,
})
```

Syntax for Hyprland 0.53 to 0.54 (`hyprland.conf`, taken from the 0.54 wiki; not run here):

```ini
windowrule = float on, center on, size 980 1000, match:class ^fanotes$, match:title ^(Buch|Book|Livre|Libro)$
windowrule = rounding 0, match:class ^fanotes$, match:float false
```

Older than that used `windowrulev2 = float, class:^(fanotes)$, title:^(Buch)$`.

Static rules (`float`, `center`, `size`) are read once when the window opens. They cannot react to a title that changes later.

Other settings that interact with FaNotes:

* `input:follow_mouse = 1` (the default): moving the pointer onto another tile blurs FaNotes. Open menus (pen quick menu, picture menu) close then, by design. Use `follow_mouse = 2` or `3` if you write on one tile and read on another.
* Pen near a tile edge: with `follow_mouse = 1` a pen hovering over a neighbouring tile moves the focus. `input:float_switch_override_focus` and `follow_mouse = 3` avoid that.
* `misc:vrr` and tearing are not used by FaNotes.

## Environment

| Variable | Effect |
| --- | --- |
| `FANOTES_OZONE_PLATFORM=x11\|wayland\|auto` | Display system for this start. |
| `FANOTES_DEVICE_SCALE=1.5` | X11 with `force_zero_scaling`: scale to render at. |
| `FANOTES_HYPRLAND_CONFIG=/path` | Where to look for `force_zero_scaling` when `hyprctl` is not available. |
| `FANOTES_ENABLE_VULKAN=1` | Allow Vulkan on Wayland (off by default; Chromium uses GL/EGL). |
| `FANOTES_ALLOW_NO_SANDBOX=1` | Only if the AppArmor user-namespace restriction blocks the Chromium sandbox. |

## Measured (headless wlroots/sway, software rendering, Electron 43)

This host has no GPU access, so Hyprland itself cannot start here (its backend needs a DRM render node). The runs used an Arch Linux userspace in an unprivileged namespace with `sway` on wlroots' headless backend and the pixman renderer, which implements the same Wayland protocols FaNotes uses (fractional scale, viewporter, xdg-decoration, text-input-v3, tablet-v2 interface). Anything that depends on Hyprland's own behaviour (its window rules, `force_zero_scaling`, its server-side decoration answer) is argued from its documentation and marked as such in the pull request.

* Sharpness (Laplacian standard deviation of a text crop; higher is sharper): X11 / Wayland at scale 1.25: 279 / 438, 1.5: 220 / 416, 1.6: 223 / 405, 2: 456 / 419 (2 is an integer upscale on X11, which keeps edges hard). At scale 1 both are identical (377).
* A bare start of the old build on a Wayland session ended with no window at all (switches added from JavaScript reach only the GPU process); the new decision code starts correctly either way.
* A forced Wayland start that cannot connect aborts with exit 133; the launcher started X11 by itself and wrote `display-failed`.

## How to test

```sh
cd fanotes
node scripts/check-display-mode.cjs        # decision table, state files, the bash launcher incl. the fall back, Hyprland scale
node scripts/check-startup-preflight.cjs   # flags and scale switches
node scripts/gen-linux-launcher.cjs --check # packaging/fanotes-launcher.sh is current
node scripts/check-hyprland-tiling-electron.mjs   # real Electron under Xvfb: half / quarter / third tile (needs vite build)
```

On a Hyprland machine: `FANOTES_OZONE_PLATFORM=wayland fanotes`, then `hyprctl clients | grep -A12 fanotes` (`xwayland: 0` means native Wayland), `hyprctl monitors` for the scale, and draw with the pen. If anything is wrong, Settings > Darstellung > Anzeigesystem > X11.
