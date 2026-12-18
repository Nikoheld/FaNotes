// Browser-side scripts under public/ (share page, profile page, i18n loader), run in node on a tiny fake DOM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPage, jsonResponse } from './test-fixtures/fake-dom.mjs'

const publicDir = join(dirname(fileURLToPath(import.meta.url)), 'public')
const read = (rel) => readFileSync(join(publicDir, rel), 'utf8')
const ID = 'a'.repeat(32)

/** Opens the share page on localhost with ?payload= (the page's own test hook), so rendering runs synchronously. */
function sharePage(payload, options = {}) {
  const page = createPage({ hostname: 'localhost', search: `?payload=${encodeURIComponent(encodeURIComponent(JSON.stringify(payload)))}`, ...options })
  page.run('share/share-link.js')
  page.run('share/share-famd.js')
  page.run('share/share.js')
  return page
}
const note = (content, extra = {}) => ({ path: 'n.famd', title: 'Titel', content, ...extra })
const textOf = (page) => page.root.textContent

test('share markdown: links are limited to safe schemes and markup is never interpreted', () => {
  const page = sharePage({ id: ID, notes: [note('[evil](javascript:alert(1)) [ok](https://example.org/a) <img src=x onerror=alert(1)> **bold**')] })
  const anchors = page.root.byTag('a')
  assert.deepEqual(anchors.map((a) => a.attributes.href ?? a.href), ['https://example.org/a'])
  assert.equal(anchors[0].rel, 'noopener noreferrer')
  assert.equal(page.root.byTag('img').length, 0)
  assert.match(textOf(page), /<img src=x onerror=alert\(1\)>/u)
  assert.equal(page.root.byTag('strong')[0].textContent, 'bold')
})

test('share markdown: a heading, list or quote that holds a line separator never hangs the page', () => {
  // `.` does not match U+2028/U+2029/\r, so these lines failed the block regexes and the paragraph loop made no progress.
  const content = ['# head line', '- item more', 'tail\rafter', '> quote x', 'done'].join('\n')
  const page = sharePage({ id: ID, notes: [note(content), note('second')] }) // vm timeout turns a hang into a failure
  assert.match(textOf(page), /done/u)
  assert.match(textOf(page), /second/u)
})

