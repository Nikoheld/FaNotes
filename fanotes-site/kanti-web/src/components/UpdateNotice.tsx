import { useEffect, useRef, useState } from 'react'
import { latestCommit, lookForUpdate, noteReload, RUNNING_COMMIT, useReloadHold, watchPage } from '../lib/update'
import { useKanti } from '../state'
import { Button } from './ui'

/** How often a page that stays visible looks for a newer version. */
const EVERY_MS = 5 * 60_000

const memory = () => { try { return window.sessionStorage } catch { return null } }

/** Looks when the tab comes back and now and then; says so when a newer version waits for something open. */
export const UpdateNotice = () => {
  const { t, demo } = useKanti()
  const [commit, setCommit] = useState('')
  // The demo started by hand lives in the page alone; "?demo" comes back by itself.
  useReloadHold(demo && !new URLSearchParams(window.location.search).has('demo'))
  const looking = useRef(false)
  useEffect(() => {
    const page = watchPage(document)
    let lookedAt = 0
    const look = () => {
      if (document.visibilityState !== 'visible' || looking.current || Date.now() - lookedAt < 10_000) return
      looking.current = true
      lookedAt = Date.now()
      void lookForUpdate({ running: RUNNING_COMMIT, latest: latestCommit, busy: page.busy, reload: () => window.location.reload(), memory })
        .then(setCommit)
        .finally(() => { looking.current = false })
    }
    document.addEventListener('visibilitychange', look)
    window.addEventListener('focus', look)
    const timer = window.setInterval(look, EVERY_MS)
    return () => {
      page.stop()
      document.removeEventListener('visibilitychange', look)
      window.removeEventListener('focus', look)
      window.clearInterval(timer)
    }
  }, [])
  if (!commit) return null
  return (
    <div className="update-notice" role="status">
      <span>{t.updateReady}</span>
      <Button tone="outline" onClick={() => { noteReload(memory(), commit); window.location.reload() }}>{t.updateReload}</Button>
    </div>
  )
}
