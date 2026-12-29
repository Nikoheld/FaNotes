'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const {
  analyzeEnhancedMathDiagnostics,
  cleanEnhancedMathLatex,
  createEnhancedMathService,
} = require('../electron/enhanced-math.cjs')
const { assertModelDownloadUrl } = require('../electron/download-hosts.cjs')

assert.throws(() => assertModelDownloadUrl('https://huggingface.co/cstr/model/resolve/main/model.gguf', 'https://evil.example/model.gguf'), /Unsicheres Downloadziel/u)
assert.equal(
  assertModelDownloadUrl('https://huggingface.co/cstr/model/resolve/main/model.gguf', 'https://cas-bridge.xethub.hf.co/repos/model.gguf').hostname,
  'cas-bridge.xethub.hf.co',
)

assert.equal(cleanEnhancedMathLatex('<sos> \\frac{x+1}{2} <eos>'), '\\frac{x+1}{2}')
assert.equal(cleanEnhancedMathLatex('$$ \\sum_{i=1}^{n} i $$'), '\\sum_{i=1}^{n} i')
assert.equal(cleanEnhancedMathLatex('\\frac{x}{2'), '')
assert.equal(cleanEnhancedMathLatex('\\frac{x}{2}}}}'), '\\frac{x}{2}')
assert.equal(cleanEnhancedMathLatex('\\frac{x}}{2}'), '')
assert.equal(cleanEnhancedMathLatex('\\href{https://example.invalid}{x}'), '')
assert.equal(cleanEnhancedMathLatex('x\u0000+y'), '')
const drawingBoardSource = fs.readFileSync(path.resolve(__dirname, '../src/components/DrawingBoard.tsx'), 'utf8')
assert.match(drawingBoardSource, /setTokens\(enhancedMathUsed \|\| qwenVisionUsed \? \[\] : recognized\)/u)
assert.match(drawingBoardSource, /tokens\.length && !wholeFormulaResult/u)
// A math solve that finishes after its popover was closed must not write into the page (run id guard).
const solverAction = drawingBoardSource.slice(drawingBoardSource.indexOf('const runMathSolverAction = useCallback'), drawingBoardSource.indexOf('const runMathSolverAction = useCallback') + 1200)
assert.match(solverAction, /const runId = mathSolverRunRef\.current/u)
assert.match(solverAction, /await solveMathExpressionSafely[^\n]*\n\s*if \(runId !== mathSolverRunRef\.current\) return\n\s*const loaded = resourcesRef\.current \?\? await loadRecognitionResources\(\)\n\s*if \(runId !== mathSolverRunRef\.current\) return/u)
assert.match(fs.readFileSync(path.resolve(__dirname, '../packaging/LICENSE-CRISPEMBED-MIT.txt'), 'utf8'), /MIT License/u)
assert.match(fs.readFileSync(path.resolve(__dirname, '../packaging/LICENSE-GGML-MIT.txt'), 'utf8'), /The ggml authors/u)
assert.match(fs.readFileSync(path.resolve(__dirname, '../public/THIRD_PARTY_NOTICES.txt'), 'utf8'), /PosFormer CROHME Q4_K/u)
for (const file of ['../packaging/LICENSE-PIX2TEXT-MIT.txt', '../public/licenses/LICENSE-PIX2TEXT-MIT.txt']) assert.match(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), /^MIT License[\s\S]*BreezeDeus/u)
assert.match(fs.readFileSync(path.resolve(__dirname, './prepare-release.cjs'), 'utf8'), /LICENSE-PIX2TEXT-MIT\.txt/u)
assert.match(fs.readFileSync(path.resolve(__dirname, './prepare-release.cjs'), 'utf8'), /LICENSE-CRISPEMBED-MIT\.txt/u)
const runtimeStageSource = fs.readFileSync(path.resolve(__dirname, './stage-enhanced-math-runtime.cjs'), 'utf8')
assert.match(runtimeStageSource, /FANOTES_NATIVE_TARGET_PLATFORM/u)
assert.match(runtimeStageSource, /FANOTES_LLVM_MINGW_ROOT/u)
assert.match(runtimeStageSource, /FANOTES_NATIVE_BUILD_ROOT/u)
assert.match(runtimeStageSource, /CMAKE_SYSTEM_NAME=Windows/u)
assert.match(runtimeStageSource, /CMAKE_SYSTEM_PROCESSOR=x86_64/u)
assert.match(runtimeStageSource, /CMAKE_EXE_LINKER_FLAGS=-static/u)
assert.deepEqual(
  analyzeEnhancedMathDiagnostics("step 0: token=74 '\\sqrt' | top5: \\sqrt(8.50) 7(5.00) 1(2.00)\nstep 1: token=18 '7' | top5: 7(6.00) 1(5.75)"),
  { meanTokenMargin: 1.875, weakTokenRatio: 0.5, decodedTokens: 2 },
)

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-enhanced-math-check-'))
const runtime = path.join(temporary, process.platform === 'win32' ? 'crispembed.exe' : 'crispembed')
const optimizedRuntime = path.join(temporary, process.platform === 'win32' ? 'crispembed-avx2.exe' : 'crispembed-avx2')
const modelBytes = Buffer.from('bounded-q4-test-model')
const model = {
  id: 'test-math-model',
  filename: 'test-model.gguf',
  size: modelBytes.length,
  sha256: crypto.createHash('sha256').update(modelBytes).digest('hex'),
  url: 'https://models.example.invalid/test-model.gguf',
  homepage: 'https://models.example.invalid/',
  license: 'TEST-ONLY',
}
fs.writeFileSync(runtime, Buffer.alloc(20 * 1024, 1), { mode: 0o700 })
fs.writeFileSync(optimizedRuntime, Buffer.alloc(20 * 1024, 2), { mode: 0o700 })

