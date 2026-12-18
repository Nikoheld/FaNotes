/**
 * Cooperative scheduling for long handwriting conversions on the renderer's main thread.
 *
 * A conversion works line by line. `gate()` is called between the pieces of work: it throws once the run was cancelled and,
 * when the current slice used up its budget, gives the event loop back (pen input, scrolling, typing, painting) before the
 * work continues. A pause after a slice also keeps the conversion from using a whole core for minutes.
 */

export class RecognitionCancelled extends Error {
  constructor() {
    super('Die Konvertierung wurde abgebrochen.')
    this.name = 'RecognitionCancelled'
  }
}

export type RecognitionGateOptions = {
  /** Returns true once the run was cancelled (the user pressed Cancel, the note closed). */
  isCancelled?: () => boolean
  /** Milliseconds of work before the gate yields. */
  sliceMs?: number
  /** Milliseconds the event loop is left alone after a slice. */
  pauseMs?: number
  now?: () => number
  /** Replaceable in tests. */
  sleep?: (milliseconds: number) => Promise<void>
}

export type RecognitionGate = (() => Promise<void>) & { yields: () => number }

const defaultSleep = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds) })

export const createRecognitionGate = ({
  isCancelled,
  sliceMs = 8,
  pauseMs = 3,
  now = () => performance.now(),
  sleep = defaultSleep,
}: RecognitionGateOptions = {}): RecognitionGate => {
  let sliceStart = now()
  let yields = 0
  const gate = (async () => {
    if (isCancelled?.()) throw new RecognitionCancelled()
    if (now() - sliceStart < sliceMs) return
    yields += 1
    await sleep(pauseMs)
    if (isCancelled?.()) throw new RecognitionCancelled()
    sliceStart = now()
  }) as RecognitionGate
  gate.yields = () => yields
  return gate
}
