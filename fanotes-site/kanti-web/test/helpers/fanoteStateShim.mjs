// ── TEMPORARY, remove once fanotes-site/sync-api.mjs answers `fanote.state` in GET /changes itself ──
// FaNotes adds that field (PR #2252). Until it is on main, the test servers of this app add it here: the state is the one the
// sync API reports on GET /formats/fanote, a path the page itself never asks for. Used by test/helpers/syncServer.ts
// and e2e/server.mjs only.
export const withFanoteState = (handleSyncRequest) => async (request, response, url) => {
  if (request.method !== 'GET' || url.pathname !== '/api/v1/sync/changes') return handleSyncRequest(request, response, url)
  const { authorization = '', 'x-fanotes-account': account = '' } = request.headers
  const asked = await fetch(`http://127.0.0.1:${request.socket.localPort}/api/v1/sync/formats/fanote`, { headers: { Authorization: authorization, 'X-FaNotes-Account': account } })
  const { state, epoch } = asked.ok ? await asked.json() : {}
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
      text = JSON.stringify(body)
      headers = { ...headers, 'Content-Length': Buffer.byteLength(text) }
    }
    writeHead(status, headers)
    return end(text)
  }
  return handleSyncRequest(request, response, url)
}
