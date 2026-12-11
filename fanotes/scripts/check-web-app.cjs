'use strict'

const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const dist = path.join(root, 'dist')
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-web-check-'))
const profile = path.join(temporary, 'chromium')
const worksheetPath = path.join(temporary, 'arbeitsblatt.png')
const screenshotPath = path.join(temporary, 'fanotes-web.png')
const onboardingScreenshotPath = path.join(temporary, 'fanotes-web-onboarding.png')
const welcomeRepairScreenshotPath = path.join(temporary, 'fanotes-web-welcome-repair.png')
const backupScreenshotPath = path.join(temporary, 'fanotes-web-backup.png')
const externalUrl = process.env.FANOTES_WEB_URL?.trim() || ''
const backupEnrollmentCode = process.env.FANOTES_BACKUP_ENROLLMENT_CODE?.trim() || ''
const timeoutMs = 30_000
const mime = new Map([
  ['.css', 'text/css; charset=utf-8'], ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.webmanifest', 'application/manifest+json'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'], ['.ttf', 'font/ttf'],
])

fs.mkdirSync(profile, { recursive: true })
fs.copyFileSync(path.resolve(root, '..', 'fanotes-site', 'design-source', 'app-overview.png'), worksheetPath)
const analyticsEvents = []

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (url.pathname === '/api/v1/analytics/event' && request.method === 'POST') {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      try { analyticsEvents.push(JSON.parse(body).type) } catch {}
      response.writeHead(204, { 'Cache-Control': 'no-store' }).end()
    })
    return
  }
  if (url.pathname === '/notes') {
    response.writeHead(308, { Location: '/notes/' }).end()
    return
  }
  if (url.pathname === '/api/release') {
    const body = JSON.stringify({ version: '2.30.0', releasedAt: new Date().toISOString(), changes: [] })
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }).end(body)
    return
  }
  if (!url.pathname.startsWith('/notes/')) {
    response.writeHead(404).end()
    return
  }
  const relative = url.pathname === '/notes/' ? 'index.html' : decodeURIComponent(url.pathname.slice('/notes/'.length))
  const candidate = path.resolve(dist, relative)
  if (candidate !== dist && !candidate.startsWith(`${dist}${path.sep}`)) {
    response.writeHead(403).end()
    return
  }
  try {
    const data = fs.readFileSync(candidate)
    response.writeHead(200, { 'Content-Type': mime.get(path.extname(candidate)) || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-cache' })
    response.end(data)
  } catch {
    response.writeHead(404).end()
  }
})

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

