// The placeholder `preview.pdf` of a `.fanote` whose preview is not rendered (docs/FANOTE_FORMAT.md 6.2a). A module of
// its own: the sync merge and Kanti+ both write it, and Kanti+ takes nothing else of the merge.
/** The tablet's placeholder page, byte for byte: a fixed file that readers know by its hash, so it is never translated. */
export const placeholderPage = (): Uint8Array => {
  const text = 'BT /F1 18 Tf 72 720 Td (Vorschau wird auf dem Computer erstellt.) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, index) => {
    const at = out.length
    out += `${index + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  const table = offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')
  return new TextEncoder().encode(`${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}
