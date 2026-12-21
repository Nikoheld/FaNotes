import { isProfileOwnerId, normalizeUsername as normalizeProfileName } from './sync/profile'
import type { PublicShareIdentity } from './collab/publicShareLive'
import { usernameProblem } from './sync/crypto'

/**
 * The username rules, in one place.
 *
 * - Signed in to a FaNotes account: the username IS the account's (sync-api, stored on the account, the same on
 *   every device). It is used for sharing and live editing and proven to the server with the sync session.
 * - No account: the username is device-local (`deviceUsername`, never stored on a server) and joins link shares
 *   as an unverified name. Names claimed with the older profile secret keep their proof.
 * - An account without a username yet keeps using the device name until one is claimed (offered with the device
 *   name first). An account that has one wins; the device name stays as the fallback for signing out.
 */
export type UsernameSettings = {
  deviceUsername?: string
  profileUsername?: string
  profileOwnerId?: string
}

export type AccountNameSource = { username: string | null } | null | undefined

export type ResolvedUsername = {
  /** The name shown and used now. Empty when there is none. */
  name: string
  /** `account`: stored on the signed-in account. `device`: only on this device. `none`: not set anywhere. */
  source: 'account' | 'device' | 'none'
  /** The device-local name (the fallback while signed out). Empty when unset. */
  deviceName: string
  /** Signed in, but the account has no username yet: the device name can be offered for claiming. */
  canClaim: boolean
}

/** Trims and strips control characters; empty when nothing valid is left. */
export const sanitizeDeviceUsername = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  // Trim after cutting: a space that lands on the 32nd character must not stay as a trailing space.
  return raw.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 32).trim()
}

/** The device-local name; before `deviceUsername` existed it was the name claimed for the public profile. */
export const deviceUsernameOf = (settings: UsernameSettings): string => {
  // A half-typed name ("an") is not a name yet: it is neither shown to others nor used to join a share.
  const own = sanitizeDeviceUsername(settings.deviceUsername)
  if (own && !usernameProblem(own)) return own
  return normalizeProfileName(settings.profileUsername ?? '') ?? ''
}

/** Null when `name` can be a username (the same rules as an account's); otherwise the German reason. */
export const deviceUsernameProblem = (name: string): string | null => usernameProblem(name)

export const resolveUsername = (account: AccountNameSource, settings: UsernameSettings): ResolvedUsername => {
  const deviceName = deviceUsernameOf(settings)
  const accountName = account?.username?.trim() ?? ''
  if (accountName) return { name: accountName, source: 'account', deviceName, canClaim: false }
  if (deviceName) return { name: deviceName, source: 'device', deviceName, canClaim: Boolean(account) }
  return { name: '', source: 'none', deviceName: '', canClaim: Boolean(account) }
}

/** The name claimed with the device's profile secret before accounts owned usernames, with its proof. */
export const legacyShareIdentity = (settings: UsernameSettings): PublicShareIdentity | null => {
  const name = normalizeProfileName(settings.profileUsername ?? '')
  const ownerId = settings.profileOwnerId ?? ''
  return name && isProfileOwnerId(ownerId) ? { name, account: name, ownerId } : null
}

/**
 * Who this device is on a link share. Account name: verified by the sync session. Device name: unverified, except
 * that the name claimed earlier with the profile secret keeps proving itself. Null when there is no name yet.
 */
export const shareIdentityFor = (account: AccountNameSource, settings: UsernameSettings): PublicShareIdentity | null => {
  const resolved = resolveUsername(account, settings)
  if (!resolved.name) return null
  if (resolved.source === 'account') return { name: resolved.name, viaAccount: true }
  const legacy = legacyShareIdentity(settings)
  if (legacy && legacy.name === resolved.name) return legacy
  return { name: resolved.name }
}

/**
 * The name the public activity page uses: the account username when it fits the page's name rules (lowercase,
 * up to 24 characters), the earlier claimed profile name while signed out. Null when none fits.
 */
export const publicProfileNameFor = (account: AccountNameSource, settings: UsernameSettings): { name: string; viaAccount: boolean } | null => {
  const accountName = account?.username?.trim()
  if (accountName) {
    const name = normalizeProfileName(accountName)
    return name ? { name, viaAccount: true } : null
  }
  const legacy = normalizeProfileName(settings.profileUsername ?? '')
  return legacy ? { name: legacy, viaAccount: false } : null
}

/**
 * What a person typed to find someone to share with, reduced to the username it most likely means: surrounding and
 * inner spaces and invisible characters go, full-width and other look-alike characters are folded (NFKC, typographic
 * dashes), a leading "@" and a pasted profile link (".../user/<name>") are accepted. An e-mail address is not a
 * username: `email` is true then and `name` is empty (the lookup never answers for e-mail addresses).
 */
export const shareLookupName = (raw: string): { name: string; email: boolean } => {
  let text = String(raw ?? '').normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/gu, '').replace(/[\u2010-\u2015\u2212]/gu, '-').trim()
  const link = /^(?:https?:\/\/)?[^\s/]+\/user\/([^\s/?#]+)/iu.exec(text)
  if (link) {
    try { text = decodeURIComponent(link[1]) } catch { text = link[1] }
  }
  text = text.replace(/\s+/gu, '').replace(/^@+/u, '').replace(/[.,;:!?]+$/u, '')
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(text)) return { name: '', email: true }
  return { name: text, email: false }
}
