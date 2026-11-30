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
