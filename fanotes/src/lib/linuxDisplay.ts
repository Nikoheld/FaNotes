import type { DisplayModeState } from '../types'

export type LinuxDisplayHint = {
  /** A pen was found, the choice is "Automatisch" and X11 is running: say why. */
  penAutoNote: boolean
  /** --ozone-platform on the command line decides: the choice below does not apply. */
  startCommandDecides: boolean
  /** X11 under Hyprland on a scaled monitor without force_zero_scaling: the window is upscaled and soft. */
  zeroScalingHelp: boolean
  zeroScalingLines: Array<{ kind: 'lua' | 'conf'; text: string; label: string }>
}

/** What the "Anzeigesystem" card shows besides the choice (pure: state in, hint out). */
export const linuxDisplayHint = (state: Pick<DisplayModeState, 'active' | 'byStartCommand' | 'hyprland' | 'penPresent' | 'mode' | 'monitorScale' | 'zeroScaling'>): LinuxDisplayHint => {
  const x11 = state.active === 'x11'
  const scaled = typeof state.monitorScale === 'number' && state.monitorScale > 0 && state.monitorScale !== 1
  const zeroScalingHelp = x11 && state.hyprland && !state.zeroScaling && scaled
  return {
    startCommandDecides: Boolean(state.byStartCommand),
    penAutoNote: x11 && state.hyprland && state.penPresent && state.mode === 'auto',
    zeroScalingHelp,
    zeroScalingLines: zeroScalingHelp
      ? [
        { kind: 'lua', text: 'hl.config({ xwayland = { force_zero_scaling = true } })', label: 'Zeile für hyprland.lua kopieren' },
        { kind: 'conf', text: 'xwayland {\n  force_zero_scaling = true\n}', label: 'Zeilen für hyprland.conf kopieren' },
      ]
      : [],
  }
}
