import type { AddonBlockEvents } from '../../components/addons/AddonBlocks'

type PanelEventsRuntime = {
  panelAction: (addonId: string, panelId: string, actionId: string, itemId: string | undefined, values: Record<string, unknown>) => void
  panelInput: (addonId: string, panelId: string, inputId: string, value: unknown) => void
}

/**
 * Wires a rendered add-on panel to its runtime. `latest` always holds the newest input values: pressing Enter in a
 * text input commits the value and fires `submit:<id>` in the same tick, before React re-rendered with the new state.
 * Sending the render-time snapshot would make the worker overwrite the value it just received with the old one.
 */
export const createPanelEvents = (
  runtime: PanelEventsRuntime,
  addonId: string,
  panelId: string,
  latest: { current: Record<string, unknown> },
): { events: AddonBlockEvents; setValue: (id: string, value: unknown) => Record<string, unknown> } => ({
  events: {
    onAction: (actionId, itemId) => runtime.panelAction(addonId, panelId, actionId, itemId, latest.current),
    onInput: (inputId, value) => runtime.panelInput(addonId, panelId, inputId, value),
  },
  setValue: (id, value) => {
    latest.current = { ...latest.current, [id]: value }
    return latest.current
  },
})
