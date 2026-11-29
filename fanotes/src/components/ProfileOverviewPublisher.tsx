import { useEffect, useRef } from 'react'
import {
  accountProfilePort,
  createFetchProfilePort,
  isProfileOwnerId,
  loadProfileNotes,
  profileHistoryReader,
  profileAppearanceFromSettings,
  refreshPublicOverview,
} from '../lib/sync/profile'
import { publicProfileNameFor, type AccountNameSource } from '../lib/username'
import type { AppSettings } from '../types'

const readVaultNotes = async () => {
  const fanotes = typeof window !== 'undefined' ? window.fanotes : undefined
  if (!fanotes?.getTree || !fanotes.readNotePageStats) return []
  return loadProfileNotes(
    await fanotes.getTree(),
    (path) => fanotes.readNotePageStats!(path),
    profileHistoryReader(fanotes.listNoteHistory),
  )
}

/**
 * Keeps an already-public overview in step with this device. The settings
 * switch still opens the page immediately; this only refreshes it.
 */
export function ProfileOverviewPublisher({ settings, account, authHeaders }: {
  settings: AppSettings
  /** The signed-in account: its username is the public name, and its session proves it. */
  account?: AccountNameSource
  authHeaders?: () => Record<string, string> | null
}) {
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const { profilePublic, profileOwnerId, theme, accent, accentSecondary } = settings
  const accountRef = useRef(account)
  accountRef.current = account
  const authRef = useRef(authHeaders)
  authRef.current = authHeaders
  const publicName = publicProfileNameFor(account, settings)
  const name = publicName?.name ?? ''
  const viaAccount = publicName?.viaAccount === true

  useEffect(() => {
    if (!profilePublic || !name || !isProfileOwnerId(profileOwnerId)) return undefined
    let cancelled = false
    const timer = window.setTimeout(() => {
      const current = settingsRef.current
      if (cancelled || !current.profilePublic) return
      void refreshPublicOverview({
        username: name,
        ownerId: current.profileOwnerId,
        loadNotes: readVaultNotes,
        appearance: profileAppearanceFromSettings(current),
        port: viaAccount ? accountProfilePort(createFetchProfilePort(), () => authRef.current?.() ?? null) : createFetchProfilePort(),
        stillEnabled: () => !cancelled && settingsRef.current.profilePublic && publicProfileNameFor(accountRef.current, settingsRef.current)?.name === name,
      }).catch(() => undefined)
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [accent, accentSecondary, name, profileOwnerId, profilePublic, theme, viaAccount])

  return null
}
