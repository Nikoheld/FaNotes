import { useEffect } from 'react'
import type { Stroke } from '../../../src/types'
import { ocrPowerAllowed, waitForOcrPower } from './docSearch/ocrShared'
import { waitForQuietInput } from './inputQuiet'
import { RecognitionCancelled } from './recognitionGate'
import { formatTranscriptLine } from './searchInkAnchor'
import { readForSearch } from './searchReading'

/** The app is up and drawn before the first page is read. */
const START_MS = 30_000
/** No pen, key, wheel or touch for this long. The page on screen (`usePageReading`) comes before all others. */
const QUIET_MS = 8_000
/** Everything is read: how long until the next look for notes that came with a sync. */
const LOOK_AGAIN_MS = 60_000
/** So many pages in a row fail only when the reader itself does not work: it is left alone until the next start. */
const FAILURES = 3

const unpack = (counts: Uint32Array, grid: Uint16Array) => {
  let at = 0
  return Array.from(counts, (count): Stroke => {
    const points = Array.from({ length: count }, (_, point) => ({ x: grid[(at + point) * 2] / 65535, y: grid[(at + point) * 2 + 1] / 65535, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }))
    at += count
    return { baseWidth: 2, pressureEnabled: false, points }
  })
}

/**
 * Reads the handwriting of notes nobody has opened, one page at a time while the user rests, so the search finds it.
 *
 * The main process knows which ink has no reading yet (`nextUnreadInk`); a page is read once on a device, whatever happens
 * to its note later. Only the store of readings is written (`electron/ink-readings.cjs`), never a note. Between two pages it
 * rests as long as the last one took.
 */
export const useBackgroundReading = (enabled: boolean, language: 'de' | 'en') => {
  useEffect(() => {
    const api = window.fanotes
    if (!enabled || !api?.nextUnreadInk || !api.saveInkReading || !api.recognizeInkLine) return
    let ended = false
    const stopped = () => ended
    let timer = 0
    const rest = (milliseconds: number) => new Promise<void>((resolve) => { timer = window.setTimeout(resolve, milliseconds) })
    const run = async () => {
      const failed: string[] = []
      let inARow = 0
      await rest(START_MS)
      while (!ended && inARow < FAILURES) {
        await waitForQuietInput(stopped, QUIET_MS)
        if (ended) return
        // On battery nothing is read, unless a search is waiting; then the user has to be at rest again.
        if (!await ocrPowerAllowed()) { await waitForOcrPower(stopped); continue }
        if (ended) return
        const next = await api.nextUnreadInk?.(failed).catch(() => null)
        if (ended) return
        if (!next || 'wait' in next) { await rest(next?.wait ?? LOOK_AGAIN_MS); continue }
        const started = performance.now()
        try {
          const { lines } = await readForSearch(unpack(next.counts, next.grid), language, next.width, next.height, stopped)
          // Without text too: the page was read, there is nothing to find on it.
          await api.saveInkReading?.(next.key, lines.map((line) => formatTranscriptLine(line.y, line.text)).join('\n'))
          inARow = 0
        } catch (error) {
          if (!(error instanceof RecognitionCancelled)) {
            failed.push(next.key)
            inARow += 1
            console.error('Eine Notiz konnte nicht für die Suche gelesen werden.', error)
          }
        }
        await rest(Math.min(30_000, Math.max(500, performance.now() - started)))
      }
    }
    void run()
    return () => { ended = true; window.clearTimeout(timer) }
  }, [enabled, language])
}
