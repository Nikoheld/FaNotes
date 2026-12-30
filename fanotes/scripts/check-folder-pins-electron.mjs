// Real menus, keyboard, drag, undo and a second process on the same synthetic vault.
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, launch, quit, stop, until } from './lib/desktop-flow.mjs'

const profile = createProfile('folder-pins-', { theme: 'light' })
const file = (name) => path.join(profile.vault, name)
for (const name of ['A', 'Z']) fs.mkdirSync(file(name))
for (const name of ['A/Alpha', 'Alpha', 'Beta', 'Zulu']) fs.writeFileSync(file(name + '.md'), '# ' + name + '\n')
const run = async (restart) => {
  if (restart) {
    const config = path.join(profile.userData, 'config.json')
    const saved = JSON.parse(fs.readFileSync(config, 'utf8'))
    saved.settings.theme = 'dark'
    fs.writeFileSync(config, JSON.stringify(saved))
  }
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    page.setDefaultTimeout(8000)
    await page.setViewportSize({ width: 940, height: 780 })
    const row = (name) => page.locator(`.file-tree__entry-button[data-path="${name}"]`)
    const pinned = (name) => row(name).locator('.file-tree__pin').waitFor()
    const order = (...names) => until(async () => {
      const rows = await page.locator('.file-tree__entry-button').evaluateAll((list) => list.map((button) => button.dataset.path))
      return names.every((name, index) => rows[index] === name)
    }, 'first rows ' + names)
    const action = async (name, label) => {
      await row(name).click({ button: 'right' })
      await page.getByRole('menuitem', { name: label, exact: true }).click()
    }
    const shot = async (name) => {
      if (process.env.PIN_SHOTS) await page.screenshot({ path: path.join(process.env.PIN_SHOTS, name + '.png') })
    }
    if (restart) {
      await pinned('Z')
      await pinned('Delta.md')
      await order('Z', 'Delta.md', 'A')
      await shot('restart-dark')
      await action('Delta.md', 'Nicht mehr oben anheften')
      await order('Z', 'A')
      console.log('PASS restart and unpin')
    } else {
      await action('Z', 'Oben anheften')
      await pinned('Z')
      await row('Zulu.md').press('Shift+F10')
      await page.getByRole('menuitem', { name: 'Oben anheften', exact: true }).press('Enter')
      await pinned('Zulu.md')
      const sort = page.locator('button[aria-label^="Sortierung:"]')
      await order('Z', 'Zulu.md', 'A')
      await sort.click()
      await order('Z', 'Zulu.md', 'A')
      await sort.click()
      await order('Z', 'Zulu.md', 'A')
      await shot('pins')
      console.log('PASS folder, keyboard note, both sort modes')
      await row('Zulu.md').press('F2')
      const input = page.locator('.file-tree__rename-input')
      await input.fill('Delta')
      await input.press('Enter')
      await pinned('Delta.md')
      await row('Delta.md').dragTo(row('A'))
      await pinned('A/Delta.md')
      await order('Z', 'A', 'A/Delta.md', 'A/Alpha.md')
      await shot('moved')
      await page.locator('.toast', { hasText: 'nach' }).getByText('Rückgängig').click()
      await pinned('Delta.md')
      console.log('PASS rename, drag to another folder and undo')
      await row('Delta.md').press('Delete')
      await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
      await page.locator('.toast', { hasText: 'Papierkorb' }).getByText('Rückgängig').click()
      await pinned('Delta.md')
      console.log('PASS delete and undo')
      for (const name of ['Alpha.md', 'Beta.md']) await row(name).click({ modifiers: ['Control'] })
      await action('Beta.md', 'Oben anheften')
      await order('Z', 'Alpha.md', 'Beta.md', 'Delta.md')
      await action('Alpha.md', 'Nicht mehr oben anheften')
      await order('Z', 'Delta.md', 'A')
      console.log('PASS multi-selection')
    }
    await quit(app, page)
  } catch (error) {
    const page = browser?.contexts()[0]?.pages()[0]
    if (page) console.log('STATE ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.file-tree__entry-button')].map((node) => node.dataset.path + (node.querySelector('.file-tree__pin') ? ' (pin)' : ''))).catch(String)), fs.existsSync(path.join(profile.vault, '.fanotes/tree-pins.json')) ? fs.readFileSync(path.join(profile.vault, '.fanotes/tree-pins.json'), 'utf8') : 'no pins file')
    if (page && process.env.PIN_SHOTS) await page.screenshot({ path: path.join(process.env.PIN_SHOTS, 'failure-' + (restart ? 'restart' : 'start') + '.png') }).catch(() => undefined)
    throw error
  } finally { await stop(app, browser) }
}
try {
  await run(false)
  await run(true)
} finally { profile.dispose() }
