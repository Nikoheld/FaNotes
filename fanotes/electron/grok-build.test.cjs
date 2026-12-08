'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const grok = require('./grok-build.cjs')

const jsonResponse = (data, { status = 200, headers = {} } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
})

const deviceReply = {
  device_code: 'device-code-123456',
  user_code: 'ABCD-EFGH',
  verification_uri: 'https://accounts.x.ai/device',
  interval: 1,
  expires_in: 600,
}

test('concurrent refreshes of the same session share one token request (refresh tokens rotate)', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    await new Promise((resolve) => setImmediate(resolve))
    return jsonResponse({ access_token: `access-${calls}`, refresh_token: `refresh-${calls}`, expires_in: 3600 })
  }
  const input = { refreshToken: 'refresh-token-0', accessToken: '', expiresAt: 0 }
  const [first, second] = await Promise.all([
    grok.refreshSession(input, fetchImpl),
    grok.refreshSession({ ...input }, fetchImpl),
  ])
  assert.equal(calls, 1)
  assert.equal(first.refreshToken, second.refreshToken)
  assert.equal(first.rotated, true)
  // A later refresh is a new request again.
  await grok.refreshSession(input, fetchImpl)
  assert.equal(calls, 2)
})

test('a still valid access token is returned without a network request', async () => {
  const session = await grok.refreshSession(
    { refreshToken: 'refresh-token-0', accessToken: 'access-token-0', expiresAt: 10 * 60 * 1000 + 1_000 },
    async () => { throw new Error('must not fetch') },
    () => 0,
  )
  assert.equal(session.rotated, false)
  assert.equal(session.accessToken, 'access-token-0')
})

test('a login survives transient network failures while polling for the device authorization', async () => {
  let polls = 0
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/oauth2/device/code')) return jsonResponse(deviceReply)
    polls += 1
    if (polls === 1) throw new Error('socket hang up')
    if (polls === 2) return jsonResponse('<html>502</html>', { status: 502 })
    if (polls === 3) return jsonResponse({ error: 'authorization_pending' }, { status: 400 })
    return jsonResponse({ access_token: 'access-token-1', refresh_token: 'refresh-token-1', expires_in: 3600 })
  }
  const login = grok.createLogin({ fetchImpl, sleep: async () => {} })
  assert.equal((await login.start()).status, 'pending')
  await login.whenSettled()
  assert.equal(login.status().status, 'ready')
  assert.equal(login.take().accessToken, 'access-token-1')
  assert.equal(login.status().status, 'idle')
})

test('a login gives up after repeated network failures instead of polling forever', async () => {
  let polls = 0
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/oauth2/device/code')) return jsonResponse(deviceReply)
    polls += 1
    throw new Error('offline')
  }
  const login = grok.createLogin({ fetchImpl, sleep: async () => {} })
  await login.start()
  await login.whenSettled()
  assert.equal(login.status().status, 'error')
  assert.ok(polls <= 10, `polled ${polls} times`)
})

test('an explicit denial ends the login at once', async () => {
  let polls = 0
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/oauth2/device/code')) return jsonResponse(deviceReply)
    polls += 1
    return jsonResponse({ error: 'access_denied' }, { status: 400 })
  }
  const login = grok.createLogin({ fetchImpl, sleep: async () => {} })
  await login.start()
  await login.whenSettled()
  assert.equal(polls, 1)
  assert.equal(login.status().status, 'error')
  assert.match(login.status().error, /abgelehnt/u)
})

test('login rejects verification pages outside x.ai / grok.com', async () => {
  const fetchImpl = async () => jsonResponse({ ...deviceReply, verification_uri: 'https://evil.example/device' })
  const login = grok.createLogin({ fetchImpl, sleep: async () => {} })
  await assert.rejects(() => login.start(), /unzulässig/u)
  const lookalike = async () => jsonResponse({ ...deviceReply, verification_uri: 'https://notx.ai/device' })
  await assert.rejects(() => grok.createLogin({ fetchImpl: lookalike }).start(), /unzulässig/u)
})

test('an oversized response body is read with a limit even without a Content-Length header', async () => {
  let consumed = 0
  const huge = {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: (async function* chunks() { for (let index = 0; index < 20; index += 1) { consumed += 1; yield Buffer.alloc(1024 * 1024, 0x61) } })(),
    text: async () => { throw new Error('must stream with a limit instead of buffering everything') },
  }
  const models = await grok.listGrokBuildModels('access-token-1', async () => huge)
  // the listing falls back to the default model when the answer is unusable
  assert.deepEqual(models.map((entry) => entry.key), ['grok-build'])
  assert.ok(consumed > 0 && consumed <= 9, `consumed ${consumed} MiB`)
})

test('completion maps the chat response and turns 401 into a re-login hint', async () => {
  const ok = await grok.completeGrokBuild({
    accessToken: 'access-token-1',
    model: 'grok-build',
    systemPrompt: 's',
    prompt: 'p',
    fetchImpl: async () => jsonResponse({ choices: [{ message: { content: [{ text: 'a' }, 'b'] } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }),
  })
  assert.equal(ok.markdown, 'a\n\nb')
  assert.deepEqual(ok.stats, { inputTokens: 3, outputTokens: 4 })
  await assert.rejects(() => grok.completeGrokBuild({
    accessToken: 'access-token-1',
    systemPrompt: 's',
    prompt: 'p',
    fetchImpl: async () => jsonResponse({ error: 'nope' }, { status: 401 }),
  }), /erneut an/u)
})
