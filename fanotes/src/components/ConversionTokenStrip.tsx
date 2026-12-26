import { memo, useEffect, useState } from 'react'
import type { RecognitionToken } from '../../../src/lib/recognition'

/** Tokens drawn per step. A page converts to thousands of tokens; drawing them all at once froze the window for a moment. */
export const TOKEN_STRIP_STEP = 120

/**
 * The recognized characters with their alternatives. The first step is drawn at once, the rest follows one step per
 * frame-sized task, so no single render is long. Its state is its own: the drawing board does not render again for it.
 */
export const ConversionTokenStrip = memo(function ConversionTokenStrip({ tokens, onPick }: {
  tokens: RecognitionToken[]
  onPick: (tokenId: string, labelId: string) => void
}) {
  const visible = tokens.filter((token) => !token.isLayout)
  const [shown, setShown] = useState(TOKEN_STRIP_STEP)
  useEffect(() => {
    setShown(TOKEN_STRIP_STEP)
  }, [tokens])
  useEffect(() => {
    if (shown >= visible.length) return
    const timer = window.setTimeout(() => setShown((count) => count + TOKEN_STRIP_STEP), 16)
    return () => window.clearTimeout(timer)
  }, [shown, visible.length])
  return (
    <div className="lw-token-strip" aria-label="Erkannte Zeichen und Alternativen">
      {visible.slice(0, shown).map((token) => (
        <div
          className={`lw-token ${token.context?.changed ? 'is-context' : ''}`}
          key={token.id}
          title={token.context?.changed ? `Durch Wortkontext „${token.context.word}“ gewählt` : undefined}
        >
          <span className="lw-token-value" data-i18n-ignore="">{token.char}</span>
          <span className={`lw-token-score ${token.confidence < 55 ? 'is-low' : ''}`}>{token.confidence}%</span>
          {token.context?.changed && <span className="lw-token-context">Kontext</span>}
          {token.alternatives.length > 1 && <div className="lw-token-alternatives">
            {token.alternatives.slice(0, 4).map((alternative) => (
              <button
                type="button"
                key={alternative.labelId}
                className={alternative.labelId === token.labelId ? 'is-active' : ''}
                title={`${alternative.name} · ${alternative.confidence}%`}
                onClick={() => onPick(token.id, alternative.labelId)}
              ><span data-i18n-ignore="">{alternative.char}</span></button>
            ))}
          </div>}
        </div>
      ))}
    </div>
  )
})
