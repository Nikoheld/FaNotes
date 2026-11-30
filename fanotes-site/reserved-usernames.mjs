// One list of names nobody may register or claim a public profile under: sync-api (account names) and
// profile-api (public profile pages) both read it, so the two cannot disagree. A copy lives in the desktop
// app (src/lib/sync/profile.ts) and must be kept equal.
export const RESERVED_USERNAMES = new Set([
  'about', 'abuse', 'admin', 'administrator', 'api', 'assets', 'css', 'download', 'fanotes', 'favicon',
  'help', 'index', 'js', 'kanti', 'login', 'me', 'moderator', 'notes', 'null', 'owner', 'postmaster',
  'profile', 'public', 'robots', 'root', 'security', 'settings', 'share', 'staff', 'static', 'support',
  'system', 'team', 'undefined', 'user', 'users', 'viewer', 'webmaster', 'www',
])
