// Word-context helpers of the recognition pipeline: edit distance, German umlaut repair and the
// common-word correction pass. Runs the TypeScript sources through Vite in Node (no browser).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const server = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
try {
  const context = await server.ssrLoadModule(`${root}src/lib/neuralWordContext.ts`)
  const german = await server.ssrLoadModule(`${root}src/lib/germanRecognition.ts`)
  const { GERMAN_COMMON_WORDS } = await server.ssrLoadModule(`${root}../src/data/germanLanguage.ts`)

  const reference = (first, second) => {
    const table = Array.from({ length: first.length + 1 }, (_, row) => [row, ...new Array(second.length).fill(0)])
    for (let column = 1; column <= second.length; column += 1) table[0][column] = column
    for (let row = 1; row <= first.length; row += 1) {
      for (let column = 1; column <= second.length; column += 1) {
        table[row][column] = Math.min(
          table[row - 1][column] + 1,
          table[row][column - 1] + 1,
          table[row - 1][column - 1] + Number(first[row - 1] !== second[column - 1]),
        )
      }
    }
    return table[first.length][second.length]
  }
  const probes = ['', 'a', 'haus', 'hause', 'mathe', 'unathe', 'englsch', 'englisch', 'tableelle', 'tabelle', 'ab', 'ba']
  for (const first of probes) for (const second of probes) {
    assert.equal(context.wordDistance(first, second), reference(first, second), `wordDistance ${first}/${second}`)
  }
  assert.equal(context.visualWordDistance('ab', 'ba'), 1, 'adjacent swap is one visual edit')
  assert.equal(context.visualWordDistance('abc', 'cba'), 2, 'non-adjacent swap stays two edits')

  assert.equal(german.repairGermanLine('Maedchen und Strasse'), 'Mädchen und Straße')
  assert.equal(german.repairGermanLine('Dieses ist ok'), 'Dieses ist ok')

  // Characterization of the common-word pass on a deterministic damaged sample.
  const words = [...GERMAN_COMMON_WORDS]
  const sample = []
  for (let index = 0; index < 120; index += 1) {
    const word = words[(index * 37) % words.length]
    sample.push(word.length > 3 ? word.slice(0, 2) + word.slice(3) : `${word}x`)
  }
  const corrected = context.applyNeuralWordContext(sample.join(' '), 'de')
  const digest = createHash('sha1').update(corrected).digest('hex')
  assert.equal(digest, '98b349a5afdf088fc7f422bc852c84e643b8c2c6', 'common-word correction output changed')
  console.log('neural word context ok')
} finally {
  await server.close()
}
