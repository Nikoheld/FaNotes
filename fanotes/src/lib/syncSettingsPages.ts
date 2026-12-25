/**
 * Settings → Konto & Sync is an overview plus sub-pages that open in the same pane. This module says which page a
 * deep link or a search result (the id of a card) belongs to, and which page can be shown in the current state.
 */
export type SyncPage = 'overview' | 'options' | 'devices' | 'shares' | 'profile' | 'school' | 'security' | 'log' | 'failed' | 'foreign'

export const SYNC_PAGE_TITLES: Readonly<Record<Exclude<SyncPage, 'overview'>, string>> = {
  options: 'Sync-Optionen',
  devices: 'Geräte',
  shares: 'Freigaben',
  profile: 'Öffentliches Profil',
  school: 'Kanti+ Benachrichtigungen',
  security: 'Konto & Sicherheit',
  log: 'Protokoll',
  failed: 'Nicht hochgeladene Dateien',
  foreign: 'Notizen eines anderen Kontos',
}

const TARGET_PAGES: Readonly<Record<string, SyncPage>> = {
  'settings-sync-options': 'options',
  'settings-sync-deleted': 'options',
  'settings-sync-devices': 'devices',
  'settings-sync-shares': 'shares',
  'settings-profile': 'profile',
  'settings-school': 'school',
  'settings-sync-security': 'security',
  'settings-sync-overview': 'security',
  'settings-sync-password': 'security',
  'settings-sync-delete': 'security',
  'settings-sync-log': 'log',
  'settings-sync-failed': 'failed',
  'settings-sync-foreign': 'foreign',
}

/** The page that holds the card with this id. The account header, its status and the conflict line are on the overview. */
export const syncPageForTarget = (target: string | undefined): SyncPage => (target ? TARGET_PAGES[target] : undefined) ?? 'overview'

export type SyncPageState = {
  available: boolean
  signedIn: boolean
  schoolLinked: boolean
  hasLog: boolean
  foreignVault: boolean
}

/** The page to show for the wanted one: a page that does not exist right now (signed out, nothing linked) is the overview. */
export const resolveSyncPage = (wanted: SyncPage, state: SyncPageState): SyncPage => {
  switch (wanted) {
    case 'overview': return 'overview'
    case 'school': return state.schoolLinked ? wanted : 'overview'
    case 'log': return state.hasLog ? wanted : 'overview'
    case 'profile': return state.available ? wanted : 'overview'
    case 'foreign': return state.signedIn && state.foreignVault ? wanted : 'overview'
    default: return state.signedIn ? wanted : 'overview'
  }
}
