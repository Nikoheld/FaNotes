import { BookA, Download, Upload, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { addPersonalWords, onPersonalWordsChanged, personalWords, removePersonalWord } from '../lib/spellingSuggest'
import { uiText, uiFormat } from '../i18n'
import { parsePersonalDictionary, serializePersonalDictionary } from '../lib/spellingQuality'

/** Settings card "Wörterbuch": the words the spell checker accepts although no list knows them. */
export function PersonalDictionarySection() {
  const [version, setVersion] = useState(0)
  const [draft, setDraft] = useState('')
  const [filter, setFilter] = useState('')
  const [status, setStatus] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => onPersonalWordsChanged(() => setVersion((value) => value + 1)), [])
  const words = useMemo(() => [...personalWords()].sort((left, right) => left.localeCompare(right, 'de')), [version])
  const shown = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase('de')
    return needle ? words.filter((word) => word.includes(needle)) : words
  }, [filter, words])

  const add = () => {
    const entries = draft.split(/[\s,;]+/u).filter(Boolean)
    if (!entries.length) return
    const invalid = entries.filter((entry) => !/^\p{L}[\p{L}\p{M}'’-]*$/u.test(entry) || entry.length < 2 || entry.length > 64)
    const added = addPersonalWords(entries.filter((entry) => !invalid.includes(entry)))
    setDraft('')
    setStatus(invalid.length
      ? uiFormat('{p1} hinzugefügt, {p2} ungültig: {p3}', '{p1} added, {p2} invalid: {p3}', { p1: added, p2: invalid.length, p3: invalid.slice(0, 3).join(', ') })
      : added ? uiFormat('{p1} hinzugefügt.', '{p1} added.', { p1: added }) : uiText('Schon im Wörterbuch.', 'Already in the dictionary.'))
  }

  const exportWords = () => {
    const blob = new Blob([serializePersonalDictionary(words)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'fanotes-woerterbuch.json'
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  const importFile = (file: File | undefined) => {
    if (!file) return
    void file.text().then((text) => {
      // Our own JSON file, or a plain list with one word per line (also exported by other editors).
      let list: string[]
      try {
        list = parsePersonalDictionary(text)
      } catch {
        list = text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => /^\p{L}[\p{L}\p{M}'’-]*$/u.test(line) && line.length >= 2 && line.length <= 64)
      }
      if (!list.length) { setStatus(uiText('Keine Wörter in der Datei gefunden.', 'No words found in the file.')); return }
      { const added = addPersonalWords(list); setStatus(uiFormat('{p1} neue Wörter importiert.', '{p1} new words imported.', { p1: added })) }
    }).catch(() => setStatus(uiText('Die Datei konnte nicht gelesen werden.', 'The file could not be read.')))
  }

  return (
    <div id="settings-dictionary" className="setting-card">
      <div className="setting-card-title"><BookA size={16} /><span>Wörterbuch</span></div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Eigene Wörter</span>
          <small>Diese Wörter markiert die Rechtschreibprüfung nicht als Fehler. „Zum Wörterbuch hinzufügen“ im Kontextmenü eines unterstrichenen Wortes füllt die Liste ebenfalls. Sie bleibt auf diesem Gerät.</small>
        </div>
      </div>
      <form className="personal-dictionary__add" onSubmit={(event) => { event.preventDefault(); add() }}>
        <input type="text" className="text-field" value={draft} placeholder="Wort hinzufügen (mehrere mit Komma)" aria-label="Wort hinzufügen" onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={!draft.trim()}>Hinzufügen</button>
        <button type="button" className="icon-button" title="Importieren (JSON oder Textdatei)" aria-label="Wörterbuch importieren" onClick={() => fileRef.current?.click()}><Upload size={15} /></button>
        <button type="button" className="icon-button" title="Exportieren" aria-label="Wörterbuch exportieren" disabled={!words.length} onClick={exportWords}><Download size={15} /></button>
        <input ref={fileRef} type="file" accept=".json,.txt,application/json,text/plain" hidden onChange={(event) => { importFile(event.target.files?.[0]); event.target.value = '' }} />
      </form>
      {status && <small role="status" className="personal-dictionary__status">{status}</small>}
      {words.length > 12 && <input type="search" className="text-field personal-dictionary__filter" value={filter} placeholder="Wörterbuch durchsuchen" aria-label="Wörterbuch durchsuchen" onChange={(event) => setFilter(event.target.value)} />}
      {words.length === 0
        ? <small className="personal-dictionary__status">Noch keine eigenen Wörter.</small>
        : <ul className="personal-dictionary__list" aria-label="Eigene Wörter">
          {shown.map((word) => (
            <li key={word}><span data-i18n-ignore="">{word}</span><button type="button" className="icon-button" title="Entfernen" aria-label={`${word} entfernen`} onClick={() => { removePersonalWord(word); setStatus(uiFormat('„{p1}“ entfernt.', '"{p1}" removed.', { p1: word })) }}><X size={13} /></button></li>
          ))}
        </ul>}
    </div>
  )
}
