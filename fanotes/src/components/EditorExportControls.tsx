import { FileDown } from 'lucide-react'

type EditorExportControlsProps = {
  disabled?: boolean
  onExport: () => void
}

/** The note menu's export entry: it opens the export dialog (PDF, Word, LaTeX, Markdown). */
export function EditorExportControls({ disabled = false, onExport }: EditorExportControlsProps) {
  return (
    <button type="button" role="menuitem" aria-label="Exportieren …" title="PDF, Word, LaTeX oder Markdown" disabled={disabled} onClick={onExport}>
      <FileDown aria-hidden="true" size={15} />
      <span>Exportieren …</span>
      <kbd>Strg+Umschalt+X</kbd>
    </button>
  )
}
