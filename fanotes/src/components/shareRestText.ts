import { uiFormat, uiText } from '../i18n'
import type { UserShareView } from '../lib/sync/userShares'

/** Why a share with a person rests here (`isResting`): it is not certain which note was shared, or which vault it belongs to. */
export const shareRestText = (share: UserShareView) => (share.vault === 'other'
  ? uiText('Ruht hier: Die Freigabe gehört zu einem anderen Tresor und geht weiter, sobald er offen ist.', 'Paused here: the share belongs to another vault and continues as soon as it is open.')
  : share.unsent
    ? uiFormat('Ruht: FaNotes weiss nicht sicher, ob „{p1}“ die Notiz ist, die du geteilt hast. Bis du die Freigabe weiterführst, wird nichts übertragen.', 'Paused: FaNotes is not sure whether “{p1}” is the note you shared. Until you continue the share, nothing is transferred.', { p1: share.unsent })
    : uiText('Ruht: FaNotes weiss nicht sicher, ob die Freigabe zu diesem Tresor gehört. Bis du sie weiterführst, wird nichts übertragen.', 'Paused: FaNotes is not sure whether the share belongs to this vault. Nothing is transferred until you continue it.'))
