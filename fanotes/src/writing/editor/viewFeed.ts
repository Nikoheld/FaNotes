// What the window shows of the text model. The model takes every key at once; while keys come in, the window
// follows at most once per frame. An update of the window for every key let React stop with "maximum update depth"
// after about 50 keys without a pause (a held key, a busy computer), in the middle of the key's handler: the
// letter was lost.

export type FeedSource<T> = { state: T; subscribe(listener: () => void): () => void }
export type FeedClock = {
  /** Runs once before the next picture; returns how to call it off. */
  frame(run: () => void): () => void
  /** Runs once after what is already waiting (the window's own follow-up updates). */
  after(run: () => void): void
}

/** A window that is hidden or minimised draws nothing: there the update comes with the timer. */
const HIDDEN_MS = 250

export const browserClock = (): FeedClock => ({
  frame: (run) => {
    const cancel = () => { cancelAnimationFrame(frame); clearTimeout(timer) }
    const once = () => { cancel(); run() }
    const frame = requestAnimationFrame(once)
    const timer = setTimeout(once, HIDDEN_MS)
    return cancel
  },
  after: (run) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => { channel.port1.close(); run() }
    channel.port2.postMessage(0)
  },
})

/** Runs what was asked for last, at most once per frame. */
export class FrameQueue {
  private callOff: (() => void) | null = null
  private run: (() => void) | null = null
  private settling = false

  constructor(private clock: FeedClock = browserClock()) {}

  get waiting() { return this.callOff !== null }

  ask(run: () => void) {
    this.run = run
    if (this.callOff) return
    this.callOff = this.clock.frame(() => {
      this.callOff = null
      const next = this.run
      if (!next) return
      // The window's own follow-up to the last update comes first, so updates never pile up.
      if (this.settling) { this.ask(next); return }
      this.settling = true
      this.clock.after(() => { this.settling = false })
      this.run = null
      next()
    })
  }

  cancel() {
    this.callOff?.()
    this.callOff = null
    this.run = null
  }
}

export class ViewFeed<T> {
  private shown: T
  private listeners = new Set<() => void>()
  private stop: (() => void) | null = null
  private queue: FrameQueue
  private depth = 0

  constructor(private source: FeedSource<T>, clock?: FeedClock) {
    this.shown = source.state
    this.queue = new FrameQueue(clock)
  }

  /** For useSyncExternalStore. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (!this.stop) {
      this.stop = this.source.subscribe(() => { if (this.depth) this.queue.ask(() => this.flush()); else this.flush() })
      this.shown = this.source.state
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size) return
      this.stop?.()
      this.stop = null
      this.queue.cancel()
    }
  }
  snapshot = () => this.shown

  /** The window is behind the text. */
  get waiting() { return this.queue.waiting }

  /** Changes made inside `work` (a key, a paste, a composition) reach the window with the next frame. */
  typing<R>(work: () => R): R {
    this.depth += 1
    try { return work() } finally { this.depth -= 1 }
  }

  /** The window shows the text as it is now. */
  flush() {
    this.queue.cancel()
    if (this.shown === this.source.state) return
    this.shown = this.source.state
    for (const listener of [...this.listeners]) listener()
  }
}