const headers = new Map([['content-length', String(modelBytes.length)]])
const fetchImpl = async () => ({
  ok: true,
  status: 200,
  url: model.url,
  headers: { get: (name) => headers.get(name.toLocaleLowerCase()) ?? null },
  body: (async function * body() {
    yield modelBytes.subarray(0, 7)
    yield modelBytes.subarray(7)
  })(),
})

let pgmHeader = ''
let spawnCount = 0
const spawnImpl = (executable, args) => {
  spawnCount += 1
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => {}
  process.nextTick(() => {
    if (executable === optimizedRuntime) {
      child.stdout.end()
      child.stderr.end()
      child.emit('close', null, 'SIGILL')
      return
    }
    const imagePath = args.at(-1)
    pgmHeader = fs.readFileSync(imagePath).subarray(0, 14).toString('ascii')
    assert.equal(args.includes('--json'), false, 'Der fehlerhafte JSON-Pfad der nativen Laufzeit darf nicht verwendet werden.')
    child.stdout.end('<sos> \\frac{x}{2} <eos>\n')
    child.stderr.end("  step 0: token=53 '\\frac' | top5: \\frac(8.50) -(5.00) =(2.00)\n")
    child.emit('close', 0)
  })
  return child
}

const service = createEnhancedMathService({
  userDataPath: temporary,
  runtimePath: () => [optimizedRuntime, runtime],
  fetchImpl,
  spawnImpl,
  model,
})

;(async () => {
  assert.deepEqual(
    { ...(await service.state()), homepage: undefined },
    {
      supported: true,
      installed: false,
      downloading: false,
      modelId: model.id,
      size: model.size,
      license: model.license,
      homepage: undefined,
    },
  )
  await assert.rejects(service.install({ acceptLicense: false }), /ausdrücklich bestätigt/u)
  const installed = await service.install({ acceptLicense: true })
  assert.equal(installed.installed, true)
  const finalModel = path.join(temporary, 'models', 'enhanced-math', model.filename)
  assert.deepEqual(await fsp.readFile(finalModel), modelBytes)
  assert.equal((await fsp.lstat(finalModel)).isSymbolicLink(), false)
  const result = await service.recognize({
    pixels: new Uint8Array(64 * 48).fill(255),
    width: 64,
    height: 48,
    threads: 4,
  })
  assert.equal(result.latex, '\\frac{x}{2}')
  assert.equal(result.structured, true)
  assert.equal(result.recommended, true)
  assert.equal(result.meanTokenMargin, 3.5)
  assert.equal(result.weakTokenRatio, 0)
  assert.equal(result.decodedTokens, 1)
  assert.equal(spawnCount, 2, 'Ein SIGILL des AVX2-Kindprozesses muss genau einmal auf die x64-Basislaufzeit zurückfallen.')
  assert.match(pgmHeader, /^P5\n64 48\n255\n/u)
  await assert.rejects(
    service.recognize({ pixels: new Uint8Array(3), width: 64, height: 48 }),
    /Formelbild ist ungültig/u,
  )
  const locked = createEnhancedMathService({
    userDataPath: path.join(temporary, 'lock'),
    runtimePath: () => path.join(temporary, 'missing-runtime'),
    fetchImpl: async () => { throw new Error('Kein Download in diesem Test.') },
    spawnImpl: () => { throw new Error('Kein Prozess in diesem Test.') },
    model,
  })
  await fsp.mkdir(path.join(temporary, 'lock'))
  const pixels = new Uint8Array(64 * 48)
  const firstLock = await locked.recognize({ pixels, width: 64, height: 48 }).catch((error) => error)
  const secondLock = await locked.recognize({ pixels, width: 64, height: 48 }).catch((error) => error)
  assert.match(firstLock.message, /nicht verfügbar/u)
  assert.match(secondLock.message, /nicht verfügbar/u)
  assert.doesNotMatch(secondLock.message, /läuft bereits/u)
  console.log('Erweiterte Formelerkennung geprüft: Lizenz-Gate, atomarer Hash-Download, Eingabelimits, PGM-Prozessgrenze und LaTeX-Sanitizing.')
})().finally(() => {
  fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
