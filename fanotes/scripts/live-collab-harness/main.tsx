// Test-only page for scripts/check-live-collab-editor.mjs: three real MarkdownEditors (two writers, one reader)
// bound to live notes that talk through an in-page relay with the same semantics as fanotes-site/live-relay.mjs.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { history } from '@codemirror/commands'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import '../../src/styles.css'
import { DEFAULT_SETTINGS } from '../../src/defaults'
import { MarkdownEditor, type MarkdownEditorHandle } from '../../src/components/MarkdownEditor'
import { LiveChannel, type LivePort } from '../../src/lib/collab/liveChannel'
import { noteChosen, onTypingLost } from '../../src/lib/editorHandoff'
import { typeHeldKeys } from '../../src/lib/heldKeys'
import { LiveNote } from '../../src/lib/collab/liveNotes'
import { liveUserFor } from '../../src/lib/collab/liveAwareness'
import { deriveShareKeys, newShareKey } from '../../src/lib/sync/crypto'

const CHANNEL = 'a'.repeat(32)
const w = window as unknown as Record<string, unknown>
const relay = { seq: 0, snap: null as { q: number; d: string } | null, updates: [] as Array<{ q: number; d: string }>, devices: new Map<string, LiveChannel>(), posts: 0 }
const LATENCY_MS = 20

const portFor = (deviceId: string, canWrite: boolean): LivePort => ({
  async send(body) {
    if (!canWrite) throw Object.assign(new Error('read only'), { status: 403 })
    relay.posts += 1
    await new Promise((resolve) => setTimeout(resolve, LATENCY_MS))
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
    if (body.k !== 's') {
      for (const [id, channel] of relay.devices) {
        if (id === deviceId) continue
        void channel.handlePush({ c: CHANNEL, k: body.k, q, f: deviceId, d: body.d })
      }
    }
    return { q, seq: relay.seq }
  },
  async fetch(since) {
    return { seq: relay.seq, snapshot: relay.snap && (since === 0 || since < relay.snap.q) ? relay.snap : null, updates: relay.updates.filter((item) => item.q > since) }
  },
})

type Peer = { id: string; name: string; canWrite: boolean; note: LiveNote | null; content: string; changes: string[] }
const peers: Peer[] = [
  { id: 'dev-a', name: 'Anna_F', canWrite: true, note: null, content: '', changes: [] },
  { id: 'dev-b', name: 'Ben_K', canWrite: true, note: null, content: '', changes: [] },
  { id: 'dev-c', name: 'Cleo_R', canWrite: false, note: null, content: '', changes: [] },
]
w.__peers = peers
const views = () => [...document.querySelectorAll<HTMLElement>('.cm-editor')].map((element) => EditorView.findFromDOM(element)!)
w.__views = views
w.__text = (index: number) => views()[index].state.doc.toString()
w.__posts = () => relay.posts
w.__live = (index: number) => peers[index].note
w.__changes = (index: number) => peers[index].changes

function App() {
  const [, setTick] = useState(0)
  w.__rerender = () => setTick((value) => value + 1)
  w.__setContent = (index: number, content: string) => { peers[index].content = content; setTick((value) => value + 1) }
  useEffect(() => {
    void (async () => {
      const keys = await deriveShareKeys(newShareKey())
      const initial = 'Titel\n\nErster Absatz.\n'
      for (const peer of peers) {
        const channel = new LiveChannel({ port: portFor(peer.id, peer.canWrite), keys, channel: CHANNEL, deviceId: peer.id, canWrite: peer.canWrite })
        channel.awareness.setLocalState({ user: liveUserFor(peer.name), cursor: null, pen: null })
        relay.devices.set(peer.id, channel)
        const result = await channel.open(initial, false)
        if (!result.ok) throw new Error(`open failed for ${peer.name}: ${result.reason}`)
        peer.content = result.text
        peer.note = new LiveNote({ shareId: 's', rel: 'n.md', canWrite: peer.canWrite, role: 'owner', peer: 'x', username: peer.name, deviceId: peer.id }, channel)
        setTick((value) => value + 1)
      }
      w.__ready = true
    })()
  }, [])
  return (
    <div className="app-shell theme-light" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12, padding: 12 }}>
      {peers.map((peer, index) => (
        <div key={peer.id} data-peer={peer.name}>
          {peer.note && (
            <MarkdownEditor
              content={peer.content}
              onChange={(content) => { peer.content = content; peer.changes.push(content) }}
              onSave={() => undefined}
              settings={DEFAULT_SETTINGS}
              paperMode
              readOnly={!peer.canWrite}
              liveNote={peer.note}
              ariaLabel={`Editor ${index}`}
            />
          )}
        </div>
      ))}
    </div>
  )
}

