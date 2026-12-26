// Real Electron: a long note does not fill the search results (FN-56). The rules without a browser: check-ui-search.mjs.
import { sleep } from './lib/desktop-flow.mjs'
import { uiFlow } from './lib/ui-flow.mjs'

await uiFlow('ui search electron', {
  'Lang.md': `# Lang\n\n${Array.from({ length: 2400 }, (_, index) => `Das Suchwort Kirschbaum steht in Zeile ${index + 1}.`).join('\n\n')}\n`,
  'Kurz.md': '# Kurz\n\nAuch hier ein Kirschbaum.\n',
}, async ({ page, ok, step }) => {
  await step('FN-56', async () => {
    await page.keyboard.press('Control+Shift+f')
    await page.locator('.search-panel .sidebar-search input').fill('Kirschbaum')
    await page.locator('.search-more').waitFor({ timeout: 90_000 }) // a long note comes once the search has read it in the background
    const first = await page.locator('.search-results > button:not(.search-more)').evaluateAll((list) => list.map((item) => item.innerText).filter((text) => text.includes('Lang')).length)
    ok('a long note shows a few places, not all', first > 0 && first <= 6, first)
    ok('the other note is in sight', await page.locator('.search-results > button', { hasText: 'Kurz' }).count() === 1)
    await page.locator('.search-more').click(); await sleep(400)
    ok('the rest opens on a click', await page.locator('.search-results > button', { hasText: 'Lang' }).count() > first && await page.locator('.search-more').count() === 0)
    await page.keyboard.press('Escape'); await sleep(300)
  }).then(() => page.locator('.search-panel button[aria-label="Suche schließen"]').click({ timeout: 800 }).catch(() => undefined))
})
