// The live host and GitHub's API do not resolve for the app under test: neither in its windows (LIVE_HOST_BLOCK, a launch
// argument) nor in Node's own fetch in the main process (blockLiveHost, called by electron-test-stub.cjs). GitHub, because an
// app that does not reach the live update feed asks api.github.com itself, and this address has only 60 such requests an hour,
// together with the live server. A check that wants its own answers takes routeSyncTo or startSyncFront of desktop-flow.mjs.
const LIVE_HOST = 'fanotes.fasrv.ch'
const GITHUB_API_HOST = 'api.github.com'
const BLOCKED = [LIVE_HOST, GITHUB_API_HOST]
const rules = (hosts) => hosts.map((host) => `MAP ${host} ~NOTFOUND`).join(', ')
const LIVE_HOST_BLOCK = `--host-resolver-rules=${rules(BLOCKED)}`

/** `liveHost`: the check asked for the live host; GitHub's API stays blocked. */
const blockLiveHost = (liveHost = false) => {
  const blocked = liveHost ? [GITHUB_API_HOST] : BLOCKED
  const dns = require('node:dns')
  const lookup = dns.lookup
  dns.lookup = (host, ...rest) => {
    const name = String(host).toLowerCase().replace(/\.$/u, '')
    if (!blocked.includes(name)) return lookup(host, ...rest)
    const answer = rest.at(-1)
    process.nextTick(() => answer(Object.assign(new Error(`getaddrinfo ENOTFOUND ${name} (blocked in tests)`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: name })))
    return {}
  }
}

/** The arguments of a launch: both blocked. A check that maps the live host itself or asks for it still gets no GitHub. */
const withLiveHostBlocked = (args, liveHost = false) => {
  const own = args.findIndex((arg) => String(arg).startsWith('--host-resolver-rules'))
  if (own === -1) return [liveHost ? `--host-resolver-rules=${rules([GITHUB_API_HOST])}` : LIVE_HOST_BLOCK, ...args]
  if (args[own].includes('MAP * ') || args[own].includes(GITHUB_API_HOST)) return args
  return args.with(own, `${args[own]}, ${rules([GITHUB_API_HOST])}`)
}

module.exports = { GITHUB_API_HOST, LIVE_HOST, LIVE_HOST_BLOCK, blockLiveHost, withLiveHostBlocked }
