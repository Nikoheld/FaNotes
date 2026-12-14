import { useEffect, useRef, type MutableRefObject } from 'react'
import type { NoteTab } from '../types'
import { isExternalNotePath } from './externalNote'

/**
 * Markdown files outside the vault are not watched by the vault watcher. While the window is visible, the open ones are
 * asked every 2 s whether the file's size, time or identity changed (one stat in the main process, no read); a change
 * is handed to `check`, which reads it and decides (reload, conflict, deleted) like for any note.
 */
export function useExternalFilePolling(tabsRef: MutableRefObject<NoteTab[]>, check: (path: string) => Promise<void>) {
  const checkRef = useRef(check)
  checkRef.current = check
  useEffect(() => {
    const api = window.fanotes?.externalFile
    if (!api) return undefined
    let busy = false
    const timer = window.setInterval(() => {
      if (busy || document.hidden) return
      const paths = tabsRef.current.map((tab) => tab.path).filter(isExternalNotePath)
      if (!paths.length) return
      busy = true
      void Promise.all(paths.map(async (path) => {
        const changed = await api.changed(path).catch(() => false)
        if (changed) await checkRef.current(path)
      })).finally(() => { busy = false })
    }, 2000)
    return () => window.clearInterval(timer)
  }, [tabsRef])
}
