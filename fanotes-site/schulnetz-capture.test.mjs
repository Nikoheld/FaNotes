// Anonymized Schulnetz page shapes (schulnetz-capture.mjs). Synthetic data only: the fixtures are synthetic pages
// and the personal values below are invented. Nothing here talks to a network.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { anonymizePage, createPageCapture, describePage, maskText, pruneCaptures, scrubUrl, watchFetch } from './schulnetz-capture.mjs'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'

const fixtureDir = new URL('../android/core/src/test/resources/schulnetz/', import.meta.url)
const fixtures = () => [
  ...readdirSync(fixtureDir).filter((name) => /\.html$/u.test(name)).map((name) => [name, readFileSync(new URL(name, fixtureDir), 'utf8')]),
  ['scheduler-week.xml', readFileSync(new URL('./test-fixtures/scheduler-week.xml', import.meta.url), 'utf8')],
]

/** Output lines that are text (not tags). */
const textLines = (html) => html.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('<'))

/** Digit runs of 3+ that are not 9-masks or grade decimals (4.555), the fixed fake year/date or a page type number that was in a link. */
const leakedNumbers = (output) => {
  // Size attributes (width="200") are layout, not data.
  const html = output.replace(/\[(?:script|style|noscript|svg|template|math|object|iframe) ~\d+ chars/gu, '').replace(/\b(?:colspan|rowspan|width|height|border|cellpadding|cellspacing|size|maxlength|minlength|tabindex)="[^"]*"/gu, '')
  const allowed = new Set(['2000', ...[...html.matchAll(/pageid=(\d+)/gu)].map((match) => match[1]), ...[...html.matchAll(/(?:AADSTS|code:)(\d+)/gu)].map((match) => match[1])])
  return [...html.matchAll(/\d{3,}/gu)].map((match) => match[0]).filter((run) => !/^(?:9+|5+)$/u.test(run) && !allowed.has(run))
}

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/u

// Invented personal values. None of them may reach the output in any form.
const PERSON = {
  first: 'Leonie',
  last: 'Beispielhaft',
  teacher: 'Quirinus',
  email: 'leonie.beispielhaft@kanti-test.ch',
  ahv: '756.1234.5678.97',
  student: 'S-2026-48213',
  birth: '14.03.2009',
  phone: '+41 79 555 01 23',
  iban: 'CH93 0076 2011 6238 5295 7',
  street: 'Bahnhofstrasse 12, 5000 Aarau',
  transid: '9f8e7d6c5b4a3921',
  sessionId: 'a1b2c3d4e5f60718',
  php: 'deadbeefcafe0123456789abcdef0011',
  flow: 'AQABAAEAAAD--DLA3VO7QrddgJg7WevrSynthFlowToken',
}

const personalPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="author" content="${PERSON.first} ${PERSON.last}">
<title>${PERSON.first} ${PERSON.last} - Noten</title>
<style>.x{background:url(https://cdn.example.org/${PERSON.php}.png)}</style>
<script>var user = "${PERSON.email}"; var transid = "${PERSON.transid}";</script>
</head><body class="user-page" data-user="${PERSON.email}" data-${PERSON.first.toLowerCase()}-${PERSON.last.toLowerCase()}="1" ${PERSON.last.toLowerCase()}="x">
<!-- ${PERSON.first} ${PERSON.last} ${PERSON.ahv} -->
<div id="header" title="${PERSON.first} ${PERSON.last}">Angemeldet als ${PERSON.first} ${PERSON.last} (${PERSON.email})</div>
<a href="index.php?pageid=21311&amp;id=${PERSON.sessionId}&amp;transid=${PERSON.transid}" onclick="go('${PERSON.transid}')">Noten</a>
<a href="https://www.schulnetz-ag.ch/aksa/index.php?pageid=1&amp;PHPSESSID=${PERSON.php}#${PERSON.last}">Start</a>
<a href="mailto:${PERSON.email}">${PERSON.email.replace('@', '&#64;').replace(/\./gu, '&#46;')}</a>
<a href="https://social.example.com/u/${PERSON.first.toLowerCase()}.${PERSON.last.toLowerCase()}?ref=${PERSON.student}">Profil</a>
<img src="/aksa/photo.php?student=${PERSON.student}" alt="Foto ${PERSON.first} ${PERSON.last}">
<form action="index.php?pageid=21311&amp;transid=${PERSON.transid}" method="get">
<input type="hidden" name="transid" value="${PERSON.transid}">
<input type="hidden" name="id" value="${PERSON.sessionId}">
<input type="text" name="nachname" value="${PERSON.last}" placeholder="${PERSON.first}">
<textarea name="bemerkung">${PERSON.street}, Tel. ${PERSON.phone}</textarea>
</form>
<table id="row_482139" class="cls-grades ${PERSON.php}">
<tr><th>Datum</th><th>Thema</th><th>Note</th><th>Gewicht</th></tr>
<tr data-id="48213"><td>03.03.2026</td><td>Prüfung ${PERSON.teacher}</td><td>5.25</td><td>1</td></tr>
<tr><td>${PERSON.birth}</td><td>AHV ${PERSON.ahv}</td><td>Matrikel ${PERSON.student}</td><td>IBAN ${PERSON.iban}</td></tr>
</table>
<p>${PERSON.street}</p>
</body></html>`

const microsoftPage = `<!DOCTYPE html><html><head><title>Sign in to your account</title>
<script>$Config={"pgid":"ConvergedSignIn","sErrorCode":"50058","sPOST_Username":"${PERSON.email}","sFT":"${PERSON.flow}","urlPost":"https://login.microsoftonline.com/0b1c2d3e-0000-4000-8000-123456789abc/login?ctx=${PERSON.flow}"};</script>
</head><body>
<form name="f1" method="post" action="https://login.microsoftonline.com/0b1c2d3e-0000-4000-8000-123456789abc/login?client-request-id=${PERSON.sessionId}">
<div id="displayName" class="identity">${PERSON.email}</div>
<input type="email" name="loginfmt" id="i0116" value="${PERSON.email}" aria-label="${PERSON.email}">
<input type="password" name="passwd" id="i0118" value="">
<input type="hidden" name="flowToken" value="${PERSON.flow}">
<input type="hidden" name="canary" value="${PERSON.flow}">
<div class="error">AADSTS50058: ${PERSON.first} ${PERSON.last} is not signed in.</div>
<a href="https://login.microsoftonline.com/common/reprocess?ctx=${PERSON.flow}&amp;sessionId=${PERSON.sessionId}&amp;login_hint=${encodeURIComponent(PERSON.email)}">Next</a>
</form></body></html>`

const assertNoPersonalData = (output, label, { numbers = true } = {}) => {
  for (const [name, value] of Object.entries(PERSON)) {
    assert.ok(!output.includes(value), `${label}: ${name} survived`)
  }
  for (const part of ['Leonie', 'leonie', 'Beispielhaft', 'beispielhaft', 'Quirinus', 'kanti-test', 'Bahnhofstrasse', 'Aarau', '48213', '482139', '756', '1234', '5678', '0076', '9f8e7d6c', 'deadbeef', 'AQABAAE', 'cdn.example', 'social.example', '0b1c2d3e']) {
    assert.ok(!output.includes(part), `${label}: "${part}" survived`)
  }
  assert.equal(EMAIL.exec(output), null, `${label}: an email address survived`)
  if (numbers) assert.deepEqual(leakedNumbers(output), [], `${label}: numbers survived`)
  for (const match of output.matchAll(/[?&](?:transid|id|PHPSESSID|ctx|sessionId|login_hint|student|ref|client-request-id)=([^&"\\\s#]*)/gu)) {
    assert.equal(match[1], '_', `${label}: ${match[0]}`)
  }
  for (const match of output.matchAll(/value="([^"]*)"/gu)) assert.equal(match[1], '_', `${label}: a form value survived`)
}

test('a page stuffed with personal data keeps its shape and loses every personal value', () => {
  for (const [label, page] of [['school', personalPage], ['microsoft', microsoftPage]]) {
    const { html, truncated } = anonymizePage(page)
    assert.equal(truncated, false)
    assertNoPersonalData(html, label)
    // The stored record (metadata plus page) holds nothing personal either.
    const record = JSON.stringify(describePage({ url: `https://www.schulnetz-ag.ch/aksa/index.php?pageid=21311&id=${PERSON.sessionId}&transid=${PERSON.transid}`, status: 200, contentType: 'text/html; charset=UTF-8', location: `https://login.microsoftonline.com/x?login_hint=${PERSON.email}`, body: page }))
    assertNoPersonalData(record, `${label} record`, { numbers: false })
    assert.deepEqual(leakedNumbers(JSON.parse(record).html), [], `${label} record html`)
  }
  const school = anonymizePage(personalPage).html
  // The structure and the safe identifiers stay, so a parser can be tested on it.
  assert.match(school, /<a href="index\.php\?pageid=21311&amp;id=_&amp;transid=_" onclick="_">/u)
  assert.match(school, /<table id="_" class="cls-grades _">/u)
  assert.match(school, /<input type="hidden" name="transid" value="_">/u)
  assert.match(school, /<th>\n\s+Datum\n/u)
  assert.match(school, /\n\s+01\.01\.2000\n/u, 'dates keep a parseable form')
  assert.match(school, /\n\s+4\.55\n/u, 'grades keep a parseable form')
  assert.match(school, /<script>\[script ~\d+ chars\]<\/script>/u)
  assert.match(school, /<a href="mailto:_">\n\s+\[email\]/u)
  assert.match(school, /href="https:\/\/host\.invalid\/_"/u)
  assert.ok(!school.includes('<!--'), 'comments are dropped')
  const microsoft = anonymizePage(microsoftPage).html
  assert.match(microsoft, /pgid:ConvergedSignIn/u)
  assert.match(microsoft, /code:50058/u)
  assert.match(microsoft, /<input type="email" name="loginfmt" id="_" value="_" aria-label="\[email\]">/u)
  assert.match(microsoft, /action="https:\/\/login\.microsoftonline\.com\/_tenant\/login\?client-request-id=_"/u)
  assert.match(microsoft, /AADSTS50058: Xxxxxx Xxxxxxxxxxxx is not signed in\./u)
})

