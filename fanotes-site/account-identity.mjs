import { authenticateSyncRequest } from './sync-api.mjs'

// The FaNotes account behind a request (sync bearer token + X-FaNotes-Account), reduced to what the profile
// and share APIs need: the account id and its username. The username is the account's, stored server-side by
// sync-api, so it is the same on every device. Returns null when the request carries no valid session.
export const accountFromRequest = async (request) => {
  if (typeof request.headers.authorization !== 'string') return null
  try {
    const { account } = await authenticateSyncRequest(request)
    const username = typeof account.username === 'string' && account.username ? account.username : null
    return { id: account.id, username, key: username ? (account.usernameKey || username.toLowerCase()) : null }
  } catch {
    return null
  }
}
