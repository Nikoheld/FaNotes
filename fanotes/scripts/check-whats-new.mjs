// "Was ist neu" card: show-once rules (src/lib/whatsNew.ts) and validation of every card file in resources/whats-new/.
// Pure node, no browser. `node scripts/check-whats-new.mjs --release` additionally fails on draft items (run before a release).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cardForManualOpen, cardStrings, cardVersionsFromFiles, decideWhatsNew, validateCard } from '../src/lib/whatsNew.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(root, 'resources', 'whats-new')
const release = process.argv.includes('--release')
const failures = []
const test = (name, fn) => { try { fn() } catch (error) { failures.push(`${name}: ${error.message.split('\n')[0]}`) } }

// ---- show rules -------------------------------------------------------------------------------------------------
const cards = ['2026.11.6', '2026.11.8']
const decide = (currentVersion, lastSeen, extra = {}) => decideWhatsNew({ currentVersion, lastSeen, onboardingRequired: false, cardVersions: cards, ...extra })
test('a disabled gate (unpackaged run) neither shows nor records', () => assert.deepEqual(decide('2026.11.6', '2026.11.5', { enabled: false }), { action: 'none' }))
test('global shortcuts are blocked while the card is open (it sits above every other surface)', () => {
  const app = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
  assert.match(app, /whatsNewOpenRef\.current = Boolean\(whatsNew\.openVersion\)/u)
  assert.match(app, /if \(whatsNewOpenRef\.current && mod && letterKey !== 'q'\) return/u)
})
test('the main process gates the card on packaged builds or FANOTES_QA_VERSION', () => {
  const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
  assert.match(main, /app\.isPackaged \|\| Boolean\(process\.env\.FANOTES_QA_VERSION\)/u)
  assert.match(main, /whatsNewEnabled: whatsNewEnabled\(\)/u)
})
test('new stable with a card shows once', () => assert.deepEqual(decide('2026.11.6', '2026.11.5'), { action: 'show', cardVersion: '2026.11.6', markSeen: '2026.11.6' }))
test('upgrade from a build that never recorded a version shows', () => assert.equal(decide('2026.11.6', '').action, 'show'))
test('same version does not show again', () => assert.equal(decide('2026.11.6', '2026.11.6').action, 'none'))
test('older than seen does not show (downgrade)', () => assert.equal(decide('2026.11.6', '2026.11.8').action, 'none'))
for (const version of ['2026.11.6-beta.1', '2026.11.6-alpha.2', '2026.11.6-nightly.20261128120000.abcdef1']) {
  test(`${version} never shows nor records`, () => assert.deepEqual(decide(version, '2026.11.5'), { action: 'none' }))
}
test('fresh install does not show, it records the version', () => assert.deepEqual(decide('2026.11.6', '', { onboardingRequired: true }), { action: 'mark', markSeen: '2026.11.6' }))
test('fresh install on a beta records nothing', () => assert.deepEqual(decide('2026.11.6-beta.1', '', { onboardingRequired: true }), { action: 'none' }))
test('after a fresh install the next stable with a card shows', () => assert.equal(decide('2026.11.8', '2026.11.6').action, 'show'))
test('skipped versions show only the newest card', () => assert.deepEqual(decide('2026.11.8', '2026.11.4'), { action: 'show', cardVersion: '2026.11.8', markSeen: '2026.11.8' }))
test('a stable without its own card shows the newest older unseen card', () => assert.deepEqual(decide('2026.11.7', '2026.11.5'), { action: 'show', cardVersion: '2026.11.6', markSeen: '2026.11.7' }))
test('a stable without a card records the version but shows nothing', () => assert.deepEqual(decide('2026.11.7', '2026.11.6'), { action: 'mark', markSeen: '2026.11.7' }))
test('a card newer than the app is never shown', () => assert.equal(decide('2026.11.7', '2026.11.5', { cardVersions: ['2026.11.8'] }).action, 'mark'))
test('numeric (not text) version order', () => assert.equal(decide('2026.11.10', '2026.11.9', { cardVersions: ['2026.11.10'] }).action, 'show'))
test('a user who closed the app with the card open does not see it again', () => {
  const first = decide('2026.11.6', '2026.11.5')
  assert.equal(first.action, 'show')
  assert.equal(decide('2026.11.6', first.markSeen).action, 'none')
})
test('card versions come from file names, newest first', () => assert.deepEqual(cardVersionsFromFiles(['a/2026.11.6.json', 'a/2026.11.10.json', 'a/README.md', 'a/2026.9.1.json']), ['2026.11.10', '2026.11.6', '2026.9.1']))
test('manual open picks the card for this version or the newest older one', () => {
  assert.equal(cardForManualOpen('2026.11.7', cards), '2026.11.6')
  assert.equal(cardForManualOpen('2026.11.6-beta.1', cards), '2026.11.6')
  assert.equal(cardForManualOpen('2026.1.1', cards), '2026.11.8')
  assert.equal(cardForManualOpen('2026.11.6', []), null)
})

