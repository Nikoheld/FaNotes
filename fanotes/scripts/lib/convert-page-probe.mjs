// Browser-side probes for the "convert whole page" checks.

/** Installs a main-thread gap monitor (the longest time the event loop was blocked) in the page. */
export const installBlockMonitor = (page) => page.evaluate(() => {
  const state = { gaps: [], longtasks: [], max: 0, running: true, started: performance.now() }
  window.__convertMonitor = state
  const channel = new MessageChannel()
  let last = performance.now()
  channel.port1.onmessage = () => {
    const now = performance.now()
    const gap = now - last
    if (gap > state.max) state.max = gap
    if (gap > 50) state.gaps.push([Math.round(now - state.started), Math.round(gap)])
    last = now
    if (state.running) setTimeout(() => channel.port2.postMessage(0), 4)
  }
  channel.port2.postMessage(0)
  state.loaf = []
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration < 100) continue
        state.loaf.push({ at: Math.round(entry.startTime - state.started), ms: Math.round(entry.duration), blocking: Math.round(entry.blockingDuration ?? 0), render: Math.round((entry.renderStart ? entry.styleAndLayoutStart - entry.renderStart : 0) || 0), scripts: (entry.scripts ?? []).slice(0, 4).map((script) => `${script.invoker || ''} ${String(script.sourceURL).split('/').pop()}:${script.sourceFunctionName || '?'} ${Math.round(script.duration)}ms`) })
      }
    }).observe({ type: 'long-animation-frame', buffered: false })
  } catch { /* long-animation-frame unsupported */ }
  try {
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) state.longtasks.push([Math.round(entry.startTime - state.started), Math.round(entry.duration)]) }).observe({ type: 'longtask', buffered: false })
  } catch { /* longtask unsupported */ }
  return true
})

export const resetBlockMonitor = (page) => page.evaluate(() => { const s = window.__convertMonitor; s.gaps = []; s.longtasks = []; s.loaf = []; s.max = 0; s.started = performance.now(); return true })

export const readBlockMonitor = (page) => page.evaluate(() => {
  const s = window.__convertMonitor
  const blocked = s.gaps.reduce((sum, [, gap]) => sum + (gap - 50), 0)
  const heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null
  return { max: Math.round(s.max), over50: s.gaps.length, blockedOver50: Math.round(blocked), longtasks: s.longtasks.length, longestTask: s.longtasks.reduce((m, [, d]) => Math.max(m, d), 0), loaf: s.loaf.slice(0, 6), worst: [...s.gaps].sort((a, b) => b[1] - a[1]).slice(0, 5), heapMb: heap }
})

/** Milliseconds one fixed reference loop takes here (about 25 on an idle desktop core). Lets a limit scale with a busy CI runner. */
export const referenceLoopMs = (page) => page.evaluate(() => {
  const work = () => { let x = 0; for (let i = 0; i < 4_000_000; i += 1) x += Math.sqrt(i) % 3; return x }
  work()
  const times = []
  for (let i = 0; i < 5; i += 1) { const t = performance.now(); work(); times.push(performance.now() - t) }
  times.sort((a, b) => a - b)
  return times[2]
})
