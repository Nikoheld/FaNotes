import { isPdfFileLike } from './pdfInsertCore'

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/iu

type ClipboardFileItem = {
  kind: string
  type: string
  getAsFile: () => File | null
}

export type ClipboardImageSource = {
  files: Iterable<File>
  items: Iterable<ClipboardFileItem>
  getData: (type: string) => string
}

const isImageFile = (file: File) => file.type.startsWith('image/') || (!file.type && IMAGE_NAME.test(file.name))

const readData = (data: ClipboardImageSource, type: string) => {
  try {
    return data.getData(type)
  } catch {
    return ''
  }
}

/**
 * Text that only names where the picture came from: a copied file in the file manager puts its path or file:// URI
 * next to the file, a picture dragged out of a browser its address. Such text is no text to insert.
 */
const onlyLocations = (plain: string) => {
  const lines = plain.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
  return lines.length > 0 && lines.every((line) => /^(?:file|https?):\/\/\S+$/iu.test(line) || /^(?:\/|[a-z]:\\)[^<>"|?*]+$/iu.test(line))
}

/** HTML that is one picture and nothing else (a browser's "Copy image"). */
const onlyPicture = (html: string) => /<img\b/iu.test(html) && !html.replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/giu, '').replace(/<[^>]*>/gu, '').replace(/&nbsp;/gu, ' ').trim()

/**
 * An image from a paste or drop, when the clipboard has no text to insert.
 * Screenshots often sit only on `items`, and the editor would otherwise swallow the paste.
 */
export const clipboardImageFile = (data: ClipboardImageSource | null): File | null => {
  if (!data) return null
  const plain = readData(data, 'text/plain')
  const fromFiles = [...data.files].find(isImageFile)
  let fromItems: File | null = null
  if (!fromFiles) {
    for (const item of data.items) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      fromItems = item.getAsFile()
      if (fromItems) break
    }
  }
  const image = fromFiles ?? fromItems
  if (!image) return null
  if (plain.trim() && !onlyLocations(plain) && !onlyPicture(readData(data, 'text/html'))) return null
  return image
}

/**
 * A PDF file from a paste or drop (a copied file in the file manager, a PDF dragged in), when the clipboard has no
 * text to insert. Its path or file:// address beside it does not count as text.
 */
export const clipboardPdfFile = (data: ClipboardImageSource | null): File | null => {
  if (!data) return null
  const plain = readData(data, 'text/plain')
  let found = [...data.files].find((file) => isPdfFileLike(file)) ?? null
  if (!found) {
    for (const item of data.items) {
      if (item.kind !== 'file' || item.type !== 'application/pdf') continue
      found = item.getAsFile()
      if (found) break
    }
  }
  if (!found) return null
  if (plain.trim() && !onlyLocations(plain)) return null
  return found
}