// ---- validator catches broken cards ----------------------------------------------------------------------------
const good = { version: '2026.11.6', title: 'T', intro: 'I', highlights: [{ icon: 'sparkles', title: 'A', text: 'B' }] }
test('validator accepts a minimal card', () => assert.deepEqual(validateCard(good, '2026.11.6'), []))
test('validator rejects a card without any desktop highlight', () => {
  assert.ok(validateCard({ ...good, highlights: [{ ...good.highlights[0], platforms: ['android'] }] }, '2026.11.6').some((e) => e.includes('desktop')))
  assert.deepEqual(validateCard({ ...good, highlights: [{ ...good.highlights[0], platforms: ['android'] }, { ...good.highlights[0], platforms: ['desktop', 'android'] }] }, '2026.11.6'), [])
})
test('validator rejects a bad icon', () => assert.ok(validateCard({ ...good, highlights: [{ ...good.highlights[0], icon: 'nope' }] }, '2026.11.6').length))
test('validator rejects a version that differs from the file name', () => assert.ok(validateCard(good, '2026.11.7').length))
test('validator rejects empty highlights and unknown fields', () => { assert.ok(validateCard({ ...good, highlights: [] }, '2026.11.6').length); assert.ok(validateCard({ ...good, extra: 1 }, '2026.11.6').length) })
test('validator rejects a bad platform and an unknown illustration', () => {
  assert.ok(validateCard({ ...good, highlights: [{ ...good.highlights[0], platforms: ['ios'] }] }, '2026.11.6').length)
  assert.ok(validateCard({ ...good, pages: [{ icon: 'users', headline: 'H', text: 'T', illustration: 'x' }] }, '2026.11.6').length)
})
test('validator allows at most 3 pages in total, counting the overview page', () => {
  const page = { icon: 'users', headline: 'H', text: 'T' }
  assert.deepEqual(validateCard({ ...good, pages: [page, page] }, '2026.11.6'), [])
  assert.ok(validateCard({ ...good, pages: [page, page, page] }, '2026.11.6').length)
  assert.deepEqual(validateCard({ ...good, overview: false, pages: [page, page, page] }, '2026.11.6'), [])
  assert.ok(validateCard({ ...good, overview: false, pages: [page, page, page, page] }, '2026.11.6').length)
  assert.ok(validateCard({ ...good, overview: false }, '2026.11.6').length)
})
test('release mode rejects drafts', () => assert.ok(validateCard({ ...good, highlights: [{ ...good.highlights[0], draft: true }] }, '2026.11.6', { release: true }).length))

// ---- the real files ----------------------------------------------------------------------------------------------
const en = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'i18n', 'en.json'), 'utf8'))
const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
test('at least one card exists', () => assert.ok(files.length > 0))
test('the README documents the format', () => assert.ok(fs.existsSync(path.join(dir, 'README.md'))))
for (const file of files) {
  test(`${file} is valid`, () => {
    const card = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
    const problems = validateCard(card, file.replace(/\.json$/u, ''), { release })
    for (const text of cardStrings(card)) if (typeof en[text] !== 'string' || !en[text].trim()) problems.push(`no English translation in resources/i18n/en.json for "${text}"`)
    assert.equal(problems.length, 0, problems.join('; '))
  })
}
for (const text of ['Was ist neu', 'Frühere Neuigkeiten', 'Zurück zur Karte', 'Überspringen', 'Weiter', 'Los geht’s', 'Entwurf', 'Neuigkeiten schließen', 'Seite']) {
  test(`UI string "${text}" is translated`, () => assert.ok(en[text]))
}

// ---- the pinned chrome is never animated -------------------------------------------------------------------------
const css = fs.readFileSync(path.join(root, 'src', 'components', 'whatsNew.css'), 'utf8')
const rule = (selector) => css.split('\n').filter((line) => line.startsWith(`${selector} {`)).join('\n')
for (const selector of ['.wn-close', '.wn-footer']) test(`${selector} has no animation and no fade`, () => assert.ok(rule(selector) && !/animation|opacity/u.test(rule(selector))))
test('the card entrance moves but never fades (the pinned buttons stay opaque)', () => assert.ok(!/@keyframes wn-card-in[^\n]*opacity/u.test(css) && !/\.wn-card \{[^}]*opacity/u.test(css)))
test('reduced motion rules exist', () => assert.ok(css.includes('.wn-reduced')))

if (failures.length) { console.log(`whats-new: ${failures.length} FAILED`); for (const f of failures) console.log(`  FAIL ${f}`); process.exit(1) }
console.log(`whats-new: ok (${files.length} card file${files.length === 1 ? '' : 's'}${release ? ', release mode' : ''})`)
