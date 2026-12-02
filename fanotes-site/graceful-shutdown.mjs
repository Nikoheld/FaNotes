// Graceful stop for the HTTP server. Event streams (SSE) and long polls never end by themselves, so a bare
// `server.close()` waits until systemd gives up and sends SIGKILL (a 15 s outage, with uploads cut off).
// Order: flush state, stop accepting, drop idle sockets, give busy requests a short grace, then cut the rest.
export const createShutdown = ({
  server,
  flush = async () => {},
  release = () => {},
  graceMs = 3_000,
  hardMs = 10_000,
  flushTimeoutMs = 5_000,
  exit = (code) => process.exit(code),
  log = (message) => console.log(message),
} = {}) => {
  let started = false
  return () => {
    if (started) return
    started = true
    const hard = setTimeout(() => {
      log('Shutdown: forcing exit after the hard timeout.')
      exit(0)
    }, hardMs)
    hard.unref?.()
    let flushTimer
    const flushed = Promise.race([
      Promise.resolve().then(flush).catch(() => undefined),
      new Promise((resolveTimer) => { flushTimer = setTimeout(resolveTimer, flushTimeoutMs); flushTimer.unref?.() }),
    ])
    void flushed.finally(() => {
      clearTimeout(flushTimer)
      try { release() } catch { /* best effort */ }
      server.close(() => {
        clearTimeout(hard)
        exit(0)
      })
      server.closeIdleConnections?.()
      const cut = setTimeout(() => server.closeAllConnections?.(), graceMs)
      cut.unref?.()
    })
  }
}
