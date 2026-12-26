// Real Electron check for the AI actions, against a fake LM Studio server (no real model, synthetic notes only):
//   - selecting text shows the small floating menu; the action streams in and is shown as a diff
//   - one hunk can be rejected, the rest accepted; the editor gets ONE transaction and the toast undo reverts it
//   - rejecting changes nothing; the hidden handwriting marker of the note survives every action
//   - a whole-note action from the keyboard shortcut and the menu search (flashcards) adds the picked cards under "Lernfragen"
//   - the model never sees the handwriting marker (it is replaced by a protected token)
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Screenshots go to FANOTES_AI_SHOTS.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`AI actions flow: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('AI actions flow: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }

const shots = process.env.FANOTES_AI_SHOTS || fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-actions-shots-'))
fs.mkdirSync(shots, { recursive: true })
const { ok, failed, count } = createReporter()

// ---- fake LM Studio ---------------------------------------------------------
const prompts = []
const answerFor = (user) => {
  const material = /<text>\n([\s\S]*?)\n<\/text>/u.exec(user)?.[1] ?? ''
  const task = /TASK: ([^\n]*)/u.exec(user)?.[1] ?? ''
  if (/flashcards/u.test(task)) return '{"cards":[{"q":"Was ist die Zelle?","a":"Die kleinste Einheit des Lebens."},{"q":"Was macht der Kern?","a":"Er enthält das Erbgut."}]}'
  if (/Fix spelling/u.test(task)) return material.replace('Zele', 'Zelle').replace('ein Tippfehler', 'einen Tippfehler')
  return material
}
const server = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', async () => {
    if (request.url?.startsWith('/api/v0/models') || request.url?.startsWith('/v1/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model', type: 'llm', state: 'loaded', max_context_length: 32768 }] }))
      return
    }
    if (request.url === '/v1/chat/completions') {
      const payload = JSON.parse(body)
      const user = String(payload.messages.at(-1)?.content ?? '')
      prompts.push({ system: String(payload.messages[0]?.content ?? ''), user })
      const reply = `<result>${answerFor(user)}</result>`
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (let at = 0; at < reply.length; at += 20) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(at, at + 20) } }] })}\n\n`)
        await sleep(15)
      }
      response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 20 } })}\n\n`)
      response.end('data: [DONE]\n\n')
      return
    }
    response.writeHead(404); response.end('{}')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

const NOTE = '# Bio\n\nDie Zele ist klein. Das ist ein Tippfehler.\n\nZweiter Absatz bleibt gleich.\n\n<!-- fanotes-ink:abc123 -->\n'
const profile = createProfile('ai-actions-flow-', { aiProvider: 'lmstudio', lmStudioBaseUrl: baseUrl, lmStudioModel: 'fake-model' })
fs.writeFileSync(path.join(profile.vault, 'Bio.md'), NOTE)
const LONG = `# Lang\n\n${Array.from({ length: 150 }, (_v, index) => `Absatz ${index + 1} der langen Notiz.`).join('\n\n')}\n`
fs.writeFileSync(path.join(profile.vault, 'Lang.md'), LONG)
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const editorText = () => page.locator('.cm-content').innerText()
  const disk = async () => { await sleep(2500); return fs.readFileSync(path.join(profile.vault, 'Bio.md'), 'utf8') }
  await page.locator('.file-tree__row', { hasText: 'Bio' }).first().click()
  await page.waitForSelector('.cm-content', { timeout: 30_000 })
  await sleep(800)

  // Every action besides Ask, Explain and Give solution is in the "More" list.
  const runFix = async () => {
    await page.locator('.ai-actions-pill button[aria-label="Mehr Aktionen"]').click()
    await page.locator('.ai-actions-menu [data-ai-action="fix"]').click()
  }
  const openMore = async () => {
    await page.locator('[data-ai-front="more"]').click()
    await page.waitForSelector('.ai-actions-menu [data-ai-action]', { timeout: 10_000 })
  }
  // Select the first paragraph line with the keyboard.
  const selectLine = async (needle) => {
    await page.locator('.cm-line', { hasText: needle }).first().click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
  }
  await selectLine('Die Zele')
  await until(async () => (await page.locator('.ai-actions-pill').count()) > 0, 'the floating menu shows for a selection')
  ok('selecting text shows the floating AI menu', true)
  await page.screenshot({ path: path.join(shots, '1-menu.png') })

  await runFix()
  await page.waitForSelector('.ai-actions-hunk', { timeout: 20_000 })
  await page.screenshot({ path: path.join(shots, '2-diff.png') })
  const hunks = await page.locator('.ai-actions-hunk').count()
  ok('the result is shown as separate changes to review', hunks === 2, hunks)
  ok('nothing is applied before review', (await editorText()).includes('Die Zele ist klein'))
  ok('the prompt has the output format and no handwriting marker', prompts.at(-1).system.includes('<result>') && !prompts.at(-1).user.includes('fanotes-ink'), JSON.stringify(prompts.at(-1)).slice(0, 600))

  // Reject the second change, accept the first.
  await page.locator('.ai-actions-hunk').nth(1).click()
  await page.screenshot({ path: path.join(shots, '3-one-rejected.png') })
  await page.locator('.ai-actions-card .ai-actions-primary').click()
  await until(async () => (await editorText()).includes('Die Zelle ist klein'), 'the accepted change is applied')
  let text = await editorText()
  ok('the rejected change stays as it was', text.includes('ein Tippfehler') && !text.includes('einen Tippfehler'), text)
  ok('the unrelated paragraph is untouched', text.includes('Zweiter Absatz bleibt gleich.'))
  ok('the card closes after applying', (await page.locator('.ai-actions-card').count()) === 0)

  // One undo step through the toast.
  await page.locator('.toast-action').click()
  await until(async () => (await editorText()).includes('Die Zele ist klein'), 'undo restores the text', 5_000)
  ok('one undo step reverts the whole action', true)

  // Rejecting changes nothing.
  await selectLine('Die Zele')
  await runFix()
  await page.waitForSelector('.ai-actions-hunk', { timeout: 20_000 })
  await page.locator('.ai-actions-card footer button', { hasText: 'Verwerfen' }).click()
  ok('rejecting leaves the note unchanged', (await editorText()).includes('Die Zele ist klein') && (await page.locator('.ai-actions-card').count()) === 0)

  // Whole note from the keyboard: flashcards, one card unticked.
  await page.locator('.cm-line', { hasText: 'Zweiter Absatz' }).first().click()
  await page.keyboard.press('Control+Shift+A')
  await page.waitForSelector('.ai-actions-menu input', { timeout: 10_000 })
  await page.screenshot({ path: path.join(shots, '4-menu.png') })
  await openMore()
  await page.keyboard.type('Karteikarten')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.ai-actions-picks', { timeout: 20_000 })
  await page.screenshot({ path: path.join(shots, '5-cards.png') })
  await page.locator('.ai-actions-picks input').nth(1).uncheck()
  await page.locator('.ai-actions-card .ai-actions-primary').click()
  await until(async () => (await editorText()).includes('Lernfragen'), 'the card is added')
  text = await editorText()
  ok('the picked flashcard was added under "Lernfragen"', text.includes('Was ist die Zelle?') && !text.includes('Was macht der Kern?'), text)

  // Scrolled far down a long note: the menu and the card must open inside the window.
  const inWindow = (selector) => page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { ok: rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth, top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: window.innerHeight }
  })
  await page.locator('.file-tree__row', { hasText: 'Lang' }).first().click()
  await page.locator('.cm-line', { hasText: 'der langen Notiz' }).first().waitFor({ timeout: 30_000 })
  await sleep(800)
  // The paper around the editor is what scrolls, not the editor itself.
  const scrollNote = async (to) => {
    await page.locator('.cm-content').first().evaluate((content, end) => {
      for (let node = content.parentElement; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 50 && /auto|scroll/u.test(getComputedStyle(node).overflowY)) { node.scrollTop = end ? node.scrollHeight : 0; return }
      }
    }, to === 'end')
    await sleep(700)
  }
  const scrollDown = () => scrollNote('end')
  await scrollDown()
  await page.locator('button[aria-label="AI-Aktionen öffnen"]').first().click()
  await page.waitForSelector('.ai-actions-menu', { timeout: 10_000 })
  await sleep(300)
  let box = await inWindow('.ai-actions-menu')
  await page.screenshot({ path: path.join(shots, '6-scrolled-menu.png') })
  ok('the toolbar button opens the menu inside the window when the note is scrolled down', box.ok, JSON.stringify(box))
  await page.keyboard.press('Escape')

  // A selection that is scrolled out of view, then the shortcut.
  await scrollNote('start')
  await selectLine('Absatz 1 der')
  await scrollDown()
  await page.keyboard.press('Control+Shift+A')
  await page.waitForSelector('.ai-actions-menu', { timeout: 10_000 })
  await sleep(300)
  box = await inWindow('.ai-actions-menu')
  ok('the menu stays inside the window when the selection is scrolled out of view', box.ok, JSON.stringify(box))
  await openMore()
  await page.keyboard.type('Rechtschreibung')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.ai-actions-card', { timeout: 20_000 })
  await sleep(800)
  box = await inWindow('.ai-actions-card')
  ok('the result card stays inside the window too', box.ok, JSON.stringify(box))
  await page.keyboard.press('Escape')

  const saved = await disk()
  ok('the handwriting marker survived every action', saved.includes('<!-- fanotes-ink:abc123 -->'))
  ok('the note on disk is not empty or shortened', saved.includes('Zweiter Absatz bleibt gleich.') && saved.length >= NOTE.length)
} catch (error) {
  ok(`flow completed (${String(error?.message ?? error).slice(0, 240)})`, false)
  console.log(app.output().slice(-800))
} finally {
  await stop(app, browser)
  server.close()
  profile.dispose()
}
console.log(`AI actions flow: ${count() - failed()}/${count()} passed; screenshots in ${shots}`)
process.exit(failed() === 0 ? 0 : 1)