test('surnames that are also words never survive masking', () => {
  // Typical Swiss surnames that are ordinary German or English words too (synthetic, no real people).
  const surnames = ['Zimmer', 'Schüler', 'Schueler', 'Grund', 'Keller', 'Müller', 'Mueller', 'Bauer', 'Koch', 'Weber', 'Meier', 'Graf',
    'Frei', 'Kunz', 'Wolf', 'Fuchs', 'Huber', 'Schmid', 'Brunner', 'Berger', 'Vogel', 'Stark', 'Klein', 'Lang', 'Roth',
    'Raum', 'Klassen', 'Back', 'Pick', 'More', 'An']
  for (const name of surnames) {
    for (const form of [name, name.toLowerCase(), name.toUpperCase()]) {
      assert.notEqual(maskText(form), form, `"${form}" survived masking`)
    }
  }
  const masked = maskText('Frau Zimmer, Herr Schüler und Frau Grund: Raum 12, Herr Keller, Frau Müller')
  for (const name of surnames) assert.ok(!masked.toLowerCase().split(/[^\p{L}]+/u).includes(name.toLowerCase()), `${name} in "${masked}"`)
  // UI labels still stay.
  assert.equal(maskText('Datum Thema Startseite'), 'Datum Thema Startseite')
})

test('stored synthetic fixtures lose their text and numbers but keep their structure', () => {
  for (const [name, body] of fixtures()) {
    const { html, signature } = anonymizePage(body)
    assert.ok(signature && html.length > 0, name)
    assert.deepEqual(leakedNumbers(html), [], `${name}: numbers survived`)
    assert.equal(EMAIL.exec(html), null, name)
    // Every longer word of the page text either is UI vocabulary that stays or is gone from the text.
    const text = textLines(html).join(' ')
    const originalWords = new Set(body.replace(/<(script|style)\b[\s\S]*?<\/\1>/giu, ' ').replace(/<[^>]*>/gu, ' ').match(/\p{L}{4,}/gu) || [])
    const kept = new Set(text.match(/\p{L}{4,}/gu) || [])
    for (const word of originalWords) {
      if (!kept.has(word)) continue
      assert.ok(maskText(word) === word, `${name}: "${word}" kept but not vocabulary`)
    }
    // Tags survive.
    const tags = (body.match(/<(table|tr|td|a|event|data)\b/giu) || []).length
    if (tags) assert.ok((html.match(/<(table|tr|td|a|event|data)\b/gu) || []).length >= Math.min(tags, 1), name)
  }
})

