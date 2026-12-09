/** Real AcroForm widgets of a page (pdf.js `getAnnotations`) as form fields. They win over everything guessed. */
import { applyMatrix, type Matrix } from './geometry'
import type { PdfFormAcroType, RawFormField } from './types'

/** The part of a pdf.js widget annotation this reads. */
export type PdfFormAnnotation = {
  subtype?: string
  fieldType?: string
  fieldName?: string
  rect?: ArrayLike<number>
  hidden?: boolean
  readOnly?: boolean
  password?: boolean
  multiLine?: boolean
  comb?: boolean
  maxLen?: number
  checkBox?: boolean
  radioButton?: boolean
  pushButton?: boolean
  combo?: boolean
  textAlignment?: number | null
  defaultAppearanceData?: { fontSize?: number } | null
}

/** Keeps only what the detector needs, so the message to the worker stays small and cloneable. */
export const slimPdfFormAnnotations = (annotations: readonly unknown[]): PdfFormAnnotation[] => {
  const slim: PdfFormAnnotation[] = []
  for (const entry of annotations) {
    const raw = entry as PdfFormAnnotation | null
    if (!raw || raw.subtype !== 'Widget' || !raw.rect || raw.rect.length < 4) continue
    slim.push({
      subtype: 'Widget',
      fieldType: raw.fieldType,
      fieldName: typeof raw.fieldName === 'string' ? raw.fieldName.slice(0, 200) : undefined,
      rect: Array.from(raw.rect).slice(0, 4).map(Number),
      hidden: Boolean(raw.hidden),
      readOnly: Boolean(raw.readOnly),
      password: Boolean(raw.password),
      multiLine: Boolean(raw.multiLine),
      comb: Boolean(raw.comb),
      maxLen: Number(raw.maxLen) || 0,
      checkBox: Boolean(raw.checkBox),
      radioButton: Boolean(raw.radioButton),
      pushButton: Boolean(raw.pushButton),
      combo: Boolean(raw.combo),
      textAlignment: typeof raw.textAlignment === 'number' ? raw.textAlignment : null,
      defaultAppearanceData: { fontSize: Number(raw.defaultAppearanceData?.fontSize) || 0 },
    })
  }
  return slim
}

export const acroFormFields = (annotations: readonly PdfFormAnnotation[], base: ArrayLike<number>, width: number, height: number): RawFormField[] => {
  const matrix = Array.from(base).slice(0, 6) as Matrix
  const fields: RawFormField[] = []
  for (const widget of annotations) {
    if (widget.subtype !== 'Widget' || widget.hidden || widget.readOnly || !widget.rect) continue
    let type: PdfFormAcroType | null = null
    if (widget.fieldType === 'Tx') {
      if (widget.password) continue
      type = widget.comb && (widget.maxLen ?? 0) > 1 ? 'comb' : widget.multiLine ? 'multiline' : 'text'
    } else if (widget.fieldType === 'Btn') {
      if (widget.pushButton) continue
      type = widget.radioButton ? 'radio' : widget.checkBox ? 'checkbox' : null
    } else if (widget.fieldType === 'Ch' && widget.combo) {
      type = 'text'
    }
    if (!type) continue
    const [ax, ay] = applyMatrix(matrix, Number(widget.rect[0]), Number(widget.rect[1]))
    const [bx, by] = applyMatrix(matrix, Number(widget.rect[2]), Number(widget.rect[3]))
    const x = Math.max(0, Math.min(ax, bx))
    const y = Math.max(0, Math.min(ay, by))
    const w = Math.min(width, Math.max(ax, bx)) - x
    const h = Math.min(height, Math.max(ay, by)) - y
    if (!(w >= 4) || !(h >= 4)) continue
    const align = widget.textAlignment === 1 ? 'center' : widget.textAlignment === 2 ? 'right' : undefined
    fields.push({
      kind: 'acro',
      x, y, w, h,
      ...(type === 'comb' ? { cells: Math.min(60, widget.maxLen ?? 0) } : {}),
      source: 'acro',
      confidence: 1,
      acro: {
        type,
        ...(widget.fieldName ? { name: widget.fieldName } : {}),
        ...((widget.defaultAppearanceData?.fontSize ?? 0) > 0 ? { fontSize: widget.defaultAppearanceData?.fontSize } : {}),
        ...((widget.maxLen ?? 0) > 0 ? { maxLen: widget.maxLen } : {}),
        ...(align ? { align } : {}),
      },
    })
  }
  return fields
}
