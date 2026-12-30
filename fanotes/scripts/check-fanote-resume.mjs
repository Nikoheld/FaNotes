// A typed note `Mix.md`, a PDF `Mix.pdf` and handwriting `Mix.famd` that belongs to the PDF: the conversion to .fanote (and
// the importer) is killed at every file operation, somebody goes on writing, and the next start finishes it. The PDF keeps
// its handwriting, the note gets its own, and the backup has every version. Also with the note left for later (busy), with
// a second kill, with the journal and the hard-linked backup of an older version, and after "convert back".
// Synthetic data in temp directories only. Run: node scripts/check-fanote-resume.mjs
// Child mode (internal): node scripts/check-fanote-resume.mjs --child <engine> <vault> <busy> <faultJson>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { armFault, fakePdf, famdFor, ink, sha, T0, utf8, walkFiles, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const { createConverter } = require('../electron/fanote-convert.cjs')
const { createImporter } = require('../electron/fanote-import.cjs')
const { parseFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')

const CHILD_FILE = fileURLToPath(import.meta.url)
const base = { appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000 }
const converter = (extra = {}) => createConverter({ ...base, ...extra })
const importOnce = (root, extra = {}) => createImporter({ ...base, settleMs: 0, quietMs: 0, ...extra }).run(root, { exclude: [] })
/** One start of the app: the conversion, and the importer that takes over what is loose after it. */
const start = async (engine, root, extra) => {
  if (engine === 'conversion') await converter(extra).convertVault(root)
  return importOnce(root, extra)
}

if (process.argv[2] === '--child') {
  const [, , , engine, root, busy, fault] = process.argv
  armFault(JSON.parse(fault))
  await start(engine, root, { isBusy: async (file) => file === busy })
  process.exit(0)
}

const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-resume-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
let count = 0
const folder = () => path.join(scratch, `v${count += 1}`)

const TEXT = '# Mix\n\nMein Text\n'
const LATER = `${TEXT}Noch eine Zeile\n`
const [ON_PDF, IN_NOTE, BY_SYNC] = ['s41', 's42', 's43']
// Drawn on the PDF: the drawing names the pages it was made on (FANOTE_FORMAT.md 11.3); without that nobody could tell whose it is.
const ON_PAGES = { version: 1, width: 700, pages: [900] }
const drawn = (text, n) => famdFor(text, { ink: { ...ink(n), ...(text ? {} : { pdfLayout: ON_PAGES }) } })
const FILES = { 'Mix.md': utf8(TEXT), 'Mix.pdf': fakePdf(900, 5), 'Mix.famd': drawn('', 41) }
const has = (root, file) => fsp.access(path.join(root, file)).then(() => true, () => false)
const read = (root, file) => fsp.readFile(path.join(root, file))

const kill = (engine, root, fault, busy = '') => new Promise((resolve) => {
  spawn(process.execPath, [CHILD_FILE, '--child', engine, root, busy, JSON.stringify(fault)], { stdio: 'ignore' }).on('exit', (_code, signal) => resolve(signal === 'SIGKILL'))
})

/** What happens between the kill and the next start. Returns null when the vault does not allow it at that point. */
const free = async (root) => await has(root, 'Mix.md') && !await has(root, 'Mix.famd')
const BETWEEN = {
  nothing: async () => ({}),
  'a stroke in the note': async (root) => { if (!await free(root)) return null; await write(root, 'Mix.famd', drawn(TEXT, 42)); return { note: IN_NOTE } },
  'a stroke and text in the note': async (root) => {
    if (!await free(root)) return null
    await write(root, 'Mix.md', utf8(LATER))
    await write(root, 'Mix.famd', drawn(LATER, 42))
    return { note: IN_NOTE, text: LATER }
  },
  'a stroke, then text that is not in its file yet': async (root) => {
    if (!await free(root)) return null
    await write(root, 'Mix.famd', drawn(TEXT, 42))
    await write(root, 'Mix.md', utf8(LATER))
    return { note: IN_NOTE, text: LATER }
  },
  'text only': async (root) => { if (!await has(root, 'Mix.md')) return null; await write(root, 'Mix.md', utf8(LATER)); return { text: LATER } },
  // An app that takes the file for the note's own. The PDF gets back what was written over when its archive has it, in the
  // conversion also from the backup; a backup that was made keeps it in any case.
  'a stroke of the note over the handwriting of the PDF': async (root, engine) => {
    if (!await has(root, 'Mix.md') || !await has(root, 'Mix.famd')) return null
    const { backup, pdf } = await look(root)
    await write(root, 'Mix.famd', drawn(TEXT, 42))
    return { note: IN_NOTE, withPdf: pdf.includes(ON_PDF) || (engine === 'conversion' && backup.includes(ON_PDF)), backedUp: backup.includes(ON_PDF) }
  },
  'another Mix.famd by the sync': async (root) => { if (await has(root, 'Mix.famd')) return null; await write(root, 'Mix.famd', drawn('', 43)); return { seen: BY_SYNC } },
}

const strokes = (famd) => parseFamd(famd).payload.ink.strokes.map((stroke) => stroke.id)
/** Where every stroke is: in the PDFs, in the typed notes, anywhere in the vault, in the backups. */
const look = async (root) => {
  const found = { pdf: [], markdown: [], famd: [], loose: [], backup: [], texts: [] }
  for (const file of await walkFiles(root)) {
    const hidden = file.startsWith('.fanotes/')
    if (file.endsWith('.fanote') && !hidden) {
      const { archive } = await store.readFanoteFile(path.join(root, file))
      if (archive.has('note.famd')) found[archive.kind].push(...strokes(await archive.readText('note.famd')))
      if (archive.has('note.md')) found.texts.push(await archive.readText('note.md'))
    } else if (file.endsWith('.famd')) found[hidden ? 'backup' : 'loose'].push(...strokes((await read(root, file)).toString('utf8')))
    else if (file.endsWith('.md') && !hidden) found.texts.push((await read(root, file)).toString('utf8'))
  }
  return found
}

/** What is wrong with the vault after the next starts, [] when nothing is. */
const problems = async (root, { note, seen, withPdf = true, backedUp = true, text = TEXT }) => {
  const found = await look(root)
  const wrong = []
  if (withPdf && !found.pdf.includes(ON_PDF)) wrong.push('the handwriting of the PDF is not with the PDF')
  if (found.markdown.includes(ON_PDF) || found.famd.includes(ON_PDF)) wrong.push('the handwriting of the PDF is in another note')
  if (found.pdf.includes(IN_NOTE)) wrong.push('the handwriting of the note is with the PDF')
  if (note && !found.markdown.includes(note)) wrong.push('the handwriting of the note is not with the note')
  if (seen && ![...found.pdf, ...found.markdown, ...found.famd, ...found.loose].includes(seen)) wrong.push('the handwriting the sync brought is nowhere')
  if (!found.texts.includes(text)) wrong.push('the text of the note is gone')
  if (backedUp && !found.backup.includes(ON_PDF)) wrong.push('the backup does not have the handwriting of the PDF')
  if (note && !found.backup.includes(note)) wrong.push('the backup does not have the handwriting of the note')
  return wrong
}

const FUNCTIONS = ['open', 'link', 'rename', 'unlink', 'writeFile', 'copyFile', 'rmdir']
const LANES = 3
const together = async (list, work) => {
  const left = [...list]
  await Promise.all(Array.from({ length: LANES }, async () => { while (left.length) await work(left.shift()) }))
}
/** Every state a kill can leave: `use(root, label)` gets a vault of its own for each. Returns how many there were. */
const everyKill = async (engine, busy, use, prepare = async (root) => { for (const [file, data] of Object.entries(FILES)) await write(root, file, data, 3) }) => {
  let kills = 0
  await together(FUNCTIONS.flatMap((fn) => ['before', 'after'].map((when) => ({ fn, when }))), async ({ fn, when }) => {
    for (let n = 1; ; n += 1) {
      const root = folder()
      await prepare(root)
      if (!await kill(engine, root, { fn, when, n }, busy)) return
      kills += 1
      await use(root, `${when} ${fn} ${n}`)
      await fsp.rm(root, { recursive: true, force: true })
    }
  })
  return kills
}
const copyOf = async (root) => { const copy = folder(); await fsp.cp(root, copy, { recursive: true, preserveTimestamps: true }); return copy }

for (const [engine, busy] of [['conversion', ''], ['conversion', 'Mix.md'], ['importer', ''], ['importer', 'Mix.md']]) {
  test(`${engine}${busy ? ', the note is left for later' : ''}: killed at every file operation, then somebody goes on`, async () => {
    const wrong = []
    const acted = {}
    const kills = await everyKill(engine, busy, async (killed, label) => {
      for (const [name, act] of Object.entries(BETWEEN)) {
        const root = await copyOf(killed)
        const expected = await act(root, engine)
        if (expected) {
          acted[name] = (acted[name] ?? 0) + 1
          // Somebody who writes in the note has it open: it waits at the next start as well.
          if (busy) await start(engine, root, { isBusy: async (file) => file === busy })
          for (let starts = 0; starts < 2; starts += 1) await start(engine, root)
          for (const problem of await problems(root, expected)) wrong.push(`${label}, ${name}: ${problem}`)
        }
        await fsp.rm(root, { recursive: true, force: true })
      }
    })
    assert.deepEqual(wrong, [])
    assert.ok(kills > 40, `${kills} kills`)
    // The importer takes the text first: without its PDF's handwriting it is only seen when it waits.
    for (const name of Object.keys(BETWEEN)) if (engine === 'conversion' || busy) assert.ok(acted[name] > 5, `${name}: ${acted[name]}`)
  })
}

/** A vault killed right after `Mix.famd` was removed, and `Mix.md` is still there with a stroke of its own. */
const killedAndDrawn = async () => {
  for (let n = 1; n < 40; n += 1) {
    const root = folder()
    for (const [file, data] of Object.entries(FILES)) await write(root, file, data, 3)
    assert.ok(await kill('conversion', root, { fn: 'unlink', when: 'after', n }), 'the state was reached')
    if (!await has(root, 'Mix.pdf') && await free(root)) { await BETWEEN['a stroke in the note'](root); return root }
    await fsp.rm(root, { recursive: true, force: true })
  }
  throw new Error('never reached')
}

test('conversion: the next start is killed as well, at every file operation', async () => {
  const drawnVault = await killedAndDrawn()
  const wrong = []
  const kills = await everyKill('conversion', '', async (root, label) => {
    for (let starts = 0; starts < 2; starts += 1) await start('conversion', root)
    for (const problem of await problems(root, { note: IN_NOTE })) wrong.push(`${label}: ${problem}`)
  }, (root) => fsp.cp(drawnVault, root, { recursive: true, preserveTimestamps: true }))
  assert.deepEqual(wrong, [])
  assert.ok(kills > 20, `${kills} kills`)
})

test('conversion: "convert back" afterwards gives both notes their handwriting', async () => {
  const root = await killedAndDrawn()
  await start('conversion', root)
  const result = await converter().revertVault(root)
  assert.deepEqual(result.failed, [])
  const files = (await walkFiles(root)).filter((file) => !file.startsWith('.fanotes/'))
  assert.deepEqual(files.filter((file) => file.endsWith('.fanote')), [])
  const famds = files.filter((file) => file.endsWith('.famd'))
  assert.deepEqual((await Promise.all(famds.map(async (file) => strokes((await read(root, file)).toString('utf8'))))).flat().sort(), [ON_PDF, IN_NOTE])
  // The handwriting lies beside the note it was made in.
  for (const file of famds) {
    const own = strokes((await read(root, file)).toString('utf8'))[0] === ON_PDF ? '.pdf' : '.md'
    assert.ok(files.includes(file.replace(/\.famd$/u, own)), `${file} beside its ${own}`)
  }
})

test('a program that writes into the old file in place does not change the backup', async () => {
  for (const engine of ['conversion', 'importer']) {
    let checked = 0
    await everyKill(engine, '', async (root) => {
      for (const file of (await walkFiles(root)).filter((name) => name.startsWith('.fanotes/legacy-backup/') && name.endsWith('/Mix.famd') && !name.includes('/.leaving/'))) {
        if (!await has(root, 'Mix.famd')) continue
        await fsp.writeFile(path.join(root, 'Mix.famd'), drawn(TEXT, 42))
        assert.equal(sha(await read(root, file)), sha(FILES['Mix.famd']), `${engine}: ${file}`)
        checked += 1
      }
    })
    assert.ok(checked > 3, `${engine}: ${checked}`)
  }
})

test('conversion: resumed from an older version, whose backup was a hard link that the next writer changed too', async () => {
  const wrong = []
  let written = 0
  await everyKill('conversion', '', async (root, label) => {
    const backup = (await walkFiles(root)).find((name) => name.startsWith('.fanotes/legacy-backup/') && name.endsWith('/Mix.famd'))
    if (!backup || !await has(root, 'Mix.famd') || !await has(root, 'Mix.md')) return
    // Before the archive is there, the writer has overwritten the only copy: nobody can bring that back.
    if (!(await look(root)).pdf.includes(ON_PDF)) return
    written += 1
    await fsp.rm(path.join(root, backup))
    await fsp.link(path.join(root, 'Mix.famd'), path.join(root, backup))
    await fsp.writeFile(path.join(root, 'Mix.famd'), drawn(TEXT, 42))
    for (let starts = 0; starts < 2; starts += 1) await start('conversion', root)
    for (const problem of await problems(root, { note: IN_NOTE })) if (!problem.startsWith('the backup')) wrong.push(`${label}: ${problem}`)
  })
  assert.deepEqual(wrong, [])
  assert.ok(written > 3, `${written} states`)
})

// ── A PDF and a typed note of one name, each with files that change while the conversion is cut off (11.3) ──────────────

const SIDE = '.fanotes/pdf-side/Mix.pdf.famd'
const INK_LINE = '<!-- fanotes-ink:draw-1 -->'
const pen = (...ns) => ({ ...ink(ns[0]), strokes: ns.flatMap((n) => ink(n).strokes) })
/** What nobody typed into was drawn on the PDF, and names its pages. `unsigned`: it does not, so nobody can tell whose it is while note and PDF are loose. */
const unsigned = (...ns) => famdFor('', { ink: pen(...ns) })
const penned = (text, ns, more = {}) => famdFor(text, { ...(ns.length ? { ink: { ...pen(...ns), ...(text ? {} : { pdfLayout: ON_PAGES }) } } : {}), ...more })
/** Side pages as the app writes them: one entry per page of the PDF. */
const sided = (...ns) => famdFor('', { ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'Mix.pdf', updatedAt: '2026-03-01T10:00:00.000Z', ink: ns.map((n) => ({ page: n, width: 595, height: 842, ink: { sourceWidth: 1, sourceHeight: 1, ...ink(n) } })) } })
const idsIn = (value) => {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(idsIn)
  return Array.isArray(value.points) ? [value.id] : [...idsIn(value.ink), ...idsIn(value.strokes)]
}
const idsOf = (famd) => idsIn(parseFamd(famd).payload?.ink)

