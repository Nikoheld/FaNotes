'use strict'

// "Mit AI beantworten": selected text or handwriting (as a PNG) goes to the
// connected provider and a short answer comes back.

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const path = require('node:path')
const { askAi } = require('../electron/ai-provider.cjs')
const { ASK_LOCAL_CONTEXT_CHARS, ASK_MAX_CONTEXT_CHARS, ASK_MAX_IMAGE_BASE64, askContextExcerpt, buildAskPrompt, cleanAskAnswer, validateAskRequest } = require('../electron/aiAsk.mjs')

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const PNG_DATA = PNG.slice(PNG.indexOf(',') + 1)

const requests = []
const server = http.createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8')
  const body = text ? JSON.parse(text) : null
  requests.push({ method: request.method, url: request.url, body })
  const send = (value, status = 200) => { const data = JSON.stringify(value); response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }); response.end(data) }
  if (request.url === '/v1/chat/completions') return send({ choices: [{ message: { role: 'assistant', content: '<think>hmm</think>Die Antwort ist 42.' } }] })
  if (request.url === '/api/chat') return send({ message: { role: 'assistant', content: '```markdown\nPhotosynthese wandelt Licht in Zucker.\n```' } })
  if (request.url === '/session' && request.method === 'POST') return send({ id: 'ask' })
  if (request.url === '/session/ask/message') return send({ parts: [{ type: 'text', text: 'Kurz: ja.' }] })
  if (request.url === '/session/ask' && request.method === 'DELETE') return send(true)
  return send({ error: { message: 'not found' } }, 404)
})

