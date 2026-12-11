// Runs the real src/lib/inkRecognition.ts `recognizeInk` (not the copy inside check-ink-recognition.mjs)
// over the bundled ink cases with the native sidecar, and prints a digest of every line text, character box,
// alternative and confidence. A refactor of the module must keep the digest.
//   node scripts/check-ink-recognizer-module.mjs            compare with the pinned digest
//   INK_MODULE_UPDATE=1 node ...                            print the digest
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { createNativeOcrHost } from '../electron/native-ocr.cjs'

const PINNED = process.env.INK_MODULE_PINNED ?? 'a47766bc6d285fa80bcc506604d5923a7afa9895a6601f98cd34ed79eef58295'
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ocr = path.join(appRoot, 'public', 'ocr')
const spell = path.join(appRoot, 'public', 'spell')
const inkDir = path.join(ocr, 'fanotes-ink')
const manifest = JSON.parse(fs.readFileSync(path.join(inkDir, 'manifest.json'), 'utf8'))
const spellManifest = JSON.parse(fs.readFileSync(path.join(spell, 'manifest.json'), 'utf8'))
const cases = JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts/fixtures/ink-recognition-cases.json'), 'utf8'))

const host = createNativeOcrHost({
  executable: path.join(appRoot, 'native-ocr', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'fanotes-ocr.exe' : 'fanotes-ocr'),
  runtime: path.join(appRoot, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3', process.platform, process.arch, process.platform === 'win32' ? 'onnxruntime.dll' : process.platform === 'darwin' ? 'libonnxruntime.1.21.0.dylib' : 'libonnxruntime.so.1'),
  model: { path: path.join(inkDir, manifest.models.desktop.file), size: manifest.models.desktop.size, sha256: manifest.models.desktop.sha256 },
  modelHeight: 64,
  inputName: 'image',
  outputName: 'logits',
  minWidth: 16,
})

const realFetch = globalThis.fetch
const served = (url) => {
  const text = String(url)
  if (text.startsWith('fanotes-model://local/')) return path.join(ocr, text.slice('fanotes-model://local/'.length))
  if (text.startsWith('file://')) return fileURLToPath(text)
  return null
}
globalThis.fetch = async (url, init) => {
  const file = served(url instanceof URL ? url.href : url)
  if (!file) return realFetch(url, init)
  const bytes = fs.readFileSync(file)
  return new Response(bytes, { status: 200, headers: { 'content-type': file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } })
}
globalThis.window = globalThis
globalThis.document = { baseURI: 'file:///', documentElement: { dataset: {} } }
globalThis.fanotes = {
  platform: 'linux',
  recognizeInkLine: async (request) => {
    const result = await host.recognize({ input: request.input, width: request.width, height: request.height, threads: request.threads })
    return { logits: result.probabilities, dims: result.dims, engine: 'fanotes-ink' }
  },
  loadSpellingResources: async () => ({
    de: fs.readFileSync(path.join(spell, spellManifest.languages.de.file)),
    en: fs.readFileSync(path.join(spell, spellManifest.languages.en.file)),
    manifest: spellManifest,
  }),
  loadSpellingWordCandidates: async (language) => ({ bytes: fs.readFileSync(path.join(spell, `${language}.words`)) }),
}

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { recognizeInk } = await server.ssrLoadModule('/src/lib/inkRecognition.ts')
  const hash = createHash('sha256')
  const summary = []
  for (const entry of cases) {
    const strokes = entry.strokes.map((points) => ({ baseWidth: 3, pressureEnabled: false, points: points.map(([x, y], index) => ({ x, y, t: index, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }))
    const result = await recognizeInk(strokes, entry.language, entry.sourceWidth, entry.sourceHeight, { mixedLanguages: false })
    const stable = JSON.stringify(result.lines.map((line) => ({
      text: line.text, greedy: line.greedyText, alternatives: line.alternatives, confidence: line.confidence,
      bbox: line.bbox, language: line.language, words: line.words, knownWords: line.knownWords,
      characters: line.characters,
    })))
    hash.update(`${entry.name}:${stable}\n`)
    summary.push(`${entry.name}\t${result.text}`)
  }
  const digest = hash.digest('hex')
  if (process.env.INK_MODULE_UPDATE) { console.log(summary.join('\n')); console.log(digest); process.exit(0) }
  assert.equal(digest, PINNED, `recognizeInk output changed (digest ${digest})`)
  console.log(`recognizeInk module output unchanged over ${cases.length} ink cases.`)
  // The native sidecar keeps the event loop alive once the check is done.
  process.exit(0)
} finally {
  await server.close()
  host.dispose?.()
  host.close?.()
}
