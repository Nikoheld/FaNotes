// When the app looks again at links that stand still or whose last edit found no connection: soon at first, then ever more
// rarely, as each look may read the note and ask the server. A change of the notes or the list starts it anew (App.tsx).
const WAIT_MINUTES = [1, 5, 15, 60]

/** `waits`: whether any share waits for something. Looks at once (after `first` ms), and again after 1, 5, 15 and then every 60 minutes. */
export const startShareLooks = ({ look, waits, first = 1_000 }: { look: () => Promise<void>; waits: () => boolean; first?: number }) => {
  let ended = false
  let timer = 0
  let rounds = 0
  const next = () => {
    if (!ended) timer = window.setTimeout(again, WAIT_MINUTES[Math.min(rounds, WAIT_MINUTES.length - 1)] * 60_000)
  }
  const run = () => {
    window.clearTimeout(timer)
    void look().catch(() => undefined).finally(() => { window.clearTimeout(timer); next() })
  }
  const again = () => {
    rounds = waits() ? rounds + 1 : 0
    if (rounds) run()
    else next()
  }
  timer = window.setTimeout(run, first)
  return {
    /** The connection is back. */
    online: () => {
      rounds = 0
      if (!ended && waits()) run()
    },
    stop: () => {
      ended = true
      window.clearTimeout(timer)
    },
  }
}
