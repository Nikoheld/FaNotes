import type { InkInclude } from '../lib/inkRecognition'

/** What a conversion found to be crossed out or drawn, and which of it was read after all. */
export type ConversionExtras = { words: number; drawing: boolean; include: InkInclude }

const wordsText = (count: number, read: boolean) => (count === 1
  ? read ? '1 durchgestrichenes Wort mitgelesen' : '1 durchgestrichenes Wort ausgelassen'
  : read ? `${count} durchgestrichene Wörter mitgelesen` : `${count} durchgestrichene Wörter ausgelassen`)

/** Crossed-out words and drawings the conversion left out. Each can be read too, and left out again. */
export function ConversionLeftOut({ words, drawing, include, onInclude }: ConversionExtras & { onInclude: (include: InkInclude) => void }) {
  const rows = [
    ...(words > 0 ? [{ key: 'words' as const, text: wordsText(words, Boolean(include.words)) }] : []),
    ...(drawing ? [{ key: 'drawing' as const, text: include.drawing ? 'Zeichnung mitgelesen' : 'Zeichnung ausgelassen' }] : []),
  ]
  return rows.map(({ key, text }) => (
    <div key={key} className="lw-conversion-progress" role="status" data-testid={`conversion-left-out-${key}`}>
      <span>{text}</span>
      <button type="button" onClick={() => onInclude({ ...include, [key]: !include[key] })}>{include[key] ? 'Weglassen' : 'Mitlesen'}</button>
    </div>
  ))
}