// Chromium picks a free debugging port itself (--remote-debugging-port=0) and writes it to DevToolsActivePort in the
// profile: no port guessed from a random range that something else may hold (the old way timed out on CI, 2026-12-11).
// The deadline only bounds a browser that never comes up; its stderr is part of the error then.
async function connect(child, stderr) {
  const deadline = Date.now() + 90_000
  const activePort = path.join(profile, 'DevToolsActivePort')
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Chromium wurde mit Code ${child.exitCode} beendet: ${stderr().slice(-600)}`)
    try {
      const port = Number(fs.readFileSync(activePort, 'utf8').split('\n')[0])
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
    } catch {}
    await wait(40)
  }
  throw new Error(`Chromium-Debugging wurde nicht rechtzeitig verfügbar: ${stderr().slice(-600)}`)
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
    listeners.forEach((listener) => listener(message))
  })
  return {
    onEvent(listener) { listeners.add(listener) },
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify({ id, method, params }))
      })
    },
    async evaluate(expression) {
      const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
      return result.result?.value
    },
  }
}

// Page.reload resolves before the old document is gone. A readiness check in
// that gap still sees the previous app, and the next read then hits a blank
// document. Wait until the main frame actually commits the navigation.
async function reloadPage(cdp) {
  await new Promise((resolve, reject) => {
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error('Das Neuladen hat keine neue Seite geladen.')), timeoutMs)
    cdp.onEvent((message) => {
      if (message.method !== 'Page.frameNavigated') return
      if (message.params?.frame?.parentId) return
      finish()
    })
    cdp.send('Page.reload', { ignoreCache: true }).catch((error) => finish(error))
  })
}

// A full load opens the last note. The start page is not part of the shell.
async function leaveDashboard(cdp) {
  await waitFor(cdp, `!document.querySelector('.dashboard') && Boolean(document.querySelector('.sidebar, .markdown-editor, .file-tree__entry-button'))`, 'Die Notizseite')
}

async function waitFor(cdp, expression, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if (await cdp.evaluate(expression)) return
    } catch (error) {
      // Chromium can expose a page target a few milliseconds before the
      // navigation owns its default execution context. Treat that short
      // hand-over like any other not-yet-ready state instead of making the
      // production smoke test flaky.
      if (!/Cannot find default execution context|Execution context was destroyed|Inspected target navigated or closed/iu.test(String(error?.message || error))) throw error
    }
    await wait(60)
  }
  throw new Error(`${label} wurde nicht rechtzeitig verfügbar.`)
}

void (async () => {
  if (!fs.existsSync(path.join(dist, 'sw.js'))) throw new Error('Der Web-Build fehlt. Führe zuerst npm run build:web aus.')
  const ctcManifest = JSON.parse(fs.readFileSync(path.join(dist, 'ocr', 'manifest.json'), 'utf8'))
  if (ctcManifest.format !== 'fanotes-neural-handwriting-v3') throw new Error(`Das Web-CTC-Manifest ist veraltet: ${ctcManifest.format}`)
  if (ctcManifest.models?.web?.precision !== 'q8-dynamic') throw new Error('Die Web-App verwendet nicht das kompakte Q8-CTC-Modell.')
  if (ctcManifest.models.web.size >= ctcManifest.models.desktop.size * 0.4) throw new Error('Das Web-CTC-Modell ist nicht ausreichend komprimiert.')
  if (fs.statSync(path.join(dist, 'ocr', ctcManifest.models.web.file)).size !== ctcManifest.models.web.size) throw new Error('Die Q8-CTC-Modellgröße stimmt nicht mit dem Manifest überein.')
  const contextManifest = JSON.parse(fs.readFileSync(path.join(dist, 'ocr', 'fanotes-trocr-web', 'manifest.json'), 'utf8'))
  if (contextManifest.quantization !== 'q8-encoder-q8-decoder') throw new Error(`Das Web-Kontextmodell ist nicht vollständig Q8: ${contextManifest.quantization}`)
  const webContextBytes = contextManifest.assets.reduce((sum, asset) => sum + asset.size, 0)
  const desktopContextManifest = JSON.parse(fs.readFileSync(path.join(dist, 'ocr', 'fanotes-trocr', 'manifest.json'), 'utf8'))
  const desktopContextBytes = desktopContextManifest.assets.reduce((sum, asset) => sum + asset.size, 0)
  if (webContextBytes >= desktopContextBytes * 0.55) throw new Error('Das Web-Kontextmodell ist nicht ausreichend kompakt.')
  if (fs.existsSync(path.join(dist, 'native-ocr'))) throw new Error('Die native Desktop-ONNX-Laufzeit wurde versehentlich in die Web-App gepackt.')
  if (process.platform !== 'win32') {
    const privatePaths = []
    const verifyPublicBuildPermissions = (directory) => {
      const directoryMode = fs.statSync(directory).mode & 0o777
      if ((directoryMode & 0o055) !== 0o055) privatePaths.push(`${path.relative(dist, directory) || '.'} (${directoryMode.toString(8)})`)
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name)
        if (entry.isDirectory()) verifyPublicBuildPermissions(absolute)
        else if (entry.isFile()) {
          const mode = fs.statSync(absolute).mode & 0o777
          if ((mode & 0o044) !== 0o044) privatePaths.push(`${path.relative(dist, absolute)} (${mode.toString(8)})`)
        }
      }
    }
    verifyPublicBuildPermissions(dist)
    if (privatePaths.length) throw new Error(`Der Web-Build ist für den Produktionsdienst nicht lesbar: ${privatePaths.slice(0, 8).join(', ')}`)
  }
  if (!externalUrl) await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const targetUrl = externalUrl || `http://127.0.0.1:${server.address().port}/notes/`
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true })
  const chromium = spawn(process.env.FANOTES_CHROMIUM || '/usr/bin/chromium', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--lang=de-CH', '--accept-lang=de-CH,de',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', targetUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  let chromiumStderr = ''
  chromium.stderr.on('data', (chunk) => { chromiumStderr = (chromiumStderr + chunk).slice(-4000) })
  let socket
  try {
    socket = await connect(chromium, () => chromiumStderr)
    const cdp = createCdp(socket)
    const errors = []
    cdp.onEvent((message) => {
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text)
      if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') errors.push(message.params.entry.text + ' ' + (message.params.entry.url || ''))
    })
    await Promise.all([cdp.send('Runtime.enable'), cdp.send('Log.enable'), cdp.send('Page.enable'), cdp.send('Network.enable'), cdp.send('DOM.enable'), cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })])
    await waitFor(cdp, `Boolean(document.querySelector('.first-run')) && document.querySelectorAll('.first-run-profiles > button').length === 4 && document.querySelectorAll('.first-run-subjects > button').length === ${require('../electron/onboarding.cjs').STARTER_SUBJECTS.length} && Boolean(document.querySelector('.first-run-continue'))`, 'Die Einrichtung')
    const onboarding = await cdp.evaluate(`({
      purposes: document.querySelectorAll('.first-run-profiles > button').length,
      folders: document.querySelectorAll('.first-run-subjects > button').length,
      finish: document.querySelector('.first-run-continue')?.textContent || '',
    })`)
    if (onboarding.purposes !== 4 || onboarding.folders !== require('../electron/onboarding.cjs').STARTER_SUBJECTS.length || !onboarding.finish.includes('FaNotes einrichten')) throw new Error(`Das Onboarding ist unvollständig: ${JSON.stringify(onboarding)}`)
    await wait(850)
    const onboardingScreenshot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    fs.writeFileSync(onboardingScreenshotPath, Buffer.from(onboardingScreenshot.data, 'base64'))
    await cdp.evaluate(`document.querySelector('.first-run-continue').click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.app-shell') && document.querySelector('.markdown-editor .cm-content'))`, 'Der Web-Markdown-Editor')
    await waitFor(cdp, `navigator.serviceWorker.getRegistration('./').then((registration) => Boolean(registration?.active))`, 'Der Offline-Service-Worker')
    const manifest = await cdp.send('Page.getAppManifest')
    if (!manifest.url?.endsWith('/notes/manifest.webmanifest') || manifest.errors?.length) throw new Error(`Das PWA-Manifest ist ungültig: ${JSON.stringify(manifest.errors ?? manifest)}`)
    const installability = await cdp.send('Page.getInstallabilityErrors')
    if (installability.installabilityErrors?.length) throw new Error(`Die Web-App ist nicht installierbar: ${JSON.stringify(installability.installabilityErrors)}`)

    const noteCountBefore = await cdp.evaluate(`window.fanotes.getTree().then((entries) => {
      const count = (items) => items.reduce((total, entry) => total + (entry.kind === 'file' ? 1 : count(entry.children || [])), 0)
      return count(entries)
    })`)
    await cdp.evaluate(`document.querySelector('.sidebar-header button[aria-label="Neue Notiz"]').click()`)
    await waitFor(cdp, `document.querySelector('.note-tab.active')?.title?.endsWith('Unbenannte Notiz.md')`, 'Die über den sichtbaren Button erstellte Notiz')
    const visibleNoteCreation = await cdp.evaluate(`(async () => {
      const activePath = document.querySelector('.note-tab.active')?.title || ''
      const entries = await window.fanotes.getTree()
      const count = (items) => items.reduce((total, entry) => total + (entry.kind === 'file' ? 1 : count(entry.children || [])), 0)
      return {
        activePath,
        content: await window.fanotes.readFile(activePath),
        noteCount: count(entries),
        errors: [...document.querySelectorAll('.toast.error')].map((node) => node.textContent.trim()),
      }
    })()`)
    if (visibleNoteCreation.noteCount !== noteCountBefore + 1 || !visibleNoteCreation.content.startsWith('# Unbenannte Notiz') || visibleNoteCreation.errors.length) {
      throw new Error(`Notizerstellung über die Oberfläche fehlgeschlagen: ${JSON.stringify(visibleNoteCreation)}`)
    }

    await cdp.evaluate(`window.fanotes.writeFile('Willkommen.md', '# Willkommen bei FaNotes\\n\\n- Unter **Durchkritzel-Empfindlichkeit** stellst du von 0 bis 100 Prozent ein, wie gründlich du dafür kritzeln musst.\\n- Mit \`Strg+Z\` holst du eine versehentliche Löschung sofort zurück.\\n\\nDieser Abschnitt muss hell bleiben.\\n')`)
    await reloadPage(cdp)
    await waitFor(cdp, `Boolean(window.fanotes?.platform === 'web' && document.querySelector('.app-shell'))`, 'FaNotes nach der Welcome.md-Migration')
    await leaveDashboard(cdp)
    const welcomeRepair = await cdp.evaluate(`(async () => {
      const content = await window.fanotes.readFile('Willkommen.md')
      const welcomeButton = [...document.querySelectorAll('.file-tree__entry-button')].find((node) => node.textContent.includes('Willkommen'))
      welcomeButton?.click()
      await new Promise((resolve) => setTimeout(resolve, 250))
      const targetLine = [...document.querySelectorAll('.cm-line')].find((node) => node.textContent.includes('Strg+Z'))
      return {
        content,
        inlineCode: Boolean([...document.querySelectorAll('.cm-live-code')].find((node) => node.textContent.includes('Strg+Z'))),
        lineBackground: targetLine ? getComputedStyle(targetLine).backgroundColor : null,
      }
    })()`)
    if (!welcomeRepair.content.includes('**Strg+Z**') || welcomeRepair.content.includes('`Strg+Z`') || welcomeRepair.inlineCode || welcomeRepair.lineBackground === 'rgb(0, 0, 0)') {
      throw new Error(`Die bestehende Web-Willkommensnotiz wurde nicht vollständig repariert: ${JSON.stringify(welcomeRepair)}`)
    }
    const welcomeRepairScreenshot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    fs.writeFileSync(welcomeRepairScreenshotPath, Buffer.from(welcomeRepairScreenshot.data, 'base64'))

    const core = await cdp.evaluate(`(async () => {
      const created = await window.fanotes.createNote('Mathematik', 'Web Persistenz')
      await window.fanotes.writeFile(created.relativePath, '# Web Persistenz\\n\\nDas ist ein Tset.\\n\\nThis is an exampel.\\n\\nFormel: $x^2 + 2x + 1$\\n')
      const search = await window.fanotes.search('Persistenz')
      const drawingJson = JSON.stringify({ schemaVersion: 1, title: 'Web Tinte', updatedAt: new Date().toISOString(), strokes: [], searchTranscript: 'Integral Persistenz' })
      const drawing = await window.fanotes.saveDrawing({ title: 'Web Tinte', drawingJson })
      const loadedDrawing = await window.fanotes.readDrawing(drawing.id)
      return { platform: window.fanotes.platform, path: created.relativePath, content: await window.fanotes.readFile(created.relativePath), hits: search.length, transcript: JSON.parse(loadedDrawing.drawingJson).searchTranscript }
    })()`)
    if (core.platform !== 'web' || !core.content.includes('x^2') || core.hits < 1 || core.transcript !== 'Integral Persistenz') throw new Error(`Web-API-Prüfung fehlgeschlagen: ${JSON.stringify(core)}`)

    // The app keeps other persistent file inputs (image layers on PDF notes), so target the transient worksheet picker by its PDF accept list.
    const worksheetInputSelector = 'input[type=file][accept*=".pdf"]'
    await cdp.send('Runtime.evaluate', { expression: `window.__worksheetPromise = window.fanotes.importWorksheet().then((value) => window.__worksheet = value)`, awaitPromise: false })
    await waitFor(cdp, `Boolean(document.querySelector(${JSON.stringify(worksheetInputSelector)}))`, 'Die Arbeitsblatt-Dateiauswahl')
    const documentNode = await cdp.send('DOM.getDocument')
    const inputNode = await cdp.send('DOM.querySelector', { nodeId: documentNode.root.nodeId, selector: worksheetInputSelector })
    await cdp.send('DOM.setFileInputFiles', { nodeId: inputNode.nodeId, files: [worksheetPath] })
    await waitFor(cdp, `Boolean(window.__worksheet?.kind === 'image')`, 'Der echte Bildimport')
    const worksheet = await cdp.evaluate(`(async () => ({ source: await window.fanotes.readAssetDataUrl(window.__worksheet.sourceRelativePath), stored: (await window.fanotes.readWorksheet(window.__worksheet.id)).id === window.__worksheet.id }))()`)
    if (!worksheet.source.startsWith('blob:') || !worksheet.stored) throw new Error('Das importierte Arbeitsblatt wurde nicht dauerhaft gespeichert.')

    await reloadPage(cdp)
    await waitFor(cdp, `Boolean(window.fanotes?.platform === 'web' && document.querySelector('.app-shell'))`, 'FaNotes nach dem Neuladen')
    await leaveDashboard(cdp)
    const persisted = await cdp.evaluate(`window.fanotes.readFile('Mathematik/Web Persistenz.md')`)
    if (!persisted.includes('Web Persistenz')) throw new Error('Die IndexedDB-Persistenzprüfung ist fehlgeschlagen.')
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.file-tree__entry-button')].find((node) => node.textContent.includes('Mathematik')))`, 'Der Mathematik-Ordner im Dateibaum')
    await cdp.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('.file-tree__entry-button')]
      if (buttons.some((node) => node.textContent.includes('Web Persistenz'))) return
      buttons.find((node) => node.textContent.includes('Mathematik'))?.click()
    })()`)
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.file-tree__entry-button')].find((node) => node.textContent.includes('Web Persistenz')))`, 'Die persistierte Testnotiz im Dateibaum')
    await cdp.evaluate(`[...document.querySelectorAll('.file-tree__entry-button')].find((node) => node.textContent.includes('Web Persistenz'))?.click()`)
    await waitFor(cdp, `document.querySelectorAll('.cm-spelling-error').length === 2`, 'Die zweisprachige Web-Rechtschreibprüfung')
    const spelling = await cdp.evaluate(`(() => ({
      words: [...document.querySelectorAll('.cm-spelling-error')].map((node) => node.dataset.spellingWord).sort().join('|'),
      detected: document.querySelector('.markdown-editor .cm-editor')?.dataset.detectedLanguage,
    }))()`)
    if (spelling.words !== 'Tset|exampel' || spelling.detected !== 'mixed') throw new Error(`Die Web-Rechtschreibprüfung ist unvollständig: ${JSON.stringify(spelling)}`)

    const aiButtonBefore = await cdp.evaluate(`Boolean(document.querySelector('button[aria-label="AI-Aktionen öffnen"]'))`)
    if (aiButtonBefore) throw new Error('Die AI-Schaltfläche ist ohne verbundenen Anbieter sichtbar.')
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 10, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 10, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await waitFor(cdp, `document.querySelectorAll('.ai-provider-list button').length === 7`, 'Die sieben AI-Anbieter im Web')
    const aiProviders = await cdp.evaluate(`[...document.querySelectorAll('.ai-provider-list button strong')].map((node) => node.textContent).join('|')`)
    if (aiProviders !== 'LM Studio|Ollama|OpenAI|Gemini|Anthropic|Grok|OpenCode') throw new Error(`Die Web-AI-Anbieter sind unvollständig: ${aiProviders}`)
    await cdp.evaluate(`[...document.querySelectorAll('.ai-provider-list button')].find((button) => button.querySelector('strong')?.textContent === 'OpenAI').click()`)
    await waitFor(cdp, `Boolean([...document.querySelectorAll('.ai-privacy-note strong')].find((node) => node.textContent.includes('Nicht im Browser gespeichert')))`, 'Den flüchtigen Web-Schlüsselschutz')
    await cdp.evaluate(`(() => { const input = document.querySelector('.ai-secret-field input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'web-secret-test'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    await waitFor(cdp, `document.querySelector('.ai-secret-field input')?.value === 'web-secret-test'`, 'Die flüchtige AI-Schlüsseleingabe')
    await cdp.evaluate(`document.querySelector('.ai-panel header button[aria-label="Schließen"]').click()`)
    await waitFor(cdp, `!document.querySelector('.ai-panel')`, 'Das Schliessen des Web-AI-Bereichs')
    const aiButtonAfterSessionKey = await cdp.evaluate(`Boolean(document.querySelector('button[aria-label="AI-Aktionen öffnen"]'))`)
    if (aiButtonAfterSessionKey) throw new Error('Ein nicht gespeicherter Cloud-Schlüssel hat die AI-Schaltfläche eingeblendet.')
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 10, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 10, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await waitFor(cdp, `Boolean(document.querySelector('.ai-panel'))`, 'Das erneute Öffnen des Web-AI-Bereichs')
    const forgottenCloudKey = await cdp.evaluate(`document.querySelector('.ai-secret-field input')?.value === ''`)
    if (!forgottenCloudKey) throw new Error('Der Cloud-Schlüssel blieb unerwartet im Browser gespeichert.')
    await cdp.evaluate(`document.querySelector('.ai-panel header button[aria-label="Schließen"]').click()`)

    await cdp.evaluate(`document.querySelector('button[aria-label="Einstellungen öffnen"]').click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.settings-modal'))`, 'Die Web-Einstellungen')
    await cdp.evaluate(`[...document.querySelectorAll('.settings-nav nav button')].find((button) => button.textContent.includes('Dateien & Vault')).click()`)
    await waitFor(cdp, `Boolean(document.querySelector('.server-backup-card input#server-backup-enrollment'))`, 'Das optionale Server-Backup')
    const backupUi = await cdp.evaluate(`(async () => ({
      enabled: document.querySelector('.backup-state-badge')?.textContent,
      enrollmentType: document.querySelector('#server-backup-enrollment')?.type,
      recoveryType: document.querySelector('#server-backup-recovery')?.type,
      supported: (await window.fanotes.getServerBackupState()).supported,
    }))()`)
    if (backupUi.enabled !== 'Aus' || backupUi.enrollmentType !== 'password' || backupUi.recoveryType !== 'password' || !backupUi.supported) throw new Error(`Backup-Oberfläche ist nicht sicher initialisiert: ${JSON.stringify(backupUi)}`)
    await wait(350)
    const backupScreenshot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    fs.writeFileSync(backupScreenshotPath, Buffer.from(backupScreenshot.data, 'base64'))
    if (backupEnrollmentCode) {
      const activated = await cdp.evaluate(`(async () => {
        const state = await window.fanotes.enableServerBackup(${JSON.stringify(backupEnrollmentCode)})
        return { enabled: state.enabled, status: state.status, automatic: state.automatic, sizeBytes: state.sizeBytes, recoveryCodeValid: /^fanotes1_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(state.recoveryCode || '') }
      })()`)
      if (!activated.enabled || activated.status !== 'ready' || !activated.automatic || activated.sizeBytes <= 0 || !activated.recoveryCodeValid) throw new Error(`Produktives Browser-Backup ist nicht vollständig: ${JSON.stringify(activated)}`)
      const deleted = await cdp.evaluate(`window.fanotes.deleteServerBackup()`)
      if (deleted.enabled || deleted.status !== 'disabled') throw new Error('Der Browser-Testtresor konnte nicht vollständig gelöscht werden.')
    }
    await cdp.evaluate(`document.querySelector('.settings-content > header button').click()`)

    await waitFor(cdp, `caches.keys().then((keys) => keys.some((key) => key.startsWith('fanotes-web-')))`, 'Der versionsgebundene App-Cache')
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await reloadPage(cdp)
    await leaveDashboard(cdp)
    await waitFor(cdp, `Boolean(window.fanotes?.platform === 'web' && document.querySelector('.markdown-editor .cm-content'))`, 'Der vollständige Editor im Offline-Modus')
    const offlineContent = await cdp.evaluate(`window.fanotes.readFile('Mathematik/Web Persistenz.md')`)
    if (!offlineContent.includes('x^2')) throw new Error('Der Web-Vault war offline nicht verfügbar.')
    if (!externalUrl && !analyticsEvents.includes('web_app_open')) throw new Error('Der anonyme Web-App-Start wurde nicht aggregiert gemeldet.')

    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    fs.writeFileSync(screenshotPath, Buffer.from(screenshot.data, 'base64'))
    // The AI provider list probes the optional local LM Studio/Ollama servers, which are not running here.
    const relevantErrors = errors.filter((message) => message && !message.includes('ERR_INTERNET_DISCONNECTED') && !/ERR_CONNECTION_REFUSED http:\/\/(127\.0\.0\.1|localhost):(1234|11434)\//u.test(message))
    if (relevantErrors.length) throw new Error(`Browserfehler: ${relevantErrors.join(' | ')}`)
    console.log(`Web-Prüfung erfolgreich: Einrichtung mit Profil und Ordnern, dauerhafte Welcome.md-Reparatur, zweisprachige Rechtschreibung, sieben AI-Anbieter mit flüchtigen Cloud-Schlüsseln, Markdown, Suche, Zeichnungen, Bildimport, IndexedDB-Persistenz, optionales Server-Backup, PWA-Cache und Offline-Neustart. Screenshots: ${onboardingScreenshotPath}, ${welcomeRepairScreenshotPath}, ${backupScreenshotPath}, ${screenshotPath}`)
  } finally {
    socket?.close()
    chromium.kill('SIGTERM')
    if (!externalUrl) server.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
