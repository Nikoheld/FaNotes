import { useCallback, useEffect, useState } from 'react'
import { useKanti } from '../state'
import { demoMensa } from './demo'
import { mensaTargetDate, toMensaFeed, type MensaFeed } from './mensa'
import { zurichToday } from '@shared/schulnetz-logic'

/** The menu is public and cached by the server (cheap to ask); a visible page asks again every 10 minutes. */
export const MENSA_REFRESH_MS = 10 * 60_000
/** Never more often than this, whatever wakes the page up. */
const MENSA_MIN_GAP_MS = 60_000
const CHECK_MS = 60_000

/**
 * Whether a visible page should load the menu again: the last load is older than 10 minutes, or the day the
 * card aims at changed (14:00, midnight) since that load. Never within a minute of the last load.
 */
export const mensaReloadDue = (lastLoadMs: number, lastTarget: string, now: Date): boolean => {
  const gap = now.getTime() - lastLoadMs
  if (gap >= 0 && gap < MENSA_MIN_GAP_MS) return false
  return gap < 0 || gap >= MENSA_REFRESH_MS || mensaTargetDate(now) !== lastTarget
}

export interface MensaState { feed: MensaFeed | null; loading: boolean; failed: boolean; reload: () => void }

/** The Mensa feed while `enabled`. Demo mode gets invented dishes; a failed load keeps the last feed. */
export const useMensa = (enabled: boolean): MensaState => {
  const kanti = useKanti()
  const [feed, setFeed] = useState<MensaFeed | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const demo = kanti.demo
  const api = kanti.api
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    if (!enabled) return undefined
    if (demo) { setFeed(demoMensa(zurichToday())); return undefined }
    let alive = true
    let lastLoad = 0
    let lastTarget = ''
    let running = false
    const load = () => {
      if (running) return
      running = true
      lastLoad = Date.now()
      lastTarget = mensaTargetDate(new Date())
      setLoading(true)
      api.mensa().then(
        (body) => { if (alive) { setFeed(toMensaFeed(body)); setFailed(false) } },
        () => { lastLoad = Date.now() - MENSA_REFRESH_MS + 2 * 60_000; if (alive) setFailed(true) }, // a failed load is asked again in about 2 minutes
      ).finally(() => { running = false; if (alive) setLoading(false) })
    }
    // Only a visible page asks again: on a timer, when the tab comes back and when the shown day changes.
    const check = () => {
      if (document.visibilityState === 'hidden') return
      if (mensaReloadDue(lastLoad, lastTarget, new Date())) load()
    }
    load()
    const timer = window.setInterval(check, CHECK_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [enabled, demo, api, tick])

  return { feed, loading, failed, reload }
}
