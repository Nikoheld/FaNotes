import { useSyncExternalStore } from 'react'
import { Share2 } from 'lucide-react'
import { sharePauseLabel } from '../lib/sync/shareSource'
import { isConvertedBackAt, userShares } from '../lib/sync/userShares'

/**
 * Shown above a note whose conversion was undone while it is shared with a person: the share holds the archive and stands still.
 * It goes when the note is shared with them again, the old share is revoked, or the note is converted again. It names nobody: it can be in a
 * picture of the audit journal.
 */
export function SharePausedBanner({ path, onShareAgain }: { path: string; onShareAgain: () => void }) {
  const { shares } = useSyncExternalStore(userShares.subscribe, userShares.getState, userShares.getState)
  if (!isConvertedBackAt(shares, path)) return null
  return (
    <section className="external-banner" role="status" data-share-reverted="">
      <Share2 aria-hidden="true" size={16} />
      <div className="external-banner__text">
        <strong>Geteilte Notiz</strong>
        <span>{sharePauseLabel('reverted')}</span>
      </div>
      <div className="external-banner__actions">
        <button type="button" className="secondary-button" onClick={onShareAgain}>Neu teilen …</button>
      </div>
    </section>
  )
}
