/** What the conversion did not read: crossed-out words and drawings. One press reads them too. */
export function ConversionLeftOut({ words, drawing, onInclude }: { words: number; drawing: boolean; onInclude: () => void }) {
  if (!words && !drawing) return null
  return (
    <div className="lw-conversion-progress" role="status" data-testid="conversion-left-out">
      <span>
        {words > 0 && <span>{words === 1 ? '1 durchgestrichenes Wort ausgelassen' : `${words} durchgestrichene Wörter ausgelassen`}</span>}
        {words > 0 && drawing && ' · '}
        {drawing && <span>Zeichnung ausgelassen</span>}
      </span>
      <button type="button" title="Das Ausgelassene auch als Text lesen" onClick={onInclude}>Mitlesen</button>
    </div>
  )
}
