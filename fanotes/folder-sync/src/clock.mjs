const DAY_MS = 24 * 60 * 60_000
const SAVE_MS = 10 * 60_000
const FILE = 'clock.json'

/**
 * Whether the clock can be believed for something that is decided by age. A jump forward of more than a day (a wrong
 * time server, an empty battery, or just a service that was off for that long) starts a new trial: only after the time
 * went on for a day without another jump is anything old enough to be removed.
 */
export const createClock = ({ readJson, writeJson, now = () => Date.now(), holdMs = DAY_MS }) => {
  const stored = readJson(FILE)
  const state = { last: Number(stored?.last) || 0, since: Number(stored?.since) || Infinity }
  let saved = 0
  return {
    tick() {
      const at = now()
      const jumped = !Number.isFinite(state.since) || at - state.last > DAY_MS || at < state.last - 60 * 60_000 || at < state.since
      if (jumped) state.since = at
      state.last = jumped ? at : Math.max(state.last, at)
      if (jumped || Math.abs(at - saved) >= SAVE_MS) {
        writeJson(FILE, { last: state.last, since: state.since })
        saved = at
      }
    },
    isTrusted: () => now() - state.since >= holdMs,
  }
}
