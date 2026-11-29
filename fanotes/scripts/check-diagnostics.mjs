// Opt-in diagnostics: scrubbing, payload schema, server compatibility and "nothing is sent while off".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'vite'
import { validateDiagnosticsPayload } from '../../fanotes-site/diagnostics-api.mjs'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const lib = await server.ssrLoadModule('/src/lib/diagnostics.mjs')
  const { scrubText, buildDiagnosticsPayload, dailySendDue, newInstallId, describeError, errorGroupKey, identityFromPath, hashText } = lib
  const context = identityFromPath('/home/anna/Notizen')
  assert.deepEqual(context, { vaultPath: '/home/anna/Notizen', homeDir: '/home/anna', userName: 'anna' })
  assert.equal(identityFromPath('C:\\Users\\Anna Müller\\Vault').userName, 'Anna Müller')

  // Scrubbing regression corpus: each line lists words that must never survive.
  const corpus = [
    ['Notiz „Scheidung Anwalt Müller“ konnte nicht gespeichert werden', ['Scheidung', 'Anwalt', 'Müller']],
    ['Titel "Scheidung" fehlt', ['Scheidung']],
    ["Titel 'Gehalt 2026' fehlt", ['Gehalt']],
    ['Titel «Chemo» fehlt', ['Chemo']],
    ['Titel ‚Chemo‘ fehlt', ['Chemo']],
    ['Titel “Chemo” fehlt', ['Chemo']],
    ['Privat/Krankheit/Befund.md', ['Privat', 'Krankheit', 'Befund']],
    ['Ordner Privat/Krankheit', ['Privat', 'Krankheit']],
    ['Ordner Privat\\Krankheit', ['Privat', 'Krankheit']],
    ['open C:\\Users\\Anna Müller\\Documents\\Befund Krebs.pdf failed', ['Anna', 'Müller', 'Befund', 'Krebs', 'Documents']],
    ['load %2Fhome%2Fanna%2FNotizen%2FKrankheit.md now', ['anna', 'Krankheit', 'Notizen']],
    ['load %252Fhome%252Fanna%252FKrankheit.md now', ['anna', 'Krankheit']],
    ['ENOENT: open /home/anna/Notizen/Mathe/Klausur Analysis.md', ['anna', 'Notizen', 'Mathe', 'Klausur', 'Analysis']],
    ['failed C:\\Users\\Bob\\Docs\\Geheim.pdf for anna@example.com', ['Bob', 'Geheim', 'example.com', 'anna']],
    ['GET https://user:pw@nas.privat.example.org/vault/abc?token=abc123 failed', ['user', 'pw', 'nas', 'privat', 'abc123', 'example.org']],
    ['connect 192.168.1.20:8080 refused', ['192.168', '8080']],
    ['connect [2001:db8::1]:443 refused', ['2001', 'db8']],
    ['peer fe80::1 gone and 2001:0db8:85a3:0000:0000:8a2e:0370:7334', ['fe80', '8a2e']],
    ['aws AKIAIOSFODNN7EXAMPLE used', ['AKIAIOSFODNN7EXAMPLE']],
    ['key sk-abc123def456ghi789 used', ['sk-abc123']],
    ['jwt eyJhbGciOi.eyJzdWIiOiIx.sig used', ['eyJhbGciOi', 'eyJzdWIiOiIx']],
    ['pairing code 483-921-770 shown', ['483-921-770']],
    ['password: hunter2 and more words\nnext line ok', ['hunter2', 'more words']],
    ['token = abcdef ghi', ['abcdef']],
    ['mail anna@localhost bounced', ['anna', 'localhost']],
    ['Authorization: Bearer abcdefghijklmnop1234567890', ['abcdefghijklmnop']],
    ['id 0123456789abcdef0123456789abcdef01234567', ['0123456789abcdef']],
    ['Mathe Notizen.md konnte nicht gespeichert werden', ['Mathe Notizen', '.md']],
    ['anna hat Anna gesehen', ['anna', 'Anna']],
  ]
  for (const [line, words] of corpus) {
    const clean = scrubText(line, context)
    for (const word of words) assert.ok(!clean.toLowerCase().includes(word.toLowerCase()), `"${word}" leaked from "${line}" -> "${clean}"`)
  }
  assert.ok(scrubText('x'.repeat(2000)).length <= 300)
  assert.equal(scrubText('wort '.repeat(300), {}, 1000).length, 1000 > 'wort '.repeat(300).trim().length ? 'wort '.repeat(300).trim().length : 1000, 'a custom limit applies')

  // The server scrubber is the same code (defence in depth).
  const grab = (file) => { const text = fs.readFileSync(new URL(file, import.meta.url), 'utf8'); return text.slice(text.indexOf('// scrub:begin'), text.indexOf('// scrub:end')) }
  assert.equal(grab('../src/lib/diagnostics.mjs'), grab('../../fanotes-site/diagnostics-api.mjs'), 'client and server scrub blocks are identical')

  // Errors never leave as text: class, code, bundle frames and a hash.
  const thrown = Object.assign(new TypeError('Fehler beim Öffnen von Mein Tagebuch „Scheidung“ in /home/anna/Notizen/Privat/Krankheit.md'), { code: 'ENOENT' })
  thrown.stack = 'TypeError: Fehler beim Öffnen von Mein Tagebuch\n    at open (https://app/assets/index-AbCd1234.js:10:5)\n    at file:///home/anna/Notizen/Scheidung.js:3:1\n    at run (app://x/assets/vendor-Zz99Yy88.js:200:9)'
  const described = describeError(thrown)
  assert.deepEqual({ class: described.class, code: described.code, frames: described.frames }, { class: 'TypeError', code: 'ENOENT', frames: [{ file: 'index-AbCd1234.js', line: 10, col: 5 }, { file: 'vendor-Zz99Yy88.js', line: 200, col: 9 }] })
  assert.match(described.hash, /^[0-9a-f]{12}$/u)
  assert.equal(describeError(new Error('x 12 "a"')).hash, describeError(new Error('x 99 "b"')).hash, 'digits and quoted parts do not split a group')
  assert.notEqual(hashText('a'), hashText('b'))
  assert.equal(describeError(Object.assign(new Error('x'), { name: 'AnwaltMuellerError' })).class, 'Error', 'unknown error names collapse to Error')
  assert.equal(described.msg, undefined, 'no message unless asked for')

  // A thrown error can carry a scrubbed message and up to 8 frames; ResizeObserver noise is recognised.
  const detailed = describeError(thrown, '', { withMessage: true, context })
  assert.ok(detailed.msg && detailed.msg.length <= 160, 'a short message is kept')
  for (const word of ['anna', 'Notizen', 'Scheidung', 'Krankheit', '/home']) assert.ok(!detailed.msg.includes(word), `message leaks ${word}: ${detailed.msg}`)
  assert.ok(!/\d/u.test(describeError(new Error('row 42 of 7 failed'), '', { withMessage: true }).msg), 'numbers are removed from the message')
  const deep = Object.assign(new Error('deep'), { stack: `Error: deep\n${Array.from({ length: 12 }, (_, index) => `    at f${index} (https://app/assets/index-AbCd1234.js:${index + 1}:3)`).join('\n')}` })
  assert.equal(describeError(deep).frames.length, 8, 'up to 8 frames')
  assert.deepEqual(describeError(null, 'Script error.', { at: { file: 'file:///opt/app/assets/index-AbCd1234.js', line: 7, col: 2 } }).frames, [{ file: 'index-AbCd1234.js', line: 7, col: 2 }], 'the event position stands in for a missing stack')
  assert.deepEqual(describeError(null, 'x', { at: { file: 'file:///home/anna/vault/evil.js', line: 7, col: 2 } }).frames, [], 'non-bundle files are never kept')
  assert.equal(lib.isBenignError('ResizeObserver loop completed with undelivered notifications.'), true)
  assert.equal(lib.isBenignError('ResizeObserver loop limit exceeded'), true)
  assert.equal(lib.isBenignError('TypeError: x is undefined'), false)
  const detailedPayload = buildDiagnosticsPayload({ consent: { logs: true }, installId: 'a'.repeat(32), app: {}, logs: [{ ...deep && describeError(deep, '', { withMessage: true, context }), at: 1 }], context })
  assert.equal(detailedPayload.logs[0].frames.length, 8)
  assert.equal(detailedPayload.logs[0].msg, 'deep')
  const serverSide = validateDiagnosticsPayload(JSON.parse(JSON.stringify({ ...detailedPayload, logs: [{ ...detailedPayload.logs[0], msg: 'open /home/anna/Notizen/Krankheit.md for anna@example.com 12 times' }] })))
  assert.equal(serverSide.ok, true)
  assert.equal(serverSide.record.logs[0].frames.length, 8, 'the server keeps 8 frames with columns')
  assert.equal(serverSide.record.logs[0].frames[0].col, 3)
  assert.ok(!/anna|Krankheit|example|12/u.test(serverSide.record.logs[0].msg), `the server scrubs the message again: ${serverSide.record.logs[0].msg}`)
  const crashBody = { schemaVersion: 2, kind: 'batch', installId: 'a'.repeat(32), app: {}, crashes: [{ type: 'renderer-error', process: 'renderer', ...describeError(deep, '', { withMessage: true }), reason: '', exitCode: 0, count: 1, lastAt: 1 }] }
  const crashRecord = validateDiagnosticsPayload(crashBody).record.crashes[0]
  assert.equal(crashRecord.frames.length, 8)
  assert.equal(crashRecord.msg, 'deep')

  // Payload schema.
  const installId = newInstallId()
  assert.match(installId, /^[0-9a-f]{32}$/u)
  assert.notEqual(installId, newInstallId(), 'ids are random')
  const usage = { counters: { 'tool.pen': 7, 'My Secret Note': 3, 'view.statistics': 1 }, errors: { [errorGroupKey(described)]: 2, 'Boom in /home/anna/x/y.md for anna@example.com': 5 }, perf: { startupMs: 1234 }, vault: { notes: 137, bytes: 83 * 1024 * 1024 } }
  const logs = [{ ...described, at: 1_700_000_123_456, message: 'Fehler beim Öffnen von Mein Tagebuch', level: 'error' }]
  const app = { version: '1.2.3', platform: 'linux', arch: 'x64', language: 'de' }
  const payload = buildDiagnosticsPayload({ consent: { usage: true, logs: true }, installId, app, usage, logs, context })
  assert.equal(payload.schemaVersion, 1)
  assert.deepEqual(payload.usage.counters, { 'tool.pen': 7, 'view.statistics': 1 }, 'free-form counter names are dropped')
  assert.deepEqual(Object.keys(payload.usage.errors), [errorGroupKey(described)], 'free-text error keys are dropped')
  assert.equal(payload.usage.vault.notes, 100, 'vault size is bucketed')
  assert.equal(payload.usage.vault.sizeMb, 50)
  assert.equal(payload.usage.perf.startupMs, 1200)
  assert.deepEqual(Object.keys(payload.logs[0]).sort(), ['at', 'class', 'code', 'frames', 'hash'], 'a log entry without a described message has no message field')
  const text = JSON.stringify(payload)
  for (const word of ['anna', 'Notizen', 'example.com', 'Tagebuch', 'Scheidung', 'Krankheit', 'Secret', 'Fehler beim']) assert.ok(!text.includes(word), `payload leaks ${word}`)
  assert.deepEqual(Object.keys(payload).sort(), ['app', 'installId', 'kind', 'logs', 'schemaVersion', 'sentAt', 'usage'])
  assert.equal(validateDiagnosticsPayload(JSON.parse(text)).ok, true, 'the server accepts what the client builds')

  // Consent: usage only, logs only, manual.
  const usageOnly = buildDiagnosticsPayload({ consent: { usage: true }, installId, app, usage, logs, context })
  assert.ok(usageOnly.usage && !usageOnly.logs)
  const logsOnly = buildDiagnosticsPayload({ consent: { logs: true }, installId, app, usage, logs, context })
  assert.ok(logsOnly.logs && !logsOnly.usage)
  const manual = buildDiagnosticsPayload({ consent: {}, manual: true, installId, app, logs, comment: 'Crash when mail me@x.org opens /home/anna/a.md in "Gehalt 2026" at Privat/Krankheit', context })
  assert.equal(manual.kind, 'report')
  assert.ok(!manual.usage && !/me@x\.org|anna|Gehalt|Krankheit/u.test(JSON.stringify(manual)))
  const longComment = buildDiagnosticsPayload({ consent: {}, manual: true, installId, app, logs: [], comment: `Beschreibung ${'wort '.repeat(180)}`, context })
  assert.ok(longComment.comment.length > 800, 'the comment keeps up to 1000 characters')
  assert.deepEqual(longComment.logs, [])
  assert.equal(validateDiagnosticsPayload(JSON.parse(JSON.stringify(manual))).ok, true)

  // Off means nothing: no payload, no scheduled send.
  assert.equal(buildDiagnosticsPayload({ consent: { usage: false, logs: false }, installId, app, usage, logs, context }), null)
  assert.equal(buildDiagnosticsPayload({ consent: {}, installId, app, usage, logs, context }), null)
  assert.equal(dailySendDue({ usage: false, logs: false }, 0), false)
  assert.equal(dailySendDue(undefined, 0), false)
  assert.equal(dailySendDue({ usage: true }, 0), true)
  assert.equal(dailySendDue({ usage: true }, Date.now() - 3_600_000), false, 'at most once a day')
  assert.equal(dailySendDue({ logs: true }, Date.now() - 25 * 3_600_000), true)

  // Client glue: the renderer only forwards validated-by-main events, and only for switched-on categories.
  const store = new Map()
  const sent = []
  globalThis.window = {
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    addEventListener() {},
    fanotes: { platform: 'linux', diagnostics: { record: (event) => sent.push(event), status: async () => ({ installId: 'b'.repeat(32), lastSentAt: 0 }), preview: async () => null, resetInstallId: async () => '', deleteRemote: async () => true } },
  }
  globalThis.document = { documentElement: { lang: 'de' }, addEventListener() {}, hidden: false }
  let fetches = 0
  globalThis.fetch = async () => { fetches += 1; return { ok: true } }
  const client = await server.ssrLoadModule('/src/lib/diagnosticsClient.ts')
  const { diagnosticLog } = await server.ssrLoadModule('/src/lib/bugReport.ts')
  client.configureDiagnostics({ crashes: false, errors: false, perf: false, usage: false })
  client.recordFeature('tool.pen')
  client.recordPenLatency(5)
  diagnosticLog.record({ at: Date.now(), kind: 'tool', tool: 'Eraser' })
  diagnosticLog.record({ at: Date.now(), kind: 'error', message: 'Die Notiz "Bio" konnte nicht gespeichert werden.' })
  assert.deepEqual(sent, [], 'nothing is forwarded while every category is off')
  assert.equal(fetches, 0, 'nothing is sent while off')
  client.configureDiagnostics({ crashes: false, errors: true, perf: false, usage: true })
  client.recordFeature('tool.pen'); client.recordFeature('not a valid name!')
  diagnosticLog.record({ at: Date.now(), kind: 'tool', tool: 'Eraser' })
  diagnosticLog.record({ at: Date.now(), kind: 'error', message: 'Die Notiz "Bio" konnte nicht gespeichert werden.' })
  assert.deepEqual(sent.filter((event) => event.k === 'feature').map((event) => event.name), ['tool.pen', 'tool.eraser'], 'a tool switch is counted, an invalid name is not')
  const errorEvent = sent.find((event) => event.k === 'error')
  assert.ok(errorEvent && /^[0-9a-f]{12}$/u.test(errorEvent.hash), 'an error toast becomes class + hash')
  assert.ok(!JSON.stringify(sent).includes('konnte') && !JSON.stringify(sent).includes('Bio'), 'the error text never leaves the renderer')
  assert.equal(sent.filter((event) => event.k === 'pen' || event.k === 'crash').length, 0, 'perf and crash stay off')
  assert.equal(fetches, 0, 'the renderer itself never sends automatically')
  // ResizeObserver noise is ignored everywhere; real thrown errors keep a scrubbed message and frames.
  const before = sent.length
  diagnosticLog.record({ at: Date.now(), kind: 'error', message: 'ResizeObserver loop completed with undelivered notifications.' })
  assert.equal(sent.length, before, 'the ResizeObserver warning is not captured')
  assert.equal(diagnosticLog.snapshot().filter((event) => /ResizeObserver/u.test(event.message ?? '')).length, 0, 'nor kept in the bug-report event log')
  assert.equal(await client.sendLogsNow('hi'), true, 'an explicit click sends even while off')
  assert.equal(fetches, 1)
  console.log('Diagnose-Prüfung bestanden: Bereinigung, Schema, Server-Kompatibilität, Einwilligung und "aus heisst nichts senden".')
} finally {
  await server.close()
}
