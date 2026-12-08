// Test-only page: the real HomeworkBoard on an in-memory vault (slow writes). Used by check-homework-board-browser.mjs.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { HomeworkBoard } from '../../src/components/HomeworkBoard'
import { createHomeworkTask, HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown } from '../../src/lib/homeworkStore'

const files = new Map<string, string>()
const tasks = ['Mathe Blatt 3', 'Englisch Vokabeln', 'Physik Protokoll'].map((title) => createHomeworkTask({ title, notes: '', subject: '', dueDate: null, dueTime: null, kind: 'homework', priority: 'normal' }))
files.set(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown({ version: 1, tasks }))
const w = window as unknown as { fanotes?: Record<string, unknown>; __files: Map<string, string>; __writes: number }
w.__files = files
w.__writes = 0
const missing = (path: string) => new Error(`nicht gefunden: ${path}`)
w.fanotes = {
  platform: 'web',
  readFile: async (path: string) => { if (!files.has(path)) throw missing(path); return files.get(path) },
  writeFile: async (path: string, content: string) => { await new Promise((resolve) => setTimeout(resolve, 150)); files.set(path, content); w.__writes += 1 },
  createNote: async (_parent: string, title: string) => { files.set(`${title}.md`, ''); return { relativePath: `${title}.md` } },
}
createRoot(document.getElementById('root')!).render(<StrictMode><HomeworkBoard subjects={[]} onClose={() => undefined} /></StrictMode>)
