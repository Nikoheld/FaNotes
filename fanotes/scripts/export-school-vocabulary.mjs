// Writes the school vocabulary of src/lib/spellingVocabulary.ts as the Android resource
// android/core/src/main/resources/spell/school-vocabulary.txt (one word per line, sorted).
// check-spelling-quality.mjs fails when the file is out of date.
//
//   node scripts/export-school-vocabulary.mjs
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
export const ANDROID_VOCABULARY_FILE = path.join(appRoot, '..', 'android', 'core', 'src', 'main', 'resources', 'spell', 'school-vocabulary.txt')

export const schoolVocabularyFile = (words) => `${[...words].sort().join('\n')}\n`

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createServer({ root: appRoot, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true }, appType: 'custom', logLevel: 'error' })
  try {
    const { SCHOOL_VOCABULARY } = await server.ssrLoadModule('/src/lib/spellingVocabulary.ts')
    await writeFile(ANDROID_VOCABULARY_FILE, schoolVocabularyFile(SCHOOL_VOCABULARY))
    console.log(`school-vocabulary.txt: ${SCHOOL_VOCABULARY.size} words`)
  } finally {
    await server.close()
  }
}
