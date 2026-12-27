// Check for hyperlinks in notes, text boxes and PDFs.
// Part 1: the pure link logic (notations, page numbers, finding the file, PDF annotations).
// Part 2: real Electron under Xvfb: Ctrl+click on a link opens a PDF note on the named page, a web link
//         goes to the browser (stubbed), a plain click only places the caret (Word-like), a text box link on a PDF
//         jumps to its page, links stored in the PDF jump and open, and "copy link to this page" writes a link.
//         Needs `vite build` (dist/), xvfb-run and playwright-core; skipped without them or with FANOTES_SKIP_BROWSER=1.
// FANOTES_LINK_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---- Part 1: logic -------------------------------------------------------
const server = await createServer({ root, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } })
try {
  const links = await server.ssrLoadModule('/src/lib/hyperlinks.ts')
  const { parseHyperlink: parse, pageFromAnchor: page, resolveNoteLinkPath: resolve, hyperlinkAt, headingLineForAnchor, wikiLinkHref, pdfPageLinkMarkdown, bareUrlsIn } = links

  assert.deepEqual(parse('https://example.org/a b'), { kind: 'external', url: 'https://example.org/a%20b' })
  assert.deepEqual(parse('www.example.org/x'), { kind: 'external', url: 'https://www.example.org/x' })
  assert.deepEqual(parse('mailto:a@example.org'), { kind: 'external', url: 'mailto:a@example.org' })
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', '//host/share', 'obsidian://open', '', '#', null]) assert.equal(parse(bad), null, `${bad} must stay inert`)
  assert.deepEqual(parse('Mathe/Mein%20Skript.pdf#page=12'), { kind: 'note', target: 'Mathe/Mein Skript.pdf', anchor: 'page=12' })
  assert.deepEqual(parse('#page=3'), { kind: 'note', target: '', anchor: 'page=3' })

  for (const [anchor, expected] of [['page=12', 12], ['page=12&zoom=150', 12], ['12', 12], ['Seite 12', 12], ['seite=4', 4], ['S. 7', 7], ['S.7', 7], ['p. 9', 9], ['page 2', 2], ['Gruppen', null], ['2. Kapitel', null], ['page=0', null], ['S12', null], ['', null]]) {
    assert.equal(page(anchor), expected, `page from "${anchor}"`)
  }

  const file = (relativePath) => ({ relativePath, kind: 'file' })
  const tree = [
    { relativePath: 'Mathe', kind: 'folder', children: [file('Mathe/Skript.pdf'), file('Mathe/Skript.md'), file('Mathe/Algebra.md'), file('Mathe/Kapitel 1.2.md')] },
    { relativePath: 'Physik', kind: 'folder', children: [file('Physik/Algebra.md'), file('Physik/Mechanik.md')] },
    file('Start.md'),
  ]
  assert.equal(resolve('Mathe/Skript.pdf', '', 'Start.md', tree), 'Mathe/Skript.pdf')
  assert.equal(resolve('Skript', 'page=3', 'Start.md', tree), 'Mathe/Skript.pdf', 'a page prefers the PDF')
  assert.equal(resolve('Skript', '', 'Start.md', tree), 'Mathe/Skript.md', 'without a page the text note wins')
  assert.equal(resolve('skript.PDF', '', 'Start.md', tree), 'Mathe/Skript.pdf', 'case does not matter')
  assert.equal(resolve('Algebra', '', 'Physik/Mechanik.md', tree), 'Physik/Algebra.md', 'own folder first')
  assert.equal(resolve('Algebra', '', 'Start.md', tree), 'Mathe/Algebra.md')
  assert.equal(resolve('../Mathe/Algebra.md', '', 'Physik/Mechanik.md', tree), 'Mathe/Algebra.md')
  assert.equal(resolve('../../Algebra.md', '', 'Physik/Mechanik.md', tree), null, 'never outside the vault')
  assert.equal(resolve('Kapitel 1.2', '', 'Start.md', tree), 'Mathe/Kapitel 1.2.md')
  assert.equal(resolve('Chemie/Algebra', '', 'Start.md', tree), null, 'a path never matches another folder')
  assert.equal(resolve('', 'page=2', 'Mathe/Skript.pdf', tree), 'Mathe/Skript.pdf')
  assert.equal(resolve('Fehlt', '', 'Start.md', tree), null)
  // The ending in a link is the form the note had when it was written; every form finds the note (the tablet: BacklinksTest.kt).
  for (const spelling of ['Mechanik', 'Mechanik.md', 'Mechanik.famd', 'Mechanik.fanote', 'Physik/Mechanik.fanote', 'Physik/Mechanik.famd']) assert.equal(resolve(spelling, '', 'Start.md', tree), 'Physik/Mechanik.md', spelling)
  const page1 = [{ relativePath: 'Bio', kind: 'folder', children: [file('Bio/Skizze.famd')] }, file('Skizze.pdf')]
  for (const spelling of ['Bio/Skizze', 'Bio/Skizze.md', 'Skizze.famd', 'Bio/Skizze.fanote']) assert.equal(resolve(spelling, '', 'Start.md', page1), 'Bio/Skizze.famd', spelling)
  assert.equal(resolve('Skizze.pdf', '', 'Start.md', page1), 'Skizze.pdf')
  assert.equal(resolve('Chemie/Mechanik.fanote', '', 'Start.md', tree), null, 'a path never matches another folder')
  // Another kind is another note: a PDF link never opens a text or a page, a text link never a PDF.
  for (const spelling of ['Mechanik.pdf', 'Physik/Mechanik.PDF', 'Mechanik.pdf ']) assert.equal(resolve(spelling, '', 'Start.md', tree), null, spelling)
  for (const spelling of ['a.md', 'a.markdown', 'a.famd', 'Bio/a.md', 'a.pdf.md']) assert.equal(resolve(spelling, '', 'Start.md', [file('Bio/a.pdf'), file('Roman.story')]), null, spelling)
  assert.equal(resolve('a.fanote', '', 'Start.md', [file('Bio/a.pdf')]), 'Bio/a.pdf', 'the ending of an archive says nothing about its kind')
  // Skript.md and Skript.pdf of one folder: the conversion numbered one of them, the tree keeps its old path.
  const stored = (relativePath, ...formerPaths) => ({ relativePath, kind: 'file', archivePath: relativePath.replace(/\.\w+$/u, '.fanote'), ...(formerPaths.length ? { formerPaths } : {}) })
  const numbered = [
    { relativePath: 'Mathe', kind: 'folder', children: [stored('Mathe/Skript.md'), stored('Mathe/Skript (2).pdf', 'Mathe/Skript.pdf')] },
    { relativePath: 'Bio', kind: 'folder', children: [stored('Bio/Start.md'), stored('Bio/Start (2).md', 'Bio/Start.md')] },
  ]
  for (const [target, anchor, note] of [
    ['Skript.pdf', '', 'Mathe/Skript (2).pdf'], ['Mathe/Skript.pdf', '', 'Mathe/Skript (2).pdf'], ['Skript', 'page=3', 'Mathe/Skript (2).pdf'], ['Skript (2).pdf', '', 'Mathe/Skript (2).pdf'],
    ['Skript', '', 'Mathe/Skript.md'], ['Skript.md', '', 'Mathe/Skript.md'], ['Skript.fanote', '', 'Mathe/Skript.md'],
    // Two texts of one name: with the ending the link means the old file, without it the note that has the title now.
    ['Bio/Start.md', '', 'Bio/Start (2).md'], ['Bio/Start', '', 'Bio/Start.md'],
  ]) assert.equal(resolve(target, anchor, 'Mathe/Text.md', numbered), note, `${target}#${anchor}`)
  assert.equal(resolve('Bio/Start.md', '', 'Text.md', [file('Bio/Start.md'), stored('Bio/Start (2).md', 'Bio/Start.md')]), 'Bio/Start.md', 'a file that has the name itself comes first')

  // What a link opened before pages counted, it still opens: a page never takes a link from a PDF, a text or an office file.
  const taken = [{ relativePath: 'Mathe', kind: 'folder', children: [{ relativePath: 'Mathe/Teil', kind: 'folder', children: [file('Mathe/Teil/Kapitel 1.2.pdf')] }] }, file('Kapitel 1.2.famd')]
  assert.equal(resolve('Kapitel 1.2', '', 'Mathe/Teil/Text.md', taken), 'Mathe/Teil/Kapitel 1.2.pdf', 'the PDF beside the note, not the page in the root')
  assert.equal(resolve('Kapitel 1.2.famd', '', 'Mathe/Teil/Text.md', taken), 'Kapitel 1.2.famd', 'the page when the link names it')
  const { resolveNoteLinkPath: before } = await server.ssrLoadModule('/scripts/fixtures/hyperlinks-before-pages.ts')
  let seed = 20261219
  const random = (count) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 4294967296) * count) }
  const pick = (list) => list[random(list.length)]
  const folders = ['', 'Mathe', 'Mathe/Teil', 'Bio', 'bio/Teil']
  const stems = ['Skript', 'skript', 'Kapitel 1.2', 'Übung', 'A.md', 'Blatt.famd']
  const endings = ['.md', '.markdown', '.famd', '.pdf', '.docx', '.story', '.MD', '.Pdf', '.png', '.fanote']
  const inFolder = (folder, name) => (folder ? `${folder}/${name}` : name)
  let kept = 0
  let added = 0
  const changed = []
  for (let round = 0; round < 40_000; round += 1) {
    const paths = [...new Set(Array.from({ length: 1 + random(8) }, () => inFolder(pick(folders), pick(stems) + pick(endings))))]
    const entries = paths.map(file)
    const source = random(4) ? inFolder(pick(folders), 'Text.md') : pick(paths)
    const target = `${pick(['', '', '', 'Mathe/', 'Mathe/Teil/', 'Bio/', '../', './', 'Teil/'])}${pick(stems)}${pick(['', '', '', ...endings])}`
    const anchor = pick(['', '', 'page=3', 'Gruppen'])
    const old = before(target, anchor, source, entries)
    const now = resolve(target, anchor, source, entries)
    if (old === null) {
      added += now === null ? 0 : 1
      // A note of another kind is a wrong note, not a dead link that was found.
      const named = /\.(md|markdown|famd|pdf)$/iu.exec(target)?.[1]
      if (named && now && (named.toLowerCase() === 'pdf') !== /\.pdf$/iu.test(now)) changed.push(`[[${target}]] in ${source} opens another kind: ${now} (${paths.join(', ')})`)
    }
    else if (old === now) kept += 1
    else changed.push(`[[${target}#${anchor}]] in ${source}: ${old} -> ${now} (${paths.join(', ')})`)
  }
  assert.deepEqual(changed.slice(0, 5), [], `${changed.length} links open another file than before`)
  assert.ok(kept > 2_000 && added > 500, `the random vaults must hold both cases: ${kept} kept, ${added} new`)
  console.log(`random vaults: ${kept} links unchanged, ${added} found that were dead before`)
  // The same vaults after the conversion: every note is an archive, a second one of a name is numbered and has its alias.
  let followed = 0
  const lost = []
  for (let round = 0; round < 40_000; round += 1) {
    const notes = [...new Set(Array.from({ length: 1 + random(8) }, () => inFolder(pick(folders), pick(['Skript', 'Kapitel 1.2', 'Übung', 'Blatt']) + pick(['.md', '.markdown', '.famd', '.pdf']))))]
    const stemOf = (note) => note.replace(/\.\w+$/u, '')
    // A page beside a text or a PDF of its name is their companion, not a note.
    const own = notes.filter((note) => !note.endsWith('.famd') || !notes.some((other) => other !== note && stemOf(other) === stemOf(note)))
    const names = new Set()
    const now = new Map()
    for (const note of [...own].sort((a, b) => endings.indexOf(a.slice(stemOf(a).length)) - endings.indexOf(b.slice(stemOf(b).length)))) {
      let stem = stemOf(note)
      for (let number = 2; names.has(stem.toLowerCase()); number += 1) stem = `${stemOf(note)} (${number})`
      names.add(stem.toLowerCase())
      now.set(note, stored(`${stem}${note.slice(stemOf(note).length)}`, ...(stem === stemOf(note) ? [] : [note])))
    }
    const source = pick(own)
    const linked = pick(own)
    const target = pick([linked, linked.split('/').pop(), stemOf(linked), stemOf(linked).split('/').pop()])
    const anchor = pick(['', 'page=3'])
    const old = resolve(target, anchor, source, own.map(file))
    const found = resolve(target, anchor, now.get(source).relativePath, [...now.values()])
    if (old && found === now.get(old).relativePath) followed += 1
    else lost.push(`[[${target}#${anchor}]] in ${source}: ${old} -> ${found} (${own.join(', ')})`)
  }
  assert.deepEqual(lost.slice(0, 5), [], `${lost.length} links open another note after the conversion`)
  console.log(`converted vaults: ${followed} links open the same note as before`)

  const at = (line, needle) => hyperlinkAt(line, line.indexOf(needle))?.href ?? null
  assert.equal(at('siehe [[Skript#S. 4|hier]] bitte', 'hier'), 'Skript#S.%204')
  assert.equal(at('[Buch](Mathe/Mein Skript.pdf#page=3)', 'Buch'), 'Mathe/Mein Skript.pdf#page=3')
  assert.equal(at('[Wiki](https://de.wikipedia.org/wiki/Ring_(Algebra)) x', 'Wiki'), 'https://de.wikipedia.org/wiki/Ring_(Algebra)')
  assert.equal(at('[T](https://example.org "Titel")', 'T]'), 'https://example.org')
  assert.equal(at('(siehe https://example.org/a_b_c).', 'https'), 'https://example.org/a_b_c')
  assert.equal(at('<https://example.org>', 'example'), 'https://example.org')
  assert.equal(at('`[[Code]]` Text', 'Code'), null, 'inline code is not a link')
  assert.equal(at('![Bild](bild.png)', 'Bild'), null, 'a picture is not a link')
  assert.equal(at('[[A]] und', 'und'), null)
  assert.deepEqual(bareUrlsIn('a www.example.org, b').map((url) => url.href), ['www.example.org'])

  assert.deepEqual(parse(wikiLinkHref('Fach: Bio/Zelle (neu)#page=2')), { kind: 'note', target: 'Fach: Bio/Zelle (neu)', anchor: 'page=2' })
  assert.equal(headingLineForAnchor('# A\n\n```\n## Ring Theorie\n```\n## Ring-Theorie ##', 'ring-theorie'), 6)
  assert.equal(headingLineForAnchor('# A', 'B'), null)

  assert.equal(pdfPageLinkMarkdown('Mathe/Skript.pdf', 12), '[[Mathe/Skript.pdf#page=12|Skript, S. 12]]')
  for (const name of ['Mathe/Skript.pdf', 'Mathe/Blatt #3 [neu].pdf', 'a|b/Test (1).pdf']) {
    const written = pdfPageLinkMarkdown(name, 7, 'p.')
    const found = hyperlinkAt(written, 1)
    assert.ok(found, `copied link is readable: ${written}`)
    const parsed = parse(found.href)
    assert.deepEqual([parsed.target, page(parsed.anchor)], [name, 7], written)
  }

  const pdfLinks = await server.ssrLoadModule('/src/lib/pdfLinks.ts')
  const pdf = { numPages: 9, getDestination: async (name) => (name === 'kap' ? [{ num: 4 }, { name: 'XYZ' }] : null), getPageIndex: async (ref) => ref.num }
  const target = (annotation, from = 2) => pdfLinks.pdfLinkTarget(pdf, { subtype: 'Link', ...annotation }, from)
  assert.deepEqual(await target({ dest: 'kap' }), { page: 5 })
  assert.deepEqual(await target({ dest: [7, { name: 'Fit' }] }), { page: 8 })
  assert.deepEqual(await target({ action: 'NextPage' }), { page: 3 })
  assert.deepEqual(await target({ url: 'https://example.org/' }), { url: 'https://example.org/' })
  assert.equal(await target({ url: 'file:///etc/passwd' }), null)
  assert.equal(await target({ url: 'Anderes.pdf' }), null, 'a PDF cannot open vault files')
  assert.equal(await target({ dest: 'fehlt' }), null)
  assert.equal(await pdfLinks.pdfLinkTarget(pdf, { subtype: 'Text', url: 'https://example.org/' }, 1), null)
  assert.deepEqual(pdfLinks.pdfLinkBox([100, 50, 50, 25], 200, 100), { left: 25, top: 25, width: 25, height: 25 })
  assert.equal(pdfLinks.pdfLinkBox([-50, 10, -20, 20], 200, 100), null)

  const noteText = await server.ssrLoadModule('/src/lib/noteTextMarkdown.ts')
  assert.equal(noteText.noteTextVaultLink('Skript.pdf#page=2'), 'Skript.pdf#page=2')
  assert.equal(noteText.noteTextVaultLink('#user-content-fn-1'), null)
  assert.equal(noteText.noteTextVaultLink('https://example.org'), null)
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { NoteTextFieldMarkdown } = await server.ssrLoadModule('/src/components/NoteTextFieldMarkdown.tsx')
  const render = (text, vaultLinks) => renderToStaticMarkup(createElement(NoteTextFieldMarkdown, { text, vaultLinks, onToggleTask: () => {}, onOpenLink: () => {} }))
  const html = render('siehe [[Skript.pdf#page=3|Seite drei]] und [[Algebra]]', true)
  assert.match(html, /href="Skript\.pdf#page%3D3"[^>]*>(?:<span[^>]*>)?Seite drei/u)
  assert.match(html, /href="Algebra"[^>]*>(?:<span[^>]*>)?Algebra/u)
  assert.ok(render('[[Algebra]] `[[Code]]`', true).includes('[[Code]]'), 'code keeps its brackets')
  assert.ok(render('[[Algebra]]', false).includes('[[Algebra]]'), 'without vault links the text stays as typed')
  console.log('hyperlinks logic ok')
} finally {
  await server.close()
}

