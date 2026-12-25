// Test-only page: the real HomeworkBoard on an in-memory vault (slow writes). Used by check-homework-board-browser.mjs.
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { HomeworkBoard } from '../../src/components/HomeworkBoard'
import { createHomeworkTask, HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown } from '../../src/lib/homeworkStore'

const files = new Map<string, string>()
const tasks = ['Mathe Blatt 3', 'Englisch Vokabeln', 'Physik Protokoll'].map((title) => createHomeworkTask({ title, notes: '', subject: '', dueDate: null, dueTime: null, kind: 'homework', priority: 'normal' }))
files.set(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown({ version: 1, tasks }))
const w = window as unknown as { fanotes?: Record<string, unknown>; __files: Map<string, string>; __writes: number; __arrive: (path: string, text: string) => void }
w.__files = files
w.__writes = 0
const missing = (path: string) => new Error(`nicht gefunden: ${path}`)
w.fanotes = {
  platform: 'web',
  readFile: async (path: string) => { if (!files.has(path)) throw missing(path); return files.get(path) },
  writeFile: async (path: string, content: string) => { await new Promise((resolve) => setTimeout(resolve, 150)); files.set(path, content); w.__writes += 1 },
  createNote: async (_parent: string, title: string) => { files.set(`${title}.md`, ''); return { relativePath: `${title}.md` } },
}
function Page() {
  const [reloadToken, setReloadToken] = useState(0)
  // As in the app: the file changed under the open page (sync, an add-on), then the page is told.
  w.__arrive = (path, text) => { files.set(path, text); setReloadToken((value) => value + 1) }
  return <HomeworkBoard subjects={[]} reloadToken={reloadToken} onClose={() => undefined} />
}
createRoot(document.getElementById('root')!).render(<StrictMode><Page /></StrictMode>)
