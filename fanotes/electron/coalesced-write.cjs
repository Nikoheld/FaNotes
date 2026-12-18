'use strict'

// Writes of derived data (the file-tree cache) that are asked for far more often than they change or matter. A request
// stores how to build the file and returns at once; the file is built and written at most once per `minIntervalMs`
// (the first one right away, later ones at the end of the interval) and not at all when its body did not change.
// Building (JSON.stringify of a large tree) happens when the write is due, never per request.

function createCoalescedWriter({ minIntervalMs, write, now = Date.now, setTimerFn = setTimeout, clearTimerFn = clearTimeout, onError = () => undefined }) {
  const states = new Map()

  const stateOf = (key) => {
    let state = states.get(key)
    if (!state) states.set(key, state = { lastWriteAt: -Infinity, lastBody: null, produce: null, timer: null, running: Promise.resolve() })
    return state
  }

  const run = (key, state) => {
    state.timer = null
    const produce = state.produce
    state.produce = null
    if (!produce) return state.running
    state.running = state.running.catch(() => undefined).then(async () => {
      try {
        const built = produce()
        if (built.body === state.lastBody) return
        await write(key, built.text)
        state.lastBody = built.body
        state.lastWriteAt = now()
      } catch (error) {
        onError(error)
      }
    })
    return state.running
  }

  return {
    /** `produce()` returns `{ body, text }`: `body` decides whether anything changed, `text` is the file. */
    request(key, produce) {
      const state = stateOf(key)
      state.produce = produce
      if (state.timer !== null) return
      const wait = Math.max(0, state.lastWriteAt + minIntervalMs - now())
      state.timer = setTimerFn(() => { void run(key, state) }, wait)
      state.timer?.unref?.()
    },
    /** Forgets what is waiting and resolves when a write already running ended (an app-data reset). */
    async drop() {
      for (const state of states.values()) {
        if (state.timer !== null) clearTimerFn(state.timer)
        state.timer = null
        state.produce = null
      }
      await Promise.allSettled([...states.values()].map((state) => state.running))
    },
    /** Forgets what is waiting for one key and what was written last, so the next request writes again (the file was removed). */
    discard(key) {
      const state = states.get(key)
      if (!state) return
      if (state.timer !== null) clearTimerFn(state.timer)
      state.timer = null
      state.produce = null
      state.lastBody = null
    },
    /** Writes everything that is waiting now (quit). */
    async flushAll() {
      await Promise.allSettled([...states.keys()].map((key) => this.flush(key)))
    },
    /** Writes what is waiting now (tests, quit). */
    async flush(key) {
      const state = states.get(key)
      if (!state) return
      if (state.timer !== null) clearTimerFn(state.timer)
      await run(key, state)
    },
  }
}

module.exports = { createCoalescedWriter }
