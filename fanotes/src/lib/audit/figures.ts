// Histograms the window collects for the journal on this device (electron/audit). A sample costs one array step: no
// timer, no message per event. A message goes out after many samples or when the window is hidden or closed.

/** Upper edges in ms, the same list as in electron/audit/metrics.cjs (client.test.mjs compares them). */
export const FIGURE_BOUNDS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000]
const SEND_AT = 2000

export type FigureName = 'pen.delay' | 'input.slow' | 'window.long-task'
type Histogram = { count: number; sum: number; max: number; buckets: number[] }

const empty = (): Histogram => ({ count: 0, sum: 0, max: 0, buckets: new Array(FIGURE_BOUNDS.length + 1).fill(0) as number[] })
const collected: Record<FigureName, Histogram> = { 'pen.delay': empty(), 'input.slow': empty(), 'window.long-task': empty() }

const send = (name: FigureName) => {
  const { count, sum, max, buckets } = collected[name]
  if (!count) return
  collected[name] = empty()
  window.fanotes?.audit?.record({ k: 'figures', name, sum, max, buckets })
}

export const addFigure = (name: FigureName, ms: number) => {
  if (!(ms >= 0)) return
  const histogram = collected[name]
  let index = 0
  while (index < FIGURE_BOUNDS.length && ms > FIGURE_BOUNDS[index]) index += 1
  histogram.buckets[index] += 1
  histogram.sum += ms
  if (ms > histogram.max) histogram.max = ms
  histogram.count += 1
  if (histogram.count >= SEND_AT) send(name)
}

export const sendFigures = () => { for (const name of Object.keys(collected) as FigureName[]) send(name) }
