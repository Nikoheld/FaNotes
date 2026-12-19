import { decryptShareTitle, deriveShareKeys, unwrapShareKey } from '../../src/lib/sync/crypto.ts'

/**
 * The paths this account shares with other people, from the server, or null when that is not known for sure. Notes in
 * a share stay in the old format (docs/FANOTE_FORMAT.md 9), so nothing is converted while this is null.
 */
export const sharedRoots = async (engine, api) => {
  try {
    const session = engine.getSession()
    if (!session) return null
    // Shares are between accounts with a username; without one there are none. Asked fresh: it may be new.
    const info = await engine.refreshAccount()
    if (!info || engine.getSession() !== session) return null
    if (!info.username) return []
    const identity = await engine.sharingIdentity()
    if (!identity) return null
    const { outgoing } = await api.listShares(session)
    const roots = []
    for (const share of outgoing) {
      const key = await unwrapShareKey(share.ownerKeyWrap, identity.privateKey)
      const keys = await deriveShareKeys(key)
      key.fill(0)
      const title = await decryptShareTitle(keys, share.nameEnc)
      if (!title?.rootPath) return null
      roots.push(title.rootPath)
    }
    return roots
  } catch { return null }
}
