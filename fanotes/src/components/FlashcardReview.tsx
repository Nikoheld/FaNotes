import { Download, Layers, Undo2, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react'
import { DialogFrame } from './DialogFrame'
import { bindHandGestures } from '../../../src/lib/handGestures'
import { localizedCopy } from '../i18n'
import { VaultImg } from './study/VaultImg'
import { appendQuestionCard, applyReview, cardsFromMarkdown, cardsToTsv, dueCards, gradePreviewDays, parseCardsTsv, reviewQueue, shouldAdoptExternalMarkdown, type FlashGrade } from '../lib/flashcards'

const COPY = {
  de: {
    kicker: 'Karteikarten',
    close: 'Karteikarten schließen',
    noneDue: 'Keine fälligen Karten. Die nächsten liegen an späteren Tagen.',
    none: 'Noch keine Karteikarten in dieser Notiz. Markiere Text und wähle „Karteikarte aus Auswahl“.',
    show: 'Antwort zeigen',
    showHint: 'Leertaste',
    noAnswer: 'Keine Antwort hinterlegt.',
    again: 'Nochmal',
    hard: 'Schwer',
    good: 'Gut',
    easy: 'Leicht',
    status: (due: number, total: number) => `${due} fällig · ${total} Karten · Wiederholung bleibt in der Notiz.`,
    progress: (done: number, left: number) => `${done} erledigt · ${left} offen`,
    allDone: (done: number) => `Geschafft: ${done} ${done === 1 ? 'Karte' : 'Karten'} wiederholt.`,
    undo: 'Letzte Antwort rückgängig (Z)',
    undoLabel: 'Rückgängig',
    undone: 'Rückgängig gemacht.',
    exportTsv: 'Als TSV exportieren (Anki)',
    exportLabel: 'Exportieren',
    importTsv: 'TSV oder CSV importieren',
    importLabel: 'Importieren',
    imported: (count: number) => `${count} Karten importiert.`,
    importNone: 'Keine Karten in der Datei gefunden.',
    importKnown: 'Alle Karten der Datei sind schon in dieser Notiz.',
    today: 'heute',
    days: (count: number) => `${count} T`,
  },
  en: {
    kicker: 'Flashcards',
    close: 'Close flashcards',
    noneDue: 'No cards due. The next ones are on later days.',
    none: 'No flashcards in this note yet. Select text and choose “Flashcard from selection”.',
    show: 'Show answer',
    showHint: 'Space',
    noAnswer: 'No answer saved.',
    again: 'Again',
    hard: 'Hard',
    good: 'Good',
    easy: 'Easy',
    status: (due: number, total: number) => `${due} due · ${total} cards · The schedule stays in the note.`,
    progress: (done: number, left: number) => `${done} done · ${left} left`,
    allDone: (done: number) => `All done: ${done} ${done === 1 ? 'card' : 'cards'} reviewed.`,
    undo: 'Undo last answer (Z)',
    undoLabel: 'Undo',
    undone: 'Undone.',
    exportTsv: 'Export as TSV (Anki)',
    exportLabel: 'Export',
    importTsv: 'Import TSV or CSV',
    importLabel: 'Import',
    imported: (count: number) => `${count} cards imported.`,
    importNone: 'No cards found in the file.',
    importKnown: 'All cards of the file are already in this note.',
    today: 'today',
    days: (count: number) => `${count} d`,
  },
}

const text = () => localizedCopy(COPY.de, COPY.en)

const GRADE_KEYS: Record<string, FlashGrade> = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' }

export function FlashcardReview({
  markdown,
  title,
  onSave,
  onClose,
}: {
  markdown: string
  title: string
  onSave: (markdown: string) => void
  onClose: () => void
}) {
  const copy = text()
  const [source, setSource] = useState(markdown)
  const sourceRef = useRef(source)
  sourceRef.current = source
  // The texts this dialog wrote itself (newest last): they come back as the prop and are not external changes.
  const ownSaves = useRef<string[]>([])
  const save = (value: string) => {
    ownSaves.current = [...ownSaves.current.slice(-15), value]
    onSave(value)
  }
  useEffect(() => {
    if (!shouldAdoptExternalMarkdown(markdown, sourceRef.current, ownSaves.current)) return
    undoStack.current = []
    setSource(markdown)
  }, [markdown])
  const [revealed, setRevealed] = useState(false)
  const [later, setLater] = useState<string[]>([])
  const [reviewedIds, setReviewedIds] = useState<string[]>([])
  // Distinct cards: an Again card seen again must not count twice.
  const reviewed = useMemo(() => new Set(reviewedIds).size, [reviewedIds])
  const [notice, setNotice] = useState('')
  const undoStack = useRef<Array<{ source: string; later: string[] }>>([])
  const importRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const cards = useMemo(() => cardsFromMarkdown(source), [source])
  const due = useMemo(() => dueCards(cards), [cards])
  const queue = useMemo(() => reviewQueue(due, later), [due, later])
  const card = queue[0]
  const preview = (value: FlashGrade) => {
    if (!card) return ''
    const days = gradePreviewDays(card, value)
    return days <= 0 ? copy.today : copy.days(days)
  }
  const total = reviewed + queue.length
  const cardRef = useRef(card)
  const revealedRef = useRef(revealed)
  cardRef.current = card
  revealedRef.current = revealed

  const grade = (value: FlashGrade) => {
    if (!card) return
    const id = card.id
    const next = applyReview(source, id, value)
    undoStack.current.push({ source, later })
    setReviewedIds((ids) => [...ids, id])
    setNotice('')
    setSource(next)
    setRevealed(false)
    save(next)
    setLater((current) => {
      const without = current.filter((item) => item !== id)
      return value === 'again' ? [...without, id] : without
    })
  }
  const undo = () => {
    const previous = undoStack.current.pop()
    if (!previous) return
    setSource(previous.source)
    setLater(previous.later)
    setRevealed(false)
    setReviewedIds((ids) => ids.slice(0, -1))
    setNotice(copy.undone)
    save(previous.source)
  }
  const undoRef = useRef(undo)
  undoRef.current = undo
  const gradeRef = useRef(grade)
  gradeRef.current = grade

  const exportDeck = () => {
    const blob = new Blob([cardsToTsv(cards)], { type: 'text/tab-separated-values;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${title.replace(/[\\/:*?"<>|]+/gu, '_').trim() || 'karteikarten'}.tsv`
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
  const importDeck = (file: File | undefined) => {
    if (!file) return
    void file.text().then((text) => {
      const current = sourceRef.current
      const known = new Set(cardsFromMarkdown(current).map((item) => item.front))
      const found = parseCardsTsv(text)
      const rows = found.filter((row) => !known.has(row.front))
      if (!rows.length) { setNotice(found.length ? copy.importKnown : copy.importNone); return }
      const next = rows.reduce((markdown, row) => appendQuestionCard(markdown, row.front, row.back), current)
      undoStack.current = []
      setSource(next)
      save(next)
      setNotice(copy.imported(rows.length))
    }).catch(() => setNotice(copy.importNone))
  }
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const root = dialogRef.current
    if (!root) return undefined
    return bindHandGestures(root, {
      onSwipe: (direction) => {
        if (!cardRef.current) return
        if (!revealedRef.current) {
          setRevealed(true)
          return
        }
        if (direction === 'left') gradeRef.current('again')
        else if (direction === 'right') gradeRef.current('good')
        else if (direction === 'up') gradeRef.current('easy')
        else gradeRef.current('hard')
      },
    })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      const target = event.target as HTMLElement | null
      if (target?.closest('textarea, input, [contenteditable="true"]')) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if ((event.key === 'z' || event.key === 'Z') && undoStack.current.length) {
        event.preventDefault()
        undoRef.current()
        return
      }
      if (!cardRef.current) return
      if (!revealedRef.current) {
        if (event.key === ' ' || event.key === 'Enter') {
          // A focused button (close, undo, export, import) keeps its own Space/Enter.
          if (target?.closest('button, a, select, summary')) return
          event.preventDefault()
          setRevealed(true)
        }
        return
      }
      const value = GRADE_KEYS[event.key]
      if (!value) return
      event.preventDefault()
      gradeRef.current(value)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return (
    <DialogFrame
      icon={<Layers size={18} />}
      eyebrow={copy.kicker}
      title={title}
      dynamicTitle
      titleId="cards-title"
      onClose={onClose}
      closeLabel={copy.close}
      size="md"
      className="history-dialog flashcard-dialog"
      dialogRef={dialogRef}
      dialogProps={{ 'data-hand-gesture-root': '' } as HTMLAttributes<HTMLElement>}
    >
      {!card && <p className="history-empty">{reviewed ? copy.allDone(reviewed) : cards.length ? copy.noneDue : copy.none}</p>}
      {card && (
        <div className="flashcard-dialog__card">
          <div className="flashcard-dialog__progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={reviewed} aria-label={copy.progress(reviewed, queue.length)}><span style={{ width: `${total ? Math.round((reviewed / total) * 100) : 0}%` }} /></div>
          <strong className="flashcard-dialog__front" data-i18n-ignore="">{card.front}</strong>
          {card.frontImage && <VaultImg className="lw-card-image" src={card.frontImage} draggable={false} />}
          {revealed ? <p className="flashcard-dialog__back" data-i18n-ignore="">{card.back || copy.noAnswer}</p> : <button type="button" className="secondary-button" data-autofocus="" title={copy.showHint} onClick={() => setRevealed(true)}>{copy.show}</button>}
          {revealed && (
            <div className="flashcard-dialog__grades">
              <button type="button" className="secondary-button" title="1" onClick={() => grade('again')}>{copy.again}<small className="flashcard-dialog__interval">{preview('again')}</small></button>
              <button type="button" className="secondary-button" title="2" onClick={() => grade('hard')}>{copy.hard}<small className="flashcard-dialog__interval">{preview('hard')}</small></button>
              <button type="button" className="primary-button" title="3" onClick={() => grade('good')}>{copy.good}<small className="flashcard-dialog__interval">{preview('good')}</small></button>
              <button type="button" className="primary-button" title="4" onClick={() => grade('easy')}>{copy.easy}<small className="flashcard-dialog__interval">{preview('easy')}</small></button>
            </div>
          )}
          <small>{reviewed ? copy.progress(reviewed, queue.length) : copy.status(due.length, cards.length)}</small>
        </div>
      )}
      <div className="flashcard-dialog__tools">
        <button type="button" className="secondary-button" title={copy.undo} disabled={!undoStack.current.length} onClick={undo}><Undo2 size={14} aria-hidden="true" /> {copy.undoLabel}</button>
        <button type="button" className="secondary-button" title={copy.exportTsv} disabled={!cards.length} onClick={exportDeck}><Download size={14} aria-hidden="true" /> {copy.exportLabel}</button>
        <button type="button" className="secondary-button" title={copy.importTsv} onClick={() => importRef.current?.click()}><Upload size={14} aria-hidden="true" /> {copy.importLabel}</button>
        <input ref={importRef} type="file" accept=".tsv,.csv,.txt,text/tab-separated-values,text/csv,text/plain" hidden onChange={(event) => { importDeck(event.target.files?.[0]); event.target.value = '' }} />
        {notice && <small role="status">{notice}</small>}
      </div>
    </DialogFrame>
  )
}
