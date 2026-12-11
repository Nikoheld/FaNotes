// read-fanote.mjs: list the sheets of a .fanote and draw their strokes as SVG. Node 22+, no dependencies; the
// exported functions also run in a browser. Usage: node read-fanote.mjs note.fanote [out-prefix]
// A sketch for files you trust: a real reader also checks CRCs, sizes and entry names (see the page).
const u16 = (b, i) => b[i] | (b[i + 1] << 8), u32 = (b, i) => (u16(b, i) | (u16(b, i + 2) << 16)) >>> 0
const inflate = async (data) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())
export async function unzip(bytes) { // entry name -> bytes, walking the central directory
  let end = bytes.length - 22
  while (end > 0 && u32(bytes, end) !== 0x06054b50) end -= 1
  const files = new Map()
  for (let at = u32(bytes, end + 16), left = u16(bytes, end + 10); left > 0; left -= 1) {
    const nameLength = u16(bytes, at + 28), local = u32(bytes, at + 42), start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28)
    const data = bytes.subarray(start, start + u32(bytes, at + 20))
    files.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)), u16(bytes, at + 10) === 8 ? await inflate(data) : data)
    at += 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32)
  }
  return files
}
export function parseFamd(text) { // Markdown, the last famd header line, then `chars` UTF-16 code units of JSON
  const header = [...text.matchAll(/(?:^|\n)<!--\s*fanotes-famd:v[12]\s+chars=(\d+)[^\n]*-->\r?\n/gu)].at(-1)
  if (!header) return { markdown: text, payload: null }
  const start = header.index + header[0].length
  return { markdown: text.slice(0, header.index).trimEnd(), payload: JSON.parse(text.slice(start, start + Number(header[1]))) }
}
const B85 = "!#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvw"
export function strokePoints(stroke) { // v1: JSON points; v2: famdPts, base-85 of 36-byte points (u16 x, u16 y, f64 pressure ...)
  if (typeof stroke.famdPts !== 'string') return stroke.points ?? []
  const view = new DataView(new ArrayBuffer(stroke.famdPts.length / 5 * 4)), points = []
  for (let i = 0; i < stroke.famdPts.length; i += 5) view.setUint32(i / 5 * 4, [...stroke.famdPts.slice(i, i + 5)].reduce((v, c) => v * 85 + B85.indexOf(c), 0))
  for (let at = 0; at < view.byteLength; at += 36) {
    const pressure = view.getFloat64(at + 4, true) // NaN: not stored
    points.push({ x: view.getUint16(at, true) / 65535, y: view.getUint16(at + 2, true) / 65535, ...(Number.isNaN(pressure) ? {} : { pressure }) })
  }
  return points
}
const num = (value) => value.toFixed(2).replace(/\.?0+$/u, '')
const folded = (sections = []) => sections.reduce((sum, s) => sum + (s.hidden ? s.hidden.strokes.length + folded(s.hidden.sections) : 0), 0)
export function sheetSvg({ width, height, strokes }) { // sheet px; width from the app's pressure formula at the mean pressure
  const lines = strokes.map((stroke) => {
    const points = strokePoints(stroke), pressure = points.reduce((sum, p) => sum + (p.pressure ?? 0.5), 0) / Math.max(1, points.length)
    const w = stroke.pressureEnabled === false ? stroke.baseWidth ?? 4 : (stroke.baseWidth ?? 4) * (0.4 + Math.max(0.08, pressure) * 1.12)
    const color = /^#[0-9a-f]{6}$/iu.test(stroke.color ?? '') ? stroke.color : '#20222b'
    const opacity = stroke.purpose === 'art' ? (stroke.opacity ?? 1) * (stroke.brush === 'highlighter' ? 0.32 : 1) : 1
    const xy = points.map((p) => `${num(p.x * width)},${num(p.y * height)}`).join(' ')
    return `  <polyline points="${xy}" fill="none" stroke="${color}" stroke-opacity="${num(opacity)}" stroke-width="${num(w)}" stroke-linecap="round" stroke-linejoin="round"/>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">\n  <rect width="100%" height="100%" fill="#ffffff"/>\n${lines.join('\n')}\n</svg>\n`
}
export async function readFanote(bytes) { // the page in note.famd, plus one sheet per blank side page (PDF notes)
  const files = await unzip(bytes), sheets = []
  for (const name of ['note.famd', 'side-pages.famd'].filter((entry) => files.has(entry))) {
    const ink = parseFamd(new TextDecoder().decode(files.get(name))).payload?.ink
    const docs = ink?.kind === 'fanotes-pdf-side-pages' ? ink.ink.map((side) => ({ ...side.ink, label: `${name} page ${side.page}` })) : ink ? [{ ...ink, label: name }] : []
    for (const doc of docs) sheets.push({ label: doc.label, width: doc.sourceWidth ?? 900, height: doc.sourceHeight ?? 1273, strokes: doc.strokes ?? [], folded: folded(doc.sections) })
  }
  return { manifest: JSON.parse(new TextDecoder().decode(files.get('manifest.json'))), sheets }
}
if (typeof process !== 'undefined' && import.meta.filename === process.argv[1]) {
  const { readFile, writeFile } = await import('node:fs/promises')
  const [file, prefix = file.replace(/\.fanote$/iu, '')] = process.argv.slice(2)
  const { manifest, sheets } = await readFanote(new Uint8Array(await readFile(file)))
  console.log(`kind ${manifest.kind}, "${manifest.title}", ${sheets.length} sheet(s)`)
  for (const [index, sheet] of sheets.entries()) {
    console.log(`${sheet.label}: ${sheet.width} x ${sheet.height} sheet px, ${sheet.strokes.length} strokes, ${sheet.folded} folded in collapsed sections`)
    await writeFile(`${prefix}-${index + 1}.svg`, sheetSvg(sheet))
  }
}
