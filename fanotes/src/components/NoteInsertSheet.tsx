import { useEffect, useRef } from 'react'
import type { AppSettings } from '../types'
import type { NoteTextBlock } from '../lib/noteInsert/api'
import { measureTextBlocks } from '../lib/noteInsert/measure'
import { primeNoteImage } from '../lib/vaultImages'
import { MarkdownEditor } from './MarkdownEditor'

export type SheetJob = {
  id: string
  text: string
  notePath: string
  pictures: Array<{ target: string; url: string }>
  maxHeight: number
  done: (blocks: NoteTextBlock[]) => void
}

const READY_MS = 4_000

/** The text of a note that is not open, laid out on an unseen sheet like the editor shows it, to find where each line is. */
export function NoteInsertSheet({ job, settings }: { job: SheetJob; settings: AppSettings }) {
  const paperRef = useRef<HTMLElement>(null)
  const primedRef = useRef('')
  if (primedRef.current !== job.id) {
    primedRef.current = job.id
    for (const picture of job.pictures) primeNoteImage(job.notePath, picture.target, picture.url)
  }
  useEffect(() => {
    let timer = 0
    let last = -1
    let calm = 0
    const started = performance.now()
    const look = () => {
      const paper = paperRef.current
      const height = paper?.querySelector<HTMLElement>('.cm-content')?.offsetHeight ?? 0
      const loading = [...(paper?.querySelectorAll<HTMLImageElement>('img') ?? [])].some((image) => !image.complete || !image.src)
      calm = height > 0 && height === last && !loading ? calm + 1 : 0
      last = height
      // Measured once pictures and formulas have their size and the height stopped changing.
      if (paper && (calm >= 3 || performance.now() - started > READY_MS)) { job.done(measureTextBlocks(paper, job.maxHeight)); return }
      timer = window.setTimeout(look, 40)
    }
    void document.fonts.ready.then(() => { timer = window.setTimeout(look, 0) })
    return () => window.clearTimeout(timer)
  }, [job])
  return (
    <div className="insert-note-sheet" aria-hidden="true" inert>
      <article ref={paperRef} className="unified-paper">
        <div className="editor-pane"><MarkdownEditor key={job.id} content={job.text} onChange={() => undefined} onSave={async () => undefined} settings={settings} readOnly paperMode notePath={job.notePath} /></div>
      </article>
    </div>
  )
}

export default NoteInsertSheet