test('share ink: a null point in a stroke does not blank the whole note', () => {
  const ink = { width: 900, height: 1273, strokes: [{ color: '#112233', width: 3, points: [null, { x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }] }
  const page = sharePage({ id: ID, notes: [note('text', { ink })] })
  assert.match(textOf(page), /text/u)
  assert.equal(page.root.byTag('polyline').length, 1)
})

test('share live view: an unchanged answer that comes back at once does not turn into a tight request loop', async () => {
  const urls = []
  const page = sharePage({ id: ID, mode: 'edit', __viewing: true, revision: 3, notes: [note('x')] }, {
    fetch: async (url) => { urls.push(url); return jsonResponse({ id: ID, revision: 3, unchanged: true }) },
  })
  const first = page.pendingTimers()
  assert.equal(first.length, 1)
  page.runTimer(first[0].id)
  await page.settle()
  assert.deepEqual(urls, [`/api/v1/share/${ID}/watch?rev=3`])
  const next = page.pendingTimers()
  assert.equal(next.length, 1, 'the next request is scheduled')
  assert.ok(next[0].delay >= 500, `delay ${next[0].delay}`)
})

test('share live view: a new revision is painted in place and the next watch asks for it', async () => {
  const urls = []
  const answers = [{ id: ID, revision: 4, notes: [note('fresh text')] }]
  const page = sharePage({ id: ID, mode: 'edit', __viewing: true, revision: 3, notes: [note('old text')] }, {
    fetch: async (url) => { urls.push(url); return jsonResponse(answers.shift() ?? { id: ID, revision: 4, unchanged: true }) },
  })
  page.runTimer(page.pendingTimers()[0].id)
  await page.settle()
  assert.match(textOf(page), /fresh text/u)
  assert.ok(!/old text/u.test(textOf(page)))
  assert.equal(page.pendingTimers()[0].delay, 0)
  page.runTimer(page.pendingTimers()[0].id)
  await page.settle()
  assert.equal(urls[1], `/api/v1/share/${ID}/watch?rev=4`)
})

test('share live view: a stopped share ends the watch', async () => {
  const page = sharePage({ id: ID, mode: 'edit', __viewing: true, revision: 1, notes: [note('x')] }, { fetch: async () => jsonResponse({}, 410) })
  page.runTimer(page.pendingTimers()[0].id)
  await page.settle()
  assert.match(textOf(page), /Diese Freigabe wurde beendet/u)
  assert.equal(page.pendingTimers().length, 0)
})

async function profilePage(payload, pathname = '/user/alice') {
  const page = createPage({ pathname, fetch: async () => jsonResponse(payload) })
  page.run('user/profile.js')
  await page.settle()
  return page
}
const publicProfile = (extra = {}) => ({ public: true, joinedAt: '2026-01-05T10:00:00Z', durationLabel: '3 h', noteCount: 12, activeDays: ['2026-01-06'], ...extra })

test('profile: a public profile shows its numbers and escapes the user name as text', async () => {
  const page = await profilePage(publicProfile({ theme: 'midnight', accent: '#336699' }))
  assert.equal(page.profileRoot.byClass('profile-notes')[0].textContent, '12')
  assert.equal(page.profileRoot.byClass('profile-name')[0].textContent, 'alice')
  assert.equal(page.document.documentElement.getAttribute('data-appearance'), 'midnight')
  assert.equal(page.document.documentElement.style.getPropertyValue('--accent'), '#336699')
  assert.equal(page.profileRoot.byClass('profile-cal-cell').filter((cell) => cell.attributes['data-day'] === '2026-01-06')[0].className.includes('is-on'), true)
})

async function profilePageIn(languages, payload) {
  const page = createPage({ pathname: '/user/alice', languages, fetch: async () => jsonResponse(payload) })
  page.run('user/profile.js')
  await page.settle()
  return page
}

test('profile: English, French and Italian visitors get their own language, German stays German', async () => {
  assert.match((await profilePageIn(['en-US'], { public: false })).profileRoot.textContent, /This overview is not public\./u)
  assert.match((await profilePageIn(['fr-CH', 'en'], { public: false })).profileRoot.textContent, /Cet aperçu n’est pas public\./u)
  assert.match((await profilePageIn(['it'], { public: false })).profileRoot.textContent, /Questa panoramica non è pubblica\./u)
  assert.match((await profilePageIn(['en-US', 'de-CH'], { public: false })).profileRoot.textContent, /Diese Übersicht ist nicht öffentlich\./u, 'German in the list wins, like the site loader')
  const english = await profilePageIn(['en-US'], publicProfile())
  const text = english.profileRoot.textContent
  for (const word of ['Public overview', 'Joined', 'Notes', 'Time in FaNotes', 'Active days', 'January 5, 2026']) assert.ok(text.includes(word), word)
  assert.ok(!/Beigetreten|Öffentliche|Aktive Tage|Januar(?!y)/u.test(text), 'no German left on the English page: ' + text.slice(0, 400))
  const french = (await profilePageIn(['fr'], publicProfile())).profileRoot.textContent
  assert.ok(french.includes('5 janvier 2026') && french.includes('Jours actifs') && !/Beigetreten/u.test(french))
  const broken = createPage({ pathname: '/user/alice', languages: ['en'], fetch: async () => { throw new Error('offline') } })
  broken.run('user/profile.js'); await broken.settle()
  assert.match(broken.profileRoot.textContent, /could not be loaded/u)
})

test('profile: a theme name from the server must be one of the known themes, not an Object.prototype key', async () => {
  for (const theme of ['constructor', 'toString', '__proto__']) {
    const page = await profilePage(publicProfile({ theme }))
    assert.equal(page.document.documentElement.getAttribute('data-appearance'), null, theme)
  }
})

test('profile: a missing note count shows 0, never "undefined"', async () => {
  const page = await profilePage(publicProfile({ noteCount: undefined }))
  assert.equal(page.profileRoot.byClass('profile-notes')[0].textContent, '0')
})

test('profile: private, unknown and failing profiles each get their own message', async () => {
  assert.match((await profilePage({ public: false })).profileRoot.textContent, /nicht öffentlich/u)
  const gone = createPage({ pathname: '/user/alice', fetch: async () => jsonResponse({}, 404) })
  gone.run('user/profile.js'); await gone.settle()
  assert.match(gone.profileRoot.textContent, /nicht öffentlich/u)
  const broken = createPage({ pathname: '/user/alice', fetch: async () => { throw new Error('offline') } })
  broken.run('user/profile.js'); await broken.settle()
  assert.match(broken.profileRoot.textContent, /konnte nicht geladen werden/u)
  const bad = createPage({ pathname: '/user/a', fetch: async () => assert.fail('no request for an invalid name') })
  bad.run('user/profile.js'); await bad.settle()
  assert.match(bad.profileRoot.textContent, /Öffne eine Adresse/u)
})

test('i18n loader: catalogue lookups only see the catalogue own keys', async () => {
  const page = createPage({ languages: ['fr-CH'], fetch: async () => jsonResponse({ 'Notiz öffnen': 'Ouvrir la note' }) })
  page.run('fanotes-i18n.js')
  await page.settle()
  assert.equal(page.window.fanotesTranslate('Notiz öffnen'), 'Ouvrir la note')
  for (const word of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
    assert.equal(page.window.fanotesTranslate(word), word)
  }
})

test('stats page: no innerHTML, accessible controls, German copy fully German', () => {
  const script = read('stats/stats.js')
  const html = read('stats/index.html')
  assert.ok(!/innerHTML/u.test(script), 'stats.js builds its nodes with the DOM API')
  assert.match(html, /<button class="refresh"[^>]*data-aria="refresh"/u, 'the icon-only refresh button (mobile) has a name')
  assert.match(html, /<div class="error"[^>]*role="alert"/u)
  assert.match(script, /aria-pressed/u, 'period buttons expose their state')
  const german = /\} : \{([\s\S]*?)\n  \}/u.exec(script)?.[1] ?? ''
  assert.ok(german.includes("daily:'TAGESSUMMEN'"), 'German label')
})

test('share page: a damaged handwriting payload never shows as text and says the handwriting is missing', () => {
  const payload = '{"schema":"fanotes-famd-v2","secret":"PAYLOADJSON"}'
  const damaged = `# Titel\n\nText der Notiz.\n\n<!-- fanotes-famd:v2 chars=${payload.length} crc=00000000 -->\n${payload}`
  const page = sharePage({ id: ID, notes: [note(damaged)] })
  assert.match(textOf(page), /Text der Notiz/u)
  assert.doesNotMatch(textOf(page), /PAYLOADJSON|fanotes-famd/u)
  assert.match(textOf(page), /Die Handschrift fehlt in dieser Freigabe/u)
  const prose = sharePage({ id: ID, notes: [note('Das Format heisst fanotes-famd:v2 im Text.\n\nEnde.')] })
  assert.doesNotMatch(textOf(prose), /Die Handschrift fehlt/u)
})
