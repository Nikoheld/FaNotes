// The cache for local builds and tests (`heavy --cached`, `heavy-cache`, scripts/build-local.mjs) must never answer for a
// release: a release is always built and checked fresh. No release script, workflow or packaging command may name it.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CACHE = /--cached\b|heavy-cache|build-local/u
const found = (name, text) => text.split('\n').flatMap((line, index) => (CACHE.test(line) ? [`${name}:${index + 1}: ${line.trim().slice(0, 160)}`] : []))

const files = ['scripts/release', '.github/workflows', '.github/actions'].flatMap((folder) => {
  try {
    return readdirSync(join(repo, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(repo.length + 1))
  } catch { return [] }
})
assert.ok(files.includes('scripts/release/finish-beta.mjs') && files.some((file) => file.startsWith('.github/workflows/')), 'the release scripts and workflows are where this check looks')
// `git diff --cached` is about git's own index, not about this cache.
const used = files.flatMap((file) => found(file, readFileSync(join(repo, file), 'utf8').replace(/\bgit [^\n]*?--cached\b/gu, 'git')))

// Packaging: every npm script reached from build:web, dist:* and release:* .
const { scripts } = JSON.parse(readFileSync(join(repo, 'fanotes/package.json'), 'utf8'))
const reached = new Set()
const follow = (name) => {
  if (reached.has(name) || !scripts[name]) return
  reached.add(name)
  for (const [, next] of scripts[name].matchAll(/npm run (?:-s |--silent )?([\w:.-]+)/gu)) follow(next)
}
for (const name of Object.keys(scripts)) if (/^(build|dist|release|stage|pack)(:|$)/u.test(name)) follow(name)
assert.ok(reached.has('build:web') && reached.has('dist:linux'), 'the packaging commands are found')
for (const name of reached) used.push(...found(`package.json ${name}`, scripts[name]))

assert.deepEqual(used, [], 'a release never uses the cache for local builds')
console.log(`Cache stays local: ${files.length} release files and workflows and ${reached.size} packaging commands do not use it.`)
