'use strict'

require('./lib/test-run.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const executable = path.resolve(process.argv[2] || path.join(__dirname, '..', 'release', 'linux-unpacked', 'fanotes'))
const packageMetadata = require(path.join(__dirname, '..', 'package.json'))
const timeoutMs = Math.max(
  20_000,
  Math.min(120_000, Number(process.env.FANOTES_VISUAL_TIMEOUT_MS) || 45_000),
)
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-visual-check-'))
const output = path.join(temporary, 'screenshots')
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Visual-Vault')
const userData = path.join(configHome, 'FaNotes')

for (const directory of [output, vault, userData, runtime]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
fs.mkdirSync(path.join(vault, 'Mathematik'), { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(vault, 'Mathematik', 'Darstellung.md'), `# Visueller Systemtest

Normaler Fliesstext bleibt auf der Papierseite gut lesbar. **Fett**, *kursiv* und ~~durchgestrichen~~ werden live dargestellt.

Das ist ein Tset für die deutsche Rechtschreibprüfung.
This is an exampel for the English spell checker.

- [ ] Offene Aufgabe
- [x] Erledigte Aufgabe

Inline-Mathematik: $E = mc^2$

$$
\\int_0^5 x^2 \\, dx = \\frac{125}{3}
$$

<details open>
<summary>Einklappbarer Lerninhalt</summary>

Der Inhalt wird ohne Layoutsprung nachgeladen.

</details>

${Array.from({ length: 70 }, (_, index) => `Zusätzliche Prüfzeile ${index + 1}: Auswahl und Scrollen bleiben flüssig.`).join('\n\n')}
`)
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: {
    uiLanguage: 'de',
    experimentalFanoteFormat: false, autoCheckUpdates: false,
    autoDownloadUpdates: false,
    spellcheck: true,
    reduceMotion: true,
    experimentalHandwritingToText: true,
    experimentalHandwritingToTextSeenVersion: packageMetadata.version,
  },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

async function connect(port, child) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`FaNotes wurde zu früh mit Code ${child.exitCode} beendet.`)
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = pages.find((candidate) => candidate.type === 'page')
      if (page?.webSocketDebuggerUrl) {
        const socket = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((resolve, reject) => {
          socket.addEventListener('open', resolve, { once: true })
          socket.addEventListener('error', reject, { once: true })
        })
        return socket
      }
    } catch {
      // Chromium is still opening its debugging endpoint.
    }
    await wait(25)
  }
  throw new Error('FaNotes hat den Renderer nicht rechtzeitig gestartet.')
}

function createCdp(socket) {
  let sequence = 0
  const pending = new Map()
  const listeners = new Set()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id) {
      const callback = pending.get(message.id)
      if (!callback) return
      pending.delete(message.id)
      if (message.error) callback.reject(new Error(message.error.message))
      else callback.resolve(message.result)
      return
    }
    for (const listener of listeners) listener(message)
  })
  return {
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify({ id, method, params }))
      })
    },
    async evaluate(expression) {
      const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Renderer-Auswertung fehlgeschlagen.')
      return result.result?.value
    },
  }
}

async function waitFor(cdp, expression, description) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cdp.evaluate(expression)) return
    await wait(40)
  }
  throw new Error(`${description} wurde nicht rechtzeitig dargestellt.`)
}

async function capture(cdp, name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  fs.writeFileSync(path.join(output, `${name}.png`), Buffer.from(result.data, 'base64'))
}