test('the same layout with other people and more rows has the same shape', () => {
  const base = readFileSync(new URL('noten.html', fixtureDir), 'utf8')
  const other = base
    .replace('Chemie-K26A-1', 'Biologie-K27B-2').replace('Laborbericht', 'Mikroskopie Bericht lang')
    .replace('5.5', '3.75').replace('03.03.2026', '11.11.2027')
    .replace('</table>\n</main>', `  <tr><td><b>ENG-K26A-1</b></td><td>4.5</td></tr>
  <tr><td colspan="2"><table>
    <tr><td>05.05.2026</td><td>Vocabulary</td><td>4.0</td><td>1</td></tr>
  </table></td></tr>
</table>
</main>`)
  assert.notEqual(other, base)
  assert.equal(anonymizePage(other).signature, anonymizePage(base).signature)
  assert.equal(describePage({ url: 'https://www.schulnetz-ag.ch/aksa/index.php?pageid=21311&id=a&transid=b', status: 200, body: other }).hash,
    describePage({ url: 'https://www.schulnetz-ag.ch/aksa/index.php?pageid=21311&id=c&transid=d', status: 200, body: base }).hash)
  // Another layout (the start page) does not.
  assert.notEqual(anonymizePage(readFileSync(new URL('start.html', fixtureDir), 'utf8')).signature, anonymizePage(base).signature)
})

