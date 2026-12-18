// /api/health reports the version of the GitHub release the download routes lead to (downloads moved to GitHub in
// #2030; the local release share is empty now, so version and windowsVersion were null). The public answer, as the
// reverse proxy gives it, stays status + version + windowsVersion only. Real server process, temp directories, a
// release list file in place of GitHub; no network use.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'health-version-'))
const PORT = 19_000 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
const dir = (name) => join(scratch, name)

const asset = (name, size = 5) => ({ name, size, digest: `sha256:${'a'.repeat(64)}` })
const release = (version) => ({
  tag_name: `v${version}`, published_at: '2026-11-29T17:00:44Z', body: '- Eins\n',
  assets: [asset(`FaNotes-${version}-x86_64.AppImage`, 7), asset(`FaNotes-${version}-x86_64.tar.gz`), asset(`FaNotes-Setup-${version}-x64.exe`), asset(`FaNotes-Portable-${version}-x64.exe`), asset('SHA256SUMS')],
})
const releasesFile = dir('github-releases.json')
mkdirSync(scratch, { recursive: true })
writeFileSync(releasesFile, JSON.stringify([release('2026.12.1-beta.11'), release('2026.11.6')]))

const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
  cwd: ROOT,
  env: {
    ...process.env,
    FANOTES_HOST: '127.0.0.1',
    FANOTES_PORT: String(PORT),
    FANOTES_PUBLIC_ORIGIN: ORIGIN,
    FANOTES_GITHUB_RELEASES_FILE: releasesFile,
    FANOTES_BACKUP_DIR: dir('backups'),
    FANOTES_BACKUP_ENROLLMENT_TOKEN_PATH: dir('missing-token'),
    FANOTES_ANALYTICS_DIR: dir('analytics'),
    FANOTES_SYNC_DIR: dir('sync'),
    FANOTES_SYNC_BACKUP_DIR: dir('sync-backups'),
    FANOTES_SHARE_DIR: dir('shares'),
    FANOTES_PROFILE_DIR: dir('profiles'),
    FANOTES_HOMEWORK_DIR: dir('homework'),
    FANOTES_BUG_REPORT_DIR: dir('bug'),
    FANOTES_SEND_DATA_DIR: dir('send'),
    FANOTES_DIAGNOSTICS_DIR: dir('diag'),
    FANOTES_REQUESTS_DIR: dir('requests'),
    FANOTES_SCHULNETZ_DIR: dir('schulnetz'),
    FANOTES_RELEASE_DIR: dir('releases'),
    FANOTES_RELEASE_STATE_DIR: dir('release-state'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
test.after(() => {
  if (child.exitCode === null) child.kill('SIGKILL')
  rmSync(scratch, { recursive: true, force: true })
})

const waitForServer = async () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`The test server ended:\n${output}`)
    try { if ((await fetch(`${ORIGIN}/api/health`)).ok) return } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`The test server did not become ready:\n${output}`)
}

test('/api/health shows the GitHub release version, publicly only status and versions', async () => {
  await waitForServer()
  const local = await (await fetch(`${ORIGIN}/api/health`)).json()
  assert.equal(local.version, '2026.11.6')
  assert.equal(local.windowsVersion, '2026.11.6')
  const viaProxy = await (await fetch(`${ORIGIN}/api/health`, { headers: { 'X-Real-IP': '203.0.113.5', 'X-Forwarded-For': '203.0.113.5' } })).json()
  assert.deepEqual(viaProxy, { status: 'ok', version: '2026.11.6', windowsVersion: '2026.11.6' })
})
