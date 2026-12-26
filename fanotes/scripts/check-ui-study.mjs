// Study time counts every note (FN-52) and no idle time (FN-59); settings files that still hold removed settings load (FN-60).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const load = (file) => server.ssrLoadModule(file)

  // ── FN-52: every note counts, several are read at once ──────────────────
  const { readStudyNotes } = await load('/src/lib/studyOverview.ts')
  let running = 0
  let most = 0
  const shown = []
  const result = await readStudyNotes(Array.from({ length: 300 }, (_, index) => index), async (index) => {
    running += 1; most = Math.max(most, running)
    await new Promise((resolve) => setTimeout(resolve, 2))
    running -= 1
    if (index === 7) throw new Error('unreadable')
    return { path: `${index}.md`, stats: {} }
  }, (_, done, unread) => shown.push([done, unread]))
  assert.equal(result.notes.length, 299, 'more than 240 notes')
  assert.equal(result.unread, 1, 'a note that cannot be read is counted')
  assert.ok(most > 1 && most <= 8, `${most} reads at once`)
  assert.ok(shown.length >= 2 && shown[0][0] < 300, 'numbers show before the last note is read')
  assert.deepEqual(shown.at(-1), [300, 1])

  // ── FN-59: idle time is no study time ───────────────────────────────────
  const { IDLE_AFTER_MS } = await load('/src/lib/pageStats.ts')
  assert.ok(IDLE_AFTER_MS >= 60_000 && IDLE_AFTER_MS <= 5 * 60_000)

  // ── FN-60: settings without effect are gone, a file that has them loads ─
  const { sanitizeSettings } = require('../electron/settings-sanitize.cjs')
  const { DEFAULT_SETTINGS: defaultSettings } = await load('/src/defaults.ts')
  const old = sanitizeSettings({ vimMode: true, autoOpenConversion: true, dashboardLayout: '[]', contentWidth: 900, spellcheck: false }, {}, defaultSettings)
  for (const key of ['vimMode', 'autoOpenConversion', 'dashboardLayout']) assert.ok(!(key in defaultSettings) && !(key in old), `${key} is gone`)
  assert.equal(old.spellcheck, false, 'the other settings of an old file stay')

  console.log('ui study ok')
} finally {
  await server.close()
}
