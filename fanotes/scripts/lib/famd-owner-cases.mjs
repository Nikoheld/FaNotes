// The cases of docs/FANOTE_FORMAT.md 11.3 (scripts/fixtures/famd-owner-cases.json), the same list for all apps, and the `X.famd` a case describes.
import fs from 'node:fs'
import path from 'node:path'

export const readFamdOwnerCases = (root) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'famd-owner-cases.json'), 'utf8'))

/** The whole file of a case's `famd`; `damaged` and `newer` as the list describes them. The same in android/core: FamdOwnerCaseVault.kt. */
export function caseFamdText({ payload }, famd, { serializeFamd }) {
  const ink = famd.holds.includes('ink')
    ? { ...payload.ink, strokes: [payload.stroke], ...(famd.inkId ? { id: famd.inkId } : {}), ...(famd.pdfLayout ? { pdfLayout: payload.pdfLayout } : {}) }
    : null
  const whole = serializeFamd(famd.text, {
    updatedAt: payload.updatedAt,
    ink,
    pageStats: payload.pageStats,
    ...(famd.holds.includes('textFields') ? { textFields: [payload.textField] } : {}),
    ...(famd.pdfFrame ? { pdfFrame: famd.pdfFrame } : {}),
  })
  if (famd.damaged) return whole.slice(0, -20)
  if (!famd.newer) return whole
  const later = whole.replace(/"schema":"fanotes-famd-v\d+"/u, '"schema":"fanotes-famd-v3"')
  if (later === whole) throw new Error('the file names no schema')
  return later
}