/** Every stroke by the place it is in. `pdf`, `note`, `page`: archives; `loose`, `side`: files of the vault. */
const places = async (root) => {
  const at = { pdf: [], note: [], page: [], pdfSide: [], loose: [], side: [], backup: [], kept: [] }
  for (const file of await walkFiles(root)) {
    const kept = file.startsWith('.fanotes/legacy-backup/')
    if (file.endsWith('.fanote')) {
      const { archive } = await store.readFanoteFile(path.join(root, file))
      const [own, side] = await Promise.all(['note.famd', 'side-pages.famd'].map(async (entry) => (archive.has(entry) ? idsOf(await archive.readText(entry)) : [])))
      if (kept) at.kept.push(...own, ...side)
      else { at[{ pdf: 'pdf', markdown: 'note', famd: 'page' }[archive.kind]].push(...own); at.pdfSide.push(...side) }
    } else if (file.endsWith('.famd')) at[kept ? 'backup' : file.startsWith('.fanotes/') ? 'side' : 'loose'].push(...idsOf((await read(root, file)).toString('utf8')))
  }
  return Object.fromEntries(Object.entries(at).map(([name, ids]) => [name, [...new Set(ids)].sort()]))
}

/** The vaults: whose `Mix.famd` is, and how it says so. */
const VAULTS = {
  'the PDF has the handwriting': { 'Mix.md': utf8(TEXT), 'Mix.pdf': fakePdf(900, 5), 'Mix.famd': penned('', [41]), [SIDE]: sided(51) },
  'the PDF has the handwriting, which says so': { 'Mix.md': utf8(TEXT), 'Mix.pdf': fakePdf(900, 5), 'Mix.famd': penned('', [41], { pdfFrame: 2 }), [SIDE]: sided(51) },
  'the typed note has the handwriting': { 'Mix.md': utf8(TEXT), 'Mix.pdf': fakePdf(900, 5), 'Mix.famd': penned(TEXT, [42]), [SIDE]: sided(51) },
  'the typed note names its drawing': { 'Mix.md': utf8(`${TEXT}${INK_LINE}\n`), 'Mix.pdf': fakePdf(900, 5), 'Mix.famd': famdFor('', { ink: { ...pen(42), id: 'draw-1' } }), [SIDE]: sided(51) },
}
const ofPdf = (name) => name.startsWith('the PDF')
/** The same handwriting with more or other strokes, as the vault `name` has it. */
const ownInk = (name, ...ns) => (name.endsWith('says so') ? penned('', ns, { pdfFrame: 2 }) : name.endsWith('its drawing') ? famdFor('', { ink: { ...pen(...ns), id: 'draw-1' } }) : penned(ofPdf(name) ? '' : TEXT, ns))
const inAny = (at, id, ...names) => names.some((name) => at[name].includes(id))

/**
 * What is written while nothing runs, and what has to be true after the next starts: `null` when it cannot happen then.
 * `check(at, was)` names what is wrong; `was`: where the strokes were before it was written.
 */
const LATER_FILES = {
  'more strokes in the same handwriting, by the sync': async (root, name) => {
    await write(root, 'Mix.famd', ownInk(name, ofPdf(name) ? 41 : 42, 43))
    return (at) => (ofPdf(name)
      ? [!at.pdf.includes('s41') && 'the PDF lost its stroke', !at.pdf.includes('s43') && 'the new stroke is not with the PDF', inAny(at, 's41', 'note', 'page') && 'the ink of the PDF is in another note', inAny(at, 's43', 'note', 'page') && 'the new stroke of the PDF is in another note']
      : [!at.note.includes('s42') && 'the note lost its stroke', !at.note.includes('s43') && 'the new stroke is not with the note', inAny(at, 's42', 'pdf', 'page') && 'the ink of the note is elsewhere', inAny(at, 's43', 'pdf', 'page') && 'the new stroke of the note is elsewhere'])
  },
  'more strokes AND changed side pages': async (root, name) => {
    await write(root, 'Mix.famd', ownInk(name, ofPdf(name) ? 41 : 42, 43))
    await write(root, SIDE, sided(51, 52))
    return (at) => [
      !(ofPdf(name) ? at.pdf : at.note).includes('s43') && 'the new stroke is not where it belongs', inAny(at, 's43', ofPdf(name) ? 'note' : 'pdf', 'page') && 'the new stroke is in another note',
      !['s51', 's52'].every((id) => at.pdfSide.includes(id)) && 'the side pages are not with the PDF',
    ]
  },
  'an erased stroke': async (root, name) => {
    if (!ofPdf(name)) return null
    const late = !await has(root, 'Mix.pdf')
    await write(root, 'Mix.famd', ownInk(name, 43))
    return (at) => [
      inAny(at, 's43', 'note', 'page') && 'the ink of the PDF is in another note', !inAny(at, 's43', 'pdf', 'loose') && 'the new handwriting is nowhere',
      late && !at.pdf.includes('s41') && 'handwriting without the old stroke took its place',
    ]
  },
  // The combination nobody had tried: both files at once, and the `.famd` is that of the other note.
  'the other note over the handwriting AND changed side pages': async (root, name, was, engine) => {
    if (!await has(root, 'Mix.md') || !await has(root, 'Mix.famd')) return null
    await write(root, 'Mix.famd', ofPdf(name) ? penned(TEXT, [44]) : penned('', [44]))
    await write(root, SIDE, sided(51, 52))
    // Before the archive or a backup has it, nobody can bring back what was written over. The importer keeps no plan: until
    // it has written the archive, there is only the file as it is now, and the old handwriting stays in the backup.
    const safe = (id) => inAny(was, id, 'pdf', 'note', 'kept') || (engine === 'conversion' && was.backup.includes(id))
    return (at) => (ofPdf(name)
      ? [!at.note.includes('s44') && 'the ink of the note is not with the note', at.pdf.includes('s44') && 'the ink of the note is with the PDF', safe('s41') && !at.pdf.includes('s41') && 'the PDF lost its handwriting']
      : [at.note.includes('s44') && 'the ink of the PDF is with the note', !inAny(at, 's44', 'pdf', 'loose') && 'the ink of the PDF is nowhere', safe('s42') && !at.note.includes('s42') && 'the note lost its handwriting']
    ).concat(!['s51', 's52'].every((id) => at.pdfSide.includes(id)) && 'the side pages are not with the PDF')
  },
  'the other note over the handwriting AND new text': async (root, name, was, engine) => {
    if (ofPdf(name) || !await has(root, 'Mix.md') || !await has(root, 'Mix.famd')) return null
    await write(root, 'Mix.famd', penned('', [44]))
    await write(root, 'Mix.md', utf8(name.endsWith('its drawing') ? `${LATER}${INK_LINE}\n` : LATER))
    const safe = inAny(was, 's42', 'note', 'kept') || (engine === 'conversion' && was.backup.includes('s42'))
    return (at) => [at.note.includes('s44') && 'the ink of the PDF is with the note', !inAny(at, 's44', 'pdf', 'loose') && 'the ink of the PDF is nowhere', safe && !at.note.includes('s42') && 'the note lost its handwriting']
  },
  'side pages alone': async (root) => {
    await write(root, SIDE, sided(51, 52))
    return (at) => [!['s51', 's52'].every((id) => at.pdfSide.includes(id)) && 'the side pages are not with the PDF']
  },
  'side pages without the old one': async (root) => {
    const late = !await has(root, 'Mix.pdf')
    await write(root, SIDE, sided(52))
    return (at, left) => [
      !inAny(at, 's52', 'pdfSide', 'side') && 'the new side page is nowhere', late && !at.pdfSide.includes('s51') && 'the old side page is gone from the PDF',
      at.side.includes('s52') && !left.some((note) => note.path === SIDE && note.reason === 'unclear') && 'the side pages stay loose and nobody says so',
    ]
  },
}

