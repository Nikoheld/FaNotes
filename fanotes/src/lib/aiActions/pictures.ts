import { uiText } from '../../i18n'

/** Start of the main process's sentence for "this model cannot read pictures" (electron/aiErrors.mjs, `notVision`). */
export const NO_PICTURES_SENTENCE = 'Das gewählte Modell kann keine Bilder lesen.'

export const isNoPictureError = (message: string) => message.startsWith(NO_PICTURES_SENTENCE)

/** Why a picture of an area could not be made, in one sentence. */
export const areaErrorText = (error: unknown): string => (
  error instanceof Error && (error as { reason?: string }).reason === 'loading'
    ? uiText('Ein Teil dieses Bereichs wird noch geladen. Versuch es gleich noch einmal.', 'Part of this area is still loading. Try again in a moment.')
    : uiText('Aus diesem Bereich liess sich kein Bild machen. Es wurde nichts gesendet.', 'No picture could be made from this area. Nothing was sent.')
)
