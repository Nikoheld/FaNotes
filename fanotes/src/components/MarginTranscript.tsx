import { useState } from 'react'
import { marginLinesFromTranscript } from '../lib/marginTranscript'
import { windowIsInactive } from '../lib/windowFocus'

export function MarginTranscript({
  transcript,
  onCorrect,
}: {
  transcript: string
  onCorrect: (from: string, to: string, lineIndex: number, occurrence: number) => void
}) {
  const lines = marginLinesFromTranscript(transcript)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  if (!lines.length) return null
  return (
    <aside className="lw-margin-transcript" aria-label="Randtranskript">
      <strong>Randtranskript</strong>
      <ol>
        {lines.map((line, index) => (
          <li key={`${index}-${line.text.slice(0, 24)}`}>
            {line.text.split(/(\s+)/u).map((part, partIndex, parts) => {
              if (!part.trim()) return <span key={partIndex}>{part}</span>
              const occurrence = parts.slice(0, partIndex).filter((earlier) => earlier === part).length
              const key = `${index}:${occurrence}:${part}`
              if (editing === key) {
                return (
                  <input
                    key={partIndex}
                    autoFocus
                    onFocus={(event) => event.currentTarget.select()}
                    value={draft}
                    aria-label="Wort korrigieren"
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        onCorrect(part, draft, index, occurrence)
                        setEditing(null)
                      }
                      if (event.key === 'Escape') setEditing(null)
                    }}
                    onBlur={() => { if (!windowIsInactive()) setEditing(null) }}
                  />
                )
              }
              return (
                <button
                  key={partIndex}
                  type="button"
                  onClick={() => { setEditing(key); setDraft(part) }}
                >
                  {part}
                </button>
              )
            })}
          </li>
        ))}
      </ol>
    </aside>
  )
}
