import type { Stroke } from '../../../src/types'
import type { InkLanguage } from './inkRecognition'
import { msSinceInput } from './inputQuiet'

/** Input this recent stops a reading at its next step; the lines read so far stay cached. */
const READ_STOP_MS = 700

/** A page read for the search: at low cost, in small steps, and it ends (`RecognitionCancelled`) as soon as the user does anything. */
export const readForSearch = async (strokes: Stroke[], language: InkLanguage, width: number, height: number, stopped: () => boolean, threads = 1) => {
  const [{ inkReadsWhole, recognizeInk }, { activateInkPersonalization }, { readPageLines }] = await Promise.all([
    import('./inkRecognition'),
    import('./inkPersonalization'),
    import('./pageReading'),
  ])
  await activateInkPersonalization(language).catch(() => null)
  const ink = await recognizeInk(strokes, language, width, height, {
    // Nothing tells the user what a search cannot find, so it finds everything.
    readEverything: true,
    cooperative: true,
    background: true,
    isCancelled: () => stopped() || (!document.hidden && msSinceInput() < READ_STOP_MS),
    threads,
  })
  // A page over the reader's limit is read in part: good for the search, but never in place of the note's own text.
  return { ink, lines: readPageLines(ink), whole: inkReadsWhole(strokes) }
}
