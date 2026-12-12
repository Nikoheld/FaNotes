// Test-only page for scripts/check-word-format.mjs: the real MarkdownEditor and formatting bar on a synthetic note.
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { redo, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import '../../src/styles.css'
import '../../src/touch.css'
import { DEFAULT_SETTINGS } from '../../src/defaults'
import { FormattingToolbar } from '../../src/components/FormattingToolbar'
import { MarkdownEditor, type MarkdownEditorHandle } from '../../src/components/MarkdownEditor'

const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'light'
document.documentElement.dataset.theme = theme
document.body.classList.add(`app-theme-${theme}`)
const initial = params.get('content') ?? ''
const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!
const w = window as unknown as Record<string, unknown>
w.__text = () => view().state.doc.toString()
w.__setSelection = (anchor: number, head = anchor) => view().dispatch({ selection: { anchor, head } })
w.__head = () => view().state.selection.main.head
w.__selection = () => [view().state.selection.main.anchor, view().state.selection.main.head]

// ?app=1 (scripts/check-editor-outside-text.mjs): the page keeps the note's text as the app does. Reports of the editor are
// listed and handed back as the check says; __give() is a text from outside or a late echo of a report.
const app = params.get('app') === '1'
const reports: string[] = []
w.__reports = reports
w.__state = () => view().state
w.__undo = () => undo(view())
w.__redo = () => redo(view())

function Harness() {
  const [content, setContent] = useState(initial)
  w.__give = (text: string) => flushSync(() => setContent(text))
  const [showMarks, setShowMarks] = useState(params.get('marks') === '1')
  // Pen mode, as the app marks it: the note view carries `is-inking` (scripts/check-editor-ink-marker.mjs).
  const [inking, setInking] = useState(false)
  w.__setInking = setInking
  let editor: MarkdownEditorHandle | null = null
  w.__setMarks = setShowMarks
  return (
    <div className={`app-shell theme-${theme} unified-note-view${inking ? ' is-inking' : ''}`} style={{ width: 900, margin: '0 auto', padding: 24 }}>
      <div className="editor-toolbar is-type" style={{ display: 'flex', marginBottom: 8 }}>
        <FormattingToolbar
          trackActive
          showMarks={showMarks}
          onToggleMarks={() => setShowMarks((value) => !value)}
          onFormat={(action) => { editor?.format(action) }}
          onInsertLatex={() => undefined}
        />
      </div>
      <MarkdownEditor
        ref={(handle) => { editor = handle }}
        content={app ? content : initial}
        notePath={params.get('path') ?? undefined}
        onChange={(text) => { reports.push(text); if (app && w.__echo) setContent(text) }}
        onSave={() => undefined}
        settings={{ ...DEFAULT_SETTINGS, theme: theme as never, showFormattingMarks: showMarks }}
        paperMode
      />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Harness />)
