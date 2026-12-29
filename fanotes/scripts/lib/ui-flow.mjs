// Shared start of the checks named check-ui-*-electron.mjs: the desktop app with a small made-up vault.
// Needs `vite build`, xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop, until } from './desktop-flow.mjs'

/** Runs `run` with the app open; `files` are written into the vault before it starts. Ends the process. */
export const uiFlow = async (label, files, run, settings = {}) => {
  const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
  const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
    : !xvfb ? 'no xvfb-run'
      : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
        : !fs.existsSync(electronBinary) ? 'no electron' : ''
  if (skipReason) { console.log(`${label}: skipped (${skipReason})`); process.exit(77) }
  try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log(`${label}: skipped (no playwright-core)`); process.exit(77) }
  const { ok, failed, count } = createReporter()
  setTimeout(() => { console.error(`${label}: timed out`); process.exit(1) }, 300_000).unref()

  const profile = createProfile('ui-flow-', { diagnosticsEnabled: false, ...settings })
  const file = (name) => path.join(profile.vault, name)
  const write = (name, text) => { fs.mkdirSync(path.dirname(file(name)), { recursive: true }); fs.writeFileSync(file(name), text) }
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) write(`${name}.md`, `# ${name}\n\nEin Satz in ${name}.\n`)
  for (const [name, text] of Object.entries(files)) write(name, text)

  const app = launch(profile)
  let browser = null
  const step = async (name, action) => { try { await action() } catch (error) { ok(name, false, String(error).split('\n')[0]) } }
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    page.setDefaultTimeout(12_000)
    await sleep(1500)
    const row = (name) => page.locator(`.file-tree__entry-button[data-path="${name}.md"]`)
    const editorText = () => page.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '')
    const endOf = async () => { await page.locator('.cm-content').click(); await page.keyboard.press('Control+End') }
    await run({ page, vault: profile.vault, file, ok, step, row, editorText, endOf })
    await quit(app, page)
  } catch (error) {
    console.error(error)
    ok(`${label} ran`, false, String(error).slice(0, 300))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
  console.log(`${label}: ${count() - failed()}/${count()} passed`)
  process.exit(failed() ? 1 : 0)
}
