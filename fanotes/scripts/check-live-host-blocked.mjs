// The desktop checks never reach the live host by accident: launch() blocks it for the windows, the test stub for the main
// process, and only a check that maps the host itself or asks for it gets something else. Starts no app and no browser.
//   node scripts/check-live-host-blocked.mjs
import assert from 'node:assert/strict'
import dns from 'node:dns'
import fs from 'node:fs'
import noLiveHost from './lib/no-live-host.cjs'

const { LIVE_HOST, LIVE_HOST_BLOCK, blockLiveHost, withLiveHostBlocked } = noLiveHost
const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')
assert.equal(LIVE_HOST, /SYNC_HOST = '([^']+)'/u.exec(read('../src/lib/sync/api.ts'))[1], 'the blocked host is the one the app talks to')
assert.deepEqual(withLiveHostBlocked([]), [LIVE_HOST_BLOCK])
assert.deepEqual(withLiveHostBlocked(['note.md']), [LIVE_HOST_BLOCK, 'note.md'])
const own = ['--host-resolver-rules=MAP x 127.0.0.1:1', '--ignore-certificate-errors']
assert.deepEqual(withLiveHostBlocked(own), own, 'a check with its own local server keeps its rule')
assert.deepEqual(withLiveHostBlocked([], true), [], 'only a check that asks for it gets the live host')
assert.match(read('lib/desktop-flow.mjs'), /noLiveHost\.withLiveHostBlocked\(extraArgs, liveHost\)/u, 'launch() blocks by default')
assert.match(read('electron-test-stub.cjs'), /FANOTES_TEST_LIVE_HOST !== '1'\) require\('\.\/lib\/no-live-host\.cjs'\)\.blockLiveHost\(\)/u, 'the main process too')

blockLiveHost()
await assert.rejects(new Promise((resolve, reject) => dns.lookup(LIVE_HOST, (error, address) => error ? reject(error) : resolve(address))), { code: 'ENOTFOUND' })
// Port 65533: nothing of the app answers there, should the block ever be gone.
await assert.rejects(fetch(`https://${LIVE_HOST}:65533/`), (error) => error.cause?.code === 'ENOTFOUND' && /blocked in tests/u.test(error.cause.message), 'fetch in the main process')
await new Promise((resolve, reject) => dns.lookup('localhost', (error) => error ? reject(error) : resolve()))
console.log('live host blocked in tests: ok')
