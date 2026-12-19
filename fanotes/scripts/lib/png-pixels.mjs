// Reads the pixels of a screenshot (8-bit RGB or RGBA PNG, not interlaced: what Chromium writes), and measures them.
import zlib from 'node:zlib'

export const pngPixels = (buffer) => {
  let at = 8
  let width = 0
  let height = 0
  let channels = 4
  const parts = []
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at)
    const type = buffer.toString('latin1', at + 4, at + 8)
    const data = buffer.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8 || ![2, 6].includes(data[9]) || data[12]) throw new Error('unexpected PNG format')
      channels = data[9] === 2 ? 3 : 4
    } else if (type === 'IDAT') parts.push(data)
    at += length + 12
  }
  const raw = zlib.inflateSync(Buffer.concat(parts))
  const stride = width * channels
  const out = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[y * stride + x - channels] : 0
      const up = y ? out[(y - 1) * stride + x] : 0
      const corner = y && x >= channels ? out[(y - 1) * stride + x - channels] : 0
      const p = left + up - corner
      const [pl, pu, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)]
      const guess = [0, left, up, (left + up) >> 1, pl <= pu && pl <= pc ? left : pu <= pc ? up : corner][filter]
      out[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + guess) & 255
    }
  }
  return { width, height, at: (x, y) => [0, 1, 2].map((c) => out[y * stride + x * channels + c]) }
}

const linear = (value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)
export const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
/** WCAG contrast of two colours. */
export const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05)

const lab = (color) => {
  const [r, g, b] = color.map(linear)
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const [x, y, z] = [f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), f(0.2126 * r + 0.7152 * g + 0.0722 * b), f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089)]
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
/** How different two colours look (CIE76; above 20 nobody mixes them up). */
export const colorDistance = (a, b) => Math.hypot(...lab(a).map((value, index) => value - lab(b)[index]))

/**
 * Paper and letters of a picture of marked text: the most frequent colour, and the most frequent one that is clearly
 * not paper. One odd pixel (a letter that hangs out of the mark, a line at its edge) must not pass for the letters.
 */
export const paperAndText = (png) => {
  const seen = new Map()
  for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
    const key = png.at(x, y).join()
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  const colors = [...seen].map(([key, count]) => ({ color: key.split(',').map(Number), count }))
  const paper = colors.reduce((best, entry) => (entry.count > best.count ? entry : best)).color
  const letters = colors.filter((entry) => colorDistance(entry.color, paper) > 25)
  const text = letters.length ? letters.reduce((best, entry) => (entry.count > best.count ? entry : best)).color : paper
  return { paper, text, contrast: contrast(paper, text) }
}
