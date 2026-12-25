// A tab left open over a website update loads the new version by itself, but never while a reload would lose
// something: an open form or editor, typed text, a save or an upload on its way.
import { useEffect } from 'react'

declare const __KANTI_COMMIT__: string
/** The commit this page was built from, as `/health` names the commit the server serves. */
export const RUNNING_COMMIT = typeof __KANTI_COMMIT__ === 'string' ? __KANTI_COMMIT__ : ''

const holds = new Set<() => boolean>()

/** Until released, the page does not reload by itself; `test` narrows that to the moments it answers true. */
export const holdReload = (test: () => boolean = () => true): (() => void) => {
  const hold = () => test()
  holds.add(hold)
  return () => { holds.delete(hold) }
}
/** While `active`, the page does not reload by itself. */
export const useReloadHold = (active: boolean) => useEffect(() => (active ? holdReload() : undefined), [active])
/** A write on its way. */
export const whileHeld = async <T>(task: () => Promise<T>): Promise<T> => {
  const release = holdReload()
  try { return await task() } finally { release() }
}
export const reloadHeld = () => [...holds].some((hold) => hold())

const TYPED = new Set(['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date', 'time', 'datetime-local', 'month', 'week', 'file'])

/** Whether anything on the page is open or unsaved, from now on: what was typed before this call is not known. */
export const watchPage = (page: Document) => {
  const typed = new Set<HTMLInputElement | HTMLTextAreaElement>()
  const onInput = ({ target }: Event) => {
    if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && TYPED.has(target.type))) typed.add(target)
  }
  page.addEventListener('input', onInput, true)
  return {
    busy: (): boolean => {
      for (const field of typed) if (!field.isConnected) typed.delete(field)
      return reloadHeld()
        || page.querySelector('[role="dialog"], [aria-modal="true"]') !== null
        || [...typed].some((field) => field.value !== '')
        || [...page.querySelectorAll<HTMLMediaElement>('audio, video')].some((media) => !media.paused)
    },
    stop: () => page.removeEventListener('input', onInput, true),
  }
}

const TRIED_KEY = 'kanti-web:reloaded-for'
type Memory = Pick<Storage, 'getItem' | 'setItem'>

export interface UpdatePage {
  running: string
  /** The commit the server serves now; empty when it does not say. */
  latest: () => Promise<string>
  busy: () => boolean
  reload: () => void
  /** This tab's memory, which outlives a reload; null when the browser keeps none. */
  memory: () => Memory | null
}

const tried = (memory: Memory): string[] => (memory.getItem(TRIED_KEY) || '').split(' ').filter(Boolean)

/** Notes that the page was reloaded for `commit`; false when that cannot be kept (then nothing reloads by itself). */
export const noteReload = (memory: Memory | null, commit: string): boolean => {
  try {
    if (!memory) return false
    memory.setItem(TRIED_KEY, [...tried(memory).filter((item) => item !== commit), commit].slice(-10).join(' '))
    return true
  } catch { return false }
}

/**
 * One look for a newer version: reloads when nothing would be lost, and otherwise returns the commit to offer
 * (empty: nothing to say). A commit the page was reloaded for and still does not run is left alone: no loop.
 */
export const lookForUpdate = async (page: UpdatePage): Promise<string> => {
  if (!page.running) return ''
  const commit = await page.latest().catch(() => '')
  if (!commit || commit === page.running) return ''
  const memory = page.memory()
  try { if (memory && tried(memory).includes(commit)) return '' } catch { /* no memory: offered, never reloaded */ }
  if (page.busy() || !noteReload(memory, commit)) return commit
  page.reload()
  return ''
}

export const latestCommit = async (): Promise<string> => {
  const response = await fetch('/api/v1/kanti-web/health', { cache: 'no-store', credentials: 'omit', headers: { Accept: 'application/json' } })
  if (!response.ok) return ''
  const body = await response.json() as { web?: { commit?: unknown } | null }
  return typeof body.web?.commit === 'string' ? body.web.commit : ''
}
