// `.fanote` archives written and read by the desktop app's own code (fanotes/electron/fanote-store.cjs).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FanoteArchive, FanoteWriteInput, FanoteWriteResult } from '@fanote/archive'

const electron = new URL('../../../../fanotes/electron/fanote-store.cjs', import.meta.url).pathname
const store = createRequire(import.meta.url)(electron) as {
  core: { writeFanote: (input: FanoteWriteInput) => Promise<FanoteWriteResult>; openFanote: (bytes: Uint8Array) => FanoteArchive }
  placeholderPreviewPdf: () => Uint8Array
  PLACEHOLDER_PREVIEW_SOURCE: string
  generatorFor: (version: string) => FanoteWriteInput['generator']
  writeFanoteFile: (path: string, bytes: Uint8Array) => Promise<unknown>
  readFanoteFile: (path: string) => Promise<{ bytes: Uint8Array; archive: FanoteArchive }>
  verifyArchiveBytes: (bytes: Uint8Array, expected?: Map<string, Uint8Array>) => Promise<FanoteArchive>
}

const inTemporaryFile = async <T>(run: (path: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'kanti-fanote-test-'))
  try { return await run(join(dir, 'note.fanote')) } finally { await rm(dir, { recursive: true, force: true }) }
}

/** A Markdown note as the desktop app stores a new one, with further entries and manifest keys. */
export const desktopArchive = async (title: string, text: string, extra: Record<string, Uint8Array> = {}, unknownKeys: Record<string, unknown> = {}): Promise<Uint8Array> => {
  const entries = { 'note.md': new TextEncoder().encode(text), 'preview.pdf': store.placeholderPreviewPdf(), ...extra }
  const { bytes } = await store.core.writeFanote({
    kind: 'markdown', title, created: '2026-03-02T07:00:00.000Z', modified: '2026-03-02T07:00:00.000Z', generator: store.generatorFor('1.2.3'),
    entries, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, unknownKeys,
  })
  return inTemporaryFile(async (path) => { await store.writeFanoteFile(path, bytes); return new Uint8Array(await readFile(path)) })
}

/** The desktop app's reader over `bytes` as a file, with its own checks of a written archive (no warnings, hashes right). */
export const desktopRead = async (bytes: Uint8Array): Promise<FanoteArchive> => inTemporaryFile(async (path) => {
  await writeFile(path, bytes)
  const read = await store.readFanoteFile(path)
  return store.verifyArchiveBytes(read.bytes)
})
