import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptBugReportPayload, scrubReportNoteId } from './bug-report-api.mjs'

const report = (events) => acceptBugReportPayload({ description: 'Absturz', events, version: '1', platform: 'linux' })

test('raw vault paths and raw messages are scrubbed on the server too (P1)', () => {
  const accepted = report([{
    at: 1,
    kind: 'error',
    noteId: 'Schule/Geheim/Tagebuch.md',
    message: "Error invoking remote method 'vault:read': Error: ENOENT /home/anna/Notizen/Schule/Geheim/Tagebuch.md for „Mein Tagebuch“ from 192.168.1.20 token=abc123",
  }])
  assert.equal(accepted.ok, true)
  const [event] = accepted.report.events
  assert.match(event.noteId, /^n-[0-9a-f]{12}$/u)
  const json = JSON.stringify(accepted.report)
  for (const leak of ['Tagebuch', 'Geheim', '/home/anna', '192.168', 'abc123', 'vault:read']) assert.ok(!json.includes(leak), `report must not contain ${leak}`)
})

test('an already hashed note id is kept, and equal paths still group', () => {
  assert.equal(scrubReportNoteId('n-1a2b3c4d5e6f'), 'n-1a2b3c4d5e6f', 'a keyed id from the app passes untouched')
  // N1-AD10: an old short unkeyed hash or a raw path is re-keyed with a per-process secret; the unkeyed djb2 of a guessed path no longer matches.
  const djb2 = (value) => { let hash = 5381; for (let i = 0; i < value.length; i += 1) hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0; return (hash >>> 0).toString(16) }
  assert.notEqual(scrubReportNoteId('Physik.md'), `n-${djb2('Physik.md')}`)
  assert.match(scrubReportNoteId('n-1a2b3c'), /^n-[0-9a-f]{12}$/u, 'an old unkeyed id is still accepted')
  assert.equal(scrubReportNoteId('Physik.md'), scrubReportNoteId('Physik.md'))
  assert.notEqual(scrubReportNoteId('Physik.md'), scrubReportNoteId('Chemie.md'))
  assert.equal(report([{ at: 1, kind: 'note', noteId: 'n-zzzz' }]).report.events[0].noteId, scrubReportNoteId('n-zzzz'))
})

test('events without a note id or message stay without them', () => {
  const [event] = report([{ at: 1, kind: 'pen', x: 0.5, y: 0.25 }]).report.events
  assert.equal(event.noteId, undefined)
  assert.equal(event.message, undefined)
  assert.equal(event.x, 0.5)
})

test('N1-SA2: a server fault answers 500 with a generic message; validation errors keep theirs', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createServer } = await import('node:http')
  const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'sa2-'))
  const blocker = join(scratch, 'not-a-directory')
  writeFileSync(blocker, 'x')
  // The report directory sits below a regular file: the write fails with ENOTDIR and a path in its message.
  process.env.FANOTES_BUG_REPORT_DIR = join(blocker, 'reports')
  process.env.FANOTES_SEND_DATA_DIR = join(blocker, 'send')
  const { handleBugReportRequest } = await import('./bug-report-api.mjs?sa2')
  const { handleSendDataRequest } = await import('./send-data-api.mjs?sa2')
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (await handleBugReportRequest(request, response, url)) return
    if (await handleSendDataRequest(request, response, url)) return
    response.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const originalError = console.error
  console.error = () => {}
  try {
    const bugPath = '/api/v1/bug-report'
    const post = async (path, body) => {
      const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
      return { status: response.status, text: await response.text() }
    }
    const fault = await post(bugPath, JSON.stringify({ description: 'Absturz', events: [{ at: 1, kind: 'error', message: 'x' }], version: '1', platform: 'linux' }))
    assert.equal(fault.status, 500, fault.text)
    for (const leak of ['ENOTDIR', 'not-a-directory', scratch, 'mkdir']) assert.ok(!fault.text.includes(leak), `response must not contain ${leak}`)
    const invalid = await post(bugPath, '{broken')
    assert.equal(invalid.status, 400)
    assert.match(invalid.text, /Ungültiges JSON/u)
    const sendFault = await post('/api/v1/send-data', JSON.stringify({
      kind: 'send-data',
      logs: [{ at: 1, kind: 'app', message: 'session-start', platform: 'linux' }],
      nutzerdaten: { version: '2026.8.50', platform: 'linux', theme: 'dark', hasOpenNote: true },
      linux: { platform: 'linux', ozone: 'x11', env: { XDG_CURRENT_DESKTOP: 'Hyprland' } },
    }))
    assert.equal(sendFault.status, 500, sendFault.text)
    for (const leak of ['ENOTDIR', 'not-a-directory', scratch]) assert.ok(!sendFault.text.includes(leak), `send-data response must not contain ${leak}`)
  } finally {
    console.error = originalError
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('N1-SA2: publicFailure keeps deliberate messages and hides everything else', async () => {
  const { publicFailure, GENERIC_SERVER_ERROR } = await import('./public-error.mjs')
  const originalError = console.error
  console.error = () => {}
  try {
    assert.deepEqual(publicFailure(Object.assign(new Error('Ungültiges JSON.'), { status: 400 })), { status: 400, message: 'Ungültiges JSON.' })
    assert.deepEqual(publicFailure(Object.assign(new Error('Unbekanntes Statistikereignis.'), { statusCode: 415 })), { status: 415, message: 'Unbekanntes Statistikereignis.' })
    const errno = Object.assign(new Error("ENOENT: no such file or directory, open '/var/lib/fanotes-x/secret.json'"), { code: 'ENOENT' })
    assert.deepEqual(publicFailure(errno), { status: 500, message: GENERIC_SERVER_ERROR })
    assert.deepEqual(publicFailure(new SyntaxError('Unexpected token')), { status: 500, message: GENERIC_SERVER_ERROR })
    assert.deepEqual(publicFailure(Object.assign(new Error('boom'), { status: 'x' })), { status: 500, message: GENERIC_SERVER_ERROR })
  } finally {
    console.error = originalError
  }
})
