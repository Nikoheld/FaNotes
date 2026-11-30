// Synthetic vault for the search performance check: German-heavy notes (umlauts, ss/ß, long notes),
// .famd notes with handwriting transcripts and PDF notes with OCR sidecars. Deterministic (seeded).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { famdV1, inkDrawing, pdf, prng } from './bench-desktop/lib/fixture-formats.mjs'

const BASE = (
  'Funktion Ableitung Integral Grenzwert Matrix Vektor Gleichung Lösung Beweis Satz Definition Beispiel Aufgabe Übung ' +
  'Zelle Energie Reaktion Molekül Atom Kraft Masse Beschleunigung Spannung Strom Widerstand Welle Frequenz Licht ' +
  'Geschichte Revolution Republik Verfassung Handel Stadt Kloster Reform Krieg Frieden Vertrag Bündnis Kaiser Straße ' +
  'Fluss Maß Größe Äpfel Öffnung Müller Käse Bücher Wörter Mädchen Schüler Prüfung Zusammenfassung Überblick ' +
  'die der und in zu den das nicht von sie ist des sich mit dem dass er es ein ich auf so eine auch als an nach wie im für'
).split(' ')
const SYLLABLES = ['ka', 'lo', 'mi', 'ra', 'tu', 'ben', 'sel', 'gor', 'fen', 'dan', 'wir', 'pel', 'zon', 'ur', 'ö', 'ä', 'ü', 'ß', 'st', 'sch', 'ei', 'au']

export const buildSearchVault = (vault, { notes = 2000, pdfs = 200, famd = 40 } = {}) => {
  const random = prng(20261129)
  const vocabulary = [...BASE]
  for (let index = 0; index < 4000; index += 1) {
    const length = random.int(2, 4)
    let word = ''
    for (let part = 0; part < length; part += 1) word += random.pick(SYLLABLES)
    vocabulary.push(word + (index % 7 === 0 ? 'ung' : index % 11 === 0 ? 'keit' : ''))
  }
  // Zipf-ish: common words first.
  const word = () => vocabulary[Math.min(vocabulary.length - 1, Math.floor((random.next() ** 2.2) * vocabulary.length))]
  const sentence = () => {
    const words = Array.from({ length: random.int(6, 18) }, word)
    const text = words.join(' ')
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
  }
  const body = (chars) => {
    const parts = []
    let length = 0
    while (length < chars) {
      const block = random.next() < 0.1 ? `## ${sentence().slice(0, -1)}` : Array.from({ length: random.int(2, 5) }, sentence).join(' ')
      parts.push(block)
      length += block.length + 2
    }
    return parts.join('\n\n')
  }
  const write = (relative, content, mtimeSeconds = 1_790_000_000) => {
    const target = path.join(vault, ...relative.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    fs.writeFileSync(target, content, { mode: 0o600 })
    fs.utimesSync(target, mtimeSeconds, mtimeSeconds)
    return target
  }
  const folders = ['Biologie', 'Mathe', 'Geschichte', 'Ünï Fächer', 'Inbox', 'Physik', 'Deutsch', 'Chemie']
  for (let index = 0; index < notes; index += 1) {
    const folder = folders[index % folders.length]
    // 3 % long notes (60-200 KB), the rest 1-8 KB.
    const chars = index % 33 === 0 ? random.int(60_000, 200_000) : random.int(1_000, 8_000)
    const title = `${random.pick(BASE)} ${random.pick(BASE)} ${index}`
    const marker = index % 250 === 0 ? `\n\nZeitungsartikel Quarkspeise ${index}\n` : ''
    write(`${folder}/Sub ${index % 5}/${title}.md`, `# ${title}\n\n${body(chars)}${marker}\n`)
  }
  const at = '2026-11-01T08:00:00.000Z'
  for (let index = 0; index < famd; index += 1) {
    const ink = { ...inkDrawing(prng(900 + index), `famd-${index}`, `Hand ${index}`, 30, at), searchTranscript: sentence() + ' ' + sentence() }
    write(`Handschrift/Hand ${index}.famd`, famdV1(`# Hand ${index}\n\n${body(1500)}`, ink, at))
  }
  const sidecars = []
  for (let index = 0; index < pdfs; index += 1) {
    const relative = `PDFs/Scan ${String(index).padStart(4, '0')}.pdf`
    const bytes = pdf(prng(5000 + index), 2, `Scan ${index}`)
    const target = write(relative, bytes)
    const info = fs.statSync(target)
    const pages = Array.from({ length: 6 }, (_, page) => ({ page: page + 1, text: body(random.int(1200, 3000)).slice(0, 5900) }))
    sidecars.push({ relative, size: info.size, mtimeMs: Math.round(info.mtimeMs), pages })
  }
  const sidecarDirectory = path.join(vault, '.fanotes', 'pdf-ocr')
  fs.mkdirSync(sidecarDirectory, { recursive: true, mode: 0o700 })
  for (const entry of sidecars) {
    const name = `${crypto.createHash('sha256').update(entry.relative).digest('hex').slice(0, 32)}.json`
    fs.writeFileSync(path.join(sidecarDirectory, name), JSON.stringify({
      format: 'fanotes-pdf-ocr-v1', path: entry.relative, size: entry.size, mtimeMs: entry.mtimeMs, stamp: 'a1b2c3d4', pages: entry.pages,
    }), { mode: 0o600 })
  }
  return { notes, pdfs, famd }
}

/** Queries typed by the benchmark: common word, umlaut folding, ss/ß, several terms, prefix, rare marker. */
export const SEARCH_QUERIES = ['ableitung', 'übung', 'strasse', 'grenzwert beweis', 'molek', 'zeitungsartikel quark', 'geschichte revolution', 'ueberblick']

/** `count` varied queries (prefixes, infixes, umlaut and ss variants, two-word) from the vault's own vocabulary. */
export const memoryQueries = (count) => {
  const random = prng(77)
  const pool = [...BASE, ...SYLLABLES.filter((syllable) => syllable.length > 1)]
  return Array.from({ length: count }, (_, index) => {
    const word = random.pick(pool).toLowerCase()
    const start = random.int(0, Math.max(0, word.length - 3))
    const part = word.slice(start, start + random.int(3, 8))
    if (index % 5 === 0) return `${part} ${random.pick(pool).toLowerCase().slice(0, 4)}`
    if (index % 7 === 0) return part.replace('ü', 'ue').replace('ß', 'ss')
    return part
  })
}
