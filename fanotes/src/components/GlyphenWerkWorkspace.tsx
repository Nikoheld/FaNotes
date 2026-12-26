import { readableError } from '../lib/fileErrors'
import { Database, LoaderCircle, ShieldCheck, Upload, X } from 'lucide-react'
import { getUiLanguage } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MathLayoutExample } from '../../../src/lib/recognition'
import type { LabelDefinition, Sample, Stroke } from '../../../src/types'
import {
  loadRecognitionResources,
  putHandwritingLabels,
  putHandwritingSamples,
  removeHandwritingSamples,
  replaceManagedMathLayoutExamples,
} from '../lib/handwritingDb'
import {
  glyphenWerkExactProjectionIsIndependent,
  validatedGlyphenWerkTextPrefixHint,
} from '../lib/glyphenWerkRecognitionBridge'
import { HandwritingTeach } from './HandwritingTeach'

const SAMPLE_IDS_KEY = 'fanotes-glyphenwerk-sample-ids.v1'
const LAYOUT_IDS_KEY = 'fanotes-glyphenwerk-layout-ids.v1'
const MAX_SAMPLES_PER_MESSAGE = 12_000
const MAX_LAYOUTS_PER_MESSAGE = 50_000
const MAX_LABELS_PER_MESSAGE = 2_048

type GlyphenWerkMessage = {
  type?: unknown
  schemaVersion?: unknown
  samples?: unknown
  labels?: unknown
  layouts?: unknown
  ids?: unknown
  view?: unknown
  sampleCount?: unknown
  uniqueLabelCount?: unknown
  requestId?: unknown
  strokes?: unknown
  language?: unknown
  textPrefixHint?: unknown
}

const MAX_RECOGNITION_STROKES = 2_048
const MAX_RECOGNITION_POINTS = 80_000

const boundedNumber = (value: unknown, minimum: number, maximum: number) => (
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum
)

const recognitionStrokes = (value: unknown): Stroke[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RECOGNITION_STROKES) return null
  let pointCount = 0
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
    const stroke = candidate as Partial<Stroke>
    if (
      !Array.isArray(stroke.points)
      || !stroke.points.length
      || stroke.points.length > 5_000
      || !boundedNumber(stroke.baseWidth, 0.25, 80)
      || typeof stroke.pressureEnabled !== 'boolean'
    ) return null
    pointCount += stroke.points.length
    if (pointCount > MAX_RECOGNITION_POINTS) return null
    for (const point of stroke.points) {
      if (
        !point
        || typeof point !== 'object'
        || !boundedNumber(point.x, -0.05, 1.05)
        || !boundedNumber(point.y, -0.05, 1.05)
        || !boundedNumber(point.pressure, 0, 1)
      ) return null
    }
  }
  return value as Stroke[]
}

const APPEARANCE_VARIABLES = [
  'bg',
  'bg-elevated',
  'panel',
  'panel-strong',
  'panel-hover',
  'border',
  'border-strong',
  'text',
  'text-soft',
  'text-muted',
  'danger',
  'success',
  'warning',
  'shadow',
  'accent',
  'accent-secondary',
  'accent-readable',
  'on-accent',
  'ui-font',
] as const

export type GlyphenWerkAppearance = {
  theme: 'dark' | 'light' | 'midnight' | 'forest' | 'aurora' | 'sepia' | 'snow' | 'oled' | 'hyprland'
  reduceMotion: boolean
}

/** `teach` is drawn here; the others are pages of the embedded GlyphenWerk (single characters). */
export type GlyphenWerkView = 'teach' | 'capture' | 'test' | 'collection' | 'export'

export type GlyphenWerkWorkspaceProps = {
  activeView: GlyphenWerkView
  recognitionLanguage?: string
  appearance: GlyphenWerkAppearance
  onClose: () => void
  onViewChange?: (view: GlyphenWerkView) => void
  onTrainingChanged?: (sampleCount: number) => void | Promise<void>
  onImportTraining?: (file: File) => Promise<void>
  onLineNotKept?: () => void
}

const isGlyphenWerkView = (value: unknown): value is GlyphenWerkView => value === 'capture' || value === 'test' || value === 'collection' || value === 'export'

const readManagedIds = (key: string, maximum: number) => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(parsed) || parsed.length > maximum) return []
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 160))]
  } catch {
    return []
  }
}

const writeManagedIds = (key: string, ids: string[]) => {
  localStorage.setItem(key, JSON.stringify([...new Set(ids)]))
}

