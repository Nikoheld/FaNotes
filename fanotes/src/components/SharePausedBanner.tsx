import { useSyncExternalStore } from 'react'
import { Share2 } from 'lucide-react'
import { sharePauseLabel } from '../lib/sync/shareSource'
import { isConvertedBack, userShares } from '../lib/sync/userShares'
import { uiFormat } from '../i18n'

/**
 * Shown above a note whose conversion was undone while it is shared with a person: the share holds the archive and stands still.
 * It goes when the note is shared with them again, the old share is revoked, or the note is converted again.
 */
export function SharePausedBanner({ path, onShareAgain }: { path: string; onShareAgain: () => void }) {
  const { shares } = useSyncExternalStore(userShares.subscribe, userShares.getState, userShares.getState)
  const own = shares.filter((share) => share.role === 'owner' && share.kind === 'note' && share.sourcePath === path && share.vault === 'here' && (share.status === 'accepted' || share.status === 'pending'))
  const paused = own.filter((share) => isConvertedBack(share) && !own.some((other) => other.peer === share.peer && !isConvertedBack(other)))
  if (!paused.length) return null
  return (
    <section className="external-banner" role="status" data-share-reverted="">
      <Share2 aria-hidden="true" size={16} />
      <div className="external-banner__text">
        <strong data-i18n-ignore>{uiFormat('Geteilt mit {p1}', 'Shared with {p1}', { p1: paused.map((share) => share.peer).join(', ') })}</strong>
        <span>{sharePauseLabel('reverted')}</span>
      </div>
      <div className="external-banner__actions">
        <button type="button" className="secondary-button" onClick={onShareAgain}>Neu teilen …</button>
      </div>
    </section>
  )
}
