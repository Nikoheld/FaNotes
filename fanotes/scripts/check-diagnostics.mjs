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
    ['mail jürg.mü@example.com bounced', ['jürg', 'mü', 'example']],
    ['mail 田中太郎@例え.jp bounced', ['田中太郎', '例え']],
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

  // The word lists of the sync and update counts are the same code, too: what the app sends the server knows.
  const words = (file) => { const text = fs.readFileSync(new URL(file, import.meta.url), 'utf8'); const block = text.slice(text.indexOf('// sync-diag:begin'), text.indexOf('// sync-diag:end')); assert.ok(block.length > 1000); return block }
  assert.equal(words('../electron/diagnostics.cjs'), words('../../fanotes-site/diagnostics-api.mjs'), 'client and server sync-diag blocks are identical')

  // Errors never leave as text: class, code, bundle frames and a hash.
  const thrown = Object.assign(new TypeError('Fehler beim Öffnen von Mein Tagebuch „Scheidung“ in /home/anna/Notizen/Privat/Krankheit.md'), { code: 'ENOENT' })
  thrown.stack = 'TypeError: Fehler beim Öffnen von Mein Tagebuch\n    at open (https://app/assets/index-AbCd1234.js:10:5)\n    at file:///home/anna/Notizen/Scheidung.js:3:1\n    at run (app://x/assets/vendor-Zz99Yy88.js:200:9)'
  const described = describeError(thrown)
  assert.deepEqual({ class: described.class, code: described.code, frames: described.frames }, { class: 'TypeError', code: 'ENOENT', frames: [{ file: 'index-AbCd1234.js', line: 10, col: 5 }, { file: 'vendor-Zz99Yy88.js', line: 200, col: 9 }] })
  assert.match(described.hash, /^[0-9a-f]{12}$/u)
  // The same place in the code, so only the text differs.
  const [first, second] = ['x 12 "a"', 'x 99 "b"'].map((text) => describeError(new Error(text)).hash)
  assert.equal(first, second, 'digits and quoted parts do not split a group')
  const at = (column) => describeError(Object.assign(new Error('x'), { stack: `Error: x\n    at a (https://app/assets/index-AbCd1234.js:3:${column})` })).hash
  assert.notEqual(at(100), at(90000), 'a minified bundle has few lines: the column tells two places apart')
  assert.notEqual(hashText('a'), hashText('b'))
  assert.equal(describeError(Object.assign(new Error('x'), { name: 'AnwaltMuellerError' })).class, 'Error', 'unknown error names collapse to Error')
  assert.equal(described.msg, undefined, 'no message unless asked for')

  // A thrown error carries its message only when it is a known fixed engine shape; everything else is dropped.
  const { safeErrorMessage } = lib
  assert.equal(safeErrorMessage("Cannot read properties of undefined (reading 'length')"), "Cannot read properties of undefined (reading 'length')")
  assert.equal(safeErrorMessage("Uncaught TypeError: Cannot read properties of null (reading 'xy')"), "Cannot read properties of null (reading 'xy')")
  assert.equal(safeErrorMessage('foo.bar is not a function'), 'foo.bar is not a function')
  assert.equal(safeErrorMessage('Maximum call stack size exceeded'), 'Maximum call stack size exceeded')
  const leaks = [
    "Cannot read properties of undefined (reading 'Mein Tagebuch Scheidung')",
    "Cannot read properties of undefined (reading '/home/anna/Notizen/Krankheit.md')",
    "Cannot read properties of undefined (reading 'anna@example.com')",
    "Cannot read properties of undefined (reading 'Schmidt2024')",
    "Cannot read properties of undefined (reading 'Anna')",
    'Die Notiz Mein Tagebuch konnte nicht gespeichert werden.',
    'Fehler beim Öffnen von Mein Tagebuch in /home/anna/Notizen/Privat/Krankheit.md',
    'ENOENT: no such file or directory, open C:\\Users\\Anna\\Befund.md',
    'Scheidung is not a function and anna@example.com',
    'Mail an anna@example.com fehlgeschlagen',
    "Cannot read properties of undefined (reading 'xy') Scheidung",
  ]
  for (const text of leaks) assert.equal(safeErrorMessage(text), '', `free text must not pass: ${text}`)
  for (const text of leaks) {
    const error = Object.assign(new TypeError(text), { stack: `TypeError: ${text}\n    at open (https://app/assets/index-AbCd1234.js:10:5)` })
    const entry = describeError(error, '', { withMessage: true, context })
    assert.equal(entry.msg, undefined, `no msg for: ${text}`)
    const whole = JSON.stringify(buildDiagnosticsPayload({ consent: { logs: true }, installId: 'a'.repeat(32), app: {}, logs: [{ ...entry, at: 1, msg: text }], context }))
    for (const word of ['Tagebuch', 'Scheidung', 'anna', 'example.com', 'Krankheit', 'Befund', 'gespeichert', 'Öffnen', 'fehlgeschlagen']) assert.ok(!whole.includes(word), `client payload leaks ${word} for: ${text}`)
    const onServer = validateDiagnosticsPayload(JSON.parse(JSON.stringify({ schemaVersion: 1, kind: 'report', installId: 'a'.repeat(32), app: {}, logs: [{ at: 1, class: 'TypeError', code: '', hash: '0123456789ab', frames: [], msg: text }] })))
    assert.equal(onServer.record.logs[0].msg, undefined, `the server drops: ${text}`)
  }
  const [titled, retitled] = ['Titel Alpha', 'Titel Beta'].map((text) => describeError(new Error(text), '', { withMessage: true }).hash)
  assert.equal(titled, retitled, 'the hash does not depend on free text')
  const framed = (text) => describeError(Object.assign(new Error(text), { stack: 'Error\n    at a (https://app/assets/index-AbCd1234.js:3:1)' })).hash
  assert.equal(framed('x1'), framed('y2'), 'with frames the hash is class + frames only')
  const safe = describeError(Object.assign(new TypeError("Cannot read properties of undefined (reading 'length')"), { stack: 'TypeError\n    at a (https://app/assets/index-AbCd1234.js:3:1)' }), '', { withMessage: true })
  assert.equal(safe.msg, "Cannot read properties of undefined (reading 'length')")
  const deep = Object.assign(new Error('deep'), { stack: `Error: deep\n${Array.from({ length: 12 }, (_, index) => `    at f${index} (https://app/assets/index-AbCd1234.js:${index + 1}:3)`).join('\n')}` })
  assert.equal(describeError(deep).frames.length, 8, 'up to 8 frames')
  assert.deepEqual(describeError(null, 'Script error.', { at: { file: 'file:///opt/app/assets/index-AbCd1234.js', line: 7, col: 2 } }).frames, [{ file: 'index-AbCd1234.js', line: 7, col: 2 }], 'the event position stands in for a missing stack')
  assert.deepEqual(describeError(null, 'x', { at: { file: 'file:///home/anna/vault/evil.js', line: 7, col: 2 } }).frames, [], 'non-bundle files are never kept')
  assert.equal(lib.isBenignError('ResizeObserver loop completed with undelivered notifications.'), true)
  assert.equal(lib.isBenignError('ResizeObserver loop limit exceeded'), true)
  assert.equal(lib.isBenignError('TypeError: x is undefined'), false)
  const detailedPayload = buildDiagnosticsPayload({ consent: { logs: true }, installId: 'a'.repeat(32), app: {}, logs: [{ ...safe, at: 1 }], context })
  assert.equal(detailedPayload.logs[0].msg, "Cannot read properties of undefined (reading 'length')")
  const manyFrames = buildDiagnosticsPayload({ consent: { logs: true }, installId: 'a'.repeat(32), app: {}, logs: [{ ...describeError(deep), at: 1 }], context })
  assert.equal(manyFrames.logs[0].frames.length, 8)
  const serverSide = validateDiagnosticsPayload(JSON.parse(JSON.stringify(manyFrames)))
  assert.equal(serverSide.ok, true)
  assert.equal(serverSide.record.logs[0].frames.length, 8, 'the server keeps 8 frames with columns')
  assert.equal(serverSide.record.logs[0].frames[0].col, 3)
  assert.equal(validateDiagnosticsPayload(JSON.parse(JSON.stringify(detailedPayload))).record.logs[0].msg, "Cannot read properties of undefined (reading 'length')")
  const grabSafe = (file) => { const text = fs.readFileSync(new URL(file, import.meta.url), 'utf8'); return text.slice(text.indexOf('// safe-message:begin'), text.indexOf('// safe-message:end')).split('\n').slice(1).join('\n') }
  assert.equal(grabSafe('../src/lib/diagnostics.mjs'), grabSafe('../../fanotes-site/diagnostics-api.mjs'), 'client and server allow-lists are identical')
  assert.equal(grabSafe('../src/lib/diagnostics.mjs').replace('export const safeErrorMessage', 'const safeErrorMessage'), grabSafe('../electron/diagnostics.cjs'), 'the main process uses the same allow-list')
  const crashBody = { schemaVersion: 2, kind: 'batch', installId: 'a'.repeat(32), app: {}, crashes: [{ type: 'renderer-error', process: 'renderer', ...describeError(deep), reason: '', exitCode: 0, count: 1, lastAt: 1 }] }
  const crashRecord = validateDiagnosticsPayload(crashBody).record.crashes[0]
  assert.equal(crashRecord.frames.length, 8)
  assert.equal(crashRecord.msg, undefined)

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
  // Note names have spaces, commas and apostrophes: no part of one leaves the device with a typed comment.
  const commentFor = (comment) => buildDiagnosticsPayload({ consent: {}, manual: true, installId, app, logs: [], comment, context }).comment
  for (const name of ['Brief an Anna Meier.md', 'Anna, Meier und ich.fanote', "Anna's Tag mit Meier.fanote", 'Anna Meier - Mai.pdf', 'Foto Anna Meier.jpg', 'Schule/Brief an Anna Meier.md', '[[Brief an Anna Meier]]']) {
    const comment = commentFor(`Das geht nicht:\n${name} stürzt ab`)
    assert.doesNotMatch(comment, /Anna|Meier/u, name)
    assert.match(comment, /^Das geht nicht:.*stürzt ab$/u, name)
    assert.equal(validateDiagnosticsPayload(buildDiagnosticsPayload({ consent: {}, manual: true, installId, app, logs: [], comment, context })).record.comment, comment, 'the site keeps what the app cleaned')
  }
  // The cut to 1000 characters comes after the names are gone, so it never leaves the start of one behind.
  assert.doesNotMatch(commentFor(`${'wort '.repeat(197)}\nBrief an Anna Meier.md`), /Anna|Brief/u)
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
  // N1-D3: an error toast reaches the diagnostics log as a hash only, never its text.
  const appSource = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(appSource, /kind === 'error'\) diagnosticLog\.record\(\{ at: Date\.now\(\), kind: 'error', message: `toast-error-\$\{sendDataBodyHash\(message\)\}` \}\)/u)
  assert.match(appSource, /if \(kind === 'error'\) void recordShownError\(rawMessage, new Error\(\)\)/u)

  // Shown errors: which of the app's sentences it was, never the sentence. Two errors differ, the same error about
  // two notes does not, in every language.
  const identity = await server.ssrLoadModule('/src/lib/errorIdentity.ts')
  const en = JSON.parse(fs.readFileSync(new URL('../resources/i18n/en.json', import.meta.url), 'utf8'))
  const index = identity.buildErrorIndex(en)
  const source = (message) => identity.sourceOfMessage(message, index)
  assert.equal(source('„Scheidung“ konnte nicht erreicht werden.'), source('„Mein Tagebuch“ konnte nicht erreicht werden.'))
  assert.equal(source('Scheidung konnte nicht erreicht werden.'), '{p1} konnte nicht erreicht werden.')
  assert.equal(source('Scheidung could not be reached.'), '{p1} konnte nicht erreicht werden.', 'the shown language does not matter')
  assert.equal(source('PDF konnte nicht geladen werden (HTTP 404).'), 'PDF konnte nicht geladen werden (HTTP {p1}).')
  assert.equal(source('Anna hat Scheidung gelesen'), '', 'free text is no sentence of the app')
  assert.equal(source('Tinte'), en.Tinte === undefined ? '' : 'Tinte')
  const whole = Object.keys(en).find((key) => key.length > 30 && /^[A-Z]/u.test(key) && !key.includes('{') && key.endsWith('.'))
  assert.equal(source(whole), whole)
  assert.equal(source(`${whole} Scheidung.md`), whole, 'a detail behind a sentence is left out')

  const shownFrom = (place) => Object.assign(new Error(), { stack: `Error\n    at toast (https://app/assets/App-AbCd1234.js:9:111)\n    at save (https://app/assets/App-AbCd1234.js:9:${place})` })
  const shown = async (message, place) => { const mark = sent.length; await client.recordShownError(message, shownFrom(place)); return sent[mark] }
  client.configureDiagnostics({ crashes: false, errors: true, perf: false, usage: true })
  const alpha = await shown('„Scheidung“ konnte nicht erreicht werden.', 500)
  const beta = await shown('„Anna M.“ konnte nicht erreicht werden.', 500)
  const other = await shown('PDF konnte nicht geladen werden (HTTP 404).', 500)
  assert.equal(alpha.hash, beta.hash, 'the same error about another note is the same error')
  assert.equal(alpha.template, hashText('{p1} konnte nicht erreicht werden.'), 'it is named by the sentence in the source')
  assert.notEqual(alpha.hash, other.hash, 'two errors differ')
  const free = await shown('Scheidung.md: unbekannt 1', 600)
  assert.equal(free.template, undefined)
  assert.equal(free.hash, (await shown('Anna.md: unbekannt 2', 600)).hash, 'an unknown text is named by its place, not by its words')
  assert.notEqual(free.hash, (await shown('Scheidung.md: unbekannt 1', 700)).hash)
  const missing = await shown("Error invoking remote method 'fanotes:read': Error: ENOENT: no such file, open '/home/anna/Scheidung.md'", 600)
  assert.equal(missing.code, 'ENOENT')
  assert.notEqual(missing.hash, (await shown("EACCES: permission denied, open '/home/anna/Scheidung.md'", 600)).hash, 'the error code tells them apart')
  assert.deepEqual(missing.frames, [{ file: 'App-AbCd1234.js', line: 9, col: 600 }], 'the place that showed it, without the toast function')
  assert.doesNotMatch(JSON.stringify(sent), /Scheidung|Anna|anna|unbekannt|home/u)
  const kept = validateDiagnosticsPayload({ schemaVersion: 2, kind: 'batch', installId: 'a'.repeat(32), app: {}, logs: [{ at: 1, ...alpha }, { at: 1, ...other, template: 'Scheidung' }] })
  assert.equal(kept.record.logs[0].template, alpha.template)
  assert.equal(kept.record.logs[1].template, undefined, 'anything but a hash is dropped')
  console.log('Diagnose-Prüfung bestanden: Bereinigung, Schema, Server-Kompatibilität, Einwilligung und "aus heisst nichts senden".')
} finally {
  await server.close()
}
