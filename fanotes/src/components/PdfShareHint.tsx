import { useEffect, useState } from 'react'
import { isPdfNotePath } from '../lib/famd'
import { inkIsOfAnother } from '../lib/sync/shareOwner'

/** A preview only. The upload asks again, including when a share is refreshed. */
export function PdfShareHint({ path }: { path: string }) {
  const [omitted, setOmitted] = useState('')
  useEffect(() => {
    let active = true
    setOmitted('')
    if (isPdfNotePath(path)) void inkIsOfAnother(path).then((alone) => {
      if (active && alone) setOmitted(path)
    }).catch(() => { /* The share reports read errors. */ })
    return () => { active = false }
  }, [path])
  return omitted && omitted === path ? <span> Dieses PDF wird ohne Handschrift geteilt.</span> : null
}
