// Test-only page: NoteTextFieldLayer on a fake sheet, chosen with ?c=<name>. Used by check-layers-browser.mjs.
import { StrictMode, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { NoteTextFieldLayer } from '../../src/components/NoteTextFieldLayer'
import { WorksheetLayer } from '../../src/components/WorksheetLayer'
import type { WorksheetDocument } from '../../src/types'
import { HomeworkBoard } from '../../src/components/HomeworkBoard'
import { createHomeworkTask, HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown } from '../../src/lib/homeworkStore'
import { CalendarView } from '../../src/components/CalendarView'
import { CALENDAR_NOTE_PATH, createEvent, emptyCalendarDocument, serializeCalendarMarkdown } from '../../src/lib/calendarModel'
import { parseNoteTextFields, type NoteTextField } from '../../src/lib/noteTextField'
import { flushNoteTextFieldEditors } from '../../src/lib/noteTextFieldEditors'
import { NoteTextFieldToolbar } from '../../src/components/NoteTextFieldLayer'
import MarkdownEditor, { type MarkdownEditorSettings } from '../../src/components/MarkdownEditor'

const w = window as unknown as { fanotes?: Record<string, unknown>; __log: string[]; __fields: NoteTextField[] }
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
w.fanotes = { platform: 'web', readAssetDataUrl: async () => PNG }
const w2 = window as unknown as { __saves: number; __notes: string[]; __failSaves: number }
w2.__saves = 0
w2.__notes = []
w2.__failSaves = 2
w.__log = []

const settings = { editorFontSize: 16, lineHeight: 1.6, spellcheck: false, autocorrect: false, showLineNumbers: false } as unknown as MarkdownEditorSettings
const noop = () => undefined

function TextFieldHost() {
  const [fields, setFields] = useState<NoteTextField[]>([{ id: 'f1', page: 1, x: 0.2, y: 0.2, width: 0.4, text: 'Hallo', fontSize: 16 }])
  w.__fields = fields
  return (
    <div className="unified-paper" style={{ position: 'relative', width: 800, height: 1000, background: '#fff' }}>
      <NoteTextFieldLayer
        fields={fields} placing={false} pdf={false} settings={settings}
        onPlace={() => undefined} onText={() => undefined} onStyle={() => undefined} onRemove={() => undefined}
        onGeometry={(id, patch, commit) => {
          w.__log.push(`${commit ? 'commit' : 'live'}:${JSON.stringify(patch)}`)
          setFields((current) => current.map((field) => (field.id === id ? { ...field, ...patch } : field)))
        }}
      />
    </div>
  )
}
const sheet: WorksheetDocument = {
  schemaVersion: 1, id: 'w1', title: 'Blatt', kind: 'image', mimeType: 'image/png', sourceRelativePath: 'a.png', dataRelativePath: 'a.json',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', pageWidth: 400, pageHeight: 500,
  textBoxes: [{ id: 'b1', page: 1, x: 0.1, y: 0.1, width: 0.3, height: 0.1, text: 'x', fontSize: 14 } as never],
}
function WorksheetHost() {
  return (
    <div style={{ width: 600 }}>
      <WorksheetLayer
        document={sheet}
        onSave={async (doc) => {
          w2.__saves += 1
          if (w2.__failSaves > 0) { w2.__failSaves -= 1; throw new Error('disk full') }
          return doc
        }}
        onNotify={(message, kind) => w2.__notes.push(`${kind}:${message}`)}
      />
    </div>
  )
}
function HomeworkHost() {
  const files = new Map<string, string>()
  const now = new Date()
  const due = `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, '0')}-${`${now.getDate()}`.padStart(2, '0')}`
  files.set(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown({ version: 1, tasks: [createHomeworkTask({ title: 'Mathe', notes: '', subject: '', dueDate: due, dueTime: null, kind: 'homework', priority: 'normal' })] }))
  w.fanotes = {
    platform: 'web',
    readFile: async (path: string) => { if (!files.has(path)) throw new Error('nicht gefunden'); return files.get(path) },
    writeFile: async (path: string, content: string) => { files.set(path, content) },
  }
  return <HomeworkBoard subjects={[]} onClose={() => undefined} />
}
function CalendarHost() {
  const files = new Map<string, string>()
  const doc = emptyCalendarDocument()
  const calendarId = doc.calendars[0].id
  const at = (day: number, hours: number) => new Date(2026, 2, day, hours, 0)
  doc.events = [
    createEvent({ calendarId, title: 'Normal', start: at(23, 12), end: at(23, 14) }),
    createEvent({ calendarId, title: 'Umstellung', start: at(29, 1), end: at(29, 2) }),
  ]
  files.set(CALENDAR_NOTE_PATH, serializeCalendarMarkdown(doc))
  ;(window as unknown as { __files: Map<string, string> }).__files = files
  w.fanotes = {
    platform: 'web',
    readFile: async (path: string) => { if (!files.has(path)) throw new Error('nicht gefunden'); return files.get(path) },
    writeFile: async (path: string, content: string) => { files.set(path, content) },
  }
  return <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}><CalendarView onClose={() => undefined} onOpenNote={() => undefined} onOpenDaily={() => undefined} /></div>
}
/** The same table in a note editor and in two text boxes (the table alone, and with lines around it). */
const TABLE = '| Name | Wert |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |\n'
const place = (name: string, usual: number) => Number(new URLSearchParams(location.search).get(name) ?? usual)
function TableHost() {
  // `?text=` replaces the text of the note and of both boxes.
  const given = new URLSearchParams(location.search).get('text')
  const [note, setNote] = useState(given ?? `Vor\n\n${TABLE}\nNach`)
  const [fields, setFields] = useState<NoteTextField[]>([
    { id: 'alone', page: 1, x: place('x', 0.05), y: place('y', 0.1), width: place('w', 0.5), text: given ?? TABLE, fontSize: 16 },
    { id: 'middle', page: 1, x: 0.05, y: 0.5, width: 0.5, text: given ?? `Vor\n\n${TABLE}\nNach`, fontSize: 16 },
  ])
  w.__fields = fields
  // What the app does with a typed box: sanitise the list, save after a pause, take the stored list (new stamps) back.
  const [selected, setSelected] = useState<string | null>(null)
  const live = useRef(fields)
  const timer = useRef<number | undefined>(undefined)
  const put = (next: NoteTextField[]) => { live.current = next; setFields(next) }
  const type = (id: string, text: string) => {
    put(parseNoteTextFields(live.current.map((field) => (field.id === id ? { ...field, text } : field))))
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      flushNoteTextFieldEditors()
      window.setTimeout(() => { w.__log.push('saved'); put(parseNoteTextFields(live.current.map((field) => ({ ...field, updatedAt: Date.now() })))) }, 30)
    }, 650)
  }
  const picked = fields.find((field) => field.id === selected)
  return (
    <div>
      {picked && <NoteTextFieldToolbar field={picked} onStyle={noop} onText={type} onRemove={noop} />}
      <div id="note" className="unified-paper" style={{ position: 'relative', width: 800, height: 400, background: '#fff' }}>
        <MarkdownEditor content={note} onChange={setNote} onSave={setNote} settings={settings} paperMode notePath="N.famd" foldKey="h|N.famd" />
      </div>
      <div className="unified-paper" style={{ position: 'relative', width: 800, height: 900, background: '#fff' }}>
        <NoteTextFieldLayer
          fields={fields} placing={false} pdf={false} settings={{ ...settings, spellcheck: true, autocorrect: true }} noteKey="N.famd" foldKey="h|N.famd" onSelectedChange={setSelected} onFinish={() => flushNoteTextFieldEditors()}
          onPlace={noop} onStyle={noop} onRemove={noop} onGeometry={noop}
          onText={type}
        />
      </div>
    </div>
  )
}
const which = new URLSearchParams(location.search).get('c')
createRoot(document.getElementById('root')!).render(<StrictMode>{which === 'worksheet' ? <WorksheetHost /> : which === 'homework' ? <HomeworkHost /> : which === 'table' ? <TableHost /> : which === 'calendar' ? <CalendarHost /> : <TextFieldHost />}</StrictMode>)