/** Path -> content of every file: what may not change by starting the app again. */
const contentOf = async (root) => Object.fromEntries(await Promise.all((await walkFiles(root)).sort().map(async (file) => [file, sha(await read(root, file))])))

for (const [name, files] of Object.entries(VAULTS)) {
  for (const [engine, busy] of [['conversion', ''], ['conversion', 'Mix.md'], ['importer', ''], ['importer', 'Mix.md']]) {
    test(`${name}: ${engine}${busy ? ', the note is left for later' : ''} killed at every file operation, then files change`, async () => {
      const wrong = []
      const acted = {}
      const go = async (killed, label) => {
        const was = await places(killed)
        for (const [what, act] of Object.entries(LATER_FILES)) {
          const root = await copyOf(killed)
          const check = await act(root, name, was, engine)
          if (check) {
            acted[what] = (acted[what] ?? 0) + 1
            if (busy) await start(engine, root, { isBusy: async (file) => file === busy })
            let last
            for (let starts = 0; starts < 2; starts += 1) last = await start(engine, root)
            const at = await places(root)
            const lost = was.backup.filter((id) => !Object.values(at).some((ids) => ids.includes(id)))
            if (lost.length) wrong.push(`${label}, ${what}: ${lost} was in the backup and is nowhere`)
            for (const problem of check(at, last.left).filter(Boolean)) wrong.push(`${label}, ${what}: ${problem}`)
            const before = await contentOf(root)
            await start(engine, root)
            const again = await contentOf(root)
            const moved = [...new Set([...Object.keys(before), ...Object.keys(again)])].filter((file) => before[file] !== again[file])
            if (moved.length) wrong.push(`${label}, ${what}: one more start changed ${moved.map((file) => file.replace(/[0-9a-f]{32}/gu, '<run>')).join(', ')}`)
          }
          await fsp.rm(root, { recursive: true, force: true })
        }
      }
      const prepare = async (root) => { for (const [file, data] of Object.entries(files)) await write(root, file, data, 3) }
      const kills = await everyKill(engine, busy, go, prepare)
      // Files that come long after everything is done.
      const done = folder()
      await prepare(done)
      for (let starts = 0; starts < 2; starts += 1) await start(engine, done)
      await go(done, 'finished')
      assert.deepEqual(wrong, [])
      assert.ok(kills > 40, `${kills} kills`)
      for (const what of ['more strokes in the same handwriting, by the sync', 'more strokes AND changed side pages', 'side pages alone']) assert.ok(acted[what] > 40, `${what}: ${acted[what]}`)
    })
  }
}

const RECORD = 'the PDF has the handwriting'
/** A finished conversion of the first vault, and where its PDF is. */
const converted = async (files = VAULTS[RECORD], engine = 'conversion') => {
  const root = folder()
  for (const [file, data] of Object.entries(files)) await write(root, file, data, 3)
  for (let starts = 0; starts < 2; starts += 1) await start(engine, root)
  for (const file of (await walkFiles(root)).filter((name) => name.endsWith('.fanote') && !name.startsWith('.'))) {
    if ((await store.readFanoteFile(path.join(root, file))).archive.kind === 'pdf') return { root, archive: file }
  }
  throw new Error('no archive of the PDF')
}
/** The archive with another `note.famd`, as the app saves it. */
const redraw = async (root, name, famd) => {
  const { archive } = await store.readFanoteFile(path.join(root, name))
  const { manifest } = archive
  const { bytes } = await store.core.writeFanote({
    kind: manifest.kind, title: manifest.title, created: manifest.created, modified: manifest.modified, generator: store.generatorFor('test'),
    entries: (await archive.readAll()).set('note.famd', new Uint8Array(utf8(famd))), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, unknownKeys: archive.unknownKeys,
  })
  await fsp.writeFile(path.join(root, name), bytes)
}

/** What has to stay loose, each time with the reason that is shown. */
const STAYS = {
  'the archive was changed since': async () => {
    const { root, archive } = await converted()
    await redraw(root, archive, penned('', [41, 45]))
    await write(root, 'Mix.famd', penned('', [41, 43, 45]))
    return { root, reason: 'unclear', pdf: ['s41', 's45'] }
  },
  'a stroke was erased in the archive': async () => {
    const { root, archive } = await converted({ ...VAULTS[RECORD], 'Mix.famd': penned('', [41, 45]) })
    await redraw(root, archive, penned('', [41]))
    await write(root, 'Mix.famd', penned('', [41, 43, 45]))
    return { root, reason: 'unclear', pdf: ['s41'] }
  },
  'a stroke was erased in the file': async () => {
    const { root } = await converted()
    await write(root, 'Mix.famd', penned('', [43]))
    return { root, reason: 'unclear', pdf: ['s41'] }
  },
  'a stroke was moved in the file': async () => {
    const { root } = await converted()
    await write(root, 'Mix.famd', famdFor('', { ink: { version: 1, strokes: [{ id: 's41', points: [[5, 5], [46, 46]] }, ...ink(43).strokes], pdfLayout: ON_PAGES } }))
    return { root, reason: 'unclear', pdf: ['s41'] }
  },
  'the archive had no handwriting, and the file does not say where it was written': async () => {
    const { 'Mix.famd': _ink, ...files } = VAULTS[RECORD]
    const { root } = await converted(files)
    await write(root, 'Mix.famd', unsigned(43))
    return { root, reason: 'unclear', pdf: [] }
  },
  'the archive has a text box on an empty sheet that lies elsewhere': async () => {
    const sheet = (origin, ...ns) => penned('', [], { ink: { version: 1, pdfLayout: ON_PAGES, sourceWidth: 900, sourceHeight: 1200, ...origin, strokes: ns.flatMap((n) => ink(n).strokes) }, textFields: [{ id: 'b1', x: 0.1, y: 0.1, text: 'Text' }] })
    const { root } = await converted({ ...VAULTS[RECORD], 'Mix.famd': sheet({}) })
    await write(root, 'Mix.famd', sheet({ sourceOriginY: 5 }, 43))
    return { root, reason: 'unclear', pdf: [] }
  },
  'no record of this device': async () => {
    const { root } = await converted()
    for (const file of (await walkFiles(root)).filter((name) => name.startsWith('.fanotes/'))) await fsp.rm(path.join(root, file))
    await write(root, 'Mix.famd', penned('', [41, 43]))
    return { root, reason: 'unclear', pdf: ['s41'] }
  },
  'the archive is damaged': async () => {
    const { root, archive } = await converted()
    const bytes = await read(root, archive)
    await fsp.writeFile(path.join(root, archive), bytes.subarray(0, bytes.length >> 1))
    await write(root, 'Mix.famd', penned('', [41, 43]))
    return { root, reason: 'unreadable', pdf: null }
  },
  'the file is damaged': async () => {
    const { root } = await converted()
    const whole = penned('', [41, 43])
    await write(root, 'Mix.famd', whole.slice(0, whole.length - 20))
    return { root, reason: 'damaged', pdf: ['s41'] }
  },
  'a typed note of the name is still loose beside it': async () => {
    const { root, archive } = await converted()
    await redraw(root, archive, penned('', [41, 45]))
    await write(root, 'Mix.md', utf8('# Another\\n'))
    await write(root, 'Mix.famd', penned('', [41, 43]))
    return { root, reason: 'unclear', pdf: ['s41', 's45'] }
  },
}
for (const [what, make] of Object.entries(STAYS)) {
  test(`stays loose and is reported: ${what}. Ten more starts change nothing`, async () => {
    const { root, reason, pdf } = await make()
    const loose = sha(await read(root, 'Mix.famd'))
    const first = await start('conversion', root)
    assert.deepEqual(first.left.filter((note) => note.path === 'Mix.famd').map((note) => note.reason), [reason])
    // The start after one that converted something writes the end of that down.
    await start('conversion', root)
    const before = await contentOf(root)
    for (let starts = 0; starts < 10; starts += 1) {
      const { left } = await start('conversion', root)
      assert.deepEqual(left.filter((note) => note.path === 'Mix.famd').map((note) => note.reason), [reason], `start ${starts + 2}`)
    }
    assert.deepEqual(await contentOf(root), before)
    assert.equal(sha(await read(root, 'Mix.famd')), loose)
    if (pdf) { const at = await places(root); assert.deepEqual(at.pdf, pdf); assert.deepEqual([at.note, at.page], [[], []]) }
  })
}

