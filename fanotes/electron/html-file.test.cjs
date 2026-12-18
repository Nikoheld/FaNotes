'use strict'

// html-file.cjs: the byte caps of "Einmal laden" hold while a body streams in (also without Content-Length), and an
// "Open with" file outside the vault is checked (missing, link, FIFO, too large) before anything is asked or read.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { fetchHtmlRemote, inspectLaunchFile, readLaunchFile } = require('./html-file.cjs')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

async function withServer(handler, body) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return await body(`http://127.0.0.1:${server.address().port}`)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
}

test('Einmal laden: a body without Content-Length is cut off at the cap and the request is aborted', async () => {
  const limits = { maxItems: 8, maxBytes: 64 * 1024, totalBytes: 1024 * 1024, timeoutMs: 5000 }
  let sent = 0
  let aborted = false
  await withServer((request, response) => {
    if (request.url === '/small.png') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(PNG); return }
    if (request.url === '/style.css') { response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }); response.end('h1{color:red}'); return }
    // Chunked, no Content-Length, endless until the client goes away.
    response.writeHead(200, { 'content-type': 'image/png' })
    const chunk = Buffer.alloc(16 * 1024, 1)
    const pump = () => {
      while (!response.destroyed && sent < 64 * 1024 * 1024) {
        sent += chunk.length
        if (!response.write(chunk)) { response.once('drain', pump); return }
      }
      response.end()
    }
    response.on('close', () => { aborted = sent < 64 * 1024 * 1024 })
    pump()
  }, async (origin) => {
    const results = await fetchHtmlRemote([
      { url: `${origin}/endless.png`, kind: 'image' },
      { url: `${origin}/small.png`, kind: 'image' },
      { url: `${origin}/style.css`, kind: 'css' },
      { url: 'file:///etc/passwd', kind: 'image' },
      { url: `http://user:pw@127.0.0.1:1/x.png`, kind: 'image' },
    ], { fetch, limits, checkUrl: async () => {} })
    assert.deepEqual(results.map((item) => item.ok), [false, true, true, false, false])
    assert.equal(results[1].dataUrl, `data:image/png;base64,${PNG.toString('base64')}`)
    assert.equal(results[2].css, 'h1{color:red}')
    for (let wait = 0; wait < 50 && !aborted; wait += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(aborted, 'the endless response was abandoned')
    assert.ok(sent < 8 * 1024 * 1024, `the client stopped reading early (${sent} bytes sent)`)
  })
})

test('Einmal laden: a declared Content-Length over the cap, a wrong type and the total cap are refused', async () => {
  const limits = { maxItems: 8, maxBytes: 4096, totalBytes: 6000, timeoutMs: 5000 }
  await withServer((request, response) => {
    if (request.url === '/declared.png') { response.writeHead(200, { 'content-type': 'image/png', 'content-length': '100000' }); response.end(); return }
    if (request.url === '/page.png') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<p>x</p>'); return }
    response.writeHead(200, { 'content-type': 'image/png' })
    response.end(Buffer.alloc(3500, 2))
  }, async (origin) => {
    const results = await fetchHtmlRemote([
      { url: `${origin}/declared.png`, kind: 'image' },
      { url: `${origin}/page.png`, kind: 'image' },
      { url: `${origin}/a.png`, kind: 'image' },
      { url: `${origin}/b.png`, kind: 'image' },
    ], { fetch, limits, checkUrl: async () => {} })
    assert.deepEqual(results.map((item) => item.ok), [false, false, true, false], 'the second 3500-byte picture would pass the 6000-byte total')
  })
})

test('Open with: missing files, links, FIFOs and large files are refused before any question; a page reads', async () => {
  const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'html-launch-'))
  try {
    const page = path.join(directory, 'Seite.html')
    fs.writeFileSync(page, '<p>ok</p>')
    assert.deepEqual(await inspectLaunchFile(page, 1024), { ok: true, size: 9 })
    assert.equal((await readLaunchFile(page, 1024)).toString(), '<p>ok</p>')
    assert.deepEqual(await inspectLaunchFile(path.join(directory, 'fehlt.html'), 1024), { ok: false, reason: 'missing' })
    const big = path.join(directory, 'Gross.html')
    fs.writeFileSync(big, '')
    fs.truncateSync(big, 17 * 1024 * 1024)
    assert.deepEqual(await inspectLaunchFile(big, 16 * 1024 * 1024), { ok: false, reason: 'too-large' })
    await assert.rejects(readLaunchFile(big, 16 * 1024 * 1024), { code: 'TOO_LARGE' })
    const link = path.join(directory, 'Link.html')
    fs.symlinkSync(page, link)
    assert.deepEqual(await inspectLaunchFile(link, 1024), { ok: false, reason: 'not-a-file' })
    await assert.rejects(readLaunchFile(link, 1024), (error) => ['ELOOP', 'EMLINK'].includes(error.code))
    assert.deepEqual(await inspectLaunchFile(directory, 1024), { ok: false, reason: 'not-a-file' })
    if (process.platform !== 'win32' && spawnSync('mkfifo', [path.join(directory, 'Fifo.html')]).status === 0) {
      const fifo = path.join(directory, 'Fifo.html')
      assert.deepEqual(await inspectLaunchFile(fifo, 1024), { ok: false, reason: 'not-a-file' })
      // Opened without a writer it must not block (O_NONBLOCK) and is refused as not a regular file.
      await assert.rejects(readLaunchFile(fifo, 1024), { code: 'NOT_A_FILE' })
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
