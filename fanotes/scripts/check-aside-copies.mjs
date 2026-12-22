// Copies of text that could not go into a shared note (src/lib/asideCopies.ts): one at a time, kept until written, once.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const { AsideCopies } = await vite.ssrLoadModule('/src/lib/asideCopies.ts')
  const files = new Map()
  const said = []
  let broken = true
  let running = 0
  const copies = new AsideCopies({
    write: async (path, text, name) => {
      running += 1
      assert.equal(running, 1, 'one copy at a time')
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      running -= 1
      if (broken) throw new Error('ENOSPC')
      assert.ok(!files.has(name), 'never two under one name')
      files.set(name, text)
      return name
    },
    onKept: (copy) => said.push(`kept ${copy}`),
    onFailed: () => said.push('failed'),
    now: () => Date.UTC(2026, 11, 22, 18, 5),
  })
  copies.add('Mathe/Vektoren.md', 'eins')
  copies.add('Mathe/Vektoren.md', 'zwei')
  // Every try says no as long as the text is nowhere (the vault switch, twice).
  assert.equal(await copies.settle(), false)
  assert.equal(await copies.settle(), false)
  assert.deepEqual(copies.unwritten().map(({ name, text }) => [name, text]), [['Mathe/Vektoren (Konflikt 2026-12-22 18-05).md', 'eins'], ['Mathe/Vektoren (Konflikt 2026-12-22 18-05 2).md', 'zwei']])
  assert.deepEqual(said, ['failed', 'failed'], 'said once per copy')
  broken = false
  assert.deepEqual(await Promise.all([copies.settle(), copies.settle()]), [true, true])
  assert.deepEqual([...files], [['Mathe/Vektoren (Konflikt 2026-12-22 18-05).md', 'eins'], ['Mathe/Vektoren (Konflikt 2026-12-22 18-05 2).md', 'zwei']], 'each once, under the name that was shown')
  copies.add('Mathe/Vektoren.md', 'drei')
  assert.equal(await copies.settle(), true)
  assert.equal(files.get('Mathe/Vektoren (Konflikt 2026-12-22 18-05 3).md'), 'drei')
  assert.equal(copies.unwritten().length, 0)
  console.log('aside copies ok')
} finally {
  await vite.close()
}
