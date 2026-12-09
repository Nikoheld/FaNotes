// The local MCP vault reader (electron/local-mcp-vault.cjs) expands calendar series with its own copy of the
// renderer's recurrence logic. This check runs both on many random series and requires identical occurrences.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const model = await vite.ssrLoadModule('/src/lib/calendarModel.ts')
await vite.close()
const mcp = require('../electron/local-mcp-vault.cjs')

let seed = 20261208
const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const pick = (list) => list[Math.floor(random() * list.length)]
const pad = (value) => String(value).padStart(2, '0')
const subset = (min, max, count) => [...new Set(Array.from({ length: count }, () => min + Math.floor(random() * (max - min + 1))))]

let compared = 0
for (let round = 0; round < 400; round += 1) {
  const recurrence = pick(['none', 'daily', 'weekly', 'monthly', 'yearly'])
  const allDay = random() < 0.25
  const date = `${2024 + Math.floor(random() * 3)}-${pad(1 + Math.floor(random() * 12))}-${pad(1 + Math.floor(random() * 28))}`
  const hour = Math.floor(random() * 22)
  const event = {
    id: `e${round}`, calendarId: 'personal', title: `T${round}`, allDay, location: '', notes: '', notePath: '',
    start: allDay ? date : `${date}T${pad(hour)}:15`, end: allDay ? date : `${date}T${pad(hour + 1)}:45`,
    recurrence, recurrenceUntil: recurrence !== 'none' && random() < 0.3 ? '2027-06-01' : null,
    exceptionDates: recurrence !== 'none' && random() < 0.3 ? [date] : [],
    ...(recurrence !== 'none' && random() < 0.4 ? { recurrenceInterval: 2 + Math.floor(random() * 4) } : {}),
    ...(recurrence === 'weekly' && random() < 0.5 ? { recurrenceDays: subset(0, 6, 1 + Math.floor(random() * 3)) } : {}),
    ...(recurrence === 'monthly' && random() < 0.5 ? { recurrenceMonthDays: subset(1, 31, 1 + Math.floor(random() * 3)) } : {}),
  }
  const calendars = [{ id: 'personal', name: 'P', color: '#3d8bfd', visible: true }]
  const modelDoc = model.sanitizeCalendarDocument({ version: 1, calendars, events: [event] })
  const mcpDoc = mcp.sanitizeCalendarDocument({ version: 1, calendars, events: [event] })
  const from = new Date(2025 + Math.floor(random() * 2), Math.floor(random() * 12), 1 + Math.floor(random() * 28))
  const to = new Date(from.getFullYear(), from.getMonth() + 1 + Math.floor(random() * 14), from.getDate())
  const shape = (list) => list.map((item) => `${item.key}|${item.start.getTime()}|${item.end.getTime()}`)
  assert.deepEqual(shape(mcp.expandOccurrences(mcpDoc, from, to)), shape(model.expandOccurrences(modelDoc, from, to)), `round ${round}: ${JSON.stringify(event)}`)
  compared += 1
}
console.log(`mcp calendar parity ok (${compared} series)`)