;(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  // Shared validation and prompt.
  assert.throws(() => validateAskRequest({ text: ' ' }), /Text oder Handschrift/u)
  assert.throws(() => validateAskRequest({ imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }), /Bild/u)
  assert.throws(() => validateAskRequest({ imageDataUrl: `data:image/png;base64,${'A'.repeat(ASK_MAX_IMAGE_BASE64 + 4)}` }), /zu groß/u)
  assert.throws(() => validateAskRequest({ text: 'x'.repeat(12_001) }), /zu lang/u)

  // The whole document goes along as context; a long one keeps its start and the part around the selection.
  const doc = `# Aufgabenblatt Chemie\n\nAufgabe 3: Gib die Formel an.\n\n${'Füllsatz über Moleküle. '.repeat(4000)}\n\nWas ist die Summenformel von Glucose?\n\n${'Noch mehr Text danach. '.repeat(4000)}`
  const withContext = validateAskRequest({ text: 'Was ist die Summenformel von Glucose?', context: doc })
  assert.ok(withContext.context.length <= ASK_MAX_CONTEXT_CHARS, `context ${withContext.context.length}`)
  assert.match(withContext.context, /^# Aufgabenblatt Chemie/u)
  assert.match(withContext.context, /Summenformel von Glucose/u)
  assert.match(withContext.context, /\[…\]/u)
  const local = validateAskRequest({ text: 'Was ist die Summenformel von Glucose?', context: doc }, { contextChars: ASK_LOCAL_CONTEXT_CHARS })
  assert.ok(local.context.length <= ASK_LOCAL_CONTEXT_CHARS && local.context.includes('Summenformel von Glucose'))
  assert.equal(askContextExcerpt('kurz', 'kurz'), 'kurz')
  assert.equal(validateAskRequest({ text: 'Nur die Auswahl', context: 'Nur die Auswahl' }).context, '')
  const contextPrompt = buildAskPrompt(validateAskRequest({ text: 'Was ist x?', context: `Thema: Gleichungen. x + 2 = 5. ${'Mehr. '.repeat(20)}` }))
  assert.ok(contextPrompt.indexOf('DOKUMENT_START') < contextPrompt.indexOf('AUSWAHL_START'), 'document before the selection')
  assert.match(contextPrompt, /x \+ 2 = 5/u)
  const textRequest = validateAskRequest({ text: 'Was ist 6 · 7?', source: 'pdf', title: 'Mathe\nBlatt' })
  assert.equal(textRequest.title, 'Mathe Blatt')
  const prompt = buildAskPrompt(textRequest)
  assert.match(prompt, /aus einem PDF/u)
  assert.match(prompt, /AUSWAHL_START\nWas ist 6 · 7\?\nAUSWAHL_ENDE/u)
  assert.match(buildAskPrompt(validateAskRequest({ imageDataUrl: PNG, question: 'Stimmt das?' })), /Frage dazu: Stimmt das\?[\s\S]*beigefügten Bild/u)
  assert.equal(cleanAskAnswer('<think>x</think>\n```md\nHallo\n```'), 'Hallo')
  assert.throws(() => cleanAskAnswer('  '), /keine Antwort/u)

  // Local providers: LM Studio (OpenAI chat with image_url), Ollama (images[]), OpenCode (file part).
  const lm = await askAi({ connection: { provider: 'lmstudio', baseUrl, apiKey: '', model: 'vision' }, imageDataUrl: PNG, source: 'ink', title: 'Ink' })
  assert.equal(lm.answer, 'Die Antwort ist 42.')
  const lmBody = requests.find((entry) => entry.url === '/v1/chat/completions').body
  assert.equal(lmBody.messages[0].role, 'system')
  assert.deepEqual(lmBody.messages[1].content[1], { type: 'image_url', image_url: { url: PNG } })
  assert.ok(lmBody.max_tokens <= 1000, 'Antworten bleiben kurz.')

  const ollama = await askAi({ connection: { provider: 'ollama', baseUrl, apiKey: '', model: 'llava' }, text: 'Photosynthese', imageDataUrl: PNG })
  assert.equal(ollama.answer, 'Photosynthese wandelt Licht in Zucker.')
  const ollamaBody = requests.find((entry) => entry.url === '/api/chat').body
  assert.deepEqual(ollamaBody.messages[1].images, [PNG_DATA])
  assert.match(ollamaBody.messages[1].content, /Photosynthese/u)

  const openCode = await askAi({ connection: { provider: 'opencode', baseUrl, apiKey: 'pw', username: 'opencode', model: 'anthropic/claude' }, imageDataUrl: PNG })
  assert.equal(openCode.answer, 'Kurz: ja.')
  const openCodeBody = requests.find((entry) => entry.url === '/session/ask/message').body
  assert.equal(openCodeBody.tools.bash, false)
  assert.equal(openCodeBody.parts[1].type, 'file')
  assert.equal(openCodeBody.parts[1].url, PNG)
  assert.ok(requests.some((entry) => entry.url === '/session/ask' && entry.method === 'DELETE'), 'Die OpenCode-Sitzung wird gelöscht.')

  // Cloud providers: the picture goes where each API expects it.
  const nativeFetch = global.fetch
  const cloud = []
  global.fetch = async (url, options = {}) => {
    const address = String(url)
    const body = options.body ? JSON.parse(options.body) : null
    cloud.push({ address, body })
    let value = {}
    if (address.endsWith('/v1/messages')) value = { content: [{ type: 'text', text: 'Anthropic sagt 42.' }] }
    else if (address.includes('api.openai.com')) value = { output_text: 'OpenAI sagt 42.' }
    else if (address.includes('generativelanguage')) value = { candidates: [{ content: { parts: [{ text: 'Gemini sagt 42.' }] } }] }
    else if (address.includes('api.x.ai')) value = { output_text: 'Grok sagt 42.' }
    const text = JSON.stringify(value)
    return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) } })
  }
  try {
    const anthropic = await askAi({ connection: { provider: 'anthropic', baseUrl: '', apiKey: 'k', model: 'claude' }, imageDataUrl: PNG })
    assert.equal(anthropic.answer, 'Anthropic sagt 42.')
    const anthropicContent = cloud.at(-1).body.messages[0].content
    assert.deepEqual(anthropicContent[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_DATA } })
    assert.match(cloud.at(-1).body.system, /höchstens vier Sätze/u)

    assert.equal((await askAi({ connection: { provider: 'openai', baseUrl: '', apiKey: 'k', model: 'gpt' }, imageDataUrl: PNG })).answer, 'OpenAI sagt 42.')
    assert.deepEqual(cloud.at(-1).body.input[0].content[1], { type: 'input_image', image_url: PNG })
    assert.equal(cloud.at(-1).body.store, false)

    assert.equal((await askAi({ connection: { provider: 'gemini', baseUrl: '', apiKey: 'k', model: 'gemini' }, imageDataUrl: PNG })).answer, 'Gemini sagt 42.')
    assert.deepEqual(cloud.at(-1).body.contents[0].parts[0], { inline_data: { mime_type: 'image/png', data: PNG_DATA } })

    assert.equal((await askAi({ connection: { provider: 'grok', baseUrl: '', apiKey: 'k', model: 'grok' }, text: 'Hallo' })).answer, 'Grok sagt 42.')
    assert.equal(cloud.at(-1).body.input[1].content.includes('Hallo'), true)
  } finally {
    global.fetch = nativeFetch
  }
  await assert.rejects(() => askAi({ connection: { provider: 'anthropic', baseUrl: '', apiKey: 'k', model: '' }, text: 'x y' }), /AI-Modell/u)

  // Wiring: IPC, preload, web, and the app only mounts the feature when AI is connected.
  const root = path.resolve(__dirname, '..')
  const read = (file) => fs.readFile(path.join(root, file), 'utf8')
  const [main, preload, browserApi, app, board, proxy] = await Promise.all([
    read('electron/main.cjs'), read('electron/preload.cjs'), read('src/lib/browserApi.ts'), read('src/App.tsx'), read('src/components/DrawingBoard.tsx'),
    fs.readFile(path.resolve(root, '..', 'fanotes-site/ai-proxy.mjs'), 'utf8'),
  ])
  assert.match(main, /handle\(IPC\.aiAsk,[\s\S]*?askAi\(payload, hooks\)/u)
  assert.match(preload, /aiAsk: \(payload\) => invoke\(CHANNELS\.aiAsk, payload\)/u)
  assert.match(browserApi, /aiAsk: askBrowserAi/u)
  assert.match(app, /<AiActions settings=\{settings\} connected=\{aiAskConnected\}/u)
  assert.match(app, /const aiAskConnected = activeAiConnection\(settings\) !== null/u)
  assert.equal((board.match(/\{aiAskOn && <button/gu) ?? []).length, 1, 'Die Lasso-Auswahl bietet die AI-Frage an.')
  assert.match(proxy, /const image = askImage\(body\.image\)/u)

  const { askImage } = await import('../../fanotes-site/ai-proxy.mjs')
  assert.equal(askImage(undefined), null)
  assert.deepEqual(askImage({ mediaType: 'image/png', data: PNG_DATA }).dataUrl, PNG)
  assert.throws(() => askImage({ mediaType: 'image/gif', data: PNG_DATA }), /ungültig/u)
  assert.throws(() => askImage({ mediaType: 'image/png', data: 'A'.repeat(1_400_004) }), /zu groß/u)

  console.log('AI-Antwort-Prüfung erfolgreich: Text- und Handschrift-Fragen an LM Studio, Ollama, OpenCode, Anthropic, OpenAI, Gemini und Grok, Web-Proxy-Bild und Sichtbarkeit nur mit verbundener AI geprüft.')
})().finally(() => server.close()).catch((error) => { console.error(error); process.exitCode = 1 })
