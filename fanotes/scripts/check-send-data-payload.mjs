import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const { buildSendDataPayload, linuxHyprlandRuntimeContext, scrubSendDataLog } = await server.ssrLoadModule('/src/lib/sendData.ts')

const runOnce = () => {
  const disabled = buildSendDataPayload({
    enabled: false,
    logs: [{ at: 1, kind: 'app', message: 'start' }],
    nutzerdaten: { version: '2026.8.50', platform: 'linux' },
    linux: { env: { XDG_CURRENT_DESKTOP: 'Hyprland' } },
  })
  assert.equal(disabled.send, false)

  const linux = linuxHyprlandRuntimeContext({
    platform: 'linux',
    ozone: 'x11',
    hyprlandZeroScaling: true,
    env: {
      XDG_CURRENT_DESKTOP: 'Hyprland',
      XDG_SESSION_TYPE: 'wayland',
      HYPRLAND_INSTANCE_SIGNATURE: 'instance-1',
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-1',
      ELECTRON_OZONE_PLATFORM_HINT: 'x11',
    },
  })
  assert.equal(linux.hyprland, true)
  assert.equal(linux.ozone, 'x11')
  assert.notEqual(linux.desktop.toLowerCase(), 'linux')
  assert.match(linux.desktop, /Hyprland/i)

  const live = buildSendDataPayload({
    enabled: true,
    logs: [{ at: 1, kind: 'app', message: 'session-start' }],
    nutzerdaten: {
      version: '2026.8.50',
      platform: 'linux',
      theme: 'dark',
      hasOpenNote: true,
    },
    linux,
    now: 1_700_000_000_000,
  })
  assert.equal(live.send, true)
  assert.ok(live.send)
  if (!live.send) throw new Error('expected send')
  assert.equal(live.payload.kind, 'send-data')
  assert.equal(live.payload.logs[0].message, 'session-start')
  assert.equal(live.payload.nutzerdaten.version, '2026.8.50')
  assert.equal(live.payload.nutzerdaten.hasOpenNote, true)
  assert.equal(live.payload.linux.hyprland, true)
  assert.equal(live.payload.linux.ozone, 'x11')
  assert.equal(live.payload.linux.hyprlandZeroScaling, true)
  assert.notEqual(live.payload.linux.platform + live.payload.linux.desktop, 'linux')

  return {
    disabled: disabled.send,
    hyprland: live.payload.linux.hyprland,
    ozone: live.payload.linux.ozone,
    logs: live.payload.logs.length,
  }
}

{
  const { errorLocation } = await server.ssrLoadModule('/src/lib/fileErrors.ts')
  assert.equal(errorLocation('file:///opt/FaNotes/resources/app.asar/dist/assets/index-ab12.js?x=1', 77), 'index-ab12.js:77')
  assert.equal(errorLocation('https://evil.example/a b.html', 1), undefined)
  assert.equal(errorLocation(undefined, 1), undefined)
}

{
  const scrubbed = scrubSendDataLog({ at: 1, kind: 'error', noteId: '/home/anna/Notizen/Scheidung.md', message: "Error invoking remote method 'fanotes:write-file': Error: EACCES: permission denied, open '/home/anna/Notizen/.Scheidung.md.1.2'", where: 'index-abc123.js:42' })
  assert.doesNotMatch(JSON.stringify(scrubbed), /anna|Scheidung|Notizen|fanotes:write-file/u, 'no path, note name or channel leaves the device')
  assert.match(scrubbed.message, /EACCES/u, 'the generic error stays')
  assert.match(scrubbed.noteId, /^n-[0-9a-f]{12}$/u)
  {
    // N1-AD10: the id is keyed with a random salt; it is not the unkeyed djb2 of the path, and another salt gives another id.
    const djb2 = (value) => { let hash = 5381; for (let i = 0; i < value.length; i += 1) hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0; return (hash >>> 0).toString(16) }
    assert.notEqual(scrubbed.noteId, `n-${djb2('/home/anna/Notizen/Scheidung.md')}`)
    const { keyedNoteId, sha256HexSync } = await server.ssrLoadModule('/src/lib/noteIdHash.ts')
    const { createHash } = await import('node:crypto')
    for (const text of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'Übung ä€😀'.repeat(20)]) assert.equal(sha256HexSync(text), createHash('sha256').update(text).digest('hex'), 'sha256 matches node')
    assert.notEqual(keyedNoteId('a.md', 'salt-1'), keyedNoteId('a.md', 'salt-2'))
    assert.equal(keyedNoteId('a.md', 'salt-1'), keyedNoteId('a.md', 'salt-1'))
    assert.equal(scrubSendDataLog({ noteId: scrubbed.noteId }).noteId, scrubbed.noteId, 'an already keyed id is not hashed twice')
  }
  assert.equal(scrubbed.noteId, scrubSendDataLog({ noteId: '/home/anna/Notizen/Scheidung.md' }).noteId, 'the same note keeps the same id')
  assert.equal(scrubbed.where, 'index-abc123.js:42')
  const built = buildSendDataPayload({ enabled: true, logs: [{ at: 1, kind: 'note', noteId: 'Privat/Befund.md' }] })
  assert.doesNotMatch(JSON.stringify(built.payload.logs), /Befund|Privat/u)
}

try {
  const first = runOnce()
  const second = runOnce()
  assert.deepEqual(first, second)
  console.log(JSON.stringify(first))
  console.log('send-data-payload ok')
} finally {
  await server.close()
}