test('an open PDF: the handwriting waits, and goes into the archive when it is closed', async () => {
  const { root, archive } = await converted()
  await write(root, 'Mix.famd', penned('', [41, 43]))
  const before = await contentOf(root)
  const open = { isBusy: async (_file, name) => name === archive }
  for (let starts = 0; starts < 3; starts += 1) assert.deepEqual((await start('conversion', root, open)).left.map((note) => [note.path, note.reason]), [['Mix.famd', 'busy']])
  assert.deepEqual(await contentOf(root), before)
  await start('conversion', root)
  const at = await places(root)
  assert.deepEqual([at.pdf, at.loose, at.note], [['s41', 's43'], [], []])
  assert.ok(at.kept.includes('s41'), 'the archive as it was is in the backup')
  assert.ok(at.backup.includes('s43'), 'and the file')
})

test('later files, one after the other: each that has everything goes in, and "convert back" gives the last', async () => {
  const { root } = await converted()
  for (const ns of [[41, 43], [41, 43, 44], [41, 43, 44, 45]]) { await write(root, 'Mix.famd', penned('', ns)); await write(root, SIDE, sided(51, ...ns.slice(1))); await start('conversion', root) }
  const at = await places(root)
  assert.deepEqual([at.pdf, at.pdfSide, at.loose, at.side], [['s41', 's43', 's44', 's45'], ['s43', 's44', 's45', 's51'], [], []])
  assert.deepEqual((await converter().revertVault(root)).failed, [])
  const back = await places(root)
  assert.deepEqual([back.loose, back.side], [['s41', 's43', 's44', 's45'], ['s43', 's44', 's45', 's51']])
})

test('killed while the handwriting replaces that of the archive: every stroke stays, and the next start ends it', async () => {
  const wrong = []
  const { root: made } = await converted()
  await write(made, 'Mix.famd', penned('', [41, 43]))
  await write(made, SIDE, sided(51, 52))
  const kills = await everyKill('conversion', '', async (root, label) => {
    const cut = await places(root)
    if (!cut.pdf.includes('s41') || !inAny(cut, 's43', 'pdf', 'loose', 'backup')) wrong.push(`${label}: a stroke is gone after the kill`)
    for (let starts = 0; starts < 2; starts += 1) await start('conversion', root)
    const at = await places(root)
    if (JSON.stringify([at.pdf, at.pdfSide, at.loose, at.side, at.note, at.page]) !== JSON.stringify([['s41', 's43'], ['s51', 's52'], [], [], [], []])) wrong.push(`${label}: ${JSON.stringify(at)}`)
    if (!at.kept.includes('s41')) wrong.push(`${label}: no archive as it was in the backup`)
  }, (root) => fsp.cp(made, root, { recursive: true, preserveTimestamps: true }))
  assert.deepEqual(wrong, [])
  assert.ok(kills > 20, `${kills} kills`)
})

/**
 * A note that is planned again with its own handwriting (or side pages) from the backup, because another file is at their place, and
 * is not converted then. `other`: what is written after the kill, `own` and `foreign`: the strokes of the two.
 */
const GIVEN_UP = {
  'handwriting of a typed note': {
    files: VAULTS['the typed note has the handwriting'], main: 'Mix.md', kind: 'markdown', own: 's42', foreign: 's43', home: 'note',
    other: async (root) => { if (!await has(root, 'Mix.md')) return false; await write(root, 'Mix.famd', penned('', [43])); await write(root, 'Mix.md', utf8(LATER)); return true },
  },
  'handwriting of a PDF': {
    files: VAULTS[RECORD], main: 'Mix.pdf', kind: 'pdf', own: 's41', foreign: 's43', home: 'pdf',
    other: async (root) => { await write(root, 'Mix.famd', penned(TEXT, [43])); await write(root, SIDE, sided(51, 52)); return true },
  },
  'side pages of a PDF': {
    files: VAULTS[RECORD], main: 'Mix.pdf', kind: 'pdf', own: 's51', foreign: 's52', home: 'pdfSide',
    other: async (root) => { await write(root, SIDE, sided(52)); return true },
  },
}
/** A converter that cannot write archives of `kind`. */
const cannotWrite = (kind, code = 'EIO') => converter({ writeFanote: async (input) => { if (input.kind === kind) throw Object.assign(new Error('not now'), { code }); return store.core.writeFanote(input) } })
const lastItem = async (root, main) => JSON.parse(await read(root, '.fanotes/fanote-migration.json')).items.findLast((item) => item.mainPath === main)
const VISIBLE = ['pdf', 'note', 'page', 'pdfSide', 'loose', 'side']
const ENDS = {
  // Three times, then the user asks again.
  'given up after three tries': async (root, { main, kind, own, home }) => {
    const failing = cannotWrite(kind)
    await failing.convertVault(root)
    if ((await lastItem(root, main)).state !== 'failed') return ['it did not fail']
    const wrong = []
    const { apart } = await failing.status(root)
    if (apart?.length !== 1) wrong.push(`reported: ${JSON.stringify(apart)}`)
    const at = await places(root)
    if (!inAny(at, own, 'loose', 'side')) wrong.push('its own is not back after it was given up')
    const before = await contentOf(root)
    for (let starts = 0; starts < 3; starts += 1) await failing.convertVault(root, { stragglers: true })
    if (JSON.stringify(await contentOf(root)) !== JSON.stringify(before)) wrong.push('more starts change files')
    await converter().convertVault(root, { explicit: true })
    const again = await places(root)
    if (!again[home].includes(own)) wrong.push(`asked again, its own is not with it: ${JSON.stringify(again)}`)
    if (VISIBLE.some((name) => name !== home && again[name].includes(own))) wrong.push(`asked again, its own is there twice: ${JSON.stringify(again)}`)
    if ((await converter().status(root)).apart?.length) wrong.push('still reported')
    return wrong
  },
  'given up, and the importer goes on': async (root, { kind }) => {
    await cannotWrite(kind).convertVault(root)
    for (let starts = 0; starts < 2; starts += 1) await importOnce(root)
    return []
  },
  'given up, the copy is edited, and the user asks again': async (root, { kind, own, home }) => {
    await cannotWrite(kind).convertVault(root)
    const [{ path: copy } = {}] = (await converter().status(root)).apart ?? []
    if (!copy) return ['not reported']
    await write(root, copy, home === 'pdfSide' ? sided(Number(own.slice(1)), 60) : penned('', [Number(own.slice(1)), 60]))
    await converter().convertVault(root, { explicit: true })
    const at = await places(root)
    return [!at[home].includes(own) && 'its own is not with it', !VISIBLE.some((name) => at[name].includes('s60')) && 'the edit of the copy is gone'].filter(Boolean)
  },
  'converted back before its archive was written': async (root, { main, kind }) => {
    await assert.rejects(cannotWrite(kind, 'ENOSPC').convertVault(root))
    if ((await lastItem(root, main)).state !== 'planned') return ['it is not planned']
    const { failed } = await converter().revertVault(root)
    const wrong = failed.map(({ path: file, error }) => `${file}: ${error}`)
    if ((await converter().status(root)).apart?.length !== 1) wrong.push('not reported')
    return wrong
  },
  'left out, because its folder is shared by now': async (root, { main, kind }) => {
    await assert.rejects(cannotWrite(kind, 'ENOSPC').convertVault(root))
    await converter().convertVault(root, { exclude: [main] })
    return (await lastItem(root, main)).state === 'excluded' ? [] : ['it is not left out']
  },
}
/** Another document under the name of the note, as somebody puts it there while nothing runs. */
const otherDocument = (root, main) => write(root, main, main.endsWith('.pdf') ? fakePdf(700, 9) : utf8('# Einkauf\n\nBrot\nMilch\nKäse\n'))
/** What is wrong when the note of the name is another document by now: what the old one had must not be in it, and has to be a page or a file of its own. */
const strange = async (root, { own, home }, label) => {
  const at = await places(root)
  return [at[home].includes(own) && `${label}: it went into another document of that name`, !inAny(at, own, 'page', 'loose', 'side') && `${label}: it is no page of its own: ${JSON.stringify(at)}`].filter(Boolean)
}
Object.assign(ENDS, {
  'given up, and another document gets the name': async (root, { main, kind, own, home }) => {
    await cannotWrite(kind).convertVault(root)
    await otherDocument(root, main)
    const wrong = []
    for (const options of [{ stragglers: true }, { explicit: true }]) {
      const copy = await copyOf(root)
      for (let starts = 0; starts < 2; starts += 1) await converter().convertVault(copy, options)
      wrong.push(...await strange(copy, { own, home }, JSON.stringify(options)))
      if ((await converter().status(copy)).apart?.length !== 1) wrong.push(`${JSON.stringify(options)}: not reported any more`)
      await fsp.rm(copy, { recursive: true, force: true })
    }
    return wrong
  },
  'killed again before its archive was written, and another document gets the name': async (root, { main, kind, own, home }) => {
    await assert.rejects(cannotWrite(kind, 'ENOSPC').convertVault(root))
    await otherDocument(root, main)
    for (let starts = 0; starts < 2; starts += 1) await converter().convertVault(root)
    const wrong = await strange(root, { own, home }, 'the next starts')
    if ((await converter().status(root)).apart?.length !== 1) wrong.push('not reported')
    return wrong
  },
  'converted back, and another document gets the name': async (root, { main, kind, own, home }) => {
    await assert.rejects(cannotWrite(kind, 'ENOSPC').convertVault(root))
    await converter().revertVault(root)
    await otherDocument(root, main)
    await converter().convertVault(root, { explicit: true })
    return strange(root, { own, home }, 'converted again')
  },
})
for (const [what, scene] of Object.entries(GIVEN_UP)) {
  test(`${what} that is in the backup only comes back when the note is not converted after all`, async () => {
    const wrong = []
    let met = 0
    let home = 0
    await everyKill('conversion', '', async (killed, label) => {
      if (!await scene.other(killed)) return
      // Only where the note takes it from the backup: elsewhere it still has its file, or is an archive already.
      const probe = await copyOf(killed)
      await cannotWrite(scene.kind, 'ENOSPC').convertVault(probe).catch(() => {})
      const item = await lastItem(probe, scene.main).catch(() => null)
      const taken = item?.state === 'planned' && Object.entries(item.fromBackup ?? {}).some(([file]) => /\.famd$/u.test(file))
      await fsp.rm(probe, { recursive: true, force: true })
      if (!taken) return
      // The other note took its handwriting along: the place is free, and its own goes back there.
      const back = await copyOf(killed)
      await cannotWrite(scene.kind).convertVault(back)
      if (!(await converter().status(back)).apart?.length) {
        home += 1
        if (!idsOf(await fsp.readFile(path.join(back, placeOf(scene)), 'utf8')).includes(scene.own)) wrong.push(`${label}: not at its place`)
        await otherDocument(back, scene.main)
        for (let starts = 0; starts < 2; starts += 1) await start('conversion', back)
        wrong.push(...await strange(back, scene, `${label}, back at its place`))
        if ((await converter().status(back)).apart?.length < 1) wrong.push(`${label}, back at its place: not reported`)
        return
      }
      met += 1
      for (const [end, act] of Object.entries(ENDS)) {
        const root = await copyOf(killed)
        for (const problem of await act(root, scene)) wrong.push(`${label}, ${end}: ${problem}`)
        const at = await places(root)
        for (const id of [scene.own, scene.foreign]) if (!VISIBLE.some((name) => at[name].includes(id))) wrong.push(`${label}, ${end}: ${id} is not in the vault`)
        await fsp.rm(root, { recursive: true, force: true })
      }
    }, async (root) => { for (const [file, data] of Object.entries(scene.files)) await write(root, file, data, 3) })
    assert.deepEqual(wrong, [])
    assert.ok(met > 0, `${met} times from the backup`)
    if (scene.home === 'pdf') assert.ok(home > 0, `${home} times back at its place`)
  })
}

