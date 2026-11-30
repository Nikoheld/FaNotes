import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppSettings } from '../types'
import { cardForManualOpen, decideWhatsNew, whatsNewDuringOnboarding } from './whatsNew'
import { WHATS_NEW_CARD_VERSIONS } from './whatsNewCards'

type Options = {
  /** Bootstrap finished (settings are loaded). */
  ready: boolean
  onboardingRequired: boolean
  /** First content is on screen; the card waits for it and for an idle moment. */
  treeShown: boolean
  settingsRef: { current: AppSettings }
  applySettings: (next: AppSettings) => void
}

/** Drives the "Was ist neu" card: once after an upgrade to a stable version with a card (rules: whatsNew.ts), or on request. */
export function useWhatsNew({ ready, onboardingRequired, treeShown, settingsRef, applySettings }: Options) {
  const [openVersion, setOpenVersion] = useState<string | null>(null)
  const decided = useRef(false)
  const timers = useRef<{ timeout: number | null; idle: number | null }>({ timeout: null, idle: null })
  const pendingMark = useRef('')
  const applyRef = useRef(applySettings)
  applyRef.current = applySettings

  const markSeen = useCallback((version: string) => {
    if (settingsRef.current.whatsNewSeenVersion === version) return
    applyRef.current({ ...settingsRef.current, whatsNewSeenVersion: version })
  }, [settingsRef])

  useEffect(() => {
    const api = window.fanotes
    if (decided.current || !ready || !api || api.platform === 'web' || typeof api.getUpdateState !== 'function') return
    if (!onboardingRequired && !treeShown) return
    decided.current = true
    void api.getUpdateState().then((state) => {
      const decision = decideWhatsNew({ currentVersion: state.currentVersion, lastSeen: settingsRef.current.whatsNewSeenVersion ?? '', onboardingRequired, cardVersions: WHATS_NEW_CARD_VERSIONS, enabled: state.whatsNewEnabled !== false })
      if (decision.action === 'none') return
      // Settings cannot be saved before the first-run setup is done: a fresh install records its version right after it.
      const duringSetup = whatsNewDuringOnboarding(decision, onboardingRequired)
      // An upgrade with a card due while the setup is open: decide again once the setup is done instead of dropping the card.
      if (duringSetup === 'decide-again') { decided.current = false; return }
      if (duringSetup === 'record-later') { pendingMark.current = decision.markSeen; return }
      if (decision.action !== 'show') { markSeen(decision.markSeen); return }
      // After the first paint, when the app is idle: never in the way of startup or ink.
      timers.current.timeout = window.setTimeout(() => {
        timers.current.idle = window.requestIdleCallback(() => {
          // Recorded only when the card really opens, so a launch that never got there shows it next time.
          markSeen(decision.markSeen)
          setOpenVersion(decision.cardVersion)
        }, { timeout: 2_000 })
      }, 1_200)
    }).catch(() => undefined)
  }, [ready, onboardingRequired, treeShown, settingsRef, markSeen])

  useEffect(() => {
    if (onboardingRequired || !pendingMark.current) return undefined
    // Let the setup finish its own settings write first, then record the version on top of the result.
    const timer = window.setTimeout(() => {
      if (!pendingMark.current) return
      markSeen(pendingMark.current)
      pendingMark.current = ''
    }, 2_500)
    return () => window.clearTimeout(timer)
  }, [onboardingRequired, markSeen])

  useEffect(() => () => {
    if (timers.current.timeout !== null) window.clearTimeout(timers.current.timeout)
    if (timers.current.idle !== null) window.cancelIdleCallback(timers.current.idle)
  }, [])

  /** Command palette / Settings: open the card for the installed version (or the newest older one). */
  const openManually = useCallback(() => {
    const api = window.fanotes
    void (api?.getUpdateState?.() ?? Promise.resolve(null)).then((state) => {
      const version = cardForManualOpen(state?.currentVersion ?? '', WHATS_NEW_CARD_VERSIONS)
      if (version) setOpenVersion(version)
    }).catch(() => undefined)
  }, [])

  const close = useCallback(() => setOpenVersion(null), [])
  return { openVersion, openManually, close }
}
