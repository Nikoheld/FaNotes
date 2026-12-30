import { BookOpen, LoaderCircle, PenLine, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { PdfNoteView } from './PdfNoteView'
import { SafeBoundary } from './SafeBoundary'
import type { SplitInkFlush } from './SplitInkEditor'
import type { BookInk, InkWindow } from '../lib/inkStore'
import { discardPreparedPdfDocument } from '../lib/pdfPrepare'
import { SUBJECT_BOOK_TOOLBAR_SLOT_ID, type SubjectBookRecord } from '../lib/subjectBook'
import type { AppSettings } from '../types'

const SplitInkEditor = lazy(() => import('./SplitInkEditor').then((module) => ({ default: module.SplitInkEditor })))

type SubjectBookPaneProps = {
  book: SubjectBookRecord
  settings: AppSettings
  /** How the window reads, saves and keeps the handwriting: by the same rules as that of any note. */
  ink: InkWindow
  inkRef: { current: BookInk | null }
  pageCountHint?: number
  onPageChange: (page: number, pageCount: number) => void
  onClose?: () => void
  popout?: boolean
}

export function SubjectBookPane({
  book,
  settings,
  ink,
  inkRef,
  onPageChange,
  onClose,
  popout = false,
}: SubjectBookPaneProps) {
  const [inking, setInking] = useState(false)
  /** Goes up when the book is another file. */
  const [fileTurn, setFileTurn] = useState(0)
  const flushRef = useRef<SplitInkFlush | null>(null)
  const title = book.bookPath.replace(/^.*\//u, '').replace(/\.pdf$/iu, '') || 'Buch'

  useEffect(() => { setInking(false) }, [book.bookPath])

  const windowRef = useRef(ink)
  windowRef.current = ink
  // `ink.turn`: a new function makes the editor read the page again.
  const load = useCallback((fresh?: boolean) => windowRef.current.load(book.bookPath, fresh || ink.turn > 0), [book.bookPath, ink.turn])
  useEffect(() => {
    const own: BookInk = {
      path: book.bookPath,
      giveWay: async () => {
        await flushRef.current?.replace(() => {
          const page = flushRef.current?.board()?.setAside()
          if (page) windowRef.current.keep(page, 'unread')
          discardPreparedPdfDocument()
          setFileTurn((turn) => turn + 1)
        })
      },
    }
    inkRef.current = own
    return () => { if (inkRef.current === own) inkRef.current = null }
  }, [book.bookPath, inkRef])

  return (
    <section className={`subject-book-pane ${popout ? 'is-popout' : ''} ${inking ? 'is-inking' : ''}`} data-hand-gesture-root="" aria-label={`Buch ${title}`}>
      <header className="subject-book-pane-bar">
        <strong data-i18n-ignore=""><BookOpen size={14} /> {title}</strong>
        <div id={SUBJECT_BOOK_TOOLBAR_SLOT_ID} className="subject-book-pdf-toolbar" />
        <button
          type="button"
          className={`toolbar-button ${inking ? 'active' : ''}`}
          title="Notizen im Buch"
          aria-pressed={inking}
          onClick={() => setInking((current) => !current)}
        >
          <PenLine size={14} /><span>Notizen</span>
        </button>
        {onClose && (
          <button type="button" className="toolbar-button" title="Buch schließen" aria-label="Buch schließen" onClick={onClose}>
            <X size={14} />
          </button>
        )}
      </header>
      <div className="subject-book-pane-body">
        <SafeBoundary name="Fachbuch" fallbackTitle="Das Buch konnte nicht angezeigt werden">
          <PdfNoteView
            key={`${book.bookPath}:${fileTurn}`}
            path={book.bookPath}
            title={title}
            toolbarSlotId={SUBJECT_BOOK_TOOLBAR_SLOT_ID}
            frameMode="legacy"
            initialPage={book.lastPage}
            inputDisabled={inking}
            onPageChange={onPageChange}
          />
        </SafeBoundary>
        <Suspense fallback={inking ? <div className="inline-ink-loading"><LoaderCircle className="spin" size={16} /> Stiftebene wird geladen …</div> : null}>
          <SplitInkEditor
            path={book.bookPath}
            noteName={book.bookPath}
            title={`Buchnotiz · ${title}`}
            load={load}
            settings={settings}
            inputActive={inking}
            onSaveDrawing={ink.save}
            onUnsavedInk={ink.keep}
            onOtherNote={() => ink.onOtherNote(book.bookPath)}
            takeCarriedInk={() => ink.take(book.bookPath)}
            flushRef={flushRef}
          />
        </Suspense>
      </div>
    </section>
  )
}
