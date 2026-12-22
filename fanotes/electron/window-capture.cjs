'use strict'

/** Leave room for the rest of a bug report, whose body cap is 256 KB. */
const MAX_CAPTURE_BYTES = 180 * 1024
const MAX_CAPTURE_EDGE = 1280

const resizeImage = (image, width, height) => {
  if (typeof image.resize !== 'function') throw new Error('Das Fensterbild ist ungültig.')
  return image.resize({
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    quality: 'good',
  })
}

/**
 * Shrink a window capture until the JPEG fits the bug-report budget.
 * `image` is an Electron NativeImage, or a test double with getSize/resize/toJPEG.
 */
function encodeWindowCapture(image) {
  if (!image || typeof image.getSize !== 'function' || typeof image.toJPEG !== 'function') {
    throw new Error('Das Fensterbild ist ungültig.')
  }
  let current = image
  const initial = current.getSize()
  const width = Number(initial?.width)
  const height = Number(initial?.height)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error('Das Fensterbild ist leer.')
  }
  const longest = Math.max(width, height)
  if (longest > MAX_CAPTURE_EDGE) {
    const scale = MAX_CAPTURE_EDGE / longest
    current = resizeImage(current, width * scale, height * scale)
  }
  let quality = 55
  let jpeg = Buffer.from(current.toJPEG(quality))
  while (jpeg.length > MAX_CAPTURE_BYTES && quality > 25) {
    quality -= 10
    jpeg = Buffer.from(current.toJPEG(quality))
  }
  for (let guard = 0; jpeg.length > MAX_CAPTURE_BYTES && guard < 6; guard += 1) {
    const size = current.getSize()
    const nextScale = Math.sqrt(MAX_CAPTURE_BYTES / jpeg.length) * 0.85
    if (!(nextScale > 0) || !(nextScale < 1)) break
    current = resizeImage(current, Number(size.width) * nextScale, Number(size.height) * nextScale)
    jpeg = Buffer.from(current.toJPEG(Math.max(25, quality)))
  }
  if (!jpeg.length || jpeg.length > MAX_CAPTURE_BYTES) {
    throw new Error('Das Fensterbild ist zu groß für den Fehlerbericht.')
  }
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`
}

/** A picture for the audit access (audit/live-answers.cjs): lossless, small enough to hand over. Null when there is none. */
const PICTURE_BYTES = 4 * 1024 * 1024
const PICTURE_EDGE = 1600
function windowPicture(image) {
  const { width, height } = image.getSize()
  if (!width || !height) return null
  for (let scale = Math.min(1, PICTURE_EDGE / Math.max(width, height)), turn = 0; turn < 4; scale *= 0.7, turn += 1) {
    const smaller = scale < 1 ? resizeImage(image, width * scale, height * scale) : image
    const png = smaller.toPNG()
    if (png.length && png.length <= PICTURE_BYTES) return { png, ...smaller.getSize() }
  }
  return null
}

/** What `capturePage` gives is sRGB again whatever the profile of the monitor is: a grey is off by 1 at most. */
const MARK_NEAR = 6
/**
 * Whether a picture shows the mark that was drawn for it (src/lib/audit/windowView.ts). `greys`: 0 to 255 for each field;
 * `places`: its middle, as parts of the width and the height. Looked at in the size the window was drawn in. Copies only the
 * corner with the mark, not the whole picture. A place that is no number comes as null (JSON), and null counts as 0.
 */
function showsMark(image, greys, places) {
  if (!Array.isArray(places) || places.length !== greys.length || !places.every((place) => Array.isArray(place) && place.length === 2 && place.every((part) => typeof part === 'number' && part >= 0 && part < 1))) return false
  const { width, height } = image.getSize()
  const points = places.map(([x, y]) => [Math.floor(x * width), Math.floor(y * height)])
  const [wide, high] = [0, 1].map((part) => Math.max(...points.map((point) => point[part])) + 1)
  const pixels = image.crop({ x: 0, y: 0, width: wide, height: high }).toBitmap()
  return pixels.length === wide * high * 4 && points.every(([x, y], index) => [0, 1, 2].every((part) => Math.abs(pixels[(y * wide + x) * 4 + part] - greys[index]) <= MARK_NEAR))
}

module.exports = { MAX_CAPTURE_BYTES, MAX_CAPTURE_EDGE, PICTURE_BYTES, encodeWindowCapture, showsMark, windowPicture }
