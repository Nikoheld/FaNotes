// The git that stands in front of actions/checkout (.github/actions/checkout/git): a fetch that does nothing any more is ended and the
// next try succeeds, a slow one that still runs is never ended. Real git against small local servers, no network.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tempFolders from './lib/temp-folder.cjs'

if (process.platform !== 'linux') { console.log('checkout guard: skipped (Linux only)'); process.exit(77) }
const guard = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'actions', 'checkout')
const folder = tempFolders.tempFolder('fanotes-checkout-guard-')
const QUIET = 4
const plain = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_HTTP_LOW_SPEED_LIMIT: '1000', GIT_HTTP_LOW_SPEED_TIME: '60', FANOTES_FETCH_QUIET_SECONDS: String(QUIET), FANOTES_FETCH_LOOK_SECONDS: '1' }
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete plain[name]
const guarded = { ...plain, PATH: `${guard}:${process.env.PATH}` }
const git = (cwd, ...args) => {
  const { status, stdout, stderr } = spawnSync('git', args, { cwd, env: plain, encoding: 'utf8' })
  assert.equal(status, 0, `git ${args[0]}: ${stderr}`)
  return stdout.trim()
}
/** Ends with { code, seconds, output }; `most` seconds, then code is null. */
const run = (cwd, env, args, most = 60) => new Promise((resolve) => {
  const began = Date.now()
  const child = spawn('git', args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { output += part })
  const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } }, most * 1000)
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, seconds: (Date.now() - began) / 1000, output }) })
})
const listen = (server) => new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server.address().port)) })
const clone = (name, url) => {
  const target = path.join(folder, name)
  fs.mkdirSync(target)
  git(target, 'init', '-q')
  git(target, 'remote', 'add', 'origin', url)
  return target
}

// A repository with 2 MB that do not get smaller.
const source = path.join(folder, 'source')
fs.mkdirSync(source)
git(source, 'init', '-q')
fs.writeFileSync(path.join(source, 'big.bin'), randomBytes(2 * 1024 * 1024))
git(source, 'add', '.')
git(source, '-c', 'user.name=check', '-c', 'user.email=check@example.invalid', 'commit', '-qm', 'one')
const head = git(source, 'rev-parse', 'HEAD')
// `git http-backend` behind a server that passes the pack on in small parts, with a rest between them.
const web = ({ part, rest }) => http.createServer((request, response) => {
  const url = new URL(request.url, 'http://local')
  const backend = spawn('git', ['http-backend'], { env: { ...plain, GIT_PROJECT_ROOT: folder, GIT_HTTP_EXPORT_ALL: '1', REQUEST_METHOD: request.method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), CONTENT_TYPE: request.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '', GIT_PROTOCOL: request.headers['git-protocol'] ?? '' } })
  request.pipe(backend.stdin)
  backend.stdin.on('error', () => {})
  const parts = []
  backend.stdout.on('data', (data) => parts.push(data))
  backend.on('close', async () => {
    const all = Buffer.concat(parts)
    const end = all.indexOf('\r\n\r\n')
    for (const line of all.subarray(0, end).toString().split('\r\n')) { const [name, value] = line.split(': '); if (name === 'Status') response.statusCode = Number.parseInt(value, 10); else response.setHeader(name, value) }
    const body = all.subarray(end + 4)
    for (let from = 0; from < body.length && !response.destroyed; from += part) {
      response.write(body.subarray(from, from + part))
      if (from + part < body.length) await new Promise((resolve) => { setTimeout(resolve, rest) })
    }
    response.end()
  })
})
const fetchHead = ['-c', 'protocol.version=2', 'fetch', '--no-tags', '--depth=1', 'origin', `+${head}:refs/remotes/origin/main`]
const complete = (target) => {
  git(target, 'checkout', '-q', head)
  assert.ok(fs.readFileSync(path.join(target, 'big.bin')).equals(fs.readFileSync(path.join(source, 'big.bin'))), 'the file is complete')
}

