import { useEffect, useRef } from 'react'
import { ClipboardPaste, Copy, FileUp, ImagePlus, Sparkles } from 'lucide-react'
import { CLOSE_FLOATING_MENUS_EVENT, aiMenuAvailable, openAiMenuAt } from '../lib/aiMenuBridge'
import { useMenuKeyboard } from '../lib/useMenuKeyboard'
import { windowTop } from '../lib/windowTop'

type PdfPictureMenuProps = {
  x: number
  y: number
  /** Text is selected on the page: offer to copy it. */
  canCopy: boolean
  onCopy: () => void
  /** Pictures from the clipboard or a file: only on a PDF note's page (a text note takes them with Ctrl+V). */
  onPaste?: () => void
  onPickFile?: () => void
  /** "PDF einfügen": the pages of another PDF go in at the clicked spot (or behind the last page of a PDF note). */
  onInsertPdf?: () => void
  onClose: () => void
}

/**
 * The right-click menu of a PDF note's page: paste a picture from the clipboard or pick one from a file, both at the
 * spot that was clicked (App remembers it), and copy selected text.
 */
export function PdfPictureMenu({ x, y, canCopy, onCopy, onPaste, onPickFile, onInsertPdf, onClose }: PdfPictureMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const onMenuKeyDown = useMenuKeyboard(menuRef, true, onClose)
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', onClose)
    document.addEventListener('keydown', closeOnEscape)
    window.addEventListener('blur', onClose)
    window.addEventListener(CLOSE_FLOATING_MENUS_EVENT, onClose)
    return () => {
      document.removeEventListener('pointerdown', onClose)
      document.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('blur', onClose)
      window.removeEventListener(CLOSE_FLOATING_MENUS_EVENT, onClose)
    }
  }, [onClose])
  const run = (action: () => void) => () => { onClose(); action() }
  return (
    <div
      ref={menuRef}
      className="file-tree__context-menu pdf-picture-menu"
      role="menu"
      aria-label={onPaste ? 'PDF-Seite' : 'Notiz'}
      onKeyDown={onMenuKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      style={{ left: Math.min(Math.max(8, x), window.innerWidth - 276), top: Math.max(8 + windowTop(), Math.min(y, window.innerHeight - 230)) }}
    >
      {canCopy && <button type="button" role="menuitem" onClick={run(onCopy)}><Copy aria-hidden="true" size={15} /> Kopieren</button>}
      {onPaste && <button type="button" role="menuitem" onClick={run(onPaste)}><ClipboardPaste aria-hidden="true" size={15} /> Bild einfügen</button>}
      {onPickFile && <button type="button" role="menuitem" onClick={run(onPickFile)}><ImagePlus aria-hidden="true" size={15} /> Bild aus Datei …</button>}
      {aiMenuAvailable() && <button type="button" role="menuitem" onClick={run(() => { openAiMenuAt({ left: x, top: y, bottom: y }, onPaste ? 'pdf' : 'note') })}><Sparkles aria-hidden="true" size={15} /> AI-Aktionen</button>}
      {onInsertPdf && <button type="button" role="menuitem" onClick={run(onInsertPdf)}><FileUp aria-hidden="true" size={15} /> PDF einfügen …</button>}
    </div>
  )
}

export default PdfPictureMenu
