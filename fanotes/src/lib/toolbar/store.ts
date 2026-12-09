import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { emptyToolbarDoc, normalizeToolbarDoc, profileForPath, pruneFolders, resolveSurface, type ActiveProfile, type ToolbarDoc } from './profiles'
import type { ToolbarSurfaceId } from './registry'
import type { ToolbarLayoutValue } from './layout'

type Api = {
  readToolbarProfiles?: () => Promise<unknown>
  writeToolbarProfiles?: (document: unknown) => Promise<unknown>
}

const api = (): Api => (typeof window === 'undefined' ? {} : (window.fanotes as Api | undefined) ?? {})

/** Profiles can be stored (desktop). */
export const toolbarProfilesAvailable = () => Boolean(api().readToolbarProfiles && api().writeToolbarProfiles)

/**
 * The toolbar profile document of the vault (`.fanotes/toolbar.json`), re-read when the window gets focus again and
 * when the folder tree changes (renames and moves rewrite the assignments in the main process).
 * `folderExists` drives the lazy clean-up of assignments of folders that are gone; it runs on the next save only.
 */
export function useToolbarProfiles(notePath: string | null, treeKey: string, folderExists: (folder: string) => boolean, onSaveError?: (message: string) => void) {
  const [doc, setDoc] = useState<ToolbarDoc>(emptyToolbarDoc)
  const writing = useRef(0)
  const docRef = useRef(doc)
  docRef.current = doc
  const existsRef = useRef(folderExists)
  existsRef.current = folderExists
  const errorRef = useRef(onSaveError)
  errorRef.current = onSaveError
  const available = toolbarProfilesAvailable()

  const reload = useCallback(async () => {
    const read = api().readToolbarProfiles
    if (!read) return
    try {
      const next = normalizeToolbarDoc(await read())
      if (writing.current === 0) setDoc((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
    } catch {
      // An unreadable file leaves the toolbars on what was loaded.
    }
  }, [])

  useEffect(() => { void reload() }, [reload, treeKey])
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])

  /** Applies an edit to the document, shows it at once and writes it. */
  const update = useCallback((edit: (current: ToolbarDoc) => ToolbarDoc) => {
    let next = edit(docRef.current)
    if (next === docRef.current) return
    next = pruneFolders(next, (folder) => existsRef.current(folder))
    docRef.current = next
    setDoc(next)
    const write = api().writeToolbarProfiles
    if (!write) return
    writing.current += 1
    void write(next)
      .then(() => { writing.current -= 1; if (writing.current === 0) void reload() })
      .catch(() => {
        // A failed save keeps the layout on screen (reloading would silently snap back to the old file) and says so.
        writing.current -= 1
        errorRef.current?.('Die Werkzeugleisten konnten nicht gespeichert werden. Die Änderung gilt nur, bis die App geschlossen wird.')
      })
  }, [reload])

  const active: ActiveProfile = useMemo(() => profileForPath(doc, notePath, { auto: available }), [doc, notePath, available])
  const layout = useCallback((surface: ToolbarSurfaceId) => resolveSurface(surface, active.profile?.surfaces?.[surface]), [active])
  const resolvers = useMemo(() => {
    const cache = new Map<ToolbarSurfaceId, ReturnType<typeof resolveSurface>>()
    const resolve: ToolbarLayoutValue['resolve'] = (surface) => {
      let value = cache.get(surface)
      if (!value) { value = layout(surface); cache.set(surface, value) }
      return value
    }
    return resolve
  }, [layout])

  return { doc, update, active, resolve: resolvers, available }
}
