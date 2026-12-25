// ── TEMPORARY, remove once fanotes-site/sync-api.mjs does this itself (PR #2252) ──
// What this page needs from the server and FaNotes adds: `fanote` and `exactBase` in GET /changes, and
// `X-FaNotes-Exact-Base: 1` on an upload (409 `stale` for any base but the current revision, also over a deleted
// entry). Until it is on main, the test servers of this app add it here, on top of the real sync API; the state is
// the one it reports on GET /formats/fanote, a path the page itself never asks for. Used by
// test/helpers/syncServer.ts and e2e/server.mjs only.
/** The server's own answer on `path`, asked with the caller's session. */
const ask = async (request, path) => {
  const headers = Object.fromEntries(['authorization', 'x-fanotes-account', 'x-fanotes-client'].flatMap((name) => (request.headers[name] ? [[name, request.headers[name]]] : [])))
  const answer = await fetch(`http://127.0.0.1:${request.socket.localPort}/api/v1/sync${path}`, { headers })
  return answer.ok ? answer.json() : null
}

/** The revision the file has now, also when it is deleted; 0 for a file that never was. */
const revisionOf = async (request, id) => {
  const headers = Object.fromEntries(['authorization', 'x-fanotes-account', 'x-fanotes-client'].flatMap((name) => (request.headers[name] ? [[name, request.headers[name]]] : [])))
  const answer = await fetch(`http://127.0.0.1:${request.socket.localPort}/api/v1/sync/files/${id}`, { headers })
  await answer.arrayBuffer()
  if (answer.status === 404) return 0
  return answer.ok ? Number(answer.headers.get('X-FaNotes-Revision')) : null
}

export const withFanoteState = (handleSyncRequest) => async (request, response, url) => {
  const file = /^\/api\/v1\/sync\/files\/([a-f0-9]{64})$/u.exec(url.pathname)
  if (request.method === 'PUT' && file && request.headers['x-fanotes-exact-base'] === '1') {
    const revision = await revisionOf(request, file[1])
    if (revision !== null && revision !== Number(request.headers['if-match'])) {
      request.resume()
      response.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'stale', reason: 'stale' }))
      return true
    }
  }
  if (request.method !== 'GET' || url.pathname !== '/api/v1/sync/changes') return handleSyncRequest(request, response, url)
  const { state, epoch } = (await ask(request, '/formats/fanote')) ?? {}
  const writeHead = response.writeHead.bind(response)
  const end = response.end.bind(response)
  let status = 200
  let headers = {}
  response.writeHead = (code, given = {}) => { status = code; headers = given; return response }
  response.end = (payload) => {
    let text = payload
    if (status === 200 && state) {
      const body = JSON.parse(payload)
      body.fanote ??= { state, epoch }
      body.exactBase ??= true
      text = JSON.stringify(body)
      headers = { ...headers, 'Content-Length': Buffer.byteLength(text) }
    }
    writeHead(status, headers)
    return end(text)
  }
  return handleSyncRequest(request, response, url)
}
