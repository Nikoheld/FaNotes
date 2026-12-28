// The desktop checks never reach the live host by accident: launch() blocks it for the windows, the test stub for the main
// process, and only a check that maps the host itself or asks for it gets something else. Starts no app and no browser.
//   node scripts/check-live-host-blocked.mjs
import assert from 'node:assert/strict'
import dns from 'node:dns'
import fs from 'node:fs'
import noLiveHost from './lib/no-live-host.cjs'

const { GITHUB_API_HOST, LIVE_HOST, LIVE_HOST_BLOCK, blockLiveHost, withLiveHostBlocked } = noLiveHost
const read = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')
assert.equal(LIVE_HOST, /SYNC_HOST = '([^']+)'/u.exec(read('../src/lib/sync/api.ts'))[1], 'the blocked host is the one the app talks to')
for (const host of [LIVE_HOST, GITHUB_API_HOST]) assert.ok(LIVE_HOST_BLOCK.includes(`MAP ${host} ~NOTFOUND`), `${host} is blocked in the windows`)
assert.ok(read('../electron/updater.cjs').includes(`'https://${GITHUB_API_HOST}/`), 'the host the updater falls back to')
assert.deepEqual(withLiveHostBlocked([]), [LIVE_HOST_BLOCK])
assert.deepEqual(withLiveHostBlocked(['note.md']), [LIVE_HOST_BLOCK, 'note.md'])
const own = ['--host-resolver-rules=MAP x 127.0.0.1:1', '--ignore-certificate-errors']
const noGithub = `MAP ${GITHUB_API_HOST} ~NOTFOUND`
assert.deepEqual(withLiveHostBlocked(own), [`${own[0]}, ${noGithub}`, own[1]], 'a check with its own local server keeps its rule, without GitHub')
const everything = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
assert.deepEqual(withLiveHostBlocked(everything), everything)
assert.deepEqual(withLiveHostBlocked([], true), [`--host-resolver-rules=${noGithub}`], 'only a check that asks for it gets the live host, and never GitHub')
for (const name of ['check-packaged-native-ocr-startup.cjs', 'check-packaged-neural-text-recognition.mjs']) assert.match(read(name), /LIVE_HOST_BLOCK/u, `${name} starts the packed app, which looks for updates`)
assert.match(read('lib/desktop-flow.mjs'), /noLiveHost\.withLiveHostBlocked\(extraArgs, liveHost\)/u, 'launch() blocks by default')
assert.match(read('electron-test-stub.cjs'), /^require\('\.\/lib\/no-live-host\.cjs'\)\.blockLiveHost\(process\.env\.FANOTES_TEST_LIVE_HOST === '1'\)$/mu, 'the main process too')

blockLiveHost()
for (const host of [LIVE_HOST, GITHUB_API_HOST]) await assert.rejects(new Promise((resolve, reject) => dns.lookup(host, (error, address) => error ? reject(error) : resolve(address))), { code: 'ENOTFOUND', hostname: host })
// Port 65533: nothing of the app answers there, should the block ever be gone.
await assert.rejects(fetch(`https://${LIVE_HOST}:65533/`), (error) => error.cause?.code === 'ENOTFOUND' && /blocked in tests/u.test(error.cause.message), 'fetch in the main process')
await new Promise((resolve, reject) => dns.lookup('localhost', (error) => error ? reject(error) : resolve()))
console.log('live host blocked in tests: ok')