test('links keep page types and parameter names only', () => {
  assert.equal(scrubUrl('index.php?pageid=21311&amp;id=abc123&amp;transid=a1b2c3'), 'index.php?pageid=21311&id=_&transid=_')
  assert.equal(scrubUrl('https://www.schulnetz-ag.ch/aksa/loginto.php?mode=17&user=lea'), 'https://www.schulnetz-ag.ch/aksa/loginto.php?mode=17&user=_')
  assert.equal(scrubUrl('https://login.microsoftonline.com/0b1c2d3e-0000-4000-8000-123456789abc/oauth2/v2.0/authorize?client_id=x&prompt=none#code=y'),
    'https://login.microsoftonline.com/_tenant/oauth2/v2.0/authorize?client_id=_&prompt=none#_')
  assert.equal(scrubUrl('https://www.schulnetz-ag.ch/aksa/first.last/index.php'), 'https://www.schulnetz-ag.ch/aksa/_/index.php')
  assert.equal(scrubUrl('https://other.example.net/whatever?pageid=1'), 'https://host.invalid/_')
  assert.equal(scrubUrl('javascript:go(\'a1b2c3\')'), 'javascript:_')
  assert.equal(scrubUrl('data:text/html;base64,AAAA'), 'data:_')
  assert.equal(scrubUrl('#section-lea'), '#_')
})

test('a huge or broken page is bounded and never throws', () => {
  const huge = `<html><body>${'<div class="row"><span>Lea Muster 12345</span></div>'.repeat(60_000)}</body></html>`
  const started = Date.now()
  const result = anonymizePage(huge)
  assert.ok(Date.now() - started < 10_000)
  assert.equal(result.truncated, true)
  assert.ok(result.html.length <= 260 * 1024)
  assert.ok(!result.html.includes('Muster'))
  for (const broken of ['<', '<<<>>>', '<div class="a', '<!-- open', '<script>unterminated', '<a href=">', '</>', '<![CDATA[x', '\u0000<p>\u0000']) {
    assert.doesNotThrow(() => anonymizePage(broken), broken)
  }
})

