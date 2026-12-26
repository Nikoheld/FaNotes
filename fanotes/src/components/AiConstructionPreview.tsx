import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ConstructionDrawing } from '../lib/aiConstruct/drawing'
import { uiFormat, uiText } from '../i18n'

/**
 * Preview of an AI construction in the result card with its steps ("Schritt für Schritt"): picking a step, or the
 * arrows, shows the construction up to that step; nothing picked shows all of it.
 */
export function AiConstructionPreview({ drawing }: { drawing: ConstructionDrawing }) {
  const [step, setStep] = useState<number | null>(null)
  const steps = drawing.steps
  const limit = step === null || step + 1 >= steps.length ? Infinity : steps[step + 1].element
  const margin = 6
  const viewBox = `${drawing.bounds.minX - margin} ${drawing.bounds.minY - margin} ${drawing.width + 2 * margin} ${drawing.height + 2 * margin}`
  const lines = useMemo(() => drawing.items.map((item, index) => ({ item, index, d: item.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ') })), [drawing])
  const move = (delta: number) => setStep((current) => {
    const next = (current ?? (delta > 0 ? -1 : steps.length)) + delta
    return next < 0 || next >= steps.length ? null : next
  })
  return (
    <div className="ai-construct-preview">
      <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" role="img" aria-label={uiText('Vorschau der Konstruktion', 'Preview of the construction')}>
        {lines.map(({ item, index, d }) => item.element < limit && (
          <polyline key={index} points={d} fill="none" vectorEffect="non-scaling-stroke"
            className={item.role === 'construction' ? 'is-helper' : ''}
            data-current={step !== null && item.element >= steps[step].element ? '' : undefined} />
        ))}
      </svg>
      {steps.length > 0 && <>
        <div className="ai-construct-stepper">
          <button type="button" onClick={() => move(-1)} aria-label={uiText('Vorheriger Schritt', 'Previous step')}><ChevronLeft size={14} /></button>
          <span>{step === null ? uiFormat('{p1} Schritte', '{p1} steps', { p1: steps.length }) : uiFormat('Schritt {p1} von {p2}', 'Step {p1} of {p2}', { p1: step + 1, p2: steps.length })}</span>
          <button type="button" onClick={() => move(1)} aria-label={uiText('Nächster Schritt', 'Next step')}><ChevronRight size={14} /></button>
        </div>
        <ol className="ai-actions-steps">
          {steps.map((entry, index) => (
            <li key={entry.element}>
              <button type="button" data-i18n-ignore="" aria-pressed={step === index} className={step === index ? 'is-on' : ''} onClick={() => setStep(step === index ? null : index)}>
                {entry.text.replace(/^\s*\d+[.)]\s*/u, '')}
              </button>
            </li>
          ))}
        </ol>
      </>}
    </div>
  )
}