// ---- Part 2: desktop -----------------------------------------------------
const skip = (why) => { console.log(`hyperlinks desktop: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, until, dismissNotices, openFile, waitPdfRendered, createReporter } = flow
const { PDFDocument, PDFName, PDFString, StandardFonts } = await import('pdf-lib')

const linkedPdf = async () => {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const pages = Array.from({ length: 8 }, (_, index) => {
    const sheet = pdf.addPage([595, 842])
    sheet.drawText(`Seite ${index + 1}`, { x: 60, y: 780, size: 24, font })
    return sheet
  })
  const annotate = (rect, extra) => pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...extra }))
  pages[0].node.set(PDFName.of('Annots'), pdf.context.obj([
    annotate([60, 700, 360, 740], { Dest: [pages[5].ref, 'Fit'] }),
    annotate([60, 620, 360, 660], { A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.org/aus-dem-pdf') } }),
  ]))
  return Buffer.from(await pdf.save())
}

const shots = process.env.FANOTES_LINK_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const report = createReporter()
const profile = createProfile('hyperlinks-', { theme: 'light' })
// A text and a PDF of one name, converted as the app does it: the PDF gets a numbered name.
for (const [name, content] of [['Doppel.md', '# Der Text\n'], ['Doppel.pdf', await linkedPdf()]]) {
  fs.writeFileSync(path.join(profile.vault, name), content)
  fs.utimesSync(path.join(profile.vault, name), new Date(Date.now() - 5 * 864e5), new Date(Date.now() - 5 * 864e5))
}
await createRequire(import.meta.url)('../electron/fanote-convert.cjs').createConverter({ appVersion: 'test', deviceName: 'Test' }).runBatch(profile.vault, { limit: 20 })
assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile.vault, '.fanotes', 'fanote-aliases.json'), 'utf8')).aliases, { 'Doppel.md': 'Doppel.fanote', 'Doppel.pdf': 'Doppel (2).fanote' })
fs.writeFileSync(path.join(profile.vault, 'Skript.pdf'), await linkedPdf())
fs.writeFileSync(path.join(profile.vault, 'Links.md'), [
  '# Links', '',
  'Zum Skript: [[Skript.pdf#page=4|Seite vier]]', '',
  'Doppelt: [[Doppel.pdf#page=8|Das andere PDF]]', '',
  'Im Netz: [Beispiel](https://example.org/notiz)', '',
  'Nackt: https://example.org/nackt', '',
  'Zum Ziel: [[Ziel#Zweiter Teil]]', '',
  'Ende.', '',
].join('\n'))
fs.writeFileSync(path.join(profile.vault, 'Ziel.md'), `# Ziel\n\n${Array.from({ length: 60 }, (_, i) => `Zeile ${i}`).join('\n\n')}\n\n## Zweiter Teil\n\nDa.\n`)
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await sleep(1000)
  await dismissNotices(page)
  const external = () => (fs.existsSync(profile.external) ? fs.readFileSync(profile.external, 'utf8') : '')
  const openNote = async (name) => {
    await openFile(page, name)
    await sleep(900)
  }
  const currentPage = () => page.evaluate(() => document.querySelector('input[aria-label="Seitennummer"]')?.value ?? '')
  const rendered = (text) => page.locator('.cm-content .cm-live-link', { hasText: text }).first()

  await openNote('Links')
  await page.locator('.cm-content', { hasText: 'Ende.' }).waitFor()
  await page.locator('.cm-line', { hasText: 'Ende.' }).click()
  if (shots) await page.screenshot({ path: path.join(shots, 'note.png') })
  // Word-like editing: the link text is edited in place, so a plain mouse click places the caret and
  // Ctrl+click (or a tap with pen or finger) follows the link, like in Word.
  const ctrl = { modifiers: ['Control'] }
  await rendered('Beispiel').click(ctrl)
  await until(() => external().includes('https://example.org/notiz'), 'web link').then(() => report.ok('a web link opens in the browser', true), (error) => report.ok('a web link opens in the browser', false, error.message))
  report.ok('the click leaves the link rendered', await rendered('Beispiel').count() === 1)
  await rendered('https://example.org/nackt').click(ctrl)
  await sleep(500)
  report.ok('a bare address is a link', external().includes('https://example.org/nackt'))

  const count = () => external().split('\n').filter((line) => line.endsWith('/notiz')).length
  await rendered('Beispiel').click()
  await sleep(400)
  report.ok('a plain click on a link only moves the caret', count() === 1, external())
  report.ok('the link stays rendered while the caret is in it', await page.locator('.cm-line', { hasText: '[Beispiel](' }).count() === 0)
  await page.keyboard.press('Alt+Enter')
  await sleep(500)
  report.ok('Alt+Enter follows the link at the caret', count() === 2, external())
  await rendered('Beispiel').click(ctrl)
  await sleep(500)
  report.ok('Ctrl+click follows the link with the caret in it', count() === 3, external())

  await rendered('Zweiter Teil').click(ctrl)
  await until(() => page.evaluate(() => [...document.querySelectorAll('.cm-line')].some((line) => line.textContent?.includes('Zweiter Teil') && line.getBoundingClientRect().top > 0 && line.getBoundingClientRect().top < innerHeight)), 'heading')
    .then(() => report.ok('a heading link opens the note at the heading', true), (error) => report.ok('a heading link opens the note at the heading', false, error.message))

  await openNote('Links')
  await page.locator('.cm-line', { hasText: 'Ende.' }).click()
  await rendered('Seite vier').click(ctrl)
  await waitPdfRendered(page, 4)
  await until(async () => await currentPage() === '4', 'page 4').then(() => report.ok('a page link opens the PDF on that page', true), async (error) => report.ok('a page link opens the PDF on that page', false, `${error.message}, page ${await currentPage()}`))

  // The PDF that got a numbered name in the conversion, not the text that has its name now.
  await openNote('Links')
  await page.locator('.cm-line', { hasText: 'Ende.' }).click()
  await rendered('Das andere PDF').click(ctrl)
  await until(async () => await currentPage() === '8', 'page 8').then(() => report.ok('a link to a PDF converted under a numbered name opens that PDF', true), async (error) => report.ok('a link to a PDF converted under a numbered name opens that PDF', false, `${error.message}, page ${await currentPage()}`))
  if (shots) await page.screenshot({ path: path.join(shots, 'numbered.png') })
  await openNote('Links')
  await page.locator('.cm-line', { hasText: 'Ende.' }).click()
  await rendered('Seite vier').click(ctrl)
  await waitPdfRendered(page, 4)
  await until(async () => await currentPage() === '4', 'page 4 again')

  // Copy link to this page.
  await sleep(800)
  await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.__copiedLink = text } })
  await page.locator('.pdf-note-toolbar button[aria-label="Weitere PDF-Aktionen"]').first().click(); await page.locator('.ftb-popover button[aria-label="Link zu dieser Seite kopieren"]').click()
  await sleep(500)
  const copied = await page.evaluate(() => window.__copiedLink)
  report.ok('copy link to this page', copied === '[[Skript.pdf#page=4|Skript, S. 4]]', copied)

  // Links stored in the PDF.
  const pageInput = page.locator('input[aria-label="Seitennummer"]').first()
  await pageInput.fill('1')
  await pageInput.press('Enter')
  await waitPdfRendered(page, 1)
  await page.waitForSelector('[data-pdf-page="1"] .pdf-page-link', { timeout: 20_000 })
  await sleep(1200)
  if (shots) await page.screenshot({ path: path.join(shots, 'pdf.png') })
  await page.locator('[data-pdf-page="1"] .pdf-page-link[title="https://example.org/aus-dem-pdf"]').click()
  await sleep(600)
  report.ok('a web link in the PDF opens in the browser', external().includes('aus-dem-pdf'), external())
  await page.locator('[data-pdf-page="1"] .pdf-page-link[title="Gehe zu Seite 6"]').click()
  await until(async () => await currentPage() === '6', 'page 6').then(() => report.ok('a page link in the PDF jumps there', true), async (error) => report.ok('a page link in the PDF jumps there', false, `${error.message}, page ${await currentPage()}`))
  await sleep(900)
  await page.keyboard.press('Alt+ArrowLeft')
  await sleep(1200)
  report.ok('Alt+Left returns to the link', await currentPage() === '1', await currentPage())

  // A text box on the PDF links to another page of it.
  await page.evaluate(() => window.fanotes.openExternal).catch(() => {})
  await page.keyboard.press('Control+p')
  await sleep(500)
  await page.keyboard.type('Textfeld')
  await sleep(400)
  await page.keyboard.press('Enter')
  await sleep(500)
  const sheet = await page.locator('[data-pdf-page="1"]').first().boundingBox()
  await page.mouse.click(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.45)
  await sleep(600)
  await page.keyboard.type('[[#page=7|weiter hinten]]')
  await page.mouse.click(sheet.x + sheet.width * 0.8, sheet.y + sheet.height * 0.7)
  const boxLink = page.locator('.note-text-field-render a', { hasText: 'weiter hinten' })
  await boxLink.waitFor({ timeout: 8000 }).then(async () => {
    await sleep(500)
    await boxLink.click()
    await until(async () => await currentPage() === '7', 'page 7').then(() => report.ok('a text box link jumps to its page', true), async (error) => report.ok('a text box link jumps to its page', false, `${error.message}, page ${await currentPage()}`))
  }, async (error) => {
    if (shots) await page.screenshot({ path: path.join(shots, 'textbox.png') })
    report.ok('a text box link is rendered', false, error.message)
  })
} catch (error) {
  report.ok('desktop flow', false, error.stack || error.message)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`hyperlinks desktop: ${report.count() - report.failed()}/${report.count()} passed`)
process.exit(report.failed() ? 1 : 0)
