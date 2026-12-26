// Real Electron: the study time reads every note of a bigger vault and says when it is done (FN-52). Rules: check-ui-study.mjs.
import { until } from './lib/desktop-flow.mjs'
import { uiFlow } from './lib/ui-flow.mjs'

await uiFlow('ui study electron', Object.fromEntries(Array.from({ length: 260 }, (_, index) => [`Viele/Notiz ${index + 1}.md`, `# Notiz ${index + 1}\n\n## Lernfragen\n\n1. Was ist ${index + 1}?\n   <details><summary>Antwort</summary>Eine Zahl.</details>\n`])), async ({ page, ok, step }) => {
  await step('FN-52', async () => {
    await page.keyboard.press('Control+Shift+p')
    await page.locator('.command-palette input').fill('Lernzeit')
    await page.locator('.palette-results button', { has: page.locator('strong', { hasText: /^Lernzeit$/u }) }).click()
    await page.locator('.study-overview').waitFor()
    const cards = page.locator('.study-grid article', { hasText: 'Karten fällig' }).locator('strong')
    await until(async () => await cards.count() === 1 && await page.locator('.study-progress').count() === 0, 'the numbers', 60_000)
    ok('every note counts, not only the first 240', await cards.innerText() === '260 / 260', await cards.innerText())
    await page.locator('.study-overview button[aria-label="Lernzeit schließen"]').click()
  })
})