// `?join`: one editor that is locked while its note is being joined; the check decides when and with which text the join ends.
type JoinState = { joining: boolean; note: LiveNote | null; content: string; shown: boolean; mayWrite: boolean; locked: boolean; path?: string }
const LOCAL = 'Titel\n\nErster Absatz.\n'
w.__asides = []
w.__lost = []
/** What waited, typed into an editor whose Enter makes a change that is in no history. */
w.__typeUnrecorded = () => {
  const enter = (view: EditorView) => { view.dispatch({ changes: { from: 0, insert: '>' }, annotations: Transaction.addToHistory.of(false) }); view.dispatch(view.state.replaceSelection('\n')); return true }
  const view = new EditorView({ state: EditorState.create({ doc: 'alt', extensions: [history(), keymap.of([{ key: 'Enter', run: enter }])] }), parent: document.body })
  typeHeldKeys(view, ['a', new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13 }), 'b'])
  const typed = view.state.doc.toString()
  view.destroy()
  return typed
}
w.__choose = noteChosen
onTypingLost((text) => { (w.__lost as string[]).push(text) })
function JoinApp() {
  const [state, setState] = useState<JoinState>({ joining: true, note: null, content: LOCAL, shown: true, mayWrite: true, locked: false })
  const editor = useRef<MarkdownEditorHandle>(null)
  w.__editor = editor
  w.__joinState = (next: Partial<JoinState>) => setState((current) => ({ ...current, ...next }))
  w.__appText = () => state.content
  w.__joined = async (shared: string, canWrite = true) => {
    const keys = await deriveShareKeys(newShareKey())
    const channel = new LiveChannel({ port: portFor('dev-j', canWrite), keys, channel: CHANNEL, deviceId: 'dev-j', canWrite })
    relay.devices.set('dev-j', channel)
    // A reader cannot start a session: the text comes from somebody who may write.
    if (!canWrite) {
      const seed = new LiveChannel({ port: portFor('dev-seed', true), keys, channel: CHANNEL, deviceId: 'dev-seed', canWrite: true })
      await seed.open(shared, false)
    }
    const result = await channel.open(shared, false)
    if (!result.ok) throw new Error(`open failed: ${result.reason}`)
    const note = new LiveNote({ shareId: 's', rel: 'n.md', canWrite, role: 'owner', peer: 'x', username: 'Dora', deviceId: 'dev-j' }, channel)
    note.openedWith = String((w.__opened as string | undefined) ?? LOCAL)
    w.__shared = () => note.ytext.toString()
    setState((current) => ({ ...current, joining: false, note, mayWrite: canWrite }))
  }
  useEffect(() => { w.__ready = true }, [])
  return (
    <div className="app-shell theme-light" style={{ padding: 12 }}>
      <input id="elsewhere" />
      {state.shown && (
        <MarkdownEditor ref={editor} mayWrite={state.mayWrite} onLiveTypedAside={(text) => { (w.__asides as string[]).push(text) }} content={state.content} onChange={(content) => { w.__reported = content; setState((current) => ({ ...current, content })) }} onSave={() => undefined}
          settings={DEFAULT_SETTINGS} paperMode readOnly={state.joining || state.locked || (state.note !== null && !state.note.canWrite)} joining={state.joining} liveNote={state.note} notePath={state.path} ariaLabel="Join" />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(location.search === '?join' ? <JoinApp /> : <App />)
