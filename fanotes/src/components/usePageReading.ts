import { useEffect, useRef, type RefObject } from 'react'
import { ocrPowerAllowed, waitForOcrPower } from '../lib/docSearch/ocrShared'
import { waitForQuietInput } from '../lib/inputQuiet'
import { mergeReadLines } from '../lib/pageReading'
import { inkReadingKey } from '../lib/pageReadingKey'
import { RecognitionCancelled } from '../lib/recognitionGate'
import { inkGeometryEpoch } from '../lib/strokeBounds'
import { readsAsProse } from '../lib/recognitionModeSelection'
import { personalWords } from '../lib/spellingSuggest'
import { formatTranscriptLine } from '../lib/searchInkAnchor'
import { readForSearch } from '../lib/searchReading'
import type { Stroke } from '../../../src/types'

/** The pen, the wheel and the keyboard rested this long before a page is read. */
const READ_QUIET_MS = 4_000

export type PageReadingHost = {
  language: 'de' | 'en'
  /** The handwriting of the page as it is now, a copy. */
  strokes: () => Stroke[]
  page: () => { width: number; height: number }
  /** An export, a conversion or a loading page needs the ink or the recognizer. */
  busy: () => boolean
  /** "Handwriting to text" is on: the reading also goes into a note the user wrote in, and formulas are read. */
  keepInNote: boolean
  /** The glyph recognizer's formulas of a page that is no prose; it works in long steps, so only without focus. */
  formulas: (strokes: Stroke[], stop: () => boolean) => Promise<Array<{ y: number; text: string }>>
  transcript: () => string
  /** Puts the text into the note's own transcript and saves the page once, on the normal way. */
  store: (transcript: string) => void
}

export const canReadPages = () => typeof window.fanotes?.recognizeInkLine === 'function' && typeof window.fanotes.saveInkReading === 'function'

const centreY = (stroke: Stroke) => stroke.points.reduce((sum, point) => sum + point.y, 0) / Math.max(1, stroke.points.length)

/** Resolves once the window has no focus (or `stop`). */
const waitForBlur = async (stop: () => boolean) => {
  while (!stop() && document.hasFocus()) await new Promise<void>((resolve) => { window.setTimeout(resolve, 400) })
}

/**
 * Reads the open page for the search while the user rests, into this device's store (`electron/ink-readings.cjs`).
 *
 * A page that was only opened (`editedRef` false) is read when the store has no reading of its ink by this reader; the
 * note itself is not touched. After ink changed, the reading also goes into the note's transcript (`keepInNote`), with one
 * save when the window lost the focus and the text says something else than the note.
 */
export const usePageReading = (revision: string, editedRef: RefObject<boolean>, openedKeyRef: RefObject<Promise<string> | null>, host: PageReadingHost) => {
  const hostRef = useRef(host)
  hostRef.current = host
  useEffect(() => {
    if (!canReadPages()) return
    let ended = false
    const stopped = () => ended
    const run = async () => {
      for (;;) {
        await waitForQuietInput(stopped, READ_QUIET_MS)
        if (ended) return
        // On battery the page is read later (mains power, or a search that waits for it); it stays unread until then.
        if (!await ocrPowerAllowed()) { await waitForOcrPower(stopped); continue }
        if (ended) return
        const page = hostRef.current
        if (page.busy()) {
          await new Promise<void>((resolve) => { window.setTimeout(resolve, 1_000) })
          continue
        }
        const strokes = page.strokes()
        if (!strokes.length) return
        const edited = editedRef.current
        try {
          const key = await (edited ? inkReadingKey(strokes) : openedKeyRef.current ?? inkReadingKey(strokes))
          if (ended || (!edited && await window.fanotes.hasInkReading?.(key))) return
          const { width, height } = page.page()
          const layout = inkGeometryEpoch()
          const { ink, lines, whole } = await readForSearch(strokes, page.language, width, height, stopped, Math.max(1, Math.floor((navigator.hardwareConcurrency || 4) / 4)))
          // The sheet grew meanwhile and moved every point: the lines of the two layouts do not go together.
          if (inkGeometryEpoch() !== layout) continue
          const text = lines.map((line) => formatTranscriptLine(line.y, line.text))
          await window.fanotes.saveInkReading?.(key, text.join('\n'))
          // Nothing read: the note keeps the text it has.
          if (!edited || !lines.length || !hostRef.current.keepInNote) return
          await waitForBlur(stopped)
          if (ended) return
          if (whole) {
            const before = hostRef.current.transcript()
            const next = mergeReadLines(before, lines, strokes.map(centreY), personalWords())
            if (next && next !== before) hostRef.current.store(next)
          }
          if (readsAsProse(ink.text, ink)) return
          const formulas = await hostRef.current.formulas(strokes, () => ended || document.hasFocus())
          if (!ended && formulas.length) await window.fanotes.saveInkReading?.(key, [...text, ...formulas.map((line) => formatTranscriptLine(line.y, line.text))].join('\n'))
          return
        } catch (error) {
          if (ended) return
          if (error instanceof RecognitionCancelled) {
            // Input here or in another window; the latter is not seen by the wait above.
            await new Promise<void>((resolve) => { window.setTimeout(resolve, 1_000) })
            continue
          }
          // Reading for the search must never interrupt writing; the note keeps its transcript.
          console.error('Die Seite konnte nicht für die Suche gelesen werden.', error)
          return
        }
      }
    }
    void run()
    return () => { ended = true }
  }, [revision, editedRef, openedKeyRef])
}