// ---------------------------------------------------------------------------------------------------------

const fakeResponse = (status, body, { location = '', contentType = 'text/html; charset=utf-8' } = {}) => ({
  status,
  headers: { get: (name) => ({ location, 'content-type': contentType })[name.toLowerCase()] || null },
  setCookies: [],
  text: async () => body,
})

test('the watching fetch hands back the same response and sends nothing of its own', async () => {
  const calls = []
  const fetchImpl = async (url, init) => { calls.push([url, init.method]); return fakeResponse(200, '<html>x</html>', { location: 'here' }) }
  const watch = watchFetch(fetchImpl)
  const response = await watch.fetch('https://www.schulnetz-ag.ch/aksa/index.php?pageid=21311', { method: 'GET' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('location'), 'here')
  assert.deepEqual(response.setCookies, [])
  assert.equal(await response.text(), '<html>x</html>')
  assert.deepEqual(calls, [['https://www.schulnetz-ag.ch/aksa/index.php?pageid=21311', 'GET']])
  assert.equal(watch.pages.get('21311').body, '<html>x</html>')
  // A real Response through the proxy, including a charset read.
  const real = watchFetch(async () => new Response(new Uint8Array([0x4e, 0x6f, 0x74, 0x65, 0x20, 0xfc]), { status: 200, headers: { 'content-type': 'text/html; charset=iso-8859-1', 'set-cookie': 'a=b' } }))
  const proxied = await real.fetch('https://www.schulnetz-ag.ch/aksa/index.php?pageid=1', { method: 'GET' })
  assert.equal(typeof proxied.headers.getSetCookie, 'function')
  assert.deepEqual(proxied.headers.getSetCookie(), ['a=b'])
  assert.equal(new TextDecoder('iso-8859-1').decode(await proxied.arrayBuffer()), 'Note ü')
  // Errors pass through unchanged.
  const failing = watchFetch(async () => { throw new Error('offline') })
  await assert.rejects(failing.fetch('https://x', {}), /offline/u)
})

// Records carry time stamps, and assertNoPersonalData searches the whole record: on the real clock a stamp such as
// `08:00:00.756Z` looks like a surviving AHV number. Tests that check whole records use this clock.
const fixedNow = () => new Date('2026-12-10T08:00:00.000Z')

const withRoot = async (run) => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-capture-'))
  try { return await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

const signInFetch = (email) => async () => fakeResponse(200, microsoftPage.replaceAll(PERSON.email, email))

test('a sign-in that ends on a Microsoft page is stored once per shape, private and without the username', async () => {
  await withRoot(async (root) => {
    const logs = []
    let clock = Date.parse('2026-12-10T08:00:00Z')
    const capture = createPageCapture({ root, log: (level, message) => logs.push(`${level} ${message}`), now: () => new Date(clock), env: {} })
    const run = (fetch) => fetch('https://login.microsoftonline.com/common/oauth2/authorize?login_hint=x', { method: 'GET' }).then(async (response) => { await response.text(); return { needsInteraction: true, error: 'microsoft' } })
    const result = await capture.signIn(signInFetch(PERSON.email), run)
    assert.deepEqual(result, { needsInteraction: true, error: 'microsoft' })
    await capture.idle()
    clock += 60 * 60_000
    await capture.signIn(signInFetch('someone.else@kanti-test.ch'), run)
    await capture.idle()
    const dir = join(root, 'captures')
    assert.equal((await stat(dir)).mode & 0o777, 0o700)
    const files = await readdir(dir)
    assert.equal(files.length, 1, 'the same shape is stored once')
    assert.equal((await stat(join(dir, files[0]))).mode & 0o777, 0o600)
    const raw = await readFile(join(dir, files[0]), 'utf8')
    assertNoPersonalData(raw, 'stored capture', { numbers: false })
    assert.ok(!raw.includes('someone.else'))
    const record = JSON.parse(raw)
    assert.deepEqual(leakedNumbers(record.html), [])
    assert.equal(record.seen, 2)
    assert.deepEqual(record.reasons, { 'signin-microsoft': 2 })
    assert.equal(record.firstSeen, '2026-12-10T08:00:00.000Z')
    assert.equal(record.lastSeen, '2026-12-10T09:00:00.000Z')
    assert.equal(record.status, 200)
    assert.equal(record.contentType, 'text/html; charset=utf-8')
    assert.equal(record.url, 'https://login.microsoftonline.com/common/oauth2/authorize?login_hint=_')
    assert.ok(record.markers.includes('ConvergedSignIn'))
    assert.deepEqual(logs, [`info captured page shape ${record.hash} reason=signin-microsoft`])
    // A successful sign-in keeps nothing.
    await capture.signIn(signInFetch(PERSON.email), async (fetch) => { await (await fetch('https://x.invalid/', {})).text(); return { php: 'p', id: 'i' } })
    await capture.idle()
    assert.equal((await readdir(dir)).length, 1)
  })
})

test('FANOTES_SCHULNETZ_CAPTURE=0 turns it off: the original fetch, no files', async () => {
  await withRoot(async (root) => {
    const capture = createPageCapture({ root, env: { FANOTES_SCHULNETZ_CAPTURE: '0' } })
    assert.equal(capture.enabled, false)
    const fetchImpl = signInFetch(PERSON.email)
    let given = null
    await capture.signIn(fetchImpl, async (fetch) => { given = fetch; return { needsInteraction: true, error: 'microsoft' } })
    await capture.read({}, fetchImpl, async (fetch) => { assert.equal(fetch, fetchImpl); return { problem: 'login' } })
    await capture.idle()
    assert.equal(given, fetchImpl)
    assert.deepEqual(await readdir(root), [])
  })
})

test('reads keep problem pages, suspiciously empty parses and parse failures, and pass results and errors through', async () => {
  await withRoot(async (root) => {
    const capture = createPageCapture({ root, env: {}, now: fixedNow })
    const school = 'https://www.schulnetz-ag.ch/aksa'
    const pages = {
      maintenance: '<html><body><h1>Wartungsarbeiten</h1><p>Bitte später wieder versuchen. Leonie Beispielhaft</p></body></html>',
      grades: '<html><body><a href="index.php?pageid=21311">Noten</a><div class="new-layout"><span>Keine Noten</span></div></body></html>',
    }
    // A maintenance page during a read.
    const maintenance = await capture.read({}, async () => fakeResponse(200, pages.maintenance), async (fetch) => {
      await (await fetch(`${school}/index.php?pageid=1&id=x&transid=y`, { method: 'GET' })).text()
      return { problem: 'maintenance', grades: [] }
    })
    assert.equal(maintenance.problem, 'maintenance')
    // A grades page that parsed to nothing where the last read had grades.
    await capture.read({ grades: [{ id: 'g1' }] }, async () => fakeResponse(200, pages.grades), async (fetch) => {
      await (await fetch(`${school}/index.php?pageid=21311&id=x&transid=y`, { method: 'GET' })).text()
      return { problem: '', gradesRead: true, grades: [] }
    })
    // A parser that threw: the same error comes back.
    const failure = Object.assign(new Error('boom'), { stage: 'grades' })
    await assert.rejects(capture.read({}, async () => fakeResponse(200, pages.grades.replace('new-layout', 'other-layout')), async (fetch) => {
      await (await fetch(`${school}/index.php?pageid=21311&id=x&transid=y`, { method: 'GET' })).text()
      throw failure
    }), (error) => error === failure)
    // A network error is not a page problem: nothing kept, the same error comes back.
    const offline = Object.assign(new Error('offline'), { stage: 'fetch' })
    await assert.rejects(capture.read({}, async () => fakeResponse(200, pages.grades), async (fetch) => {
      await (await fetch(`${school}/index.php?pageid=1&id=x&transid=y`, { method: 'GET' })).text()
      throw offline
    }), (error) => error === offline)
    // A normal read with grades keeps nothing.
    await capture.read({ grades: [{ id: 'g1' }] }, async () => fakeResponse(200, pages.grades), async (fetch) => {
      await (await fetch(`${school}/index.php?pageid=21311&id=x&transid=y`, { method: 'GET' })).text()
      return { problem: '', gradesRead: true, grades: [{ id: 'g1' }] }
    })
    // An expired session redirects: status and scrubbed target only.
    await capture.read({}, async () => fakeResponse(302, '', { location: `https://login.microsoftonline.com/common/oauth2/authorize?login_hint=${PERSON.email}` }), async (fetch) => {
      await fetch(`${school}/index.php?pageid=21311&id=x&transid=y`, { method: 'GET' })
      return { problem: 'microsoft' }
    })
    await capture.idle()
    const records = await Promise.all((await readdir(join(root, 'captures'))).map(async (name) => JSON.parse(await readFile(join(root, 'captures', name), 'utf8'))))
    const reasons = records.flatMap((record) => Object.keys(record.reasons)).sort()
    assert.deepEqual(reasons, ['grades-empty', 'parse-grades', 'read-maintenance', 'read-microsoft'])
    const redirect = records.find((record) => record.reasons['read-microsoft'])
    assert.equal(redirect.status, 302)
    assert.equal(redirect.html, '')
    assert.equal(redirect.location, 'https://login.microsoftonline.com/common/oauth2/authorize?login_hint=_')
    const down = records.find((record) => record.reasons['read-maintenance'])
    assert.ok(down.markers.includes('maintenance'))
    assert.match(down.html, /Wartungsarbeiten/u)
    for (const record of records) {
      assertNoPersonalData(JSON.stringify(record), Object.keys(record.reasons)[0], { numbers: false })
      assert.deepEqual(leakedNumbers(record.html), [])
    }
  })
})

test('captures are capped by count and bytes and expire 30 days after they were first seen', async () => {
  await withRoot(async (root) => {
    let clock = Date.parse('2026-11-01T00:00:00Z')
    const limits = { maxFiles: 3, maxBytes: 1024 * 1024, maxAgeMs: 30 * 24 * 60 * 60 * 1000, maxInputChars: 1024 * 1024, maxOutputChars: 256 * 1024, maxNodes: 30_000, maxDepth: 120, maxTextChars: 200, maxPerHour: 100, maxQueue: 8, pruneEveryMs: 0 }
    const capture = createPageCapture({ root, env: {}, now: () => new Date(clock), limits })
    for (let index = 0; index < 5; index += 1) {
      clock += 2 * 60_000
      const body = `<html><body>${'<section>'.repeat(index + 1)}<p>Noten</p></body></html>`
      await capture.signIn(async () => fakeResponse(200, body), async (fetch) => { await (await fetch('https://www.schulnetz-ag.ch/aksa/', {})).text(); return { needsInteraction: true, error: 'no-session' } })
      await capture.idle()
    }
    const dir = join(root, 'captures')
    assert.equal((await readdir(dir)).length, 3, 'the two oldest are dropped')
    await writeFile(join(dir, 'leftover.json.123.abc.tmp'), 'x')
    await utimes(join(dir, 'leftover.json.123.abc.tmp'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'))
    clock += 31 * 24 * 60 * 60 * 1000
    await pruneCaptures(dir, clock, limits)
    assert.deepEqual(await readdir(dir), [])
  })
})

test('a capture that cannot be stored changes nothing, and a missing data directory is not created', async () => {
  await withRoot(async (root) => {
    const gone = join(root, 'gone')
    const capture = createPageCapture({ root: gone, env: {} })
    const result = await capture.signIn(signInFetch(PERSON.email), async (fetch) => { await (await fetch('https://x.invalid/', {})).text(); return { needsInteraction: true, error: 'microsoft' } })
    await capture.idle()
    assert.equal(result.error, 'microsoft')
    assert.deepEqual(await readdir(root), [])
  })
})

// ---------------------------------------------------------------------------------------------------------
// Through the poller: the same requests with and without capture, and a broken capture store changes nothing.

const BASE = 'https://www.schulnetz-ag.ch/aksa'
const startPage = '<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=a1b2c3">Noten</a></body></html>'
const schoolFetch = (state) => async (url, options = {}) => {
  const target = String(url)
  state.calls.push(`${options.method || 'GET'} ${target}`)
  if ((options.method || 'GET') !== 'GET') throw new Error('not read-only')
  const cookie = options.headers?.Cookie || ''
  if (state.down) return fakeResponse(200, '<html><body>Wartungsarbeiten, bitte später wieder versuchen. Leonie Beispielhaft</body></html>')
  if (target.endsWith('/index.php?pageid=1') && !cookie.includes('PHPSESSID=server-session')) return { ...fakeResponse(302, '', { location: `${BASE}/?code=synthetic` }) }
  if (target.includes('/aksa/?code=')) return { ...fakeResponse(200, startPage), setCookies: ['PHPSESSID=server-session; Path=/; HttpOnly'] }
  if (target.includes('scheduler_processor')) return fakeResponse(200, '<data></data>', { contentType: 'text/xml' })
  return fakeResponse(200, startPage)
}

const pollTwice = async (pageCapture) => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-capture-poll-'))
  const state = { calls: [], down: false }
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, spacingMs: 0, fetch: schoolFetch(state), now: () => new Date('2026-12-10T08:00:00Z'), log: () => {}, fcmSend: async () => ({ status: 200 }), pageCapture: pageCapture?.(root) })
  try {
    const guest = await runtime.createGuest('203.0.113.91')
    await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: BASE, deviceId: '0123456789abcdef01234567', userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } })
    const first = await runtime.pollAccount(guest.accountId)
    state.down = true
    const second = await runtime.pollAccount(guest.accountId)
    const link = JSON.parse(await readFile(join(root, 'accounts', guest.accountId, 'link.json'), 'utf8'))
    return { root, calls: state.calls, first, second, link }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

