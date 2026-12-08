// Test-only page: small older components, chosen with ?c=<name>. Used by check-small-components-browser.mjs.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { FlashcardReview } from '../../src/components/FlashcardReview'
import { CommandPalette } from '../../src/components/CommandPalette'
import { MarginTranscript } from '../../src/components/MarginTranscript'

const w = window as unknown as { fanotes?: Record<string, unknown>; __log: string[] }
w.fanotes = { platform: 'web' }
w.__log = []
const params = new URLSearchParams(location.search)
const cards = '## Lernfragen\n\n<details><summary>Frage eins</summary>Antwort eins</details>\n\n<details><summary>Frage zwei</summary>Antwort zwei</details>\n'
const views: Record<string, JSX.Element> = {
  palette: <CommandPalette actions={[{ id: 'a', label: 'Alpha Befehl', group: 'Test', run: () => w.__log.push('run-a') }]} onClose={() => w.__log.push('close')} />,
  margin: <MarginTranscript transcript={'Hallo Welt Hallo\nzweite Zeile'} onCorrect={(from, to, line, occurrence) => w.__log.push(`${from}>${to}@${line}#${occurrence}`)} />,
  flash: <FlashcardReview markdown={cards} title="Test" onSave={() => w.__log.push('save')} onClose={() => w.__log.push('close')} />,
}
createRoot(document.getElementById('root')!).render(<StrictMode>{views[params.get('c') ?? 'margin']}</StrictMode>)
