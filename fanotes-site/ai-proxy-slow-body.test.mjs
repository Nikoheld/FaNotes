// A client that sends the AI request body too slowly is cut off and gives its slot back (it used to hold it for up
// to the server's 30 minute request timeout). Synthetic data only.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'

process.env.FANOTES_AI_BODY_TIMEOUT_MS = '200'
const { handleAiProxyRequest } = await import('./ai-proxy.mjs')

test('a trickled body is cut off after the body timeout and frees the slot', async () => {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    try { if (!(await handleAiProxyRequest(request, response, url))) { response.writeHead(404); response.end() } } catch { /* handled by the caller in production */ }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const socket = connect(server.address().port, '127.0.0.1')
    await new Promise((resolve) => socket.once('connect', resolve))
    socket.on('error', () => undefined)
    socket.write('POST /api/v1/ai/models HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"provider"')
    const closed = await Promise.race([
      new Promise((resolve) => socket.once('close', () => resolve(true))),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ])
    assert.equal(closed, true, 'the slow connection should be closed by the server')
    // The slot is free again: a fresh request is answered (400: no valid provider), not 429.
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/ai/models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(response.status, 400)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})
