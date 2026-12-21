import { isExternalNotePath } from './externalNote'
import { imageCandidates, isLocalImageSource } from './noteImagePaths'

/**
 * Vault pictures already read, by note and source. A data URL loads at once,
 * so a picture in this cache has its size in the note's first frame; read
 * later, it grew its line a frame or two after the note showed and the sheet
 * with all its handwriting jumped by the picture's height.
 */
const imageUrlCache = new Map<string, string>()
const IMAGE_URL_CACHE_CHARS = 32 * 1024 * 1024
let imageUrlCacheChars = 0
export const imageCacheKey = (notePath: string, source: string) => `${notePath}\n${source}`
export const rememberImageUrl = (key: string, url: string) => {
  const held = imageUrlCache.get(key)
  if (held !== undefined) {
    imageUrlCacheChars -= held.length
    imageUrlCache.delete(key)
  }
  if (url.length > IMAGE_URL_CACHE_CHARS / 4) return
  imageUrlCache.set(key, url)
  imageUrlCacheChars += url.length
  for (const [oldest, value] of imageUrlCache) {
    if (imageUrlCacheChars <= IMAGE_URL_CACHE_CHARS) break
    imageUrlCache.delete(oldest)
    imageUrlCacheChars -= value.length
  }
}
/** A picture that is not a file yet (inside a note file about to be inserted), shown under `source` for `notePath`. */
export const primeNoteImage = (notePath: string, source: string, url: string) => rememberImageUrl(imageCacheKey(notePath, source), url)
export const readVaultImageUrl = async (source: string, notePath: string) => {
  // A file outside the vault: the main process resolves the picture next to the file (relative paths only, picture types only).
  if (isExternalNotePath(notePath) && window.fanotes.externalFile) return window.fanotes.externalFile.readAsset(notePath, source)
  let relative = source
  try { relative = decodeURIComponent(relative) } catch { /* keep the raw path */ }
  for (const candidate of imageCandidates(relative, notePath)) {
    try {
      return await window.fanotes.readAssetDataUrl(candidate)
    } catch {
      // The next candidate.
    }
  }
  throw new Error('Bild nicht gefunden')
}

/** The picture's data URL if it was read before. */
export const cachedVaultImageUrl = (key: string) => imageUrlCache.get(key)

/** A whole line that is one local picture: `![alt](path.png)`. */
export const vaultImageLine = (text: string) => {
  const match = /^\s*!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/u.exec(text)
  if (!match) return null
  const source = match[2]
  let decoded = source
  try { decoded = decodeURIComponent(source) } catch { /* keep the raw path */ }
  if (!isLocalImageSource(decoded)) return null
  return { alt: match[1], source }
}
