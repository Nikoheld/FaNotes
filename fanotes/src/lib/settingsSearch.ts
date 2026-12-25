/**
 * Settings search targets that only exist while signed in to a FaNotes account (the cards in SyncSettingsSection's
 * signed-in block). Signed out, a result for one of them would open the Sync page and scroll to nothing.
 */
const ACCOUNT_ONLY_TARGETS: ReadonlySet<string> = new Set([
  'settings-sync-status',
  'settings-sync-options',
  'settings-sync-deleted',
  'settings-sync-security',
  'settings-sync-devices',
  'settings-sync-shares',
  'settings-sync-password',
  'settings-sync-delete',
])

export const settingsSearchTargetAvailable = (target: string, signedIn: boolean): boolean => signedIn || !ACCOUNT_ONLY_TARGETS.has(target)