/** A vault whose note was given up, with its own handwriting beside it as `copy`. */
const withCopy = async (scene) => {
  const root = folder()
  for (const [file, data] of Object.entries(scene.files)) await write(root, file, data, 3)
  // Killed when the old files go: the archive and the backup are there.
  const { unlink } = fsp
  fsp.unlink = async (file) => { if (String(file).endsWith(scene.home === 'pdfSide' ? SIDE : scene.main)) throw Object.assign(new Error('killed'), { code: 'ENOSPC' }); return unlink(file) }
  try { await assert.rejects(converter().convertVault(root)) } finally { fsp.unlink = unlink }
  await scene.other(root)
  await cannotWrite(scene.kind).convertVault(root)
  const [{ path: copy } = {}] = (await converter().status(root)).apart ?? []
  assert.ok(copy, 'a copy of its own is beside the note')
  return { root, copy }
}
const more = (scene, id) => (scene.home === 'pdfSide' ? sided(Number(scene.own.slice(1)), id) : penned('', [Number(scene.own.slice(1)), id]))

for (const [what, scene] of Object.entries(GIVEN_UP)) {
  test(`${what} that came back: a stroke saved while the copy is taken away is never lost`, async () => {
    const { root, copy } = await withCopy(scene)
    const file = path.join(root, copy)
    // Whoever saves takes the lock of the file. Between the last look at it and the delete nobody else may have a turn.
    const locked = new Set()
    let looked = false
    let saved = false
    let gone = 0
    let unlocked = false
    const real = { writeFileSync: fs.writeFileSync, readFileSync: fs.readFileSync, unlinkSync: fs.unlinkSync, unlink: fsp.unlink }
    const going = () => {
      gone += 1
      unlocked ||= !locked.has(copy)
      if (looked) return
      saved = true
      real.writeFileSync(file, more(scene, 60))
    }
    fs.readFileSync = (from, ...rest) => { const data = real.readFileSync(from, ...rest); if (from === file) { looked = true; queueMicrotask(() => { looked = false }) } return data }
    fs.unlinkSync = (from) => { if (from === file) going(); return real.unlinkSync(from) }
    fsp.unlink = async (from) => { if (from === file) going(); return real.unlink(from) }
    try {
      await converter({ withNoteLock: async (paths, operation) => { for (const one of paths) locked.add(one); try { return await operation() } finally { for (const one of paths) locked.delete(one) } } }).convertVault(root, { explicit: true })
    } finally { fs.readFileSync = real.readFileSync; fs.unlinkSync = real.unlinkSync; fsp.unlink = real.unlink }
    const at = await places(root)
    assert.deepEqual({ gone, unlocked, saved, lost: saved && !VISIBLE.some((name) => at[name].includes('s60')) }, { gone: 1, unlocked: false, saved: false, lost: false })
    assert.ok(at[scene.home].includes(scene.own))
    assert.equal(await has(root, copy), false, 'the archive has it, so the copy goes')
  })
  test(`${what} that came back: the copy stays while it is open or was saved moments ago`, async () => {
    const { root, copy } = await withCopy(scene)
    const before = sha(await read(root, copy))
    const saved = await copyOf(root)
    const open = await copyOf(root)
    await converter({ isBusy: async (file) => file === copy }).convertVault(saved, { explicit: true })
    await converter().convertVault(open, { explicit: true, open: [copy] })
    for (const [name, vault] of Object.entries({ saved, open })) {
      assert.equal(await has(vault, copy) && sha(await read(vault, copy)), before, `${name}: the copy is there as it was`)
      // The user goes on drawing in it, closes it, and the note is converted: nothing is lost, and nothing is there twice.
      await converter().convertVault(vault, { explicit: true })
      const at = await places(vault)
      assert.ok(at[scene.home].includes(scene.own), `${name}: closed, it goes back into its note`)
      assert.deepEqual(VISIBLE.filter((place) => at[place].includes(scene.own)), [scene.home], `${name}: and is there once`)
    }
  })
}

