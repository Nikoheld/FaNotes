// Runs the app's own handwriting recognition in Node: `recognizeInk` bundled with esbuild, the committed wasm, the app's
// language models and word lists, and the native `fanotes-ocr` sidecar the way Electron's ink-ocr.cjs drives it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)

/** The shipped ink model in its native sidecar. Call `stop()` at the end. */
export const startInkModel = (source) => {
  const { createNativeOcrHost } = require(path.join(source, 'electron', 'native-ocr.cjs'))
  const inkDir = path.join(source, 'public', 'ocr', 'fanotes-ink')
  const descriptor = JSON.parse(fs.readFileSync(path.join(inkDir, 'manifest.json'), 'utf8')).models.desktop
  const windows = process.platform === 'win32'
  return createNativeOcrHost({
    executable: path.join(source, 'native-ocr', `${process.platform}-${process.arch}`, windows ? 'fanotes-ocr.exe' : 'fanotes-ocr'),
    runtime: path.join(source, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3', process.platform, process.arch, windows ? 'onnxruntime.dll' : 'libonnxruntime.so.1'),
    model: { path: path.join(inkDir, descriptor.file), size: descriptor.size, sha256: descriptor.sha256 },
    modelHeight: 64, inputName: 'image', outputName: 'logits', minWidth: 16,
  })
}

/**
 * `source` is the app folder whose modules, wasm and sidecar are used (another checkout for a before/after run). With
 * `cacheDir` the model's answers are kept on disk, for trying decoder and rerun rules without the model; times mean nothing then.
 */
export const startInkRecognition = async ({ source, entry, cacheDir = null }) => {
  const publicRoot = path.join(source, 'public')
  const workDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-ink-run-'))
  const bundle = path.join(workDir, 'harness.mjs')
  const esbuild = await import('esbuild')
  await esbuild.build({
    stdin: { contents: entry, resolveDir: source, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile: bundle, logLevel: 'error', mainFields: ['module', 'main'],
  })
  const wasm = path.join(source, 'src', 'lib', 'recogWasm', 'fanotes_recog_wasm_bg.wasm')
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.href ?? input.url)
    const file = url.protocol !== 'file:' ? null : url.pathname.endsWith('fanotes_recog_wasm_bg.wasm') ? wasm : fileURLToPath(url)
    if (!file || !fs.existsSync(file)) return new Response(null, { status: 404 })
    return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } })
  }
  const host = startInkModel(source)
  const stats = { runs: 0, columns: 0, inferenceMs: 0 }
  globalThis.document = { baseURI: pathToFileURL(publicRoot + path.sep).href, documentElement: { dataset: { fanotesOcrThreads: '4' } } }
  globalThis.window = globalThis
  const app = await import(pathToFileURL(bundle).href)
  globalThis.fanotes = {
    platform: 'web',
    loadSpellingResources: app.loadBrowserSpellingResources,
    loadSpellingWordCandidates: app.loadBrowserSpellingWordCandidates,
    recognizeInkLine: async (request) => {
      stats.runs += 1
      stats.columns += request.width
      const started = performance.now()
      const cached = cacheDir && path.join(cacheDir, createHash('sha256').update(new Uint8Array(request.input.buffer, request.input.byteOffset, request.input.byteLength)).update(String(request.width)).digest('hex'))
      if (cached && fs.existsSync(cached)) {
        const bytes = fs.readFileSync(cached)
        const dims = [...new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 12))]
        return { logits: new Float32Array(bytes.buffer.slice(bytes.byteOffset + 12, bytes.byteOffset + bytes.length)), dims, engine: 'fanotes-ink' }
      }
      const result = await host.recognize({ input: request.input, width: request.width, height: request.height, threads: request.threads ?? 2 })
      stats.inferenceMs += performance.now() - started
      if (cached) fs.writeFileSync(cached, Buffer.concat([Buffer.from(Uint32Array.from(result.dims).buffer), Buffer.from(result.probabilities.buffer)]))
      return { logits: result.probabilities, dims: result.dims, engine: 'fanotes-ink' }
    },
  }
  return {
    app,
    stats,
    host,
    stop: () => {
      host.stop()
      fs.rmSync(workDir, { recursive: true, force: true })
    },
  }
}

export const editDistance = (first, second) => {
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index)
  for (let i = 1; i <= first.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= second.length; j += 1) current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + Number(first[i - 1] !== second[j - 1])))
    previous = current
  }
  return previous[second.length]
}
