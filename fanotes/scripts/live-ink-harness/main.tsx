// Test-only page for scripts/check-live-collab-ink.mjs: two real DrawingBoard instances (inline ink on a paper sheet)
// bound to live notes through an in-page relay with the same semantics as fanotes-site/live-relay.mjs.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { DEFAULT_SETTINGS } from '../../src/defaults'
import { DrawingBoard, type DrawingBoardHandle } from '../../src/components/DrawingBoard'
import { LiveChannel, type LivePort } from '../../src/lib/collab/liveChannel'
import { LiveNote } from '../../src/lib/collab/liveNotes'
import { liveUserFor } from '../../src/lib/collab/liveAwareness'
import type { NoteTextField } from '../../src/lib/noteTextField'
import { deriveShareKeys, newShareKey } from '../../src/lib/sync/crypto'

const CHANNEL = 'b'.repeat(32)
const w = window as unknown as Record<string, unknown>
const relay = { seq: 0, snap: null as { q: number; d: string } | null, updates: [] as Array<{ q: number; d: string }>, devices: new Map<string, LiveChannel>() }

const portFor = (deviceId: string): LivePort => ({
  async send(body) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    let q: number | undefined
    if (body.k === 'i') {
      if (relay.snap || relay.updates.length) throw Object.assign(new Error('exists'), { status: 409 })
      relay.seq += 1
      relay.snap = { q: relay.seq, d: body.d }
      q = relay.seq
    } else if (body.k === 's') {
      relay.snap = { q: body.upTo ?? 0, d: body.d }
      relay.updates = relay.updates.filter((item) => item.q > (body.upTo ?? 0))
      relay.seq += 1
    } else if (body.k === 'u') {
      relay.seq += 1
      relay.updates.push({ q: relay.seq, d: body.d })
      q = relay.seq
    }
    if (body.k !== 's') for (const [id, channel] of relay.devices) if (id !== deviceId) void channel.handlePush({ c: CHANNEL, k: body.k, q, f: deviceId, d: body.d })
    return { q, seq: relay.seq }
  },
  async fetch(since) {
    return { seq: relay.seq, snapshot: relay.snap && (since === 0 || since < relay.snap.q) ? relay.snap : null, updates: relay.updates.filter((item) => item.q > since) }
  },
})

const names = ['Anna_F', 'Ben_K']
const notes: Array<LiveNote | null> = [null, null]
const handles: Array<DrawingBoardHandle | null> = [null, null]
w.__notes = notes
w.__handles = handles
// `?beyond`: both files hold the same page. Anna opens it as it was stored (ink beyond the right and bottom edge), Ben has it grown already.
const beyond = location.search.includes('beyond')
const saves: Array<Array<Record<string, unknown>>> = [[], []]
const extents: Array<Array<{ fields: unknown; held: boolean }>> = [[], []]
w.__saves = saves
w.__extents = extents
const field = { id: 'tf-live', page: 1, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Kasten', aspect: 1.414444 }
const openedPage = (index: number) => {
  const [width, height] = index ? [1208, 1569] : [900, 1273]
  const line = (id: string, x: number, y: number) => ({ id, color: '#202333', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 20 }, (_, k) => ({ x: (x + k * 10) / width, y: y / height, t: k * 8, pressure: 0.5 })) })
  return JSON.stringify({ schemaVersion: 1, title: 'Live', paperStyle: 'lines', sourceWidth: width, sourceHeight: height, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', strokes: [line('in', 100, 300), line('right', 910, 500), line('below', 100, 1420)] })
}
const fields = [[field], [{ ...field, x: field.x * 900 / 1208, y: field.y * 1273 / 1569, width: field.width * 900 / 1208, aspect: 1.298841 }]]
const openedPages = beyond ? [openedPage(0), openedPage(1)] : null
w.__strokes = (index: number) => notes[index]?.ink?.current().length ?? -1

function Board({ index, note }: { index: number; note: LiveNote | null }) {
  const ref = useRef<DrawingBoardHandle>(null)
  const [boxes, setBoxes] = useState<readonly NoteTextField[]>(fields[index] as readonly NoteTextField[])
  useEffect(() => { handles[index] = ref.current })
  return (
    <div className="app-shell theme-light" style={{ width: openedPages ? 1300 : 560 }}>
      <div className="unified-paper" data-peer={names[index]} style={{ position: 'relative', background: '#fff', ...(openedPages ? { width: 'var(--ink-page-width, 900px)', height: 'var(--ink-page-height, 1273px)' } : { width: 560, height: 700 }) }}>
        <DrawingBoard
          ref={ref}
          settings={{ ...DEFAULT_SETTINGS, penOnly: false, pressureEnabled: false }}
          inline
          inputActive
          title={`Live ${names[index]}`}
          onSaveDrawing={async (payload) => { saves[index].push(JSON.parse(payload.drawingJson) as Record<string, unknown>); return undefined }}
          {...(openedPages ? { drawingId: `live-${index}`, initialDrawingJson: openedPages[index], textFields: boxes, onTextFieldsExtent: (list: readonly NoteTextField[], held?: unknown) => { setBoxes(list); extents[index].push({ fields: list, held: Boolean(held) }) } } : {})}
          onInsertMarkdown={() => false}
          liveNote={note}
        />
      </div>
    </div>
  )
}

function App() {
  const [ready, setReady] = useState(false)
  const [joined, setJoined] = useState(false)
  useEffect(() => {
    void (async () => {
      const keys = await deriveShareKeys(newShareKey())
      for (let index = 0; index < 2; index += 1) {
        const id = `dev-${index}`
        const channel = new LiveChannel({ port: portFor(id), keys, channel: CHANNEL, deviceId: id, canWrite: true })
        channel.awareness.setLocalState({ user: liveUserFor(names[index]), cursor: null, pen: null })
        relay.devices.set(id, channel)
        const result = await channel.open('', false)
        if (!result.ok) throw new Error('open failed')
        notes[index] = new LiveNote({ shareId: 's', rel: 'n.famd', canWrite: true, role: 'owner', peer: 'x', username: names[index], deviceId: id }, channel)
      }
      setReady(true)
      // The shared note holds Ben's page already when Anna opens hers.
      if (beyond) await new Promise((resolve) => setTimeout(resolve, 2000))
      setJoined(true)
      w.__ready = true
    })()
  }, [])
  if (!ready) return null
  return <div style={{ display: 'flex', gap: 24, padding: 16 }}>{[0, 1].map((index) => (beyond && !index && !joined) ? <div key={index} style={{ width: 1300 }} /> : <Board key={index} index={index} note={notes[index]} />)}</div>
}
createRoot(document.getElementById('root')!).render(<App />)
