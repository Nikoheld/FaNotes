'use strict'

// Keeps the main process from freezing on a D-Bus service that never answers (Linux).
//
// Chromium makes two kinds of synchronous D-Bus calls on the main thread, each with libdbus' 25 s default timeout:
//  - the first BrowserWindow asks org.a11y.Bus whether assistive technology is on. A slow or hanging accessibility
//    bus delays the window by as long as it takes (measured: 25 s for a service that never answers);
//  - the first safeStorage call talks to the keyring (measured with a hanging service: 75 s libsecret, 50 s KWallet).
// Both are asked here first, asynchronously, over a connection of our own.

const { connect, parseBusAddress, sessionAddress } = require('./dbus-lite.cjs')

/** How long the first window waits for the accessibility bus. It answers in a few milliseconds when it is healthy. */
const ACCESSIBILITY_BUDGET_MS = 700
/** libdbus waits this long as well, but blocks meanwhile. A keyring that starts slowly still gets its time. */
const KEYRING_BUDGET_MS = 25_000

const ACCESSIBILITY_CALL = { destination: 'org.a11y.Bus', path: '/org/a11y/bus', interface: 'org.freedesktop.DBus.Properties', member: 'Get', signature: 'ss', values: ['org.a11y.Status', 'IsEnabled'] }
const SECRET_SERVICE_CALL = { destination: 'org.freedesktop.secrets', path: '/org/freedesktop/secrets', interface: 'org.freedesktop.DBus.Properties', member: 'Get', signature: 'ss', values: ['org.freedesktop.Secret.Service', 'Collections'] }
const kwalletCall = (suffix) => ({ destination: `org.kde.kwalletd${suffix}`, path: `/modules/kwalletd${suffix}`, interface: 'org.kde.KWallet', member: 'isEnabled' })
const KEYRING_CALLS = {
  gnome_libsecret: SECRET_SERVICE_CALL,
  kwallet: kwalletCall(''),
  kwallet5: kwalletCall('5'),
  kwallet6: kwalletCall('6'),
}

/** One method call on the session bus: `answer` (with values), `error` (the bus or the service said no) or `timeout`. Never throws. */
const askBus = (request, timeoutMs, connectBus = connect) => new Promise((resolve) => {
  let connection = null
  let settled = false
  const settle = (result) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    try { connection?.close() } catch { /* already closed */ }
    resolve(result)
  }
  const timer = setTimeout(() => settle({ state: 'timeout' }), timeoutMs)
  timer.unref?.()
  void (async () => {
    connection = await connectBus()
    if (settled) { connection.close(); return }
    settle({ state: 'answer', values: await connection.call(request) })
  })().catch(() => settle({ state: 'error' }))
})

/**
 * `start()` asks before Electron is ready, so the answer is normally there when the first window is made.
 * `beforeFirstWindow()` waits for it, at most the budget. Without an answer the window is made with
 * ACCESSIBILITY_ENABLED=0 (Chromium then skips its own blocking question), and `afterFirstWindow()` takes that back. A
 * late "yes" (a screen reader on a slow bus) still switches accessibility on.
 */
const createAccessibilityGuard = ({ env = process.env, ask = askBus, enableAccessibility = () => {}, warn = () => {}, budgetMs = ACCESSIBILITY_BUDGET_MS, hasBus = () => Boolean(env.DBUS_SESSION_BUS_ADDRESS && parseBusAddress(sessionAddress())) } = {}) => {
  let answer = null
  let state = 'pending'
  let skipped = false
  // The user's own choice wins, and without a session bus address there is nobody to ask.
  const active = env.ACCESSIBILITY_ENABLED === undefined && hasBus()
  return {
    start() {
      if (!active || answer) return
      answer = ask(ACCESSIBILITY_CALL, KEYRING_BUDGET_MS * 2).then((result) => {
        state = result.state
        if (skipped && result.state === 'answer' && result.values?.[0]?.v === true) enableAccessibility()
      })
    },
    async beforeFirstWindow() {
      if (!answer || state !== 'pending') return
      let timer
      await Promise.race([answer, new Promise((resolve) => { timer = setTimeout(resolve, budgetMs) })])
      clearTimeout(timer)
      if (state !== 'pending' && state !== 'timeout') return
      skipped = true
      env.ACCESSIBILITY_ENABLED = '0'
      warn('FaNotes: Der Bedienungshilfen-Dienst (org.a11y.Bus) antwortet nicht; das Fenster wartet nicht darauf.')
    },
    afterFirstWindow() {
      if (skipped) delete env.ACCESSIBILITY_ENABLED
    },
  }
}

/** `ready()`: false when the keyring Chromium would use does not answer. Only a good answer is remembered. */
const createKeyringGuard = ({ safeStorage, platform = process.platform, ask = askBus, budgetMs = KEYRING_BUDGET_MS, warn = () => {} }) => {
  let known = platform !== 'linux'
  let stuck = false
  let running = null
  const check = async () => {
    let backend = ''
    try { backend = safeStorage.getSelectedStorageBackend() } catch { return true }
    const request = KEYRING_CALLS[backend]
    // basic_text and an unknown backend use no service.
    if (!request) return true
    const result = await ask(request, budgetMs)
    stuck = result.state === 'timeout'
    if (stuck) warn('FaNotes: Der Schlüsselbund antwortet nicht; er gilt bis zum nächsten Versuch als nicht verfügbar.')
    return !stuck
  }
  return {
    async ready() {
      if (known) return true
      running ??= check().then((ok) => { known = ok; return ok }).finally(() => { running = null })
      return running
    },
    /** The last question went unanswered: asking Chromium now would block. */
    blocked: () => stuck,
  }
}

module.exports = { ACCESSIBILITY_CALL, KEYRING_CALLS, askBus, createAccessibilityGuard, createKeyringGuard }
