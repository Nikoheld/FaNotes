// The cases of scripts/fixtures/famd-block-cases.json that a guard of the block alone answers: a save of the text and a version
// from the sync, each with the `X.md` of the case (or the note.md of its archive) as the apps write it, for v1 and v2.
import fs from 'node:fs'
import { crcHex } from '../../electron/famdV2.mjs'

const data = JSON.parse(fs.readFileSync(new URL('../fixtures/famd-block-cases.json', import.meta.url), 'utf8'))

/** `source` with `change` made to the JSON in the file: a field no parser here knows has to come from outside. */
export const withRawPayload = (source, change) => {
  const [, before, version, json] = /^([\s\S]*)<!-- fanotes-famd:(v\d)[^\n]*-->\n([\s\S]*)\n$/u.exec(source)
  const payload = JSON.parse(json)
  change(payload)
  const next = JSON.stringify(payload)
  return `${before}<!-- fanotes-famd:${version} chars=${next.length}${version === 'v2' ? ` crc=${crcHex(next)}` : ''} -->\n${next}\n`
}

const fileOf = ({ text, block }, encoding, serializeFamd) => {
  if (!block) return text
  const { ink, strokes, textField, pageStats, updatedAt, pdfLayout, noteBackup, unknownField } = data.payload
  let whole = serializeFamd(text, {
    updatedAt, worksheets: [],
    ink: {
      ...ink, ...(block.inkId ? { id: block.inkId } : {}), ...(block.pdfLayout ? { pdfLayout } : {}), ...(block.pageHeight ? { sourceHeight: block.pageHeight } : {}),
      strokes: (block.ink ?? []).map((name) => strokes[name]),
    },
    ...(block.box ? { textFields: [textField] } : {}), ...(block.stats ? { pageStats } : {}), ...(block.backups ? { noteBackups: [noteBackup] } : {}),
  }, encoding)
  if (block.unknown || block.unknownInk) whole = withRawPayload(whole, (payload) => {
    if (block.unknown) payload[unknownField.key] = unknownField.value
    if (block.unknownInk) payload.ink[unknownField.key] = unknownField.value
  })
  if (block.headerless) whole = whole.replace(/<!-- fanotes-famd:[^\n]*\n/u, '')
  if (block.newer) whole = whole.replace(/fanotes-famd:v[12]/u, 'fanotes-famd:v3').replace(/fanotes-famd-v[12]/u, 'fanotes-famd-v3')
  return block.damaged ? whole.slice(0, -20) : whole
}

/**
 * `before`, `next` (the saved text, or the whole version that arrives), `after` (null: with the block or without), and for the
 * sync `keeps` (a version has to be made because of the block) and `refused`.
 */
export const blockCases = (serializeFamd) => data.cases.flatMap((entry) => {
  const { do: kind, file = 'Biologie.md', text, version, fails } = entry.action
  const held = entry.before[file]?.text === undefined ? entry.before['Biologie.fanote']?.['note.md'] : entry.before[file]
  if (!['save-text', 'arrive'].includes(kind) || !held) return []
  return (held.block?.headerless ? ['v1'] : ['v1', 'v2']).map((encoding) => {
    const before = fileOf(held, encoding, serializeFamd)
    const then = (entry.after[file] ?? entry.after['Biologie.fanote']?.['note.md'])
    const block = before.slice(held.text.trimEnd().length)
    const next = kind === 'arrive' ? fileOf(version, encoding, serializeFamd) : text
    return {
      name: `${encoding}, ${entry.name}`, kind, before, next, archive: Boolean(entry.before['Biologie.fanote']),
      after: kind === 'arrive' ? (fails ? before : next) : then.block === 'any' ? null : then.block === 'same' ? `${text.trimEnd()}${block}` : text,
      keeps: Boolean(entry.history?.length || fails), refused: fails === 'history',
    }
  })
})
