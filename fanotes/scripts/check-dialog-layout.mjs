// Narrow-window layout of the older dialogs (800 px window at 100/125/150 % zoom = 800/640/533 CSS px), light and dark:
// nothing sticks out of the dialog or the window, and the dialog fits the window.
// Usage: node scripts/check-dialog-layout.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT, FANOTES_SHOTS=<dir>.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('dialog-layout: skipped (no playwright-core)'); process.exit(77) }
const shots = process.env.FANOTES_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5353) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
const problems = []
try {
  const page = await browser.newPage()
  for (const name of ['confirm', 'export', 'exporttext', 'sharelink', 'insertpdf', 'username', 'folderpath']) {
    for (const theme of ['light', 'dark']) {
      for (const [width, height] of [[800, 600], [640, 480], [533, 400]]) {
        await page.setViewportSize({ width, height })
        await page.goto(`${origin}/scripts/dialog-layout-harness/index.html?d=${name}&theme=${theme}`)
        await page.locator('[role=dialog], [role=alertdialog]').first().waitFor()
        const bad = await page.evaluate(() => {
          const dialog = document.querySelector('[role=dialog], [role=alertdialog]')
          const box = dialog.getBoundingClientRect()
          const out = []
          if (box.right > innerWidth + 1 || box.bottom > innerHeight + 1 || box.left < -1 || box.top < -1) out.push(`dialog outside window ${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.right)},${Math.round(box.bottom)}`)
          for (const el of dialog.querySelectorAll('*')) {
            const r = el.getBoundingClientRect()
            if (!r.width || !r.height) continue
            let clipped = false
            for (let parent = el.parentElement; parent && parent !== dialog; parent = parent.parentElement) {
              const style = getComputedStyle(parent)
              if ((style.overflowX !== 'visible') && parent.getBoundingClientRect().right <= box.right + 1) { clipped = true; break }
            }
            if (!clipped && (r.right > box.right + 1 || r.left < box.left - 1)) out.push(`${el.tagName}.${String(el.className).slice(0, 40)} ${Math.round(r.left)}-${Math.round(r.right)} dialog ${Math.round(box.left)}-${Math.round(box.right)}`)
          }
          const buttons = [...dialog.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().bottom > innerHeight + 1)
          if (buttons.length && dialog.scrollHeight <= dialog.clientHeight) out.push('buttons below the window without a scrollbar')
          return out.slice(0, 4)
        })
        if (bad.length) problems.push(`${name} ${theme} ${width}px: ${bad.join(' | ')}`)
        if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}-${width}.png`) })
      }
    }
  }
} finally {
  await browser.close()
  await server.close()
}
assert.deepEqual(problems, [], `dialogs overflow at narrow widths:\n${problems.join('\n')}`)
console.log('dialog-layout: ok')
