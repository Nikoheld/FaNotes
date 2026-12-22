// The install guides come with the site and equal fanotes/packaging/; a release folder that is gone, or lacks a file,
// gives the 404 page and no server fault. Real server processes, temp directories, a release list file in place of
// GitHub; no network use.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const GUIDES = { 'install-guide': 'INSTALL_ARCH.md', 'windows-guide': 'INSTALL_WINDOWS.md' }
const PACKAGES = ['appimage', 'portable', 'windows-installer', 'windows-portable', 'checksums']
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'release-guides-'))
const children = []
test.after(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  rmSync(scratch, { recursive: true, force: true })
})

/** A server whose release folder is `releases` below its own directory, made or not by `prepare`. */
const server = async (name, port, prepare = () => {}) => {
  const dir = (part) => join(scratch, name, part)
  mkdirSync(join(scratch, name), { recursive: true })
  writeFileSync(dir('github.json'), '[]')
  prepare(dir)
  const origin = `http://127.0.0.1:${port}`
  const stores = Object.fromEntries(['BACKUP', 'ANALYTICS', 'SYNC', 'SYNC_BACKUP', 'SHARE', 'PROFILE', 'HOMEWORK', 'BUG_REPORT', 'SEND_DATA', 'DIAGNOSTICS', 'REQUESTS', 'SCHULNETZ'].map((store) => [`FANOTES_${store}_DIR`, dir(store.toLowerCase())]))
  const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env, ...stores, FANOTES_HOST: '127.0.0.1', FANOTES_PORT: String(port), FANOTES_PUBLIC_ORIGIN: origin,
      FANOTES_GITHUB_RELEASES_FILE: dir('github.json'), FANOTES_BACKUP_ENROLLMENT_TOKEN_PATH: dir('missing-token'),
      FANOTES_RELEASE_DIR: dir('releases'), FANOTES_RELEASE_STATE_DIR: dir('release-state'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) break
    try { if ((await fetch(`${origin}/api/health`)).ok) return { origin, output: () => output } } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`The test server did not become ready:\n${output}`)
}
const port = 19_400 + Math.floor(Math.random() * 100) * 3

const isNotFound = async (origin, path) => {
  for (const method of ['GET', 'HEAD']) {
    const page = await fetch(`${origin}${path}`, { method, redirect: 'manual', headers: { Accept: 'text/html' } })
    assert.equal(page.status, 404, `${method} ${path}`)
    assert.match(page.headers.get('content-type'), /text\/html/u, path)
    assert.equal(await page.text(), method === 'HEAD' ? '' : readFileSync(join(ROOT, 'public', '404.html'), 'utf8'), path)
  }
}

test('the guides the site carries are those of fanotes/packaging', () => {
  for (const name of Object.values(GUIDES)) assert.ok(readFileSync(join(ROOT, 'guides', name)).equals(readFileSync(join(ROOT, '..', 'fanotes', 'packaging', name))), `copy fanotes/packaging/${name} to fanotes-site/guides/`)
})

test('both guides download without a release folder, and everything from that folder is a plain 404', async () => {
  const { origin, output } = await server('gone', port)
  for (const [kind, name] of Object.entries(GUIDES)) {
    const body = readFileSync(join(ROOT, 'guides', name))
    for (const path of [`/download/${kind}`, `/download/beta/${kind}`]) {
      for (const method of ['GET', 'HEAD']) {
        const answer = await fetch(`${origin}${path}`, { method })
        assert.equal(answer.status, 200, `${method} ${path}`)
        assert.equal(answer.headers.get('content-type'), 'text/plain; charset=utf-8')
        assert.equal(answer.headers.get('content-disposition'), `attachment; filename="${name}"`)
        assert.equal(Number(answer.headers.get('content-length')), body.length)
        assert.equal(await answer.text(), method === 'HEAD' ? '' : body.toString('utf8'))
      }
    }
  }
  for (const kind of PACKAGES) for (const path of [`/download/${kind}`, `/download/beta/${kind}`]) await isNotFound(origin, path)
  for (const path of ['/download/delta/linux-x64/2026.10.1', '/api/release', '/api/v1/updates/linux-x64?current=2026.10.1', '/api/v1/updates/windows-x64?current=2026.10.1']) await isNotFound(origin, path)
  assert.doesNotMatch(output(), /server fault|\n\s+at /u)
})

test('a folder without SHA256SUMS or without packages is a 404 too', async () => {
  const bare = await server('bare', port + 1, (dir) => mkdirSync(dir('releases')))
  const empty = await server('empty', port + 2, (dir) => { mkdirSync(dir('releases')); writeFileSync(join(dir('releases'), 'SHA256SUMS'), '') })
  for (const { origin, output } of [bare, empty]) {
    for (const kind of PACKAGES) await isNotFound(origin, `/download/${kind}`)
    assert.doesNotMatch(output(), /server fault|\n\s+at /u)
  }
})

test('a file the last listing names and the folder no longer has is a 404', async () => {
  const file = (kind) => ({ kind, label: kind, fileName: `FaNotes-2026.10.1-${kind}`, url: `/download/${kind}`, sha256: 'a'.repeat(64), sizeBytes: 1 })
  const release = (kinds) => ({ version: '2026.10.1', packages: Object.fromEntries(kinds.map((kind) => [kind, file(kind)])) })
  const { origin, output } = await server('stale', port + 3, (dir) => {
    mkdirSync(dir('release-state'))
    writeFileSync(join(dir('release-state'), '.release-list-stable.json'), JSON.stringify({ v: 1, value: { linux: release(['appimage', 'portable']), windows: null } }))
  })
  for (const kind of PACKAGES) await isNotFound(origin, `/download/${kind}`)
  assert.doesNotMatch(output(), /server fault|\n\s+at /u)
})
