// A handwriting note with 100 text boxes stays fast: opening it, clicking into a box, typing in it.
// Prints the numbers (so before / after of a change can be compared) and fails when the editor of a box is built for more than the
// one being edited, or when a keystroke takes long to reach the screen. Drives the real app (Electron under Xvfb).
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { paragraph, sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const COUNT = 100
const text = (n) => (n % 5 === 0
  ? `**Box ${n}**\n\n| a | b |\n| --- | --- |\n| ${n} | zwei |\n\n- eins\n- zwei`
  : n % 5 === 1 ? `## Titel ${n}\n\nText mit *Betonung* und \`Code\` und $x^2$.`
    : `Textfeld ${n}: Der schnelle braune Fuchs.`)
const boxes = Array.from({ length: COUNT }, (_, i) => ({
  id: `tf-${String(i).padStart(3, '0')}`, page: 1, x: 0.03 + (i % 10) * 0.095, y: 0.03 + Math.floor(i / 10) * 0.085, width: 0.085, fontSize: 14, text: text(i), updatedAt: 1000,
}))
const app = await startTextBoxApp({
  label: 'text box perf',
  notes: { Viele: { body: `# Viele\n\n${Array.from({ length: 30 }, (_, i) => paragraph(i + 1)).join('\n\n')}\n`, boxes } },
})
if (!app) process.exit(77)
const { page } = app
let failure = null
try {
  await page.locator('.file-tree__entry-button[data-path="Anfang.md"]').first().click()
  await page.locator('.cm-content', { hasText: 'beim Start offen' }).waitFor({ timeout: 30_000 })
  const opened = Date.now()
  await app.openNote('Viele', COUNT)
  const openMs = Date.now() - opened - 800
  const rest = await page.evaluate(() => ({
    boxes: document.querySelectorAll('.note-text-field').length,
    layerNodes: document.querySelector('.note-text-layer').querySelectorAll('*').length,
    editors: document.querySelectorAll('.note-text-layer .cm-editor').length,
    heapMB: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6),
  }))
  assert.equal(rest.boxes, COUNT, 'all boxes are shown')
  assert.equal(rest.editors, 0, 'no editor is built for a box that is not being edited')

  // Click into a plain text box that is on screen and not covered by another one, measure until the keyboard is in it.
  const spot = await page.evaluate(() => {
    for (const [index, field] of [...document.querySelectorAll('.note-text-field')].entries()) {
      if (index % 5 < 2) continue
      const render = field.querySelector('.note-text-field-render')
      const r = render?.getBoundingClientRect()
      if (!r || r.top < 140 || r.bottom > innerHeight - 60 || r.left < 330) continue
      const x = r.left + 14, y = r.top + 12
      if (document.elementFromPoint(x, y)?.closest('.note-text-field') === field) return { index, x, y }
    }
    return null
  })
  assert.ok(spot, 'a box is on screen')
  await page.evaluate(() => { window.__clickAt = performance.now() })
  await page.mouse.click(spot.x, spot.y)
  const ready = await page.waitForFunction(() => {
    const active = document.activeElement
    return active && active.closest('.note-text-field') && (active.matches('textarea') || active.matches('.cm-content')) ? performance.now() - window.__clickAt : false
  }, null, { timeout: 15_000 }).then((handle) => handle.jsonValue())
  const afterClick = await page.evaluate(() => ({ editors: document.querySelectorAll('.note-text-layer .cm-editor').length }))
  assert.ok(afterClick.editors <= 1, 'one editor at most')

  // Typing: the delay from a key to the next painted frame.
  await page.evaluate(() => {
    window.__lat = []
    document.addEventListener('keydown', () => {
      const t0 = performance.now()
      requestAnimationFrame(() => setTimeout(() => window.__lat.push(performance.now() - t0), 0))
    }, true)
  })
  await page.keyboard.press('End')
  await page.keyboard.type('Dies ist neuer Text im Feld, getippt Taste fuer Taste.', { delay: 25 })
  await sleep(600)
  const latency = await page.evaluate(() => { const l = [...window.__lat].sort((a, b) => a - b); return { n: l.length, p50: l[Math.floor(l.length / 2)], p95: l[Math.floor(l.length * 0.95)], max: l[l.length - 1] } })
  console.log(JSON.stringify({ boxes: COUNT, openMs, ...rest, clickToKeyboardMs: Math.round(ready), keyLatencyMs: { p50: Math.round(latency.p50), p95: Math.round(latency.p95), max: Math.round(latency.max) }, editorsWhileEditing: afterClick.editors }))
  assert.ok(latency.p95 < 250, `typing in a box with 100 boxes around it: p95 ${latency.p95} ms`)
  console.log('ok text box perf')
} catch (error) {
  failure = error
} finally {
  await app.quit()
  app.cleanup()
}
if (failure) { console.error(failure); process.exit(1) }