test('the poller sends exactly the same requests with capture on, off or broken, and keeps the maintenance page shape', async () => {
  let enabled
  const on = await pollTwice((root) => { enabled = createPageCapture({ root, env: {}, now: fixedNow }); return enabled })
  const off = await pollTwice((root) => createPageCapture({ root, env: { FANOTES_SCHULNETZ_CAPTURE: '0' } }))
  // A file where the capture directory should be: every store fails.
  const broken = await pollTwice((root) => {
    const capture = createPageCapture({ root, env: {} })
    return { ...capture, read: async (stored, fetchImpl, run) => { await writeFile(join(root, 'captures'), 'not a dir').catch(() => {}); return capture.read(stored, fetchImpl, run) } }
  })
  try {
    await enabled.idle()
    assert.deepEqual(on.calls, off.calls)
    assert.deepEqual(broken.calls, off.calls)
    for (const run of [on, off, broken]) {
      assert.equal(run.first.failed, false, JSON.stringify(run.first))
      assert.notEqual(run.link.needsReauth, true)
    }
    const names = await readdir(join(on.root, 'captures'))
    const records = await Promise.all(names.map(async (name) => JSON.parse(await readFile(join(on.root, 'captures', name), 'utf8'))))
    // The maintenance page arrives with the read's pageid URL, so it is not a session problem; the start page
    // without page links is then what gets kept.
    assert.ok(records.some((record) => record.markers.includes('maintenance') && Object.keys(record.reasons).some((reason) => /^(?:read-|start-unrecognised)/u.test(reason))), JSON.stringify(records.map((record) => record.reasons)))
    for (const record of records) {
      assertNoPersonalData(JSON.stringify(record), 'poll capture', { numbers: false })
      assert.deepEqual(leakedNumbers(record.html), [])
    }
    await assert.rejects(readdir(join(off.root, 'captures')), { code: 'ENOENT' })
  } finally {
    for (const run of [on, off, broken]) await rm(run.root, { recursive: true, force: true })
  }
})
