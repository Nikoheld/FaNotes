// A check that is stopped from outside (a time limit, Ctrl+C) ends the app it started: the app runs in a process group of its own
// and stayed behind for hours otherwise.
const running = new Set()
const endAll = () => {
  for (const child of running) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    try { process.kill(-child.pid, 'SIGTERM') } catch { /* already gone */ }
  }
  running.clear()
}
let armed = false

/** `child` was started with `detached: true`: its whole group ends with this process. */
export const endWithCheck = (child) => {
  running.add(child)
  child.once('exit', () => running.delete(child))
  if (!armed) {
    armed = true
    process.once('exit', endAll)
    for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) process.once(signal, () => process.exit(code))
  }
  return child
}
