// Pins the behaviour of src/lib/recognition.ts: the fixture recognizes 16 laid-out words, formulas, fractions,
// roots and sums with a personal and a standard-only model through every public entry point and hashes the
// complete output. A change that moves any token, alternative, confidence, bound or LaTeX string fails here.
//
//   node scripts/check-recognition-pin.mjs                    compare with the pinned digest
//   RECOGNITION_PIN_UPDATE=1 node scripts/check-recognition-pin.mjs   print the summary and the new digest
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

const PINNED = process.env.RECOGNITION_PIN ?? 'd95d91fd7f1560789750f632093e389a99cf40ead45138b1a609e82c3c8403f7'
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workspaceRoot = path.resolve(appRoot, '..')
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-recognition-pin-'))
const output = path.join(temporary, 'dist')
const profile = path.join(temporary, 'chromium')

try {
  await build({
    root: workspaceRoot,
    logLevel: 'error',
    build: {
      outDir: output,
      emptyOutDir: true,
      lib: {
        entry: path.join(appRoot, 'scripts/fixtures/recognition-pin.ts'),
        formats: ['es'],
        fileName: () => 'audit.js',
      },
    },
  })
  fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html><body><script type="module" src="./audit.js"></script></body></html>')
  const chromium = spawn(process.env.FANOTES_CHROMIUM || 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--allow-file-access-from-files', `--user-data-dir=${profile}`, '--virtual-time-budget=600000',
    '--dump-dom', pathToFileURL(path.join(output, 'index.html')).href,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  chromium.stdout.on('data', (chunk) => { stdout += chunk })
  chromium.stderr.on('data', (chunk) => { stderr += chunk })
  const exitCode = await new Promise((resolve) => chromium.on('close', resolve))
  assert.equal(exitCode, 0, `Chromium konnte die Erkennungsprüfung nicht ausführen: ${stderr}`)
  const error = /<pre id="error">([\s\S]*?)<\/pre>/u.exec(stdout)?.[1]
  assert.equal(error, undefined, error)
  const encoded = /<pre id="result">([\s\S]*?)<\/pre>/u.exec(stdout)?.[1]
  assert.ok(encoded, `Kein Ergebnis der Erkennungsprüfung: ${stdout.slice(-1500)}`)
  const result = JSON.parse(encoded.replaceAll('&quot;', '"').replaceAll('&amp;', '&'))
  if (process.env.RECOGNITION_PIN_UPDATE) {
    console.log(result.summary.join('\n'))
    console.log(JSON.stringify(result.parts))
    console.log(result.digest)
  } else {
    assert.equal(result.digest, PINNED, `recognition.ts output changed (digest ${result.digest})`)
    console.log(`recognition.ts output unchanged over ${result.rows} pinned recognitions.`)
  }
} finally {
  fs.rmSync(temporary, {
    recursive: true,
    force: true,
    maxRetries: 12,
    retryDelay: 100,
  })
}