// ── The place of the old handwriting is free, and another document has the name (11.3, rule 4) ─────────────────────────
const placeOf = (scene) => (scene.home === 'pdfSide' ? SIDE : 'Mix.famd')
/** Something of `fsp` fails (`fails(...args)`) while `run` goes: it ends like a killed one, with what is on the disk until then. */
const stopping = async (name, fails, run) => {
  const real = fsp[name]
  let hit = 0
  fsp[name] = async (...args) => {
    const when = fails(...args)
    if (when === 'after') await real(...args)
    if (when) { hit += 1; throw Object.assign(new Error('killed'), { code: 'ENOSPC' }) }
    return real(...args)
  }
  try { await run().catch(() => {}) } finally { fsp[name] = real }
  assert.ok(hit > 0, `${name} was stopped`)
}
/** The note waits with its own handwriting (or side pages) in the backup only, and nothing lies at their place. */
const waiting = async (scene) => {
  const root = folder()
  for (const [file, data] of Object.entries(scene.files)) await write(root, file, data, 3)
  await stopping('unlink', (file) => String(file).endsWith(scene.home === 'pdfSide' ? SIDE : scene.main), () => converter().convertVault(root))
  await scene.other(root)
  await assert.rejects(cannotWrite(scene.kind, 'ENOSPC').convertVault(root))
  const item = await lastItem(root, scene.main)
  assert.equal(item.state, 'planned')
  assert.ok(item.fromBackup?.[placeOf(scene)], 'its own is in the backup only')
  await fsp.rm(path.join(root, placeOf(scene)))
  return root
}
const ROUNDS = 12
/** One start with a limit on its rounds: a run that never ends is a red case here, not one that hangs. */
const bounded = async (root, options = {}, extra = {}) => {
  let rounds = 0
  const result = await converter({ onBatch: async () => { if ((rounds += 1) >= ROUNDS) throw new Error(`${ROUNDS} rounds`) }, ...extra }).convertVault(root, options).catch((error) => ({ error: error.message }))
  return result.error ?? (result.finished || result.empty ? 'ended' : 'not finished')
}
/** What can happen to a file in the backup. */
const DAMAGE = {
  gone: (file) => fsp.rm(file),
  'full of zeros': async (file) => { const { size } = await fsp.stat(file); await fsp.rm(file); await fsp.writeFile(file, Buffer.alloc(size)) },
  'cut off': async (file) => { const data = await fsp.readFile(file); await fsp.rm(file); await fsp.writeFile(file, data.subarray(0, data.length >> 1)) },
}
const stateOf = async (root, file) => (await has(root, file) ? sha(await read(root, file)) : 'gone')
/** The backup of what is in the backup only is damaged: which file, and how it is now. */
const losing = async (root, scene, damage) => {
  const file = `.fanotes/legacy-backup/${(await lastItem(root, scene.main)).fromBackup[placeOf(scene)]}`
  await damage(path.join(root, file))
  return { file, before: await stateOf(root, file) }
}
/** Every way a waiting note is not converted after all. */
const LEFT = {
  'the next start': (root) => converter().convertVault(root),
  'given up': (root, { kind }) => cannotWrite(kind).convertVault(root),
  'converted back': (root) => converter().revertVault(root),
  'left out': (root, { main }) => converter().convertVault(root, { exclude: [main] }),
}
/** Nothing of the old note is at its old place or in the new document: it is a page or a file of its own, and the settings say so. */
const asStranger = async (root, scene, label, ids = [scene.own], homes = [scene.home], places_ = [placeOf(scene)], reports = ids.length) => {
  const at = await places(root)
  const { apart = [], lost = [] } = await converter().status(root)
  const wrong = lost.map((entry) => `${label}: reported as missing: ${JSON.stringify(entry)}`)
  for (const [index, id] of ids.entries()) {
    const file = path.join(root, places_[index])
    if (await has(root, places_[index]) && idsOf(await fsp.readFile(file, 'utf8')).includes(id)) wrong.push(`${label}: ${id} is at its old place beside another document`)
    if (at[homes[index]].includes(id)) wrong.push(`${label}: ${id} went into another document`)
    if (!inAny(at, id, 'page', 'loose', 'side')) wrong.push(`${label}: ${id} is nowhere: ${JSON.stringify(at)}`)
  }
  if (apart.length !== reports) wrong.push(`${label}: reported ${JSON.stringify(apart)}`)
  return wrong
}
for (const [what, scene] of Object.entries(GIVEN_UP)) {
  test(`${what}: its place is free, and another document has the name`, async () => {
    const wrong = []
    const made = await waiting(scene)
    for (const [end, act] of Object.entries(LEFT)) {
      const root = await copyOf(made)
      await otherDocument(root, scene.main)
      await act(root, scene).catch((error) => wrong.push(`${end}: ${error.message}`))
      wrong.push(...await asStranger(root, scene, end))
      // Left out for as long as it is shared.
      for (let starts = 0; starts < 2; starts += 1) await (end === 'left out' ? act(root, scene) : start('conversion', root))
      wrong.push(...await asStranger(root, scene, `${end}, more starts`))
      if ((await read(root, '.fanotes/fanote-migration.json')).includes('"giving"')) wrong.push(`${end}: still under way`)
    }
    assert.deepEqual(wrong, [])
  })
  test(`${what}: its place is free, and the note is the same or gone: it goes back as before`, async () => {
    const wrong = []
    const made = await waiting(scene)
    // Of a typed note beside a PDF of the name: whose it is could not be told at its old place.
    const [home, reported] = scene.kind === 'markdown' ? ['Mix (Handschrift).famd', 1] : [placeOf(scene), 0]
    for (const gone of [false, true]) for (const end of ['given up', 'converted back', 'left out']) {
      if (gone && end === 'left out') continue
      const root = await copyOf(made)
      if (gone) await fsp.rm(path.join(root, scene.main))
      await LEFT[end](root, scene)
      // Without its PDF the handwriting is a page by itself, and becomes one in the same run.
      const file = [home, ...(gone ? [home.replace(/\.famd$/u, '.fanote')] : [])]
      if (!inAny(await places(root), scene.own, 'loose', 'page', 'side') || !(await Promise.all(file.map((name) => has(root, name)))).includes(true)) wrong.push(`${end}${gone ? ', gone' : ''}: ${JSON.stringify(await places(root))}`)
      if ((await converter().status(root)).apart?.length !== reported) wrong.push(`${end}${gone ? ', gone' : ''}: reported ${JSON.stringify((await converter().status(root)).apart)}`)
    }
    assert.deepEqual(wrong, [])
  })
  test(`${what}: killed at every file operation while another document has the name`, async () => {
    const wrong = []
    const made = await waiting(scene)
    await otherDocument(made, scene.main)
    const kills = await everyKill('conversion', '', async (root, label) => {
      for (let starts = 0; starts < 2; starts += 1) await start('conversion', root)
      wrong.push(...await asStranger(root, scene, label))
      const at = await places(root)
      const shown = [...at.page, ...at.loose, ...at.side].filter((id) => id === scene.own).length
      if (shown !== 1) wrong.push(`${label}: ${shown} times in the vault`)
    }, (root) => fsp.cp(made, root, { recursive: true, preserveTimestamps: true }))
    assert.deepEqual(wrong, [])
    assert.ok(kills > 10, `${kills} kills`)
  })
  test(`${what}: back at its place, then another document gets the name`, async () => {
    const wrong = []
    const made = await waiting(scene)
    for (const end of ['given up', 'converted back', 'left out']) for (const deleted of [false, true]) {
      const root = await copyOf(made)
      await LEFT[end](root, scene)
      // The user may have deleted it, and then it does not come back.
      if (deleted) await fsp.rm(path.join(root, scene.kind === 'markdown' ? 'Mix (Handschrift).famd' : placeOf(scene)))
      await otherDocument(root, scene.main)
      if (deleted) {
        for (let starts = 0; starts < 2; starts += 1) await start('conversion', root)
        if (inAny(await places(root), scene.own, ...VISIBLE)) wrong.push(`${end}: deleted by the user, and there again`)
        if ((await converter().status(root)).lost?.length) wrong.push(`${end}: deleted by the user, and reported as missing`)
        continue
      }
      const check = async (vault, label) => {
        for (let starts = 0; starts < 2; starts += 1) await start('conversion', vault)
        wrong.push(...await asStranger(vault, scene, label))
        const at = await places(vault)
        if (VISIBLE.reduce((sum, where) => sum + at[where].filter((id) => id === scene.own).length, 0) !== 1) wrong.push(`${label}: not once in the vault: ${JSON.stringify(at)}`)
      }
      await check(await copyOf(root), end)
      if (end === 'given up') await everyKill('conversion', '', (vault, label) => check(vault, `${end}, ${label}`), (vault) => fsp.cp(root, vault, { recursive: true, preserveTimestamps: true }))
    }
    assert.deepEqual(wrong, [])
  })
  test(`${what}: back at its place, its backup is lost, then another document gets the name: it moves all the same`, async () => {
    const wrong = []
    const made = await waiting(scene)
    for (const end of ['given up', 'converted back', 'left out']) for (const [how, damage] of Object.entries(DAMAGE)) {
      const root = await copyOf(made)
      await LEFT[end](root, scene)
      const { file, before } = await losing(root, scene, damage)
      await otherDocument(root, scene.main)
      const check = async (vault, label) => {
        for (let starts = 0; starts < 2; starts += 1) assert.equal(await bounded(vault), 'ended', label)
        await importOnce(vault)
        wrong.push(...await asStranger(vault, scene, `${end}, ${how}, ${label}`))
        if (await stateOf(vault, file) !== before) wrong.push(`${end}, ${how}, ${label}: the damaged backup was changed`)
      }
      await check(await copyOf(root), 'the next starts')
      // Also right after the journal was written, before the move.
      if (how === 'gone') await everyKill('conversion', '', check, (vault) => fsp.cp(root, vault, { recursive: true, preserveTimestamps: true }))
    }
    assert.deepEqual(wrong, [])
  })
  test(`${what}: in the backup only, and the backup is lost: the note goes on, and the settings say what is missing`, async () => {
    const wrong = []
    const made = await waiting(scene)
    const ends = {
      ...LEFT,
      'the text was edited': async (root) => { if (scene.kind === 'markdown') await write(root, 'Mix.md', utf8(`${LATER}Mehr\n`)); return converter().convertVault(root) },
      'another document': async (root) => { await otherDocument(root, scene.main); return converter().convertVault(root) },
      // Read-only for a while: it waits in the backup, and is lost there.
      'read-only before': async (root) => converter().convertVault(root),
    }
    for (const [end, act] of Object.entries(ends)) for (const [how, damage] of Object.entries(DAMAGE)) {
      const root = await copyOf(made)
      if (end === 'read-only before') {
        const file = '.fanotes/fanote-migration.json'
        const journal = JSON.parse(await read(root, file))
        // As a run in a folder that cannot be written leaves it.
        Object.assign(journal.items.findLast((item) => item.mainPath === scene.main), { state: 'excluded', error: 'read-only' })
        await write(root, file, JSON.stringify(journal))
      }
      const { file, before } = await losing(root, scene, damage)
      const label = `${end}, ${how}`
      const others = async () => { const at = await places(root); return [...new Set(VISIBLE.flatMap((name) => at[name]))].sort() }
      const there = await others()
      await act(root, scene)
      for (let starts = 1; starts <= 3; starts += 1) {
        const { lost } = await converter().status(root)
        if (JSON.stringify(lost) !== JSON.stringify([{ note: scene.main, path: placeOf(scene), backup: file }])) wrong.push(`${label}, look ${starts}: reported ${JSON.stringify(lost)}`)
        if (end !== 'left out') { const done = await bounded(root); if (done !== 'ended') wrong.push(`${label}, start ${starts}: ${done}`) }
      }
      if (await stateOf(root, file) !== before) wrong.push(`${label}: the damaged backup was changed`)
      const now = await others()
      for (const id of there) if (!now.includes(id)) wrong.push(`${label}: ${id} is gone as well`)
      if (['the next start', 'the text was edited', 'another document', 'read-only before'].includes(end) && await has(root, scene.main)) wrong.push(`${label}: the note waits`)
    }
    assert.deepEqual(wrong, [])
  })
  test(`${what}: its place was noted before a kill, then another document gets the name`, async () => {
    const made = await waiting(scene)
    const place = scene.kind === 'markdown' ? 'Mix (Handschrift).famd' : placeOf(scene)
    const noted = async (root) => { const { giving, back } = await lastItem(root, scene.main); return { giving: giving?.[placeOf(scene)], back } }
    // Before the copy is there, and when the copy is there but the journal could not say so any more.
    const cuts = {
      'no copy yet': (root) => stopping('copyFile', (_from, to) => path.dirname(String(to)) === path.dirname(path.join(root, place)), () => converter().revertVault(root)),
      'the copy is there': (root) => stopping('rename', (_from, to) => String(to).endsWith('fanote-migration.json') && fs.existsSync(path.join(root, place)), () => converter().revertVault(root)),
    }
    const wrong = []
    for (const [name, cut] of Object.entries(cuts)) {
      const root = await copyOf(made)
      await cut(root)
      assert.deepEqual(await noted(root), { giving: place, back: undefined })
      assert.equal(await has(root, place), name === 'the copy is there')
      await otherDocument(root, scene.main)
      const check = async (vault, label) => {
        for (let starts = 0; starts < 2; starts += 1) await start('conversion', vault)
        wrong.push(...await asStranger(vault, scene, `${name}, ${label}`))
        const at = await places(vault)
        const times = VISIBLE.reduce((sum, where) => sum + at[where].filter((id) => id === scene.own).length, 0)
        if (times !== 1) wrong.push(`${name}, ${label}: ${times} times in the vault: ${JSON.stringify(at)}`)
      }
      await check(await copyOf(root), 'the next starts')
      await everyKill('conversion', '', check, (vault) => fsp.cp(root, vault, { recursive: true, preserveTimestamps: true }))
    }
    assert.deepEqual(wrong, [])
  })
  test(`${what} that came back: killed when the copy was taken away, then another document gets the name`, async () => {
    const { root, copy } = await withCopy(scene)
    const { unlinkSync } = fs
    const real = fsp.rename
    // The journal is not written any more after the copy went.
    let cut = false
    fs.unlinkSync = (file) => { unlinkSync(file); if (String(file) === path.join(root, copy)) cut = true }
    fsp.rename = async (from, to) => { if (cut) throw Object.assign(new Error('killed'), { code: 'ENOSPC' }); return real(from, to) }
    try { await converter().convertVault(root, { explicit: true }).catch(() => {}) } finally { fs.unlinkSync = unlinkSync; fsp.rename = real }
    assert.ok(cut, 'the copy was taken away')
    assert.equal(await has(root, copy), false)
    await otherDocument(root, scene.main)
    const wrong = []
    for (let starts = 1; starts <= 2; starts += 1) {
      await start('conversion', root)
      // Of a PDF both files went into the archive, and both are its own again.
      wrong.push(...await asStranger(root, scene, `start ${starts}`, undefined, undefined, undefined, scene.kind === 'pdf' ? 2 : 1))
      for (const { path: named } of (await converter().status(root)).apart ?? []) if (!await has(root, named)) wrong.push(`start ${starts}: ${named} is reported and not there`)
    }
    assert.deepEqual(wrong, [])
  })
}
test('handwriting of a typed note: the same file is at its old place again, where nobody can tell whose it is: the note gets a page of its own', async () => {
  const scene = GIVEN_UP['handwriting of a typed note']
  const root = await waiting(scene)
  await write(root, 'Mix.famd', scene.files['Mix.famd'])
  await LEFT['converted back'](root, scene)
  const own = async (file) => await has(root, file) && idsOf((await read(root, file)).toString('utf8')).includes(scene.own)
  assert.deepEqual([await own('Mix.famd'), await own('Mix (Handschrift).famd')], [true, true])
  assert.deepEqual((await converter().status(root)).lost, [])
})
/** Its own handwriting in the backup only since a kill, no copy of it, and then newer handwriting of the same document. */
const NEWER = {
  'of a PDF': { files: VAULTS[RECORD], main: 'Mix.pdf', kind: 'pdf', own: 's41', first: penned(TEXT, [42]), then: penned('', [42, 44]) },
  'of a typed note': { files: VAULTS['the typed note has the handwriting'], main: 'Mix.md', kind: 'markdown', own: 's42', first: penned('', [41]), then: penned(TEXT, [41, 44]) },
}
for (const [what, scene] of Object.entries(NEWER)) {
  test(`newer handwriting ${what} after two kills, while its older one is in the backup only: both are in the vault`, async () => {
    const root = folder()
    for (const [file, data] of Object.entries(scene.files)) await write(root, file, data, 3)
    await assert.rejects(converter({ writeFanote: async () => { throw Object.assign(new Error('killed'), { code: 'ENOSPC' }) } }).convertVault(root))
    await write(root, 'Mix.famd', scene.first)
    await assert.rejects(cannotWrite(scene.kind, 'ENOSPC').convertVault(root))
    await write(root, 'Mix.famd', scene.then)
    const wrong = []
    for (let starts = 1; starts <= 3; starts += 1) {
      await start('conversion', root)
      const at = await places(root)
      for (const id of [scene.own, 's44']) if (!VISIBLE.some((name) => at[name].includes(id))) wrong.push(`start ${starts}: ${id} is not in the vault: ${JSON.stringify(at)}`)
    }
    assert.deepEqual(wrong, [])
  })
}
for (const [name, main, home, own] of [[RECORD, 'Mix.pdf', 'pdf', 's41'], ['the typed note has the handwriting', 'Mix.md', 'note', 's42']]) {
  test(`${name}: killed when its old files were gone, then another document gets the name`, async () => {
    const root = folder()
    for (const [file, data] of Object.entries(VAULTS[name])) await write(root, file, data, 3)
    await stopping('unlink', (file) => String(file) === path.join(root, 'Mix.famd') && 'after', () => converter().convertVault(root))
    assert.equal(await has(root, main) || await has(root, 'Mix.famd'), false, 'its old files are gone')
    await otherDocument(root, main)
    const pdf = main.endsWith('.pdf')
    const [ids, homes, files] = pdf ? [[own, 's51'], [home, 'pdfSide'], ['Mix.famd', SIDE]] : [[own], [home], ['Mix.famd']]
    const wrong = []
    for (let starts = 1; starts <= 3; starts += 1) {
      await start('conversion', root)
      wrong.push(...await asStranger(root, { own, home }, `start ${starts}`, ids, homes, files))
    }
    assert.deepEqual(wrong, [])
  })
}

