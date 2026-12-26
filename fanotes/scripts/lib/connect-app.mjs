// Attaches Playwright to a running app (Electron with --remote-debugging-port). One attempt: throws when nobody listens yet or
// the attempt fails, so the caller's loop decides how long to go on.
//
// Attached while the window is just changing from its empty start page to index.html, Playwright misses the message about that
// change and waits for it until its limit (30 s), though the app has long been ready: that was about every third launch here. So this
// first waits until every page has loaded, which the list of pages tells without attaching: until then a page has no title.
const PAGES_WAIT_MS = 3_000
// Short at first, since a missed message never comes; then longer, for a computer that is really that slow.
const LIMITS_MS = [5_000, 10_000, 20_000, 30_000]
const failures = new Map()

export const connectApp = async (chromium, port, { pagesWaitMs = PAGES_WAIT_MS, limitsMs = LIMITS_MS } = {}) => {
  const url = `http://127.0.0.1:${port}`
  const givesUp = Date.now() + pagesWaitMs
  for (;;) {
    const response = await fetch(`${url}/json/list`, { signal: AbortSignal.timeout(limitsMs[0]) })
    const pages = (await response.json()).filter((target) => target.type === 'page')
    // A page without any title would never get through: after the wait it is tried anyway.
    if ((pages.length > 0 && pages.every((page) => page.title)) || Date.now() >= givesUp) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const failed = failures.get(port) ?? 0
  const timeout = limitsMs[Math.min(failed, limitsMs.length - 1)]
  const startedAt = Date.now()
  try {
    const browser = await chromium.connectOverCDP(url, { timeout })
    failures.delete(port)
    return browser
  } catch (error) {
    failures.set(port, failed + 1)
    console.error(`connect: attempt ${failed + 1} on port ${port} failed after ${Date.now() - startedAt} ms (limit ${timeout} ms): ${String(error.message).split('\n')[0].slice(0, 160)}`)
    throw error
  }
}