void (async () => {
  if (process.platform !== 'linux') throw new Error('Der echte Rendering-Smoke-Test ist für den Linux-Build vorgesehen.')
  if (!fs.existsSync(executable)) throw new Error(`FaNotes-Programm nicht gefunden: ${executable}`)

  const port = 19_000 + Math.floor(Math.random() * 20_000)
  const child = spawn('xvfb-run', ['-a', executable, `--remote-debugging-port=${port}`], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000) })
  let socket
  try {
    try {
      socket = await connect(port, child)
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}${stderr ? `\n${stderr}` : ''}`)
    }
    const cdp = createCdp(socket)
    const rendererErrors = []
    cdp.onEvent((message) => {
      if (message.method === 'Runtime.exceptionThrown') rendererErrors.push(message.params?.exceptionDetails?.text || 'Unbekannte Renderer-Ausnahme')
      if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
        const entry = message.params.entry
        rendererErrors.push(`${entry.text}${entry.url ? ` (${entry.url})` : ''}`)
      }
    })
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1600, deviceScaleFactor: 1, mobile: false })
    await cdp.evaluate(`localStorage.setItem('fanotes.uiLanguage', 'de'); window.__fanotesReloadMark = 1; location.reload()`)

    // The shell opens on the last note. The mark is only on the document
    // that called reload, so the next checks run against the new page.
    await waitFor(cdp, `!window.__fanotesReloadMark && !document.querySelector('.dashboard') && Boolean(document.querySelector('.markdown-editor .cm-content'))`, 'Der Live-Editor')
    // The long note can open below the math and the misspelled lines. Keep the
    // top in view so those rendered lines exist for the checks below.
    const showNoteTop = `(() => {
      const editor = document.querySelector('.cm-editor')
      const view = editor?.cmView?.view || editor?.cmView
      if (view?.dispatch && view.state?.doc) view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true })
      const scroller = document.querySelector('.unified-note-view')
      if (scroller) scroller.scrollTop = 0
      return true
    })()`
    const topDeadline = Date.now() + timeoutMs
    let topReady = false
    while (Date.now() < topDeadline) {
      await cdp.evaluate(showNoteTop)
      topReady = await cdp.evaluate(`document.querySelectorAll('.katex').length >= 2 && Boolean(document.querySelector('.cm-live-details'))`)
      if (topReady) break
      await wait(200)
    }
    if (!topReady) {
      const snapshot = await cdp.evaluate(`(() => ({
        katex: document.querySelectorAll('.katex').length,
        details: Boolean(document.querySelector('.cm-live-details')),
        text: (document.querySelector('.markdown-editor .cm-content')?.innerText || '').slice(0, 700),
        viewport: { width: innerWidth, height: innerHeight },
        scroller: (() => {
          const node = document.querySelector('.unified-note-view')
          if (!node) return null
          return { top: node.scrollTop, height: node.clientHeight, scrollHeight: node.scrollHeight }
        })(),
        doc: (document.querySelector('.cm-editor')?.cmView?.view?.state?.doc?.toString?.() || '').slice(0, 400),
      }))()`)
      throw new Error(`Die mathematische Darstellung wurde nicht rechtzeitig dargestellt: ${JSON.stringify(snapshot)}`)
    }
    const spellingResources = await cdp.evaluate(`window.fanotes.loadSpellingResources()
      .then((resources) => ({ format: resources.manifest?.format, de: resources.de?.byteLength, en: resources.en?.byteLength }))
      .catch((error) => ({ error: error?.message || String(error) }))`)
    if (spellingResources.error || spellingResources.format !== 'fanotes-spelling-bloom-v2' || spellingResources.de < 400000 || spellingResources.en < 150000) {
      throw new Error(`Die eingebetteten Rechtschreibressourcen sind ungültig: ${JSON.stringify(spellingResources)}`)
    }
    const spellingDeadline = Date.now() + timeoutMs
    let spellingSnapshot = null
    while (Date.now() < spellingDeadline) {
      await cdp.evaluate(showNoteTop)
      spellingSnapshot = await cdp.evaluate(`(() => ({
        errors: [...document.querySelectorAll('.cm-spelling-error')].map((node) => node.dataset.spellingWord),
        detected: document.querySelector('.markdown-editor .cm-editor')?.dataset.detectedLanguage ?? null,
        spellcheck: document.querySelector('.markdown-editor .cm-content')?.getAttribute('spellcheck'),
        hasTset: (document.querySelector('.markdown-editor .cm-content')?.innerText || '').includes('Tset'),
        docHasTset: Boolean(document.querySelector('.cm-editor')?.cmView?.view?.state?.doc?.toString?.().includes('Tset')),
        text: (document.querySelector('.markdown-editor .cm-content')?.innerText || '').slice(0, 180),
      }))()`)
      if (spellingSnapshot?.errors?.includes('Tset') && spellingSnapshot?.errors?.includes('exampel')) break
      await wait(200)
    }
    if (!spellingSnapshot?.errors?.includes('Tset') || !spellingSnapshot?.errors?.includes('exampel')) {
      throw new Error(`Die zweisprachige Rechtschreibmarkierung wurde nicht rechtzeitig dargestellt: ${JSON.stringify(spellingSnapshot)}`)
    }
    const spelling = await cdp.evaluate(`(() => {
      const node = document.querySelector('.cm-spelling-error')
      const style = node ? getComputedStyle(node) : null
      const line = node?.closest('.cm-line')
      let shift = null
      if (node && line) {
        const wordRange = document.createRange()
        wordRange.selectNodeContents(node)
        const word = wordRange.getBoundingClientRect()
        const neighborNode = [...line.childNodes].find((child) => child !== node && child.textContent && child.textContent.trim())
        if (neighborNode) {
          const neighborRange = document.createRange()
          neighborRange.selectNodeContents(neighborNode)
          shift = Math.abs(word.top - neighborRange.getBoundingClientRect().top)
        }
      }
      return {
        words: [...document.querySelectorAll('.cm-spelling-error')].map((item) => item.dataset.spellingWord).sort(),
        languages: [...document.querySelectorAll('.cm-spelling-error')].map((item) => item.dataset.spellingLanguage).sort(),
        detected: document.querySelector('.markdown-editor .cm-editor')?.dataset.detectedLanguage,
        decoration: style?.textDecorationLine ?? null,
        wave: style?.backgroundImage ?? '',
        shift,
      }
    })()`)
    if (!spelling.words.includes('Tset') || !spelling.words.includes('exampel') || !spelling.languages.includes('de') || !spelling.languages.includes('en') || spelling.detected !== 'mixed' || spelling.decoration !== 'none' || !String(spelling.wave).includes('svg') || spelling.shift == null || spelling.shift > 0.75) {
      throw new Error(`Die automatische Rechtschreibprüfung ist visuell unvollständig: ${JSON.stringify(spelling)}`)
    }

    const dragStart = await cdp.evaluate(`(() => {
      const scroller = document.querySelector('.unified-note-view')
      const content = document.querySelector('.markdown-editor .cm-content')
      scroller.scrollTop = 0
      const bounds = scroller.getBoundingClientRect()
      const contentBounds = content.getBoundingClientRect()
      return {
        x: Math.min(contentBounds.right - 12, contentBounds.left + 100),
        y: Math.max(bounds.top + 20, contentBounds.top + 24),
        outsideBottom: bounds.bottom + 72,
      }
    })()`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragStart.x, y: dragStart.y, button: 'left', buttons: 1, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragStart.x, y: dragStart.outsideBottom, button: 'left', buttons: 1 })
    await wait(420)
    const selectionAutoScroll = await cdp.evaluate(`(() => {
      const scroller = document.querySelector('.unified-note-view')
      const selection = window.getSelection()
      return {
        scrollTop: scroller.scrollTop,
        selectedLength: selection?.toString().length ?? 0,
      }
    })()`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragStart.x, y: dragStart.outsideBottom, button: 'left', buttons: 0, clickCount: 1 })
    if (selectionAutoScroll.scrollTop < 24 || selectionAutoScroll.selectedLength < 8) {
      throw new Error(`Die Textauswahl scrollt am Seitenrand nicht automatisch weiter: ${JSON.stringify(selectionAutoScroll)}`)
    }
    const dragBack = await cdp.evaluate(`(() => {
      const scroller = document.querySelector('.unified-note-view')
      scroller.scrollTop = scroller.scrollHeight
      const bounds = scroller.getBoundingClientRect()
      window.__fanotesDragDebug = []
      for (const type of ['pointerdown', 'pointermove', 'mousedown', 'mousemove']) {
        window.addEventListener(type, (event) => window.__fanotesDragDebug.push({
          type,
          target: event.target?.className || event.target?.tagName,
          buttons: event.buttons,
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
        }), { capture: true, once: type.endsWith('down') })
      }
      return {
        x: bounds.left + 120,
        y: bounds.bottom - 24,
        outsideTop: bounds.top - 72,
        startTop: scroller.scrollTop,
        hit: document.elementFromPoint(bounds.left + 120, bounds.bottom - 24)?.className,
        bounds: { top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right },
      }
    })()`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragBack.x, y: dragBack.y, button: 'left', buttons: 1, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragBack.x, y: dragBack.outsideTop, button: 'left', buttons: 1 })
    await wait(420)
    const upwardState = await cdp.evaluate(`({
      top: document.querySelector('.unified-note-view').scrollTop,
      debug: window.__fanotesDragDebug,
    })`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragBack.x, y: dragBack.outsideTop, button: 'left', buttons: 0, clickCount: 1 })
    if (upwardState.top > dragBack.startTop - 24) {
      throw new Error(`Die Textauswahl scrollt am oberen Seitenrand nicht zurück: ${JSON.stringify({ upwardState, dragBack })}`)
    }
    await cdp.evaluate(`document.querySelector('.unified-note-view').scrollTop = 0`)

    const themes = ['dark', 'light', 'midnight', 'forest', 'aurora', 'sepia']
    for (const theme of themes) {
      await cdp.evaluate(`(() => {
        const shell = document.querySelector('.app-shell')
        for (const name of ${JSON.stringify(themes)}) shell.classList.remove('theme-' + name)
        shell.classList.add('theme-${theme}')
        return true
      })()`)
      await wait(80)
      await capture(cdp, `theme-${theme}`)
    }

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
    await wait(150)
    await cdp.evaluate(`document.querySelector('button[aria-label="Einstellungen öffnen"]').click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.settings-modal'))`, 'Das Einstellungsfenster')
    const settingsLayout = await cdp.evaluate(`(() => {
      const bounds = document.querySelector('.settings-modal').getBoundingClientRect()
      return { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom }
    })()`)
    if (settingsLayout.left < 0 || settingsLayout.top < 0 || settingsLayout.right > 1480 || settingsLayout.bottom > 940) {
      throw new Error(`Das Einstellungsfenster liegt ausserhalb des sichtbaren Bereichs: ${JSON.stringify(settingsLayout)}`)
    }
    const settingsNavigation = await cdp.evaluate(`(() => ({
      groups: [...document.querySelectorAll('.settings-nav-group')].map((node) => node.getAttribute('aria-label')),
      headers: document.querySelectorAll('.settings-nav-group > small, .settings-nav-group button small').length,
      sections: document.querySelectorAll('.settings-nav-group > button').length,
      searchPlaceholder: document.querySelector('.settings-search input')?.placeholder,
    }))()`)
    if (settingsNavigation.groups.join('|') !== 'Schreiben & Arbeitsbereich|Sync & Verbindungen|Konto & Daten|App' || settingsNavigation.headers !== 0 || settingsNavigation.sections !== 12 || settingsNavigation.searchPlaceholder !== 'Einstellungen suchen') {
      throw new Error(`Die neue Einstellungsnavigation ist unvollständig: ${JSON.stringify(settingsNavigation)}`)
    }
    await capture(cdp, 'settings')
    await cdp.evaluate(`document.querySelector('.settings-search input').focus()`)
    await cdp.send('Input.insertText', { text: 'Rechtschreibung' })
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.settings-search-results button')].find((button) => button.textContent.includes('Rechtschreibprüfung')))`, 'Die direkte Einstellungssuche')
    await cdp.evaluate(`[...document.querySelectorAll('.settings-search-results button')].find((button) => button.textContent.includes('Rechtschreibprüfung')).click()`)
    await waitFor(cdp, `document.querySelector('#settings-editor') && document.querySelector('.settings-nav-group button.active')?.textContent.includes('Editor')`, 'Den gesuchten Editor-Bereich')
    await cdp.evaluate(`document.querySelector('.settings-search input').select()`)
    await cdp.send('Input.insertText', { text: 'OneNote' })
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.settings-search-results button')].find((button) => button.textContent.includes('Microsoft OneNote')))`, 'Den OneNote-Import in der Einstellungssuche')
    await cdp.evaluate(`[...document.querySelectorAll('.settings-search-results button')].find((button) => button.textContent.includes('Microsoft OneNote')).click()`)
    await waitFor(cdp, `Boolean(document.querySelector('#settings-onenote .onenote-preservation-grid'))`, 'Die OneNote-Importeinstellungen')
    const oneNoteSettings = await cdp.evaluate(`(() => ({
      title: document.querySelector('#settings-onenote .setting-card-title span')?.textContent,
      formats: document.querySelector('#settings-onenote .onenote-import-actions strong')?.textContent,
      safety: [...document.querySelectorAll('#settings-onenote .onenote-preservation-grid small')].some((node) => node.textContent.includes('niemals ausführbar')),
    }))()`)
    if (oneNoteSettings.title !== 'Microsoft OneNote Import' || !oneNoteSettings.formats.includes('.onepkg') || !oneNoteSettings.safety) throw new Error(`Die OneNote-Einstellungen sind unvollständig: ${JSON.stringify(oneNoteSettings)}`)
    await capture(cdp, 'settings-onenote')
    // GlyphenWerk copies settings.theme, not a class painted onto the shell.
    await cdp.evaluate(`[...document.querySelectorAll('.settings-nav-group > button')].find((button) => button.querySelector('b')?.textContent === 'Darstellung')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.theme-grid'))`, 'Die Farbschema-Auswahl')
    await cdp.evaluate(`[...document.querySelectorAll('.theme-choice')].find((button) => button.querySelector('strong')?.textContent === 'Dunkel')?.click()`)
    await waitFor(cdp, `document.querySelector('.app-shell')?.classList.contains('theme-dark') && [...document.querySelectorAll('.theme-choice')].some((button) => button.classList.contains('active') && button.textContent.includes('Dunkel'))`, 'Das gewählte dunkle Farbschema')
    await cdp.evaluate(`document.querySelector('.settings-modal button[aria-label="Schließen"]').click()`)
    await waitFor(cdp, `!document.querySelector('.settings-modal')`, 'Das Schliessen des Einstellungsfensters')

    const aiButtonBefore = await cdp.evaluate(`Boolean(document.querySelector('button[aria-label="AI-Aktionen öffnen"]'))`)
    if (aiButtonBefore) throw new Error('Die AI-Schaltfläche ist ohne verbundenen Anbieter sichtbar.')
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 10, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 10, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await waitFor(cdp, `Boolean(document.querySelector('.ai-panel'))`, 'Der gemeinsame AI-Bereich')
    const aiPanel = await cdp.evaluate(`(() => {
      const panel = document.querySelector('.ai-panel')
      const bounds = panel.getBoundingClientRect()
      return {
        title: panel.querySelector('h2')?.textContent,
        providers: [...panel.querySelectorAll('.ai-provider-list button strong')].map((node) => node.textContent),
        selected: panel.querySelectorAll('.ai-provider-list button[aria-selected="true"]').length,
        bounds: { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom },
      }
    })()`)
    if (aiPanel.title !== 'AI' || aiPanel.providers.join('|') !== 'LM Studio|Ollama|OpenAI|Gemini|Anthropic|Grok|OpenCode' || aiPanel.selected !== 1 || aiPanel.bounds.left < 0 || aiPanel.bounds.top < 0 || aiPanel.bounds.right > 1480 || aiPanel.bounds.bottom > 940) {
      throw new Error(`Der AI-Bereich ist unvollständig oder verlässt das Fenster: ${JSON.stringify(aiPanel)}`)
    }
    await cdp.evaluate(`[...document.querySelectorAll('.ai-provider-list button')].find((button) => button.textContent.includes('OpenCode'))?.click()`)
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.ai-privacy-note strong')].find((node) => node.textContent.includes('Sicherer Vorschau-Modus')))`, 'Die OpenCode-Sicherheitsanzeige')
    await capture(cdp, 'ai-providers')
    await cdp.evaluate(`document.querySelector('.ai-panel header button[aria-label="Schließen"]').click()`)
    await waitFor(cdp, `!document.querySelector('.ai-panel')`, 'Das Schliessen des AI-Bereichs')

    await cdp.evaluate(`document.querySelector('.toolbar-button.menu-trigger')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.editor-more-menu'))`, 'Das gruppierte Notizmenü')
    const noteMenu = await cdp.evaluate(`(() => {
      const menu = document.querySelector('.editor-more-menu')
      const bounds = menu.getBoundingClientRect()
      return {
        buttons: menu.querySelectorAll(':scope > button').length,
        labels: [...menu.querySelectorAll('.editor-menu-label')].map((node) => node.textContent.trim()),
        title: menu.getAttribute('aria-label'),
        bounds: { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom },
      }
    })()`)
    if (noteMenu.buttons !== 12 || noteMenu.title !== 'Weitere Notizaktionen' || noteMenu.labels.join('|') !== 'Ansicht|Schreiben|Datei' || noteMenu.bounds.left < 0 || noteMenu.bounds.top < 0 || noteMenu.bounds.right > 1480 || noteMenu.bounds.bottom > 940) {
      throw new Error(`Das neue Notizmenü ist unvollständig oder verlässt das Fenster: ${JSON.stringify(noteMenu)}`)
    }
    await capture(cdp, 'note-menu')
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor(cdp, `!document.querySelector('.editor-more-menu')`, 'Das Schliessen des Notizmenüs')

    const activeTreeRow = await cdp.evaluate(`(() => {
      const bounds = document.querySelector('.file-tree__item.is-active .file-tree__row').getBoundingClientRect()
      return { x: bounds.left + bounds.width * .5, y: bounds.top + bounds.height * .5 }
    })()`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: activeTreeRow.x, y: activeTreeRow.y, button: 'right', buttons: 2, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: activeTreeRow.x, y: activeTreeRow.y, button: 'right', buttons: 0, clickCount: 1 })
    await waitFor(cdp, `Boolean(document.querySelector('.file-tree__context-menu .file-tree__menu-head'))`, 'Das gruppierte Datei-Kontextmenü')
    const fileMenu = await cdp.evaluate(`(() => ({
      title: document.querySelector('.file-tree__menu-head strong')?.textContent,
      type: document.querySelector('.file-tree__menu-head small')?.textContent,
      labels: [...document.querySelectorAll('.file-tree__context-menu .file-tree__menu-label')].map((node) => node.textContent.trim()),
      buttons: document.querySelectorAll('.file-tree__context-menu > button').length,
    }))()`)
    if (fileMenu.title !== 'Darstellung' || fileMenu.type !== 'Notiz' || fileMenu.labels.join('|') !== 'Öffnen|Kopieren|Teilen|Verwalten' || fileMenu.buttons !== 7) {
      throw new Error(`Das Datei-Kontextmenü ist nicht klar gruppiert: ${JSON.stringify(fileMenu)}`)
    }
    await capture(cdp, 'file-menu')
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor(cdp, `!document.querySelector('.file-tree__context-menu')`, 'Das Schliessen des Datei-Kontextmenüs')

    await cdp.evaluate(`document.querySelector('.sidebar > .sidebar-search input').focus()`)
    await waitFor(cdp, `Boolean(document.querySelector('.search-panel input:focus'))`, 'Die direkt schreibbare Vault-Suche')
    await cdp.send('Input.insertText', { text: 'Darstellung' })
    await waitFor(cdp, `document.querySelectorAll('.search-results > button').length >= 1`, 'Ein Suchergebnis aus Text und Dateinamen')
    const searchExperience = await cdp.evaluate(`(() => ({
      query: document.querySelector('.search-panel input').value,
      summary: document.querySelector('.search-summary').textContent,
      sidebarQuery: document.querySelector('.sidebar > .sidebar-search input')?.value,
    }))()`)
    if (searchExperience.query !== 'Darstellung' || searchExperience.sidebarQuery !== 'Darstellung' || !searchExperience.summary.includes('Treffer')) {
      throw new Error(`Die direkte Vault-Suche ist nicht synchron: ${JSON.stringify(searchExperience)}`)
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor(cdp, `!document.querySelector('.search-panel')`, 'Das Schliessen der Suche mit Escape')

    await cdp.evaluate(`document.querySelector('.mode-switch button[aria-label="Stift"]').click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-drawing-board.is-inline.is-input-active .lw-tablet-canvas'))`, 'Die Stiftebene')
    await waitFor(cdp, `Boolean(document.querySelector('.editor-toolbar.is-ink #fanotes-ink-toolbar-slot .lw-draw-toolbar.is-docked-chrome'))`, 'Die Stiftwerkzeuge in der oberen Leiste')
    await waitFor(cdp, `Boolean(document.querySelector('#fanotes-ink-toolbar-slot button[title="GlyphenWerk öffnen"]'))`, 'Der optionale GlyphenWerk-Knopf ohne persönliches Training')
    const inkLayout = await cdp.evaluate(`(() => {
      const chrome = document.querySelector('.editor-toolbar').getBoundingClientRect()
      const toolbar = document.querySelector('#fanotes-ink-toolbar-slot .lw-draw-toolbar').getBoundingClientRect()
      return {
        chrome: { left: chrome.left, top: chrome.top, right: chrome.right, bottom: chrome.bottom },
        toolbar: { left: toolbar.left, top: toolbar.top, right: toolbar.right, bottom: toolbar.bottom },
      }
    })()`)
    if (inkLayout.toolbar.left < 0 || inkLayout.toolbar.right > 1480 || inkLayout.toolbar.top < 0) {
      throw new Error(`Die Stiftwerkzeuge verlassen den sichtbaren Bereich: ${JSON.stringify(inkLayout)}`)
    }
    if (inkLayout.toolbar.top + 1 < inkLayout.chrome.top || inkLayout.toolbar.bottom - 1 > inkLayout.chrome.bottom) {
      throw new Error(`Die Stiftwerkzeuge sitzen nicht in der oberen Leiste: ${JSON.stringify(inkLayout)}`)
    }
    await capture(cdp, 'pen-layer')

    await cdp.evaluate(`[...document.querySelectorAll('.lw-draw-toolbar button')].find((button) => button.title?.startsWith('Marker:'))?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-art-studio-button'))`, 'Die Marker-Leiste')
    await cdp.evaluate(`document.querySelector('.lw-art-studio-button')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-drawing-board.is-art-mode') && document.querySelector('.lw-art-studio'))`, 'Das Zeichenstudio')
    const artStudio = await cdp.evaluate(`(() => {
      const panel = document.querySelector('.lw-art-studio').getBoundingClientRect()
      return {
        tabs: document.querySelectorAll('.lw-art-studio-tabs > button').length,
        brushes: document.querySelectorAll('.lw-art-brushes > button').length,
        colors: document.querySelectorAll('.lw-art-solid-colors > button').length,
        specialInks: document.querySelectorAll('.lw-art-special-inks > button').length,
        symbols: document.querySelectorAll('.lw-art-symbols > button').length,
        symbolCategories: document.querySelectorAll('.lw-art-symbol-categories > button').length,
        bounds: { left: panel.left, top: panel.top, right: panel.right, bottom: panel.bottom },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        conversionActionsVisible: [...document.querySelectorAll('.lw-draw-footer button')].some((button) => button.textContent.includes('konvertieren')),
      }
    })()`)
    if (artStudio.tabs !== 3 || artStudio.brushes !== 8 || artStudio.colors !== 0 || artStudio.specialInks !== 0 || artStudio.symbols !== 0 || artStudio.symbolCategories !== 0 || artStudio.conversionActionsVisible) {
      throw new Error(`Das Zeichenstudio ist unvollständig oder mit Handschriftaktionen vermischt: ${JSON.stringify(artStudio)}`)
    }
    if (artStudio.bounds.left < 0 || artStudio.bounds.top < 0 || artStudio.bounds.right > artStudio.viewport.width + 1 || artStudio.bounds.bottom > artStudio.viewport.height + 1) {
      throw new Error(`Das Zeichenstudio verlässt das Fenster: ${JSON.stringify(artStudio)}`)
    }
    await cdp.evaluate(`[...document.querySelectorAll('.lw-art-brushes > button')].find((button) => button.title?.startsWith('Spray:'))?.click()`)
    await cdp.evaluate(`document.querySelector('.lw-art-studio-tabs > button[aria-controls="lw-art-colors-panel"]')?.click()`)
    await waitFor(cdp, `document.querySelectorAll('.lw-art-solid-colors > button').length >= 14 && document.querySelectorAll('.lw-art-special-inks > button').length === 7 && document.querySelectorAll('.lw-art-studio-body > [role="tabpanel"]').length === 1`, 'Den übersichtlichen Farbbereich')
    await cdp.evaluate(`[...document.querySelectorAll('.lw-art-special-inks > button')].find((button) => button.textContent.includes('Aurora'))?.click()`)
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.lw-art-special-inks > button[aria-pressed="true"]')].some((button) => button.textContent.includes('Aurora')))`, 'Aurora-Spezialtinte')
    await cdp.evaluate(`document.querySelector('.lw-art-studio button[aria-label="Zeichenstudio einklappen"]')?.click()`)
    await waitFor(cdp, `!document.querySelector('.lw-art-studio')`, 'Das Einklappen des Zeichenstudios vor dem Zeichnen')
    const artCanvas = await cdp.evaluate(`(() => {
      const canvas = document.querySelector('.lw-tablet-canvas-live.tool-art')
      const bounds = canvas.getBoundingClientRect()
      const left = Math.max(bounds.left, 8)
      const top = Math.max(bounds.top, 8)
      const right = Math.min(bounds.right, window.innerWidth - 8)
      const bottom = Math.min(bounds.bottom, window.innerHeight - 8)
      const width = right - left
      const height = bottom - top
      const start = { x: left + width * .22, y: top + height * .57 }
      const hit = document.elementFromPoint(start.x, start.y)
      return {
        left, top, width, height,
        hit: hit ? (hit.tagName + '.' + String(hit.className)).slice(0, 160) : null,
      }
    })()`)
    if (artCanvas.width < 40 || artCanvas.height < 40) {
      throw new Error(`Die Zeichenfläche ist nicht sichtbar: ${JSON.stringify(artCanvas)}`)
    }
    if (!/lw-tablet-canvas|lw-canvas-surface/u.test(artCanvas.hit || '')) {
      throw new Error(`Der Kunststrich würde nicht die Zeichenfläche treffen: ${JSON.stringify(artCanvas)}`)
    }
    const artStart = { x: artCanvas.left + artCanvas.width * .22, y: artCanvas.top + artCanvas.height * .57 }
    const artEnd = { x: artCanvas.left + artCanvas.width * .66, y: artCanvas.top + artCanvas.height * .66 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: artStart.x, y: artStart.y, button: 'left', buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 14; step += 1) {
      const progress = step / 14
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: artStart.x + (artEnd.x - artStart.x) * progress,
        y: artStart.y + (artEnd.y - artStart.y) * progress + Math.sin(progress * Math.PI * 2) * 18,
        button: 'left',
        buttons: 1,
      })
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: artEnd.x, y: artEnd.y, button: 'left', buttons: 0, clickCount: 1 })
    await waitFor(cdp, `window.fanotes.listDrawings().then((items) => items.length > 0)`, 'Ein gezeichneter Kunststrich')
    await waitFor(cdp, `window.fanotes.listDrawings().then((items) => items.length > 0)`, 'Die automatische Speicherung der Zeichnung')
    const savedArt = await cdp.evaluate(`(async () => {
      const drawings = await window.fanotes.listDrawings()
      const loaded = await window.fanotes.readDrawing(drawings[0].id)
      const document = JSON.parse(loaded.drawingJson)
      const stroke = document.strokes.at(-1)
      return {
        purpose: stroke?.purpose,
        brush: stroke?.brush,
        colorEffect: stroke?.colorEffect,
        opacity: stroke?.opacity,
        textureSeed: stroke?.textureSeed,
        transcript: document.searchTranscript,
      }
    })()`)
    if (savedArt.purpose !== 'art' || savedArt.brush !== 'spray' || savedArt.colorEffect !== 'aurora' || savedArt.opacity !== 1 || !Number.isSafeInteger(savedArt.textureSeed) || savedArt.transcript) {
      throw new Error(`Der Kunststrich wurde nicht stabil und getrennt von der Handschrifterkennung gespeichert: ${JSON.stringify(savedArt)}`)
    }
    await cdp.evaluate(`document.querySelector('.lw-art-studio-button')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-art-studio'))`, 'Das erneute Öffnen des Zeichenstudios')
    await cdp.evaluate(`document.querySelector('.lw-art-studio-tabs > button[aria-controls="lw-art-symbols-panel"]')?.click()`)
    await waitFor(cdp, `document.querySelectorAll('.lw-art-symbols > button').length === 25 && document.querySelectorAll('.lw-art-symbol-categories > button').length === 4 && document.querySelectorAll('.lw-art-studio-body > [role="tabpanel"]').length === 1`, 'Den übersichtlichen Piktogrammbereich')
    await cdp.evaluate(`document.querySelector('button[title="Stern einfügen"]')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('input[aria-label="Piktogrammdrehung"]'))`, 'Die Einstellungen des Stern-Piktogramms')
    await cdp.evaluate(`(() => {
      const rotation = document.querySelector('input[aria-label="Piktogrammdrehung"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(rotation, '35')
      rotation.dispatchEvent(new Event('input', { bubbles: true }))
      rotation.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await waitFor(cdp, `document.querySelector('input[aria-label="Piktogrammdrehung"]')?.value === '35'`, 'Die Drehung des Stern-Piktogramms')
    await waitFor(cdp, `Boolean(document.querySelector('.lw-tablet-canvas-live.tool-stamp') && document.querySelector('button[title="Stern einfügen"][aria-pressed="true"]'))`, 'Das direkte Stern-Piktogrammwerkzeug')
    await cdp.evaluate(`document.querySelector('.lw-art-studio button[aria-label="Zeichenstudio einklappen"]')?.click()`)
    await waitFor(cdp, `!document.querySelector('.lw-art-studio')`, 'Das Einklappen der Piktogrammbibliothek')
    const symbolPoint = { x: artCanvas.left + artCanvas.width * .76, y: artCanvas.top + artCanvas.height * .68 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: symbolPoint.x, y: symbolPoint.y, button: 'left', buttons: 1, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: symbolPoint.x, y: symbolPoint.y, button: 'left', buttons: 0, clickCount: 1 })
    await waitFor(cdp, `window.fanotes.listDrawings().then(async (items) => {
      const loaded = await window.fanotes.readDrawing(items[0].id)
      return JSON.parse(loaded.drawingJson).strokes.at(-1)?.symbolId === 'star'
    })`, 'Die automatische Speicherung des Stern-Piktogramms')
    const savedSymbol = await cdp.evaluate(`(async () => {
      const drawings = await window.fanotes.listDrawings()
      const loaded = await window.fanotes.readDrawing(drawings[0].id)
      const document = JSON.parse(loaded.drawingJson)
      const stroke = document.strokes.at(-1)
      return {
        purpose: stroke?.purpose,
        symbolId: stroke?.symbolId,
        symbolRotation: stroke?.symbolRotation,
        baseWidth: stroke?.baseWidth,
        points: stroke?.points?.length,
        transcript: document.searchTranscript,
      }
    })()`)
    if (savedSymbol.purpose !== 'art' || savedSymbol.symbolId !== 'star' || savedSymbol.symbolRotation !== 35 || savedSymbol.baseWidth !== 72 || savedSymbol.points !== 1 || savedSymbol.transcript) {
      throw new Error(`Das Piktogramm wurde nicht korrekt platziert oder gespeichert: ${JSON.stringify(savedSymbol)}`)
    }
    await cdp.evaluate(`document.querySelector('.lw-art-studio-button')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-art-studio'))`, 'Das erneute Öffnen der Piktogrammbibliothek')
    await capture(cdp, 'drawing-studio')
    await cdp.evaluate(`[...document.querySelectorAll('.lw-draw-toolbar button')].find((button) => button.title?.startsWith('Handschrift schreiben'))?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-drawing-board.is-writing-mode')) && !document.querySelector('.lw-art-studio')`, 'Die Rückkehr zum Handschriftmodus')
    const handwritingCanvas = await cdp.evaluate(`(() => {
      const bounds = document.querySelector('.lw-tablet-canvas-live.tool-pen').getBoundingClientRect()
      const left = Math.max(bounds.left, 8)
      const top = Math.max(bounds.top, 8)
      const right = Math.min(bounds.right, window.innerWidth - 8)
      const bottom = Math.min(bounds.bottom, window.innerHeight - 8)
      return { left, top, width: right - left, height: bottom - top }
    })()`)
    const handX = handwritingCanvas.left + handwritingCanvas.width * .46
    const handTop = handwritingCanvas.top + handwritingCanvas.height * .28
    const handBottom = handwritingCanvas.top + handwritingCanvas.height * .39
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handX, y: handTop, button: 'left', buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 8; step += 1) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: handX,
        y: handTop + (handBottom - handTop) * step / 8,
        button: 'left',
        buttons: 1,
      })
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handX, y: handBottom, button: 'left', buttons: 0, clickCount: 1 })
    await cdp.evaluate(`document.querySelector('#fanotes-ink-toolbar-slot .lw-convert-action')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.lw-conversion-panel .lw-model-dot.is-ready'))`, 'Das erst bei Bedarf geladene Handschriftmodell')
    await waitFor(cdp, `Boolean(document.querySelector('.lw-conversion-panel textarea'))`, 'Die Handschriftkonvertierung nach dem Lazy-Load')
    await cdp.evaluate(`document.querySelector('.lw-conversion-head button[aria-label="Konvertierung schließen"]')?.click()`)
    await cdp.evaluate(`document.querySelector('.mode-switch button[aria-label="Tastatur"]').click()`)

    await cdp.evaluate(`(() => {
      const shell = document.querySelector('.app-shell')
      for (const name of ${JSON.stringify(['dark', 'light', 'midnight', 'forest', 'aurora', 'sepia'])}) shell.classList.remove('theme-' + name)
      shell.classList.add('theme-dark')
      return true
    })()`)
    await cdp.evaluate(`document.querySelector('button[aria-label="Zusätzliche Werkzeuge ausklappen"]')?.click()`)
    await waitFor(cdp, `Boolean(document.querySelector('button[title="GlyphenWerk"]'))`, 'GlyphenWerk unter Weitere Werkzeuge')
    await cdp.evaluate(`document.querySelector('button[title="GlyphenWerk"]').click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.glyphenwerk-frame'))`, 'Der GlyphenWerk-Arbeitsbereich')
    await waitFor(cdp, `Boolean(document.querySelector('.hand-teach-text')?.textContent.trim()) && getComputedStyle(document.querySelector('.glyphenwerk-frame')).display === 'none'`, 'Das Lehren mit ganzen Zeilen als Startansicht')
    await capture(cdp, 'glyphenwerk-teach')
    await cdp.evaluate(`[...document.querySelectorAll('.glyphenwerk-sidebar-nav button')].find((button) => button.textContent.includes('Training')).click()`)
    await waitFor(cdp, `!document.querySelector('.hand-teach') && Boolean(document.querySelector('.glyphenwerk-frame').contentDocument?.querySelector('#root .panel'))`, 'Der eingebettete GlyphenWerk-Renderer')
    await waitFor(cdp, `document.querySelector('.glyphenwerk-frame').contentDocument?.documentElement?.dataset.fanotesTheme === 'dark'`, 'Die GlyphenWerk-Theme-Brücke')
    const glyphenWerkAppearance = await cdp.evaluate(`(() => {
      const host = document.querySelector('.app-shell')
      const child = document.querySelector('.glyphenwerk-frame').contentDocument
      return {
        theme: child.documentElement.dataset.fanotesTheme,
        hostPanel: getComputedStyle(host).getPropertyValue('--panel').trim(),
        childPanel: child.documentElement.style.getPropertyValue('--fanotes-panel').trim(),
        hostAccent: getComputedStyle(host).getPropertyValue('--accent').trim(),
        childAccent: child.documentElement.style.getPropertyValue('--fanotes-accent').trim(),
        childPanelBackground: getComputedStyle(child.querySelector('.panel')).backgroundColor,
      }
    })()`)
    if (
      glyphenWerkAppearance.theme !== 'dark'
      || glyphenWerkAppearance.childPanel !== glyphenWerkAppearance.hostPanel
      || glyphenWerkAppearance.childAccent !== glyphenWerkAppearance.hostAccent
      || glyphenWerkAppearance.childPanelBackground === 'rgba(0, 0, 0, 0)'
    ) throw new Error(`GlyphenWerk hat das FaNotes-Theme nicht vollständig übernommen: ${JSON.stringify(glyphenWerkAppearance)}`)
    await cdp.evaluate(`[...document.querySelectorAll('.glyphenwerk-sidebar-nav button')].find((button) => button.textContent.includes('Erkennung testen')).click()`)
    await waitFor(cdp, `document.querySelector('.glyphenwerk-frame').contentDocument?.querySelector('.automatic-mode-pill')?.textContent.includes('Text & Mathematik aktiv')`, 'Die gemeinsame GlyphenWerk-Erkennung')
    const glyphenWerkRecognitionUi = await cdp.evaluate(`(() => {
      const child = document.querySelector('.glyphenwerk-frame').contentDocument
      return {
        title: child.querySelector('h1')?.textContent.trim(),
        automatic: Boolean(child.querySelector('.automatic-mode-pill')),
        manualSwitch: Boolean(child.querySelector('.recognition-mode-switch')),
      }
    })()`)
    if (glyphenWerkRecognitionUi.title !== 'Text & Mathematik testen' || !glyphenWerkRecognitionUi.automatic || glyphenWerkRecognitionUi.manualSwitch) {
      throw new Error(`GlyphenWerk verwendet noch keine gemeinsame Text-/Mathematik-Oberfläche: ${JSON.stringify(glyphenWerkRecognitionUi)}`)
    }
    const glyphenWerkCanvas = await cdp.evaluate(`(() => {
      const frame = document.querySelector('.glyphenwerk-frame').getBoundingClientRect()
      const canvas = document.querySelector('.glyphenwerk-frame').contentDocument.querySelector('.drawing-canvas').getBoundingClientRect()
      return { left: frame.left + canvas.left, top: frame.top + canvas.top, width: canvas.width, height: canvas.height }
    })()`)
    const drawGlyphenWerkStroke = async (fromX, fromY, toX, toY) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromX, y: fromY, button: 'left', buttons: 1, clickCount: 1 })
      for (let index = 1; index <= 8; index += 1) {
        const progress = index / 8
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: fromX + (toX - fromX) * progress,
          y: fromY + (toY - fromY) * progress,
          button: 'left',
          buttons: 1,
        })
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, button: 'left', buttons: 0, clickCount: 1 })
    }
    const fractionCenter = glyphenWerkCanvas.left + glyphenWerkCanvas.width * .44
    await drawGlyphenWerkStroke(
      fractionCenter,
      glyphenWerkCanvas.top + glyphenWerkCanvas.height * .2,
      fractionCenter,
      glyphenWerkCanvas.top + glyphenWerkCanvas.height * .38,
    )
    await drawGlyphenWerkStroke(
      fractionCenter,
      glyphenWerkCanvas.top + glyphenWerkCanvas.height * .59,
      fractionCenter,
      glyphenWerkCanvas.top + glyphenWerkCanvas.height * .79,
    )
    await drawGlyphenWerkStroke(
      glyphenWerkCanvas.left + glyphenWerkCanvas.width * .31,
      glyphenWerkCanvas.top + glyphenWerkCanvas.height * .49,
      glyphenWerkCanvas.left + glyphenWerkCanvas.width * .57,
      glyphenWerkCanvas.top + glyphenWerkCanvas.height * .49,
    )
    await waitFor(cdp, `document.querySelector('.glyphenwerk-frame').contentDocument?.querySelector('.automatic-mode-pill.is-math')?.textContent.includes('Mathematik erkannt')`, 'Die automatische Mathematikerkennung in GlyphenWerk')
    await wait(120)
    await capture(cdp, 'glyphenwerk')
    await cdp.evaluate(`document.querySelector('.glyphenwerk-close').click()`)
    await waitFor(cdp, `!document.querySelector('.glyphenwerk-workspace')`, 'Das Schliessen von GlyphenWerk')

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 940, height: 640, deviceScaleFactor: 1, mobile: false })
    await wait(100)
    const layout = await cdp.evaluate(`(() => {
      const rect = (selector) => {
        const node = document.querySelector(selector)
        if (!node) return null
        const bounds = node.getBoundingClientRect()
        return { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom, width: bounds.width, height: bounds.height }
      }
      const required = ['.app-shell', '.ribbon', '.sidebar', '.workspace', '.editor-toolbar', '.unified-paper', '.app-body']
      const rectangles = Object.fromEntries(required.map((selector) => [selector, rect(selector)]))
      return {
        viewport: { width: innerWidth, height: innerHeight },
        pageOverflowX: document.documentElement.scrollWidth > innerWidth + 1,
        pageOverflowY: document.documentElement.scrollHeight > innerHeight + 1,
        rectangles,
        statusBar: Boolean(document.querySelector('footer.statusbar, .note-meta-bar')),
        rawMathVisible: [...document.querySelectorAll('.cm-live-math-inline, .cm-live-math-block')].some((node) => !node.querySelector('.katex')),
      }
    })()`)
    const missing = Object.entries(layout.rectangles).filter(([, bounds]) => !bounds || bounds.width < 1 || bounds.height < 1).map(([selector]) => selector)
    if (missing.length) throw new Error(`Unsichtbare Kernbereiche bei 940 × 640: ${missing.join(', ')}`)
    if (layout.pageOverflowX || layout.pageOverflowY) throw new Error(`Unerwartetes Seiten-Overflow bei 940 × 640: ${JSON.stringify(layout)}`)
    if (layout.rawMathVisible) throw new Error('Mindestens eine sichtbare Formel blieb als unformatierter Quelltext stehen.')
    if (layout.statusBar) throw new Error('Die Notizseite darf keine Tag-Zeile und keine Statusleiste mehr zeigen.')
    const shell = layout.rectangles['.app-shell']
    const body = layout.rectangles['.app-body']
    if (Math.abs(shell.bottom - layout.viewport.height) > 1 || Math.abs(body.bottom - layout.viewport.height) > 1) throw new Error('Der Notizbereich füllt das Fenster unter der oberen Leiste nicht.')
    await capture(cdp, 'responsive-940x640')

    await cdp.evaluate(`document.querySelector('.tabs-menu').click()`)
    await waitFor(cdp, `document.querySelectorAll('.note-tab').length === 2`, 'Das Öffnen eines zweiten Tabs')
    const tabBeforeCycle = await cdp.evaluate(`document.querySelector('.note-tab.active')?.title`)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await waitFor(cdp, `document.querySelector('.note-tab.active')?.title !== ${JSON.stringify(tabBeforeCycle)}`, 'Der Tabwechsel mit Strg+Tab')
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await waitFor(cdp, `document.querySelectorAll('.note-tab').length === 1`, 'Das Schliessen nur des aktiven Tabs mit Strg+W')

    if (rendererErrors.length) throw new Error(`Renderer-Fehler: ${rendererErrors.join(' | ')}`)
    console.log(`Renderingprüfung erfolgreich: ${themes.length} Themes, zweisprachige Rechtschreibung, AI-Provider, Suche, Tabs, Mathematik, Klappbereich, Einstellungen, Stift- und Zeichenmodus, GlyphenWerk und 940 × 640.`)
    console.log(`Screenshots: ${output}`)
    await cdp.evaluate('window.fanotes.requestClose()')
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), wait(1000)])
  } finally {
    socket?.close()
    if (child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  }
})().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error))
  console.error(`Fehler-Screenshots und Testdaten bleiben zur Diagnose erhalten: ${temporary}`)
  process.exitCode = 1
})
