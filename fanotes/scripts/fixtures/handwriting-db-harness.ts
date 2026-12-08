import { BASE_CATALOG } from '../../../src/data/catalog'
import type { Sample } from '../../../src/types'
import {
  clearHandwritingTraining,
  getHandwritingSamples,
  getMathLayoutExamples,
  learnFromContextualRecognition,
  loadRecognitionResources,
  putHandwritingSamples,
  putMathLayoutExamples,
  removeHandwritingSamples,
  replaceManagedMathLayoutExamples,
} from '../../src/lib/handwritingDb'

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

const png = (offset: number) => {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, 64, 64)
  context.strokeStyle = '#111'
  context.lineWidth = 5
  context.beginPath()
  context.moveTo(12 + offset, 32)
  context.quadraticCurveTo(32, 8 + offset, 52, 32)
  context.stroke()
  return canvas.toDataURL('image/png')
}

const strokePoints = (offset: number) => [0, 1, 2, 3].map((step) => ({
  x: 0.2 + offset * 0.05 + step * 0.15, y: 0.5 - Math.sin(step) * 0.2, t: step, pressure: 0.6, tiltX: 0, tiltY: 0, pointerType: 'pen',
}))

const sample = (id: string, label: (typeof BASE_CATALOG)[number], offset: number): Sample => {
  const points = strokePoints(offset)
  return {
    id,
    labelId: label.id,
    label: label.char,
    labelName: label.name,
    latex: label.latex,
    category: label.category,
    writerId: 'db-check',
    sessionId: 'db-check',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, offset)).toISOString(),
    imageData: png(offset),
    imageWidth: 64,
    imageHeight: 64,
    sourceCanvas: { width: 900, height: 560, devicePixelRatio: 1 },
    bbox: [0.2, 0.3, 0.5, 0.4],
    strokes: [{ points, baseWidth: 3.5, pressureEnabled: true }],
    strokeCount: 1,
    pointCount: points.length,
    schemaVersion: 1,
  }
}

const run = async () => {
  const e = BASE_CATALOG.find((entry) => entry.char === 'e')!
  const o = BASE_CATALOG.find((entry) => entry.char === 'o')!
  await clearHandwritingTraining()

  // A load that is still building the model when the training data changes must not leave its outdated snapshot
  // in the cache: the next load has to see the new sample.
  const inFlight = loadRecognitionResources()
  await sleep(250)
  await putHandwritingSamples([sample('db-check-1', e, 1)])
  await inFlight
  const afterPut = await loadRecognitionResources()

  // Same for a deletion while a load is running.
  const secondInFlight = loadRecognitionResources(true)
  await sleep(250)
  await removeHandwritingSamples(['db-check-1'])
  await secondInFlight
  const afterRemove = await loadRecognitionResources()

  // Two writes started together must not both store the same ink: the second has to see the first one's sample.
  await Promise.all([
    putHandwritingSamples([sample('db-dup-a', e, 7)]),
    putHandwritingSamples([sample('db-dup-b', e, 7)]),
  ])
  const concurrentStored = (await getHandwritingSamples()).map((entry) => entry.id)
  await removeHandwritingSamples(concurrentStored)

  // Every write path commits and is read back.
  await putHandwritingSamples([sample('db-check-2', o, 2), sample('db-check-3', e, 3)])
  const stored = (await getHandwritingSamples()).map((entry) => entry.id)
  await putMathLayoutExamples([{
    id: 'layout-1', anchorLabelId: 'operator_sum', childLabelId: '*', role: 'upper_limit',
    relativeCenterX: 0, relativeCenterY: -0.8, relativeWidth: 0.5, relativeHeight: 0.5, createdAt: new Date(0).toISOString(),
  }])
  const layoutsBefore = (await getMathLayoutExamples()).map((entry) => entry.id)
  const replaced = await replaceManagedMathLayoutExamples([{
    id: 'layout-2', anchorLabelId: 'operator_sum', childLabelId: '*', role: 'lower_limit',
    relativeCenterX: 0, relativeCenterY: 0.8, relativeWidth: 0.5, relativeHeight: 0.5, createdAt: new Date(0).toISOString(),
  }], ['layout-1'])
  const layoutsAfter = (await getMathLayoutExamples()).map((entry) => entry.id)
  const contextToken = {
    id: 'db-check-token', strokes: [{ points: strokePoints(4), baseWidth: 3.5, pressureEnabled: true }], imageData: png(4),
    bbox: [0.2, 0.3, 0.5, 0.4], labelId: e.id, char: e.char, name: e.name, latex: e.latex, confidence: 60, alternatives: [],
    context: { word: 'test', knownWord: true, changed: true, scoreMargin: 1, autoLearn: true },
  }
  const learned = await learnFromContextualRecognition([contextToken as never], 'de', BASE_CATALOG)
  const learnedAgain = await learnFromContextualRecognition([contextToken as never], 'de', BASE_CATALOG)
  const concurrentToken = { ...contextToken, id: 'db-check-token-2', strokes: [{ points: strokePoints(5), baseWidth: 3.5, pressureEnabled: true }], imageData: png(5) }
  const learnedTogether = await Promise.all([
    learnFromContextualRecognition([concurrentToken as never], 'de', BASE_CATALOG),
    learnFromContextualRecognition([concurrentToken as never], 'de', BASE_CATALOG),
  ])
  const learnedSessions = (await getHandwritingSamples()).filter((entry) => entry.sessionId === 'fanotes-context-de').length
  await clearHandwritingTraining()
  const afterClear = await loadRecognitionResources()
  return {
    afterPutSamples: afterPut.sampleCount,
    afterRemoveSamples: afterRemove.sampleCount,
    stored,
    layoutsBefore,
    replaced,
    layoutsAfter,
    learned: learned.learnedSamples,
    learnedAgain: learnedAgain.learnedSamples,
    learnedSessions,
    concurrentStored,
    learnedTogether: learnedTogether.map((entry) => entry.learnedSamples),
    afterClearSamples: afterClear.sampleCount,
  }
}

void run().then((result) => {
  const node = document.createElement('pre')
  node.id = 'result'
  node.textContent = JSON.stringify(result)
  document.body.append(node)
}).catch((error) => {
  const node = document.createElement('pre')
  node.id = 'error'
  node.textContent = error instanceof Error ? error.stack ?? error.message : String(error)
  document.body.append(node)
})
