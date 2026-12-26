// A changed repeat rule for one event asks first. Errors a person can read (FN-50): no text of the program itself reaches a message.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const load = (file) => server.ssrLoadModule(file)

  // ── FN-50: errors a person can read ─────────────────────────────────────
  const { readableError } = await load('/src/lib/fileErrors.ts')
  const fallback = 'Das hat nicht geklappt.'
  for (const technical of ["Error invoking remote method 'fanotes:x': TypeError: Cannot read properties of undefined (reading 'a')", 'Failed to fetch', "Error invoking remote method 'fanotes:x': Error: spawn failed at helper"]) {
    const shown = readableError(new Error(technical), fallback)
    assert.ok(!/invoking|TypeError|undefined|fetch|spawn/u.test(shown), `${technical} -> ${shown}`)
  }
  assert.equal(readableError(new Error("Error invoking remote method 'fanotes:x': Error: Der Name ist schon vergeben."), fallback), 'Der Name ist schon vergeben.')

  // ── A changed repeat rule for one event of a series asks first ──────────
  const { ruleChangeNeedsSeries } = await load('/src/lib/calendarModel.ts')
  const opened = { recurrence: 'weekly', recurrenceUntil: null, recurrenceDays: ['MO'] }
  for (const change of [{ recurrence: 'daily' }, { recurrence: 'none' }, { recurrenceUntil: '2027-01-31' }]) {
    assert.equal(ruleChangeNeedsSeries(opened, { ...opened, ...change }, 'one'), true, JSON.stringify(change))
    assert.equal(ruleChangeNeedsSeries(opened, { ...opened, ...change }, 'series'), false)
  }
  assert.equal(ruleChangeNeedsSeries(opened, { ...opened, title: 'x' }, 'one'), false, 'other fields need no question')
  assert.equal(ruleChangeNeedsSeries({ recurrence: 'none' }, { recurrence: 'daily' }, 'one'), false, 'a single event may start to repeat')

  console.log('ui dialogs ok')
} finally {
  await server.close()
}
