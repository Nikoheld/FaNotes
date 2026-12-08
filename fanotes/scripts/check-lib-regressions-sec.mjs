// Regression checks for bugs found while reviewing old lib code (customCss, textReplacement, webFolderLocations,
// mathChecker, frenchLexicon, addons registry, paperView glide, famd sidecar strip, aiProviderBrowser).
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const load = (path) => server.ssrLoadModule(path)
const failures = []
const test = async (name, run) => {
  try { await run(); console.log(`ok   ${name}`) } catch (error) { failures.push(name); console.log(`FAIL ${name}\n     ${error.message.split('\n').join('\n     ')}`) }
}
try {
  // customCss: CSS escapes are decoded by the browser, so a sanitizer must decode them too.
  const { sanitizeCustomCss } = await load('/src/lib/customCss.ts')
  await test('customCss keeps plain styles', () => {
    assert.equal(sanitizeCustomCss('body { color: red; }'), 'body { color: red; }')
  })
  await test('customCss rejects hex-escaped url()', () => {
    assert.equal(sanitizeCustomCss('body{background:\\75rl(https://evil.example/x.png)}'), '')
    assert.equal(sanitizeCustomCss('body{background:\\000075 rl(https://evil.example/x.png)}'), '')
    assert.equal(sanitizeCustomCss('\\40import "https://evil.example/a.css";'), '')
    assert.equal(sanitizeCustomCss('@\\69mport "https://evil.example/a.css";'), '')
  })
  await test('customCss rejects image-set() string URLs', () => {
    assert.equal(sanitizeCustomCss('body{background:image-set("https://evil.example/x.png" 1x)}'), '')
    assert.equal(sanitizeCustomCss('body{background:-webkit-image-set("https://evil.example/x.png" 1x)}'), '')
  })

  // textReplacement: the suffix must not start in the middle of a surrogate pair.
  const { minimalReplacement } = await load('/src/lib/textReplacement.ts')
  await test('minimalReplacement never splits a surrogate pair', () => {
    const lowAt = (text, index) => text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff
    for (const [current, next] of [['\u{1F600}', '\u{1FA00}'], ['ab\u{1F600}cd', 'ab\u{1FA00}cd'], ['x\u{1F600}', 'y\u{1FA00}'], ['\u{1F600}x', '\u{1F601}x']]) {
      const change = minimalReplacement(current, next)
      assert.equal(current.slice(0, change.from) + change.insert + current.slice(change.to), next)
      assert.ok(!lowAt(current, change.from), `from splits a pair in ${JSON.stringify(current)}`)
      assert.ok(!lowAt(current, change.to), `to splits a pair in ${JSON.stringify(current)}`)
      assert.ok(!/[\ud800-\udbff]$/u.test(change.insert) && !/^[\udc00-\udfff]/u.test(change.insert), 'insert is a lone surrogate')
    }
    assert.deepEqual(minimalReplacement('hello world', 'hello brave world'), { from: 6, to: 6, insert: 'brave ' })
    assert.deepEqual(minimalReplacement('abc', 'abc'), { from: 3, to: 3, insert: '' })
  })

  // webFolderLocations: the companion lookup must use the file's own stem, not the whole sub path.
  const web = await load('/src/lib/webFolderLocations.ts')
  await test('resolveWebStoredPath finds a companion in a nested folder', () => {
    const map = { Lesson: ['A', 'B'] }
    const present = new Set(['A/sub', 'B/sub', 'B/sub/note.pdf'])
    assert.equal(web.resolveWebStoredPath(map, 'Lesson/sub/note.md', (path) => present.has(path), true), 'B/sub/note.md')
    assert.equal(web.resolveWebStoredPath(map, 'Lesson/note.md', (path) => new Set(['B/note.famd']).has(path), true), 'B/note.md')
    assert.equal(web.resolveWebStoredPath(map, 'Lesson/sub/new.md', (path) => present.has(path), true), 'A/sub/new.md')
    assert.equal(web.resolveWebStoredPath(map, 'Lesson/v1.2/note', (path) => new Set(['B/v1.2', 'B/v1.2/note.md']).has(path), true), 'B/v1.2/note')
  })

  // mathChecker
  const checker = await load('/src/lib/mathChecker.ts')
  await test('mathChecker never calls a correct identity incorrect', () => {
    for (const [a, b] of [['2*sin(x)*cos(x)', 'sin(2*x)'], ['tan(x)', 'sin(x)/cos(x)']]) {
      const result = checker.checkMathSteps([a, b])
      assert.notEqual(result.status, 'incorrect', `${a} -> ${b}: ${result.message}`)
    }
  })
  await test('mathChecker still flags a wrong step', () => {
    assert.equal(checker.checkMathSteps(['x+1', 'x+2']).status, 'incorrect')
    assert.equal(checker.checkMathSteps(['sin(x)', 'cos(x)']).status, 'incorrect')
    assert.equal(checker.checkMathSteps(['(x+1)^2', 'x^2+2*x+1']).status, 'correct')
  })
  await test('mathChecker turns a CAS crash into an uncertain verdict', () => {
    const result = checker.checkMathSteps(['cos(x)^2', '1/2+cos(2*x)/2'])
    assert.ok(['uncertain', 'correct'].includes(result.status), result.status)
  })

  // addons registry
  const registry = await load('/src/lib/addons/registry.ts')
  await test('parseAddonSource rejects dot segments', () => {
    for (const text of ['owner/..#main', 'owner/repo#../../Evil/repo/main', 'owner/repo#a/../b', 'owner/.']) {
      const source = registry.parseAddonSource(text)
      assert.ok(!new URL(source.indexUrl).pathname.includes('..') && new URL(source.indexUrl).pathname === source.indexUrl.slice('https://raw.githubusercontent.com'.length), `${text} -> ${source.indexUrl}`)
      assert.equal(source.label, registry.parseAddonSource('').label, `${text} falls back to the default`)
    }
    assert.equal(registry.parseAddonSource('a-b/c.d#feature/x').branch, 'feature/x')
  })

  // paperView glide
  const paper = await load('/src/lib/paperView.ts')
  await test('glideScrollLeft: a newer glide replaces a running one', () => {
    const queue = []
    globalThis.window = { requestAnimationFrame: (callback) => { queue.push(callback); return queue.length } }
    try {
      const scroller = { scrollLeft: 0 }
      let now = 0
      const run = (frames) => { for (let index = 0; index < frames && queue.length; index += 1) { now += 16; queue.splice(0).forEach((callback) => callback(now)) } }
      paper.glideScrollLeft(scroller, 100)
      run(3)
      paper.glideScrollLeft(scroller, 300)
      run(60)
      assert.equal(Math.round(scroller.scrollLeft), 300, 'the newest target is reached')
      assert.equal(queue.length, 0)
    } finally { delete globalThis.window }
  })

  // famd
  const famd = await load('/src/lib/famd.ts')
  await test('stripFamdPayload strips a trailing sidecar after a body with its own brace line', () => {
    const sidecar = JSON.stringify({ schema: 'fanotes-famd-v1', updatedAt: '2026-01-01T00:00:00.000Z', ink: null, worksheets: [] })
    const body = 'Intro\n{not json}\ntext'
    assert.equal(famd.stripFamdPayload(`${body}\n\n${sidecar}`), body)
    assert.equal(famd.stripFamdPayload(`${body}\n${sidecar}\n`), body)
    assert.equal(famd.stripFamdPayload(body), body)
    assert.equal(famd.stripFamdPayload(`a\n{"x":1}`), 'a\n{"x":1}')
  })

  // aiProviderBrowser: a non-JSON proxy answer must give a readable error.
  await test('cloud proxy HTML error is reported with its status', async () => {
    const ai = await load('/src/lib/aiProviderBrowser.ts')
    globalThis.window = globalThis
    const original = globalThis.fetch
    globalThis.fetch = async () => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })
    try {
      await assert.rejects(() => ai.listBrowserAiModels({ provider: 'openai', apiKey: 'sk-test', baseUrl: '', model: '' }), (error) => /502/.test(error.message) && !/JSON|Unexpected/.test(error.message))
    } finally { globalThis.fetch = original; delete globalThis.window }
  })
} finally { await server.close() }
if (failures.length) { console.log(`\n${failures.length} failing: ${failures.join('; ')}`); process.exit(1) }
console.log('lib regression checks (security, text, math) passed')
