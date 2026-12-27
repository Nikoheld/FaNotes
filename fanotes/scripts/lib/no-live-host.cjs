// The live host does not resolve for the app under test: neither in its windows (LIVE_HOST_BLOCK, a launch argument) nor in
// Node's own fetch in the main process (blockLiveHost, called by electron-test-stub.cjs). A check that wants its own answers
// takes routeSyncTo or startSyncFront of desktop-flow.mjs.
const LIVE_HOST = 'fanotes.fasrv.ch'
const LIVE_HOST_BLOCK = `--host-resolver-rules=MAP ${LIVE_HOST} ~NOTFOUND`

const blockLiveHost = () => {
  const dns = require('node:dns')
  const lookup = dns.lookup
  dns.lookup = (host, ...rest) => {
    if (String(host).toLowerCase().replace(/\.$/u, '') !== LIVE_HOST) return lookup(host, ...rest)
    const answer = rest.at(-1)
    process.nextTick(() => answer(Object.assign(new Error(`getaddrinfo ENOTFOUND ${LIVE_HOST} (blocked in tests)`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: LIVE_HOST })))
    return {}
  }
}

/** The arguments of a launch: blocked, unless the check maps the host itself or asks for the live one. */
const withLiveHostBlocked = (args, liveHost = false) => liveHost || args.some((arg) => String(arg).startsWith('--host-resolver-rules')) ? args : [LIVE_HOST_BLOCK, ...args]

module.exports = { LIVE_HOST, LIVE_HOST_BLOCK, blockLiveHost, withLiveHostBlocked }