// ── A note that was left out and joins again: the run ends ───────────────────────────────────────────────────────────────
const itemsOf = async (root) => JSON.parse(await read(root, '.fanotes/fanote-migration.json')).items
/** `A.pdf` was planned, the run was cut off, and its folder is shared by then. */
const leftOut = async (files = {}) => {
  const root = folder()
  for (const [file, data] of Object.entries({ 'A.pdf': fakePdf(900, 5), 'B.md': utf8('# B\n'), ...files })) await write(root, file, data, 3)
  await assert.rejects(cannotWrite('pdf', 'ENOSPC').convertVault(root))
  await converter().convertVault(root, { exclude: ['A.pdf'] })
  assert.equal((await lastItem(root, 'A.pdf')).state, 'excluded')
  return root
}
const archivesIn = async (root) => (await walkFiles(root)).filter((file) => file.endsWith('.fanote') && !file.startsWith('.fanotes/')).sort()
for (const [what, change] of Object.entries({ 'the same PDF': null, 'another PDF by then': fakePdf(700, 9) })) {
  test(`left out, then converted with the others again (${what}): the run ends, the old file goes, one archive`, async () => {
    const root = await leftOut()
    if (change) await write(root, 'A.pdf', change)
    const wrong = []
    for (let starts = 1; starts <= 3; starts += 1) {
      const end = await bounded(root)
      if (end !== 'ended') wrong.push(`start ${starts}: ${end}`)
      if (await has(root, 'A.pdf')) wrong.push(`start ${starts}: the old file is still there`)
    }
    assert.deepEqual([wrong, await archivesIn(root), (await itemsOf(root)).length], [[], ['A.fanote', 'B.fanote'], 3])
  })
}
test('left out, then converted again: a journal that grew in an endless run settles at the next start', async () => {
  const root = await leftOut()
  const file = '.fanotes/fanote-migration.json'
  // What the version that never ended left behind: the same note, over and over, and its run still open.
  assert.equal(await bounded(root), 'ended')
  const journal = JSON.parse(await read(root, file))
  const last = journal.items.at(-1)
  assert.equal(last.mainPath, 'A.pdf')
  await write(root, 'A.pdf', fakePdf(900, 5), 3)
  const copies = Array.from({ length: 300 }, (_, index) => ({ ...last, wroteTarget: undefined, adopted: true, backupSub: `found-${String(index).padStart(12, '0')}` }))
  journal.items.push(...copies, { ...copies[0], state: 'planned', adopted: undefined, contentHash: undefined, backupSub: 'found-last' })
  delete journal.migrations[journal.id].finishedAt
  await write(root, file, JSON.stringify(journal))
  const wrong = []
  for (let starts = 1; starts <= 2; starts += 1) {
    const end = await bounded(root)
    if (end !== 'ended') wrong.push(`start ${starts}: ${end}`)
  }
  assert.deepEqual([wrong, await has(root, 'A.pdf'), await archivesIn(root), (await itemsOf(root)).length], [[], false, ['A.fanote', 'B.fanote'], journal.items.length])
})
test('left out for good: a picture it shows stays when another note with the same picture is converted', async () => {
  const id = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
  const picture = `.fanotes/worksheets/${id}.png`
  const shows = (title) => utf8(`# ${title}\n\n<!-- fanotes-worksheet:${id} -->\n`)
  const root = folder()
  for (const [file, data] of Object.entries({ 'A.md': shows('A'), 'B.md': shows('B'), [picture]: Buffer.from('a picture') })) await write(root, file, data, 3)
  await assert.rejects(converter({ writeFanote: async () => { throw Object.assign(new Error('killed'), { code: 'ENOSPC' }) } }).convertVault(root))
  assert.ok((await itemsOf(root)).every((item) => item.legacy[picture]), 'both notes have the picture')
  for (let starts = 1; starts <= 2; starts += 1) assert.equal(await bounded(root, { exclude: ['A.md'] }), 'ended')
  assert.deepEqual([(await lastItem(root, 'B.md')).state, await has(root, 'A.md'), await has(root, picture)], ['removed', true, true])
  // It joins again: now no note shows the loose picture any more.
  assert.equal(await bounded(root), 'ended')
  assert.deepEqual([await has(root, 'A.md'), await has(root, picture), await archivesIn(root)], [false, false, ['A.fanote', 'B.fanote']])
})
test('an old file that is there again after every delete: the run ends and the next start tries again', async () => {
  const root = folder()
  for (const [file, data] of Object.entries({ 'A.pdf': fakePdf(900, 5), 'B.md': utf8('# B\n') })) await write(root, file, data, 3)
  const real = fsp.unlink
  const logged = []
  // The drive says it is gone, and it is not.
  fsp.unlink = async (file) => (String(file) === path.join(root, 'A.pdf') ? undefined : real(file))
  try { assert.equal(await bounded(root, {}, { log: (message, details) => logged.push(JSON.stringify([message, details])) }), 'ended') } finally { fsp.unlink = real }
  assert.ok(logged.some((line) => line.includes('is there again') && line.includes('A.pdf')), 'the log says so')
  assert.equal(await has(root, 'A.pdf'), true)
  assert.equal(await bounded(root), 'ended')
  assert.deepEqual([await has(root, 'A.pdf'), await archivesIn(root)], [false, ['A.fanote', 'B.fanote']])
})

const HALF = {
  counts: ['- [ ] Milch', '- [x] a', '1. Zelle', '## 3', 'é', '漢', '½', 'x', '[x]'],
  not: ['- [ ]', '- [x]', '* [X]', '-\u00a0[x]', '-', '1.', '2)', '---', '***', '>', '| --- |', '#'],
}
test('half of the lines are still there: only lines that say something count', async () => {
  const scene = GIVEN_UP['handwriting of a typed note']
  const wrong = []
  for (const [kind, all] of Object.entries(HALF)) for (const line of all) {
    const root = folder()
    // Three lines of each: the only ones the two texts have in common.
    const old = `Alpha\nBeta\n${line}\n\n  ${line}\n${line}\n`
    await write(root, 'Mix.md', utf8(old), 3)
    await write(root, 'Mix.pdf', fakePdf(900, 5), 3)
    await write(root, 'Mix.famd', penned(old, [42]), 3)
    await stopping('unlink', (file) => String(file).endsWith('Mix.md'), () => converter().convertVault(root))
    await write(root, 'Mix.famd', penned('', [43]))
    await write(root, 'Mix.md', utf8(`${line}\nBrot\nKäse\n`))
    for (let starts = 0; starts < 2; starts += 1) await converter().convertVault(root)
    const at = await places(root)
    const same = at.note.includes(scene.own)
    if (same !== (kind === 'counts')) wrong.push(`${line}: ${same ? 'the same note' : 'another one'}`)
    if (!VISIBLE.some((name) => at[name].includes(scene.own))) wrong.push(`${line}: not in the vault`)
    await fsp.rm(root, { recursive: true, force: true })
  }
  assert.deepEqual(wrong, [])
})