const records = <T,>(value: unknown, maximum: number, label: string): T[] => {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} enthält ungültig viele Einträge.`)
  return value as T[]
}

const stringIds = (value: unknown) => {
  const ids = records<unknown>(value, MAX_SAMPLES_PER_MESSAGE, 'Die GlyphenWerk-Löschliste')
  if (ids.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 160)) {
    throw new Error('Die GlyphenWerk-Löschliste enthält eine ungültige ID.')
  }
  return [...new Set(ids as string[])]
}

export function GlyphenWerkWorkspace({ activeView, recognitionLanguage, appearance, onClose, onViewChange, onTrainingChanged, onImportTraining, onLineNotKept }: GlyphenWerkWorkspaceProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const synchronizationRef = useRef<Promise<void>>(Promise.resolve())
  const [state, setState] = useState<'loading' | 'syncing' | 'ready' | 'error'>('loading')
  const [sampleCount, setSampleCount] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState(false)

  const recognizeTextRequest = useCallback(async (message: GlyphenWerkMessage) => {
    if (
      message.schemaVersion !== 1
      || message.type !== 'glyphenwerk:recognize-neural'
      || typeof message.requestId !== 'string'
      || message.requestId.length < 8
      || message.requestId.length > 100
      || (message.language !== 'de' && message.language !== 'en')
    ) return
    const strokes = recognitionStrokes(message.strokes)
    if (!strokes) return
    const textPrefixHint = validatedGlyphenWerkTextPrefixHint(message.textPrefixHint)
    const respond = (payload: Record<string, unknown>) => iframeRef.current?.contentWindow?.postMessage({
      type: 'glyphenwerk:neural-result',
      schemaVersion: 1,
      requestId: message.requestId,
      ...payload,
    }, '*')
    try {
      const [{ recognizeInk }, { activateInkPersonalization }] = await Promise.all([
        import('../lib/inkRecognition'),
        import('../lib/inkPersonalization'),
      ])
      await activateInkPersonalization(message.language).catch(() => null)
      const ink = await recognizeInk(strokes, message.language, 900, 560, { readEverything: true })
      respond({
        text: ink.text.slice(0, 4_000),
        // Exact reprojection needs a line that is independent of the child's own evidence. The shared recognizer folds
        // the local personalization into ink.text, so there is no separate neural line to compare: a personalized
        // result is never independent (comparing ink.text with itself would always say yes).
        exactProjectionSafe: !ink.personalized && glyphenWerkExactProjectionIsIndependent(textPrefixHint, ink.text, ink.text),
        confidence: ink.confidence,
        lineCount: ink.lines.length,
        wordCount: ink.wordCount,
        knownWordRatio: ink.knownWordRatio,
        personalizedCharacters: ink.personalized ? ink.lines.reduce((sum, line) => sum + line.characters.length, 0) : 0,
        classicalCharacters: 0,
        personalizedSource: ink.personalized ? 'personalized' : 'neural',
        personalizedConfidence: ink.confidence,
        alternatives: ink.lines.map((line) => line.alternatives.slice(0, 3)),
        engine: ink.engine,
        modelVersion: ink.modelVersion,
        durationMs: Math.round(ink.timings.totalMs),
      })
    } catch (reason) {
      respond({
        text: '',
        confidence: 0,
        error: reason instanceof Error ? reason.message.slice(0, 300) : 'Neural recognition failed.',
      })
    }
  }, [])

  const sendNavigation = useCallback((view: GlyphenWerkView) => {
    if (view === 'teach') return
    iframeRef.current?.contentWindow?.postMessage({
      type: 'glyphenwerk:navigate',
      schemaVersion: 1,
      view,
    }, '*')
  }, [])

  const sendAppearance = useCallback(() => {
    const host = iframeRef.current?.closest<HTMLElement>('.app-shell')
    if (!host) return
    const computed = getComputedStyle(host)
    const palette = Object.fromEntries(APPEARANCE_VARIABLES.map((name) => [
      name,
      computed.getPropertyValue(`--${name}`).trim(),
    ]))
    iframeRef.current?.contentWindow?.postMessage({
      type: 'glyphenwerk:appearance',
      schemaVersion: 1,
      theme: appearance.theme,
      dark: !computed.colorScheme.includes('light'),
      reduceMotion: appearance.reduceMotion,
      palette,
    }, '*')
  }, [appearance.reduceMotion, appearance.theme])

  useEffect(() => sendNavigation(activeView), [activeView, sendNavigation])
  useEffect(() => sendAppearance(), [sendAppearance])

  const finishSynchronization = useCallback(async () => {
    const resources = await loadRecognitionResources(true)
    setSampleCount(resources.sampleCount)
    setState('ready')
    setError(null)
    await onTrainingChanged?.(resources.sampleCount)
  }, [onTrainingChanged])

  const importZip = async (file: File | undefined) => {
    if (!file || !onImportTraining || importBusy) return
    setImportBusy(true)
    try {
      await onImportTraining(file)
      await finishSynchronization()
    } finally {
      setImportBusy(false)
      if (importInputRef.current) importInputRef.current.value = ''
    }
  }

  const synchronize = useCallback(async (message: GlyphenWerkMessage) => {
    if (message.schemaVersion !== 1 || typeof message.type !== 'string') return
    setState('syncing')

    if (message.type === 'glyphenwerk:sync') {
      const samples = records<Sample>(message.samples, MAX_SAMPLES_PER_MESSAGE, 'Das GlyphenWerk-Training')
      const labels = records<LabelDefinition>(message.labels, MAX_LABELS_PER_MESSAGE, 'Die GlyphenWerk-Symbolklassen')
      const layouts = records<MathLayoutExample>(message.layouts, MAX_LAYOUTS_PER_MESSAGE, 'Das GlyphenWerk-Layouttraining')
      const previousSampleIds = readManagedIds(SAMPLE_IDS_KEY, MAX_SAMPLES_PER_MESSAGE)
      const incomingSampleIds = new Set(samples.map((sample) => sample?.id).filter((id): id is string => typeof id === 'string'))
      await removeHandwritingSamples(previousSampleIds.filter((id) => !incomingSampleIds.has(id)))
      await putHandwritingLabels(labels)
      const storedSampleIds = await putHandwritingSamples(samples)
      const retainedSampleIds = previousSampleIds.filter((id) => incomingSampleIds.has(id))
      writeManagedIds(SAMPLE_IDS_KEY, [...retainedSampleIds, ...storedSampleIds])

      const previousLayoutIds = readManagedIds(LAYOUT_IDS_KEY, MAX_LAYOUTS_PER_MESSAGE)
      const storedLayoutIds = await replaceManagedMathLayoutExamples(layouts, previousLayoutIds)
      writeManagedIds(LAYOUT_IDS_KEY, storedLayoutIds)
      await finishSynchronization()
      return
    }

    if (message.type === 'glyphenwerk:samples-added') {
      const samples = records<Sample>(message.samples, MAX_SAMPLES_PER_MESSAGE, 'Das GlyphenWerk-Training')
      const storedIds = await putHandwritingSamples(samples)
      writeManagedIds(SAMPLE_IDS_KEY, [
        ...readManagedIds(SAMPLE_IDS_KEY, MAX_SAMPLES_PER_MESSAGE),
        ...storedIds,
      ])
      await finishSynchronization()
      return
    }

    if (message.type === 'glyphenwerk:samples-removed') {
      const requestedIds = stringIds(message.ids)
      const managedIds = readManagedIds(SAMPLE_IDS_KEY, MAX_SAMPLES_PER_MESSAGE)
      const requestedSet = new Set(requestedIds)
      const removableIds = managedIds.filter((id) => requestedSet.has(id))
      await removeHandwritingSamples(removableIds)
      writeManagedIds(SAMPLE_IDS_KEY, managedIds.filter((id) => !requestedSet.has(id)))
      await finishSynchronization()
      return
    }

    if (message.type === 'glyphenwerk:labels-added') {
      await putHandwritingLabels(records<LabelDefinition>(message.labels, MAX_LABELS_PER_MESSAGE, 'Die GlyphenWerk-Symbolklassen'))
      await finishSynchronization()
      return
    }

    if (message.type === 'glyphenwerk:layouts-replaced') {
      const layouts = records<MathLayoutExample>(message.layouts, MAX_LAYOUTS_PER_MESSAGE, 'Das GlyphenWerk-Layouttraining')
      const storedIds = await replaceManagedMathLayoutExamples(
        layouts,
        readManagedIds(LAYOUT_IDS_KEY, MAX_LAYOUTS_PER_MESSAGE),
      )
      writeManagedIds(LAYOUT_IDS_KEY, storedIds)
      await finishSynchronization()
    }
  }, [finishSynchronization])

  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== iframeRef.current?.contentWindow || !event.data || typeof event.data !== 'object') return
      const message = event.data as GlyphenWerkMessage
      if (message.schemaVersion === 1 && message.type === 'glyphenwerk:ready') {
        sendNavigation(activeView)
        sendAppearance()
        return
      }
      if (message.schemaVersion === 1 && message.type === 'glyphenwerk:view-changed' && isGlyphenWerkView(message.view)) {
        // The embedded page announces its own start page while the teaching view is open.
        if (activeView !== 'teach') onViewChange?.(message.view)
        if (Number.isSafeInteger(message.sampleCount) && Number(message.sampleCount) >= 0) {
          setSampleCount(Number(message.sampleCount))
        }
        return
      }
      if (message.schemaVersion === 1 && message.type === 'glyphenwerk:recognize-neural') {
        void recognizeTextRequest(message)
        return
      }
      synchronizationRef.current = synchronizationRef.current
        .then(() => synchronize(message))
        .catch((reason: unknown) => {
          setState('error')
          setError(readableError(reason, 'GlyphenWerk konnte nicht synchronisiert werden.'))
        })
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [activeView, onViewChange, recognizeTextRequest, sendAppearance, sendNavigation, synchronize])

  useEffect(() => {
    const subscribe = window.fanotes?.onSheetZoom
    if (typeof subscribe !== 'function') return undefined
    return subscribe((direction) => {
      if (direction !== 'in' && direction !== 'out') return
      iframeRef.current?.contentWindow?.postMessage({
        type: 'glyphenwerk:sheet-zoom',
        schemaVersion: 1,
        direction,
      }, '*')
    })
  }, [])

  return <section className="glyphenwerk-workspace" data-hand-gesture-root="" aria-label="GlyphenWerk Training und Test">
    <header className="glyphenwerk-workspace-header">
      <div className="glyphenwerk-workspace-title">
        <span><Database size={18} /></span>
        <div><strong>GlyphenWerk</strong></div>
      </div>
      {/* About the single characters: in the teaching view only a failure is worth a word. */}
      <div className={`glyphenwerk-sync-state is-${state}`} role="status" hidden={activeView === 'teach' && state !== 'error'}>
        {state === 'loading' || state === 'syncing'
          ? <LoaderCircle className="spin" size={14} />
          : <ShieldCheck size={14} />}
        <span>{state === 'loading'
          ? 'Wird lokal geladen …'
          : state === 'syncing'
            ? 'Training wird übernommen …'
            : state === 'error'
              ? error ?? 'Synchronisierung fehlgeschlagen'
              : `${sampleCount ?? 0} Beispiele direkt in FaNotes aktiv`}</span>
      </div>
      {onImportTraining && activeView !== 'teach' && <>
        <button type="button" className="glyphenwerk-import" disabled={importBusy} onClick={() => importInputRef.current?.click()} title="GlyphenWerk-ZIP importieren">
          {importBusy ? <LoaderCircle className="spin" size={14} /> : <Upload size={14} />}<span>ZIP importieren</span>
        </button>
        <input ref={importInputRef} type="file" accept=".zip,application/zip" hidden onChange={(event) => void importZip(event.target.files?.[0])} />
      </>}
      <button type="button" className="glyphenwerk-close" onClick={onClose} aria-label="GlyphenWerk schließen" title="GlyphenWerk schließen"><X size={17} /></button>
    </header>
    {activeView === 'teach' && <HandwritingTeach initialLanguage={recognitionLanguage === 'en' ? 'en' : 'de'} themeKey={appearance.theme} onLineNotKept={onLineNotKept} />}
    <iframe
      ref={iframeRef}
      hidden={activeView === 'teach'}
      className="glyphenwerk-frame"
      src={`./glyphenwerk/index.html?embedded=1&lang=${getUiLanguage()}`}
      title="GlyphenWerk – Handschrift trainieren und testen"
      // allow-same-origin stays (QA-034, verified): the page is served from file://, and without it the frame gets an
      // opaque origin, Chromium refuses its module script (CORS) and the frame stays empty. frame-src/frame-ancestors
      // limit the frame to the app's own bundled GlyphenWerk page, so the sandbox-escape warning is about our own code.
      sandbox="allow-scripts allow-same-origin allow-downloads allow-modals"
      allow="clipboard-write"
      onLoad={() => {
        setState((current) => current === 'error' ? current : 'syncing')
        sendNavigation(activeView)
        sendAppearance()
      }}
    />
  </section>
}
