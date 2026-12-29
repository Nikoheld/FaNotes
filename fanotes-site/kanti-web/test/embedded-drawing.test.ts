// Old notes hold their drawing in the `.md` itself (a famd block at its end). What the page writes keeps it byte for byte.
import { describe, expect, it } from 'vitest'
import { crc32Hex, readFamd, splitPayload } from '../src/lib/famd'
import { MemoryBackend } from '../src/vault/backend'
import type { VaultError } from '../src/vault/client'
import { loadHomework, serializeHomework, textOf } from '../src/vault/files'
import { editableText, saveNoteText, withText } from '../src/vault/noteSave'

const ink = { sourceWidth: 900, sourceHeight: 1273, strokes: [{ points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }], baseWidth: 4 }] }
const block = (version: 1 | 2, eol = '\n') => {
  const json = JSON.stringify({ schema: `fanotes-famd-v${version}`, ink })
  return `<!-- fanotes-famd:v${version} chars=${json.length}${version === 2 ? ` crc=${crc32Hex(json)}` : ''} -->${eol}${json}${eol}`
}
const PATH = 'Alt.md'
const save = async (file: string, draft: string) => {
  const backend = new MemoryBackend({ [PATH]: file })
  await saveNoteText(backend, PATH, file, draft)
  return textOf(backend.files.get(PATH)!.bytes)!
}

describe('a drawing inside a text note', () => {
  for (const [name, drawing] of [['v2', `\n\n${block(2)}`], ['v1', `\n${block(1)}`], ['damaged', `\n${block(2).slice(0, -40)}`], ['a newer version', `\n${block(2).replace('famd-v2"', 'famd-v9"')}`]] as const) {
    it(`${name}: is not in the editor and stays as it is`, async () => {
      const file = `# Alt\n\nText${drawing}`
      expect(editableText(file)).toBe('# Alt\n\nText')
      for (const draft of ['# Alt\n\nneuer Text', '', 'Text\n\n']) expect(await save(file, draft)).toBe(draft + drawing)
    })
  }
  it('is still read after the text was changed', async () => {
    const read = readFamd(await save(`Text\n\n${block(2)}`, 'Ganz anderer, längerer Text äöü'))
    expect(read.markdown).toBe('Ganz anderer, längerer Text äöü')
    expect((read.payload?.ink as typeof ink).strokes).toHaveLength(1)
  })
  it('keeps the line breaks of the file', async () => {
    const drawing = `\r\n${block(2, '\r\n')}`
    expect(editableText(`a\r\nb${drawing}`)).toBe('a\nb')
    expect(await save(`a\r\nb${drawing}`, 'a\nb\nc')).toBe(`a\r\nb\r\nc${drawing}`)
    expect(await save('a\r\nb\r\n', 'a\nb\nc\n')).toBe('a\r\nb\r\nc\r\n')
  })
  it('a note without one is written as typed, blank lines at the end included', async () => {
    for (const file of ['', 'Text', 'Text\n\n\n', 'Über `<!-- fanotes-famd:v2` geschrieben\n']) {
      expect(splitPayload(file)).toEqual({ text: file, drawing: '' })
      expect(withText(file, 'neu\n')).toBe('neu\n')
    }
  })
  it('another device changed the file while the text was edited', async () => {
    const old = `Text\n\n${block(2)}`
    const drawing = `\n\n${block(2).replace('0.2', '0.3')}`
    const to = async (now: string, draft: string, base = old) => {
      const backend = new MemoryBackend({ [PATH]: now })
      const done = await saveNoteText(backend, PATH, base, draft).then(() => 'saved', (problem) => (problem as VaultError).code)
      return [done, textOf(backend.files.get(PATH)!.bytes)]
    }
    // Only the drawing: the newer one stays, never the one the editor started with.
    expect(await to(`Text${drawing}`, 'neu')).toEqual(['saved', `neu${drawing}`])
    // The save had arrived, and the drawing was changed after it.
    expect(await to(`neu${drawing}`, 'neu')).toEqual(['saved', `neu${drawing}`])
    // The text too, or the drawing came or went: nothing is written.
    expect(await to(`anders${drawing}`, 'neu')).toEqual(['conflict', `anders${drawing}`])
    expect(await to('anders', 'neu')).toEqual(['conflict', 'anders'])
    expect(await to(`anders${drawing}`, 'neu', 'Text')).toEqual(['conflict', `anders${drawing}`])
  })
  it('is kept with several megabytes', async () => {
    const strokes = Array.from({ length: 1500 }, (_, stroke) => ({ points: Array.from({ length: 120 }, (_, i) => ({ x: ((stroke * 7 + i) % 997) / 997, y: ((stroke * 13 + i) % 991) / 991, pressure: 0.5 })), baseWidth: 4 }))
    const json = JSON.stringify({ schema: 'fanotes-famd-v2', ink: { ...ink, strokes } })
    expect(json.length).toBeGreaterThan(8_000_000)
    const drawing = `\n\n<!-- fanotes-famd:v2 chars=${json.length} crc=${crc32Hex(json)} -->\n${json}\n`
    expect(editableText(`Text${drawing}`)).toBe('Text')
    expect(await save(`Text${drawing}`, 'neu') === `neu${drawing}`).toBe(true)
  })
  it('the first task goes before it', () => {
    const file = `Mein Text\n\n${block(2)}`
    const text = serializeHomework({ tasks: [], publishedIds: ['p1'] }, file)
    expect(loadHomework(text)!.publishedIds).toEqual(['p1'])
    expect(text.startsWith('Mein Text\n\n<!-- fanotes-homework-v1')).toBe(true)
    expect(text.endsWith(block(2))).toBe(true)
    expect(readFamd(text).payload).not.toBeNull()
  })
})