test('"contains everything" looks at all of the handwriting, not at the strokes alone', () => {
  const { containsHandwriting } = require('../electron/fanote-companion.cjs')
  // As it stands in a file, also what this version does not know and would not write.
  const stored = (payload) => {
    const json = JSON.stringify({ schema: 'fanotes-famd-v1', updatedAt: '2026-03-01T10:00:00.000Z', ...payload })
    const header = /<!-- fanotes-famd:v1[^>]*-->/u.exec(famdFor('', {}))[0]
    return `${header.replace(/\d+(?=\D*-->)/u, String(json.length))}\n${json}\n`
  }
  const box = { id: 'b1', text: 'Text', updatedAt: 1 }
  const fold = { id: 'f1', parentId: null, title: 'Teil', collapsed: true, hidden: { heightPx: 100, strokes: ink(9).strokes } }
  const full = { ink: { ...pen(41, 42), sourceWidth: 800, sourceHeight: 1000, sections: [fold], constructionLayers: [{ id: 'l1' }], unknown: { a: 1 } }, textFields: [box], annotations: [{ id: 'a1', kind: 'stamp' }], noteLinks: [{ id: 'n1', to: 'X' }], worksheets: ['w1'], pdfFrame: 2, later: ['z'] }
  const same = (change) => { const next = structuredClone(full); change?.(next); return containsHandwriting(stored(next), stored(full)) }
  assert.equal(same(), true)
  const more = {
    stroke: (it) => it.ink.strokes.push(...ink(43).strokes), order: (it) => it.ink.strokes.reverse(), box: (it) => it.textFields.push({ id: 'b2', text: '' }), time: (it) => { it.updatedAt = '2026-04-01T00:00:00.000Z'; it.textFields[0].updatedAt = 9 },
    transcript: (it) => { it.ink.searchTranscript = 'abc' }, field: (it) => { it.ink.pdfLayout = { v: 1 } }, picture: (it) => it.worksheets.push('w2'),
  }
  for (const [what, change] of Object.entries(more)) assert.equal(same(change), true, `more: ${what}`)
  const less = {
    stroke: (it) => it.ink.strokes.pop(), colour: (it) => { it.ink.strokes[0].color = '#f00' }, page: (it) => { it.ink.sourceHeight = 2000 }, 'no page': (it) => { delete it.ink.sourceWidth }, origin: (it) => { it.ink.sourceOriginX = 5 },
    fold: (it) => { it.ink.sections = [] }, 'stroke in a fold': (it) => { it.ink.sections[0].hidden.strokes = [] }, layer: (it) => { delete it.ink.constructionLayers }, 'unknown field': (it) => { it.ink.unknown.a = 2 },
    box: (it) => { it.textFields = [] }, 'text of a box': (it) => { it.textFields[0].text = 'Tex' }, mark: (it) => { it.annotations = [] }, link: (it) => { delete it.noteLinks }, picture: (it) => { it.worksheets = [] }, frame: (it) => { delete it.pdfFrame }, 'unknown list': (it) => { it.later = [] },
    ink: (it) => { it.ink = null },
  }
  for (const [what, change] of Object.entries(less)) assert.equal(same(change), false, `less: ${what}`)
  const twice = famdFor('', { ink: { version: 1, strokes: [...ink(41).strokes, ...ink(41).strokes] } })
  assert.equal(containsHandwriting(penned('', [41]), twice), false, 'an equal stroke counts as often as it is there')
  assert.equal(containsHandwriting(penned('Text', [41, 43]), penned('', [41])), false, 'other typed text')
  assert.equal(containsHandwriting(sided(51, 52), sided(51)), true)
  assert.equal(containsHandwriting(sided(52), sided(51)), false)
  assert.equal(containsHandwriting(penned('', [41, 43]).slice(0, -20), penned('', [41])), false, 'cut off')
})

test('"contains everything" says no in doubt: every wrong yes a review of the tablet version found, in both packings', async () => {
  const { containsHandwriting } = require('../electron/fanote-companion.cjs')
  const { encodeV2Document } = await import('../electron/famdV2.mjs')
  const updatedAt = '2026-01-01T00:00:00.000Z'
  const packings = {
    v1: (payload, text = '') => { const json = JSON.stringify({ schema: 'fanotes-famd-v1', updatedAt, worksheets: [], ...payload }); return `${text ? `${text}\n\n` : ''}<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n` },
    v2: (payload, text = '') => encodeV2Document(text, { updatedAt, worksheets: [], ...payload }),
  }
  const stroke = (id, extra = {}, x = 0.2, point = {}) => ({ id, color: '#111111', points: [{ x, y: 0.2, t: 0, ...point }], ...extra })
  const sheet = (strokes, extra = {}) => ({ version: 1, sourceWidth: 900, sourceHeight: 1200, ...extra, strokes })
  const pages = (list, extra = {}) => ({ schemaVersion: 1, kind: 'fanotes-pdf-side-pages', ink: list.map(([page, drawing]) => ({ page, width: 595, ...extra, ink: drawing })) })
  const [a, b] = [stroke('s1'), stroke('s2')]
  const box = { id: 'b1', x: 0.1, y: 0.1, text: 'Text' }
  for (const [oldName, old] of Object.entries(packings)) for (const [newName, fresh] of Object.entries(packings)) {
    const [was, now] = [old, fresh].map((pack) => (drawing, extra = {}, text = '') => pack({ ink: drawing, ...extra }, text))
    const both = was(sheet([a, b]))
    const [one, next] = [was(sheet([a])), now(sheet([a]))]
    const no = {
      'older cut off': [both.slice(0, -30), next], 'older damaged in the middle': [both.replace('"ink"', '"ink'), next], 'older of a newer version': [both.replace(/fanotes-famd:v\d/u, 'fanotes-famd:v9'), next],
      'older with a schema nobody knows': [both.replace(/"fanotes-famd-v\d"/u, '"fanotes-famd-v7"'), next], 'older is zeros': ['\0'.repeat(both.length), next], 'older begins with zeros': ['\0'.repeat(80) + both.slice(80), next],
      'older without the begin of its header': [both.slice(10), next], 'older is half a header': [both.slice(0, 40), next], 'older is the begin of a header': [both.slice(0, 12), next],
      'newer cut off': [one, now(sheet([a, b])).slice(0, -30)], 'equal stroke twice': [was(sheet([a, a])), next], moved: [one, now(sheet([stroke('s1', {}, 0.3)]))],
      'unknown field of a stroke': [was(sheet([stroke('s1', { zz: 1 })])), next], 'unknown field of a point': [was(sheet([stroke('s1', {}, 0.2, { zz: 1 })])), next],
      synthesis: [was(sheet([stroke('s1', { synthesis: { text: 'a' } })])), now(sheet([stroke('s1', { synthesis: { text: 'b' } })]))], 'beyond the page': [was(sheet([stroke('s1', {}, 1.5)])), now(sheet([stroke('s1', {}, 1.2)]))],
      'origin in the newer one only': [one, now(sheet([a], { sourceOriginX: 5 }))], 'origin in the older one only': [was(sheet([a], { sourceOriginX: 5 })), next],
      'frame in the newer one only': [one, now(sheet([a]), { pdfFrame: 2 })], 'frame in the older one only': [was(sheet([a]), { pdfFrame: 2 }), next],
      'typed text': [was(sheet([a]), {}, 'one'), now(sheet([a]), {}, 'two')], 'empty paragraph': [was(sheet([a]), {}, 'one\n\ntwo'), now(sheet([a]), {}, 'one\ntwo')],
      'name that is not compared, deeper': [was(sheet([a], { zz: { pageStats: { a: 1 } } })), now(sheet([a], { zz: {} }))], 'name that is not compared, in a stroke': [was(sheet([stroke('s1', { pageStats: { a: 1 } })])), next],
      'side page gone': [was(pages([[1, sheet([a])], [2, sheet([b])]])), now(pages([[1, sheet([a])]]))], 'side page twice in the older one': [was(pages([[1, sheet([a])], [1, sheet([a])]])), now(pages([[1, sheet([a])]]))],
      'side page twice in the newer one': [was(pages([[1, sheet([a])]])), now(pages([[1, sheet([a])], [1, sheet([a, b])]]))], 'width of a side page': [was(pages([[1, sheet([a])]])), now(pages([[1, sheet([a])]], { width: 600 }))],
      'size of an empty sheet': [was(sheet([])), now(sheet([a], { sourceHeight: 2000 }))], 'size of an empty sheet with a box': [was(sheet([]), { textFields: [box] }), now(sheet([], { sourceWidth: 800 }), { textFields: [box] })],
      'empty sheet without a size': [was(sheet([], { sourceWidth: undefined }), { textFields: [box] }), now(sheet([a]), { textFields: [box] })], 'origin of an empty sheet': [was(sheet([])), now(sheet([a], { sourceOriginY: 5 }))],
      'frame of an empty sheet, in the newer one only': [was(sheet([]), { textFields: [box] }), now(sheet([]), { textFields: [box], pdfFrame: 2 })], 'frame of an empty sheet, in the older one only': [was(sheet([]), { pdfFrame: 2 }), now(sheet([a]))],
      'frame without a sheet': [was(null, { textFields: [box] }), now(null, { textFields: [box], pdfFrame: 2 })], 'size of an empty side page': [was(pages([[1, sheet([])]])), now(pages([[1, sheet([a], { sourceWidth: 800 })]]))],
      'ink on another side page': [was(pages([[1, sheet([a])]])), now(pages([[2, sheet([a])]]))], 'unknown field of a side page': [was(pages([[1, sheet([a])]], { zz: 1 })), now(pages([[1, sheet([a])]]))],
    }
    const yes = {
      same: [one, next], more: [one, now(sheet([a, b]))], order: [was(sheet([b, a])), now(sheet([a, b]))], 'only what is not compared': [was(sheet([a], { searchTranscript: 'a', inkHistory: [1] }), { pageStats: { a: 1 } }), next],
      'more on an empty sheet': [was(sheet([]), { textFields: [box] }), now(sheet([a]), { textFields: [box] })], 'more on an empty side page': [was(pages([[1, sheet([])]])), now(pages([[1, sheet([a])]]))], 'a first sheet beside a box': [was(null, { textFields: [box] }), now(sheet([a]), { textFields: [box] })],
      'more side pages': [was(pages([[1, sheet([a])]])), now(pages([[2, sheet([b])], [1, sheet([b, a])]]))], 'older is empty': ['', next],
    }
    const says = (cases, wanted) => Object.entries(cases).filter(([, [held, loose]]) => containsHandwriting(loose, held) !== wanted).map(([what]) => what)
    assert.deepEqual(says(no, false), [], `a wrong yes, ${oldName} against ${newName}`)
    assert.deepEqual(says(yes, true), [], `a wrong no, ${oldName} against ${newName}`)
  }
})