// Accepts the connection and says nothing: where the encrypted connection should begin.
const sockets = new Set()
const silent = net.createServer((socket) => { sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket)) })
const [mute, slow, quick] = [silent, web({ part: 64 * 1024, rest: 400 }), web({ part: 1 << 30, rest: 0 })]
const [mutePort, slowPort, quickPort] = [await listen(mute), await listen(slow), await listen(quick)]

const waits = async () => {
  const target = clone('waits', `https://127.0.0.1:${mutePort}/source/.git`)
  const { code, seconds } = await run(target, { ...plain, GIT_HTTP_LOW_SPEED_TIME: '3' }, fetchHead, QUIET * 3)
  assert.equal(code, null, `git alone gives up by itself after ${seconds} s: is the guard still needed?`)
  return 'git alone waits on, although GIT_HTTP_LOW_SPEED_TIME is 3 s'
}
const ends = async () => {
  const target = clone('ends', `https://127.0.0.1:${mutePort}/source/.git`)
  const { code, seconds, output } = await run(target, guarded, fetchHead)
  assert.equal(code, 124, output)
  assert.ok(seconds >= QUIET && seconds < QUIET + 8, `ended after ${seconds} s`)
  assert.match(output, /::warning::git fetch did nothing for 4 s/u)
  const left = spawnSync('pgrep', ['-f', `127.0.0.1:${mutePort}/source`], { encoding: 'utf8' }).stdout.split('\n').filter((pid) => pid && fs.existsSync(`/proc/${pid}`) && fs.readlinkSync(`/proc/${pid}/cwd`) === target)
  assert.deepEqual(left, [], 'no process of the fetch is left')
  // The next try in the same folder, as actions/checkout makes it.
  git(target, 'remote', 'set-url', 'origin', `http://127.0.0.1:${quickPort}/source/.git`)
  const again = await run(target, guarded, fetchHead)
  assert.equal(again.code, 0, again.output)
  complete(target)
  return `a fetch without an answer is ended after ${seconds.toFixed(1)} s, the next try gets everything`
}
const goesOn = async () => {
  const target = clone('slow', `http://127.0.0.1:${slowPort}/source/.git`)
  const { code, seconds, output } = await run(target, guarded, fetchHead)
  assert.equal(code, 0, output)
  assert.ok(seconds > QUIET * 2, `slow enough to tell (${seconds} s)`)
  complete(target)
  return `a slow fetch of ${seconds.toFixed(1)} s is not ended`
}
const passes = async () => {
  const target = clone('passes', `http://127.0.0.1:${quickPort}/none/.git`)
  const wrong = await run(target, guarded, fetchHead)
  assert.equal(wrong.code, 128, 'a real failure keeps its code')
  const said = await run(target, guarded, ['config', '--get', 'remote.origin.url'])
  assert.equal(said.output.trim(), `http://127.0.0.1:${quickPort}/none/.git`, 'other commands go to git unchanged')
  // GitHub writes the folder of the action with a "/./" in it. The guard has to know itself there too, or it calls itself for ever.
  const root = path.resolve(guard, '..', '..', '..')
  const link = path.join(folder, 'link')
  fs.symlinkSync(guard, link)
  for (const written of [`${root}/./.github/actions/checkout`, `${guard}/`, link]) {
    const version = await run(target, { ...guarded, PATH: `${written}:${process.env.PATH}` }, ['version'], 10)
    assert.equal(version.code, 0, `git version with ${written} first on the PATH: ${version.code === null ? 'no end after 10 s' : version.output}`)
    assert.match(version.output, /^git version /u)
  }
  return 'failures and other commands pass unchanged, however the folder is written'
}
try {
  const done = await Promise.allSettled([waits(), ends(), goesOn(), passes()])
  for (const { status, value, reason } of done) console.log(status === 'fulfilled' ? `PASS ${value}` : `FAIL ${reason.message}`)
  if (done.some(({ status }) => status === 'rejected')) process.exitCode = 1
} finally {
  for (const socket of sockets) socket.destroy()
  for (const server of [mute, slow, quick]) { server.closeAllConnections?.(); server.close() }
  tempFolders.removeFolder(folder)
}
