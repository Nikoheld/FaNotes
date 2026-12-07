// One list of names nobody may register or claim a public profile under: sync-api (account names) and
// profile-api (public profile pages) both read it, so the two cannot disagree. A copy lives in the desktop
// app (src/lib/sync/profile.ts) and must be kept equal.
export const RESERVED_USERNAMES = new Set([
  'about', 'abuse', 'admin', 'administrator', 'api', 'assets', 'css', 'download', 'fanotes', 'favicon',
  'help', 'index', 'index.html', 'js', 'kanti', 'login', 'me', 'moderator', 'notes', 'null', 'owner', 'postmaster',
  'profile', 'profile.css', 'profile.js', 'public', 'robots', 'root', 'security', 'settings', 'share', 'staff', 'static', 'support',
  'system', 'team', 'undefined', 'user', 'users', 'viewer', 'webmaster', 'www',
])

// Names that look official: the brand prefixes. They cannot be registered as new account names or claimed as
// device-only profile names. Personal handles of the developer are not listed here: the developer may hold such a
// name on a real account (see the QA status for E-15). Accounts that already hold such a name keep it (`allowReserved`).
const BRAND_PREFIX = /^(?:fanotes|kanti|fasrv)/u
export const isBrandUsername = (key) => {
  const flat = String(key || '').toLowerCase()
  // Separators and common digit swaps do not make a look-alike different: f4notes, fa.notes, kant1.
  const squashed = flat.replace(/[._-]/gu, '').replace(/0/gu, 'o').replace(/[1!]/gu, 'i').replace(/3/gu, 'e').replace(/4/gu, 'a').replace(/5/gu, 's')
  return BRAND_PREFIX.test(flat) || BRAND_PREFIX.test(squashed)
}
