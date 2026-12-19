import { useEffect, useState } from 'react'
import { cachedVaultImageUrl, imageCacheKey, readVaultImageUrl, rememberImageUrl } from '../lib/vaultImages'

/** A local picture in a text box at rest: the same file, size rules and cache as the picture of a note. */
export function NoteTextPicture({ source, alt, notePath, from }: { source: string; alt: string; notePath: string; from?: number }) {
  const key = imageCacheKey(notePath, source)
  const [read, setRead] = useState<{ key: string; url: string | null }>(() => ({ key, url: cachedVaultImageUrl(key) ?? null }))
  const url = cachedVaultImageUrl(key) ?? (read.key === key ? read.url : null)
  const [missing, setMissing] = useState('')
  useEffect(() => {
    if (cachedVaultImageUrl(key) !== undefined) return undefined
    let alive = true
    readVaultImageUrl(source, notePath).then((next) => {
      rememberImageUrl(key, next)
      if (alive) setRead({ key, url: next })
    }, () => { if (alive) setMissing(key) })
    return () => { alive = false }
  }, [key, source, notePath])
  // The alt text stands in until the picture is read, and for good when its file is missing.
  if (!url || missing === key) return <span className="note-text-md-image" data-md-from={from}>{alt || source}</span>
  return <span className="cm-live-image"><img src={url} alt={alt} data-md-picture={source} draggable={false} onError={() => setMissing(key)} /></span>
}
