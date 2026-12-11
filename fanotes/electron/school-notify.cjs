'use strict'

// Kanti+ (Schulnetz) bridge of the desktop app:
//  - schoolFetch: reads /status and /snapshot of the FaNotes account's Kanti+ link. The routes carry no CORS headers, so the
//    renderer cannot call them itself; this asks the one public host with the account's own bearer token.
//  - schoolNotify: shows a native desktop notification (Electron Notification); a click focuses the window and tells the
//    renderer which view to open.
// Test hooks (only when the app is not packaged): FANOTES_SCHOOL_FAKE is a JSON file served as the snapshot, and
// FANOTES_SCHOOL_NOTIFY_LOG a file that receives each notification as one JSON line. The log never holds a grade value
// unless the renderer put it into the text.

const fs = require('node:fs')

const SCHOOL_ORIGIN = 'https://fanotes.fasrv.ch'
const SCHOOL_PATHS = Object.freeze({ '/status': '/api/v1/schulnetz/status', '/snapshot': '/api/v1/schulnetz/snapshot' })
const ALLOWED_HEADERS = new Set(['authorization', 'x-fanotes-account', 'x-kanti-timetable'])
const TIMEOUT_MS = 20_000
const MAX_BODY_BYTES = 16 * 1024 * 1024
const MAX_TEXT = 300
const TARGET = /^(grades|calendar(:\d{4}-\d{2}-\d{2})?|kanti:(today|timetable|grades|exams))$/u

const cleanText = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/gu, ' ').trim().slice(0, MAX_TEXT) : '')

const readFake = (env) => {
  const file = env.FANOTES_SCHOOL_FAKE
  if (!file) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * `deps`: { Notification, getWindow, env, packaged, fetchImpl }. Returns the handlers so tests can drive them.
 */
const createSchoolBridge = (deps) => {
  const env = deps.env || process.env
  const testing = !deps.packaged
  const fetchImpl = deps.fetchImpl || ((...args) => fetch(...args))
  const live = new Map()

  const schoolFetch = async (_event, route, headers) => {
    const path = SCHOOL_PATHS[route]
    if (!path) throw new Error('Unbekannte Kanti+-Route.')
    if (testing && env.FANOTES_SCHOOL_FAKE) {
      const fake = readFake(env)
      if (!fake) return null
      if (route === '/status') return { fake: true, linked: fake.linked !== false, needsReauth: fake.needsReauth === true, revision: Number(fake.revision) || 0, lastPollAt: typeof fake.lastPollAt === 'string' ? fake.lastPollAt : '', lastError: typeof fake.lastError === 'string' ? fake.lastError : '' }
      return fake
    }
    const sent = {}
    for (const [name, value] of Object.entries(headers && typeof headers === 'object' ? headers : {})) {
      if (ALLOWED_HEADERS.has(String(name).toLowerCase()) && typeof value === 'string' && value.length < 4096) sent[name] = value
    }
    if (!sent.Authorization && !sent.authorization) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const response = await fetchImpl(`${SCHOOL_ORIGIN}${path}`, { headers: { ...sent, Accept: 'application/json' }, signal: controller.signal, redirect: 'error', cache: 'no-store' })
      if (!response.ok) return null
      const text = await response.text()
      if (text.length > MAX_BODY_BYTES) return null
      return JSON.parse(text)
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  const schoolNotify = async (_event, payload) => {
    const title = cleanText(payload && payload.title)
    const body = cleanText(payload && payload.body)
    const target = typeof (payload && payload.target) === 'string' && TARGET.test(payload.target) ? payload.target : 'calendar'
    const tag = cleanText(payload && payload.tag).slice(0, 80)
    if (!title) return false
    if (testing && env.FANOTES_SCHOOL_NOTIFY_LOG) {
      try { fs.appendFileSync(env.FANOTES_SCHOOL_NOTIFY_LOG, `${JSON.stringify({ title, body, target, tag })}\n`) } catch { /* test log only */ }
    }
    if (!deps.Notification || !deps.Notification.isSupported()) {
      if (testing && env.FANOTES_SCHOOL_AUTOCLICK_TAG && tag === env.FANOTES_SCHOOL_AUTOCLICK_TAG) setTimeout(() => { const window = deps.getWindow(); if (window && !window.isDestroyed()) window.webContents.send('fanotes:school-open', target) }, 300)
      return false
    }
    const notification = new deps.Notification({ title, body, silent: false })
    const key = tag || `${Date.now()}`
    live.set(key, notification)
    const open = () => {
      const window = deps.getWindow()
      if (window && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        window.webContents.send('fanotes:school-open', target)
      }
    }
    notification.on('click', open)
    // Test only: no desktop session in CI clicks for us, so a tagged notification clicks itself.
    if (testing && env.FANOTES_SCHOOL_AUTOCLICK_TAG && tag === env.FANOTES_SCHOOL_AUTOCLICK_TAG) setTimeout(open, 300)
    notification.on('close', () => { live.delete(key) })
    notification.show()
    return true
  }

  return { schoolFetch, schoolNotify }
}

module.exports = { createSchoolBridge, SCHOOL_PATHS }
