// Server-Backup snapshot rules against a real local server (needs clamd, qpdf, magick like check-backup-security):
//  BK1  stale unreferenced assets do not count against the 512 MB cap of the save that deletes them
//  BK3  the previous snapshot is kept as snapshot.prev.json; an empty snapshot never replaces a non-empty one
//       unless the body says allowEmpty
// Synthetic data in a temp dir only. Exit code 1 on a failed assertion.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = process.env.SITE_ROOT || fileURLToPath(new URL('..', import.meta.url))
const PORT = 18_700 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
const temporary = await fs.mkdtemp(join(process.env.TMPDIR || tmpdir(), 'fanotes-backup-snap-'))
const backupDir = join(temporary, 'backups')
const enrollmentPath = join(temporary, 'enrollment-token')
const enrollment = randomBytes(36).toString('base64url')
await fs.writeFile(enrollmentPath, enrollment, { mode: 0o600 })
const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
  cwd: ROOT,
  env: { ...process.env, FANOTES_HOST: '127.0.0.1', FANOTES_PORT: String(PORT), FANOTES_PUBLIC_ORIGIN: ORIGIN, FANOTES_BACKUP_DIR: backupDir, FANOTES_BACKUP_ENROLLMENT_TOKEN_PATH: enrollmentPath, FANOTES_ANALYTICS_DIR: join(temporary, 'analytics') },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const headersBase = { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' }
const snapshotBody = (extra = {}) => JSON.stringify({
  schemaVersion: 1, files: [], folders: [], assets: [], drawings: [], worksheets: [], settings: {}, onboardingComplete: true,
  training: { samples: [], labels: [], layouts: [] }, ...extra,
})
const note = (text) => ({ files: [{ path: 'A.md', content: text, modifiedAt: new Date().toISOString() }] })
const results = []
try {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited:\n${output}`)
    try { if ((await fetch(`${ORIGIN}/api/health`)).ok) break } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const registration = await fetch(`${ORIGIN}/api/v1/backups/register`, { method: 'POST', headers: { ...headersBase, 'X-FaNotes-Enrollment': enrollment } })
  const code = (await registration.json()).recoveryCode
  const [, id, secret] = /^fanotes1_([a-f0-9]{32})_([A-Za-z0-9_-]{43})$/u.exec(code)
  const headers = { ...headersBase, Authorization: `FaNotes ${id}.${secret}`, 'Content-Type': 'application/json' }
  const put = (body) => fetch(`${ORIGIN}/api/v1/backups/snapshot`, { method: 'PUT', headers, body })
  const vault = join(backupDir, id)

  // BK1: a stale 600 MB (sparse) asset that no snapshot references.
  const stale = join(vault, 'assets', createHash('sha256').update('stale').digest('hex'))
  await fs.writeFile(stale, '')
  if (!process.env.NO_STALE) await fs.truncate(stale, 600 * 1024 * 1024)
  const first = await put(snapshotBody(note('eins')))
  results.push(['BK1 save succeeds although stale unreferenced assets exceed the cap', first.status === 200, first.status])
  results.push(['BK1 stale asset is deleted', !(await fs.stat(stale).catch(() => null)), ''])

  // BK3: rotation and empty-overwrite refusal.
  const second = await put(snapshotBody(note('zwei')))
  results.push(['BK3 second save ok', second.status === 200, second.status])
  const prev = JSON.parse(await fs.readFile(join(vault, 'snapshot.prev.json'), 'utf8').catch(() => '{"files":[]}'))
  results.push(['BK3 previous snapshot kept', prev.files?.[0]?.content === 'eins', JSON.stringify(prev.files?.[0]?.content)])
  const empty = await put(snapshotBody())
  results.push(['BK3 empty overwrite of a non-empty backup is refused', empty.status === 409, empty.status])
  const kept = JSON.parse(await fs.readFile(join(vault, 'snapshot.json'), 'utf8').catch(() => '{"files":[]}'))
  results.push(['BK3 snapshot unchanged after the refusal', kept.files?.[0]?.content === 'zwei', ''])
  const allowed = await put(snapshotBody({ allowEmpty: true }))
  results.push(['BK3 allowEmpty replaces', allowed.status === 200, allowed.status])
  const prev2 = JSON.parse(await fs.readFile(join(vault, 'snapshot.prev.json'), 'utf8').catch(() => '{"files":[]}'))
  results.push(['BK3 last non-empty snapshot still kept as previous', prev2.files?.[0]?.content === 'zwei', ''])
  const again = await put(snapshotBody(note('drei')))
  results.push(['BK3 save after an empty one ok', again.status === 200, again.status])
} finally {
  child.kill('SIGTERM')
  await fs.rm(temporary, { recursive: true, force: true })
}
let failed = 0
for (const [name, ok, detail] of results) {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (${detail})`}`)
}
assert.equal(failed, 0, `${failed} check(s) failed`)
