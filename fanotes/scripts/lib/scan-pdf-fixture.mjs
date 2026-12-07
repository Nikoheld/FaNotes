// Synthetic scanned worksheet: a PDF with one camera-like JPEG per page (2-4 MP, grain, 38 text lines).
// Every page carries one unique German word on its first two lines, so a search can tell page 1 from page 40.
// Needs the optional @napi-rs/canvas package (the callers skip when it is missing).
export const SCAN_WORDS = [
  'Kartoffel', 'Pinguin', 'Windmuehle', 'Bernstein', 'Fernrohr', 'Gartenzaun', 'Schmetterling', 'Leuchtturm',
  'Marmelade', 'Wasserfall', 'Kirschbaum', 'Zahnrad', 'Sonnenblume', 'Nashorn', 'Holzbruecke', 'Muschelkalk',
  'Trampolin', 'Walnuss', 'Kompass', 'Eisenbahn', 'Himbeere', 'Segelboot', 'Schneeglocke', 'Dachziegel',
  'Wiesenblume', 'Fuchsbau', 'Glockenturm', 'Brombeere', 'Heissluftballon', 'Steinpilz', 'Bergsee', 'Laterne',
  'Zitronenbaum', 'Hufeisen', 'Regenbogen', 'Schneckenhaus', 'Kuerbis', 'Feuerwehr', 'Strohhut', 'Mondschein',
]

const assemble = (objects) => {
  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')]
  let length = chunks[0].length
  const offsets = []
  objects.forEach((body, index) => {
    offsets.push(length)
    const head = Buffer.from(`${index + 1} 0 obj\n`, 'latin1')
    const tail = Buffer.from('\nendobj\n', 'latin1')
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1')
    chunks.push(head, data, tail)
    length += head.length + data.length + tail.length
  })
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`
  chunks.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(chunks)
}

export const scanPageWord = (index) => SCAN_WORDS[index % SCAN_WORDS.length]

/** The PDF bytes, or null when @napi-rs/canvas is not installed. */
export const buildScanJpegPdf = async (count = 40, lines = 38) => {
  let canvasModule
  try { canvasModule = await import('@napi-rs/canvas') } catch { return null }
  const sizes = [[1654, 2339], [1240, 1754], [1500, 2000], [1800, 2400]]
  const jpegs = []
  for (let index = 0; index < count; index += 1) {
    const [width, height] = sizes[index % sizes.length]
    const canvas = canvasModule.createCanvas(width, height)
    const context = canvas.getContext('2d')
    const gradient = context.createLinearGradient(0, 0, width, height)
    gradient.addColorStop(0, '#f4f1e8')
    gradient.addColorStop(1, '#d9d5c9')
    context.fillStyle = gradient
    context.fillRect(0, 0, width, height)
    context.fillStyle = 'rgba(40,40,40,0.9)'
    context.font = `${Math.round(width / 38)}px sans-serif`
    const step = (height * 0.86) / Math.max(lines, 1)
    for (let line = 0; line < lines; line += 1) {
      const text = line < 2 ? `Merkwort ${scanPageWord(index)} auf Blatt ${index + 1}` : `Aufgabe ${line + 1}) Berechne die Flaeche und notiere den Weg.`
      context.fillText(text, width * 0.08, height * 0.07 + line * Math.min(step, height * 0.023 * 2.4))
    }
    let seed = 99 + index
    const noise = context.getImageData(0, 0, width, height)
    for (let at = 0; at < noise.data.length; at += 4) {
      seed = (seed * 1_103_515_245 + 12_345) >>> 0
      const grain = ((seed >>> 16) & 31) - 16
      noise.data[at] = Math.max(0, Math.min(255, noise.data[at] + grain))
      noise.data[at + 1] = Math.max(0, Math.min(255, noise.data[at + 1] + grain))
      noise.data[at + 2] = Math.max(0, Math.min(255, noise.data[at + 2] + grain))
    }
    context.putImageData(noise, 0, 0)
    jpegs.push({ width, height, data: canvas.toBuffer('image/jpeg', 85) })
  }
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, index) => `${3 + index * 3} 0 R`).join(' ')}] /Count ${count} >>`]
  for (let index = 0; index < count; index += 1) {
    const { data, width, height } = jpegs[index]
    const content = 'q 595 0 0 842 0 0 cm /Im0 Do Q'
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${5 + index * 3} 0 R >> >> /Contents ${4 + index * 3} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`, 'latin1'), Buffer.from(data), Buffer.from('\nendstream', 'latin1')]))
  }
  return assemble(objects)
}
