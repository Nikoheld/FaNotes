// The viewer shell: opens a file, builds the pages, and drives zoom, page navigation, the preview fallback, the
// information panel, downloads and printing. Everything stays in this tab; no request carries any of the note.
import { FanoteError } from '../lib/fanote'
import { ENTRY_CAPS, openNoteBytes, type EntryInfo, type ViewerNote } from './note'
import { type PageItem } from './box'
import { cleanHtml, prepareText, renderText } from './markdown'
import { buildPdfRows, buildPlainPdfPages, buildSheet, buildSidePageSheets, buildStoryPages, type PageContext } from './pages'
import { locale, t, uiLanguage } from './i18n'

const MIN_SCALE = 0.25
const MAX_SCALE = 4
const FIT_CAP = 1.3
const MAX_OPEN_BYTES = 384 * 1024 * 1024

const q = <T extends Element>(selector: string, root: ParentNode = document) => {
  const node = root.querySelector<T>(selector)
  if (!node) throw new Error(`viewer markup is missing ${selector}`)
  return node
}

const ERROR_TEXT: Partial<Record<string, string>> = {
  'not-zip': 'Das ist kein gültiges .fanote-Archiv.',
  'too-large': 'Die Datei ist grösser, als dieser Viewer im Browser öffnet.',
  'too-many-entries': 'Das Archiv enthält zu viele Einträge und wird nicht geöffnet.',
  encrypted: 'Verschlüsselte Archive werden nicht unterstützt.',
  'unsupported-method': 'Das Archiv nutzt eine nicht unterstützte Kompression.',
  'bad-entry-name': 'Das Archiv enthält unsichere Dateinamen und wird nicht geöffnet.',
  'duplicate-entry': 'Das Archiv enthält doppelte Einträge und wird nicht geöffnet.',
  symlink: 'Das Archiv enthält Verknüpfungen und wird nicht geöffnet.',
  overlap: 'Das Archiv ist manipuliert (überlappende Einträge) und wird nicht geöffnet.',
  'size-mismatch': 'Das Archiv ist manipuliert (falsche Grössenangaben) und wird nicht geöffnet.',
  'manifest-missing': 'Das Archiv ist kein FaNotes-Archiv: das Verzeichnis fehlt.',
  'manifest-invalid': 'Das Verzeichnis des Archivs ist ungültig.',
  'bad-mimetype': 'Das Archiv ist kein FaNotes-Archiv.',
  'missing-entry': 'Dem Archiv fehlt ein wichtiger Eintrag.',
}

const errorMessage = (error: unknown): string => {
  if (error instanceof FanoteError) return t(ERROR_TEXT[error.code] ?? 'Das Archiv ist beschädigt und wird nicht geöffnet.')
  return t('Die Datei konnte nicht gelesen werden.')
}

const KIND_LABEL: Record<string, string> = {
  markdown: 'Textnotiz',
  famd: 'Handschriftseite',
  pdf: 'PDF-Notiz',
  story: 'Schreibprojekt',
  unknown: 'Unbekannte Art',
}

const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const safeFileName = (name: string, fallback: string) => {
  const base = name.slice(name.lastIndexOf('/') + 1).replace(/[\u0000-\u001f\u007f\\:*?"<>|]/gu, '_').replace(/^\.+/u, '').trim()
  return (base || fallback).slice(0, 180)
}

export class NoteViewer {
  private readonly app = q<HTMLElement>('[data-app]')
  private readonly scroller = q<HTMLElement>('[data-scroll]')
  private readonly host = q<HTMLElement>('[data-pages]')
  private readonly banner = q<HTMLElement>('[data-banner]')
  private readonly pageInput = q<HTMLInputElement>('[data-page-input]')
  private readonly pageTotal = q<HTMLElement>('[data-page-total]')
  private readonly zoomLabel = q<HTMLElement>('[data-zoom-label]')
  private readonly info = q<HTMLElement>('[data-info]')
  private readonly status = q<HTMLElement>('[data-status]')
  private note: ViewerNote | null = null
  private items: PageItem[] = []
  private destroyers: Array<() => void> = []
  private urls: string[] = []
  private near = new Set<PageItem>()
  private observer: IntersectionObserver | null = null
  private farObserver: IntersectionObserver | null = null
  private scale = 1
  private fit: 'width' | 'page' | null = 'width'
  private mode: 'pages' | 'preview' = 'pages'
  private problems: string[] = []
  private blocked = { count: 0 }
  private allowRemote = false
  private current = 0
  private paintTimer = 0
  private generation = 0
  private tops: number[] = []

  constructor(private readonly onClose: () => void) {
    this.bind()
  }

  // ---- opening ----------------------------------------------------------------------------------------------------

  async openFile(file: File): Promise<void> {
    if (file.size > MAX_OPEN_BYTES) throw new FanoteError('too-large', 'too large')
    const bytes = new Uint8Array(await file.arrayBuffer())
    await this.openBytes(bytes, file.name || 'Notiz.fanote')
  }

  async openBytes(bytes: Uint8Array, fileName: string): Promise<void> {
    const note = await openNoteBytes(bytes, fileName)
    this.close()
    this.note = note
    this.allowRemote = false
    this.mode = note.readOnly || note.kind === 'unknown' ? 'preview' : 'pages'
    this.app.hidden = false
    document.title = `${note.title} · FaNotes Viewer`
    this.fillInfo()
    void note.verify().then(() => {
      if (this.note !== note || !note.broken.size) return
      this.fillInfo()
      this.showBanner('')
    })
    await this.rebuild()
  }

  describeError(error: unknown): string {
    return errorMessage(error)
  }

  close(): void {
    this.generation += 1
    this.disposeItems()
    this.note = null
    this.problems = []
    this.blocked = { count: 0 }
    this.host.replaceChildren()
    this.banner.hidden = true
  }

  private disposeItems() {
    this.observer?.disconnect()
    this.farObserver?.disconnect()
    this.near.clear()
    for (const item of this.items) item.dispose()
    for (const destroy of this.destroyers) destroy()
    for (const url of this.urls) URL.revokeObjectURL(url)
    this.items = []
    this.destroyers = []
    this.urls = []
  }

  private context(note: ViewerNote): PageContext {
    const language = uiLanguage() === 'de' ? 'de' : 'en'
    const render = (markdown: string) => cleanHtml(renderText(prepareText(markdown), new Map(), language), { allowRemoteImages: false })
    return {
      note,
      language,
      allowRemoteImages: this.allowRemote,
      t,
      url: (data, mime) => {
        const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime })
        const url = URL.createObjectURL(blob)
        this.urls.push(url)
        return url
      },
      renderInline: render,
      problem: (message) => { if (!this.problems.includes(message)) this.problems.push(message) },
      blockedRemoteImages: this.blocked,
    }
  }

  private async rebuild(): Promise<void> {
    const note = this.note
    if (!note) return
    const generation = ++this.generation
    const keep = this.fit
    this.disposeItems()
    this.problems = []
    this.blocked.count = 0
    this.host.replaceChildren()
    this.setStatus(t('Notiz wird gelesen …'))
    this.app.classList.add('is-busy')
    const context = this.context(note)
    let items: PageItem[] = []
    let failed = ''
    try {
      if (this.mode === 'preview') {
        const built = await buildPlainPdfPages(await note.read('preview.pdf', ENTRY_CAPS.pdf), t)
        items = built.items
        this.destroyers.push(built.destroy)
      } else if (note.kind === 'pdf' && note.hasDocumentPdf) {
        const built = await buildPdfRows(context, await note.read('document.pdf', ENTRY_CAPS.pdf))
        items = built.items
        this.destroyers.push(built.destroy)
      } else if (note.kind === 'pdf' && note.sidePages) {
        items = buildSidePageSheets(context)
      } else if (note.kind === 'story') {
        items = await buildStoryPages(context)
      } else {
        items = [await buildSheet(context)]
      }
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error)
      context.problem(failed)
    }
    if (generation !== this.generation) {
      for (const item of items) item.dispose()
      return
    }
    if (note.payloadError) context.problem(note.payloadError)
    this.items = items
    this.host.append(...items.map((item) => item.el))
    this.app.classList.remove('is-busy')
    this.setStatus('')
    this.fit = keep ?? 'width'
    this.applyFit()
    this.watch()
    this.updateToolbar()
    this.showBanner(failed)
    this.updateCurrent(true)
    this.fillInfo()
    if (!items.length && this.mode === 'pages' && note.hasPreview) {
      this.mode = 'preview'
      void this.rebuild()
    }
  }

  // ---- paint scheduling -------------------------------------------------------------------------------------------

  private watch() {
    const root = this.scroller
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const item = this.items.find((candidate) => candidate.el === entry.target)
        if (!item) continue
        if (entry.isIntersecting) {
          this.near.add(item)
          void item.paint()
        }
      }
    }, { root, rootMargin: '1400px 0px' })
    this.farObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) continue
        const item = this.items.find((candidate) => candidate.el === entry.target)
        if (item && this.near.has(item)) {
          this.near.delete(item)
          item.release()
        }
      }
    }, { root, rootMargin: '5000px 0px' })
    for (const item of this.items) {
      this.observer.observe(item.el)
      this.farObserver.observe(item.el)
    }
  }

  private repaintNear() {
    window.clearTimeout(this.paintTimer)
    this.paintTimer = window.setTimeout(() => {
      for (const item of this.near) void item.paint()
      this.measureTops()
    }, 40)
  }

  private measureTops() {
    this.tops = this.items.map((item) => item.el.offsetTop)
  }

  // ---- zoom -------------------------------------------------------------------------------------------------------

  private availableWidth() {
    const style = getComputedStyle(this.scroller)
    return this.scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  }

  private fitScale(kind: 'width' | 'page') {
    if (!this.items.length) return 1
    const widest = Math.max(...this.items.map((item) => item.naturalWidth))
    const byWidth = this.availableWidth() / widest
    if (kind === 'width') return Math.min(FIT_CAP, Math.max(MIN_SCALE, byWidth))
    const current = this.items[this.current] ?? this.items[0]
    const byHeight = (this.scroller.clientHeight - 24) / Math.max(1, current.naturalHeight())
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(byWidth, byHeight)))
  }

  private applyFit() {
    if (this.fit) this.setScale(this.fitScale(this.fit), this.fit)
    else this.setScale(this.scale, null)
  }

  setScale(scale: number, fit: 'width' | 'page' | null = null) {
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
    const ratio = this.scroller.scrollHeight > 0 ? this.scroller.scrollTop / this.scroller.scrollHeight : 0
    this.scale = clamped
    this.fit = fit
    for (const item of this.items) item.setScale(clamped)
    this.zoomLabel.textContent = `${Math.round(clamped * 100)} %`
    this.scroller.dataset.fit = fit ?? ''
    this.measureTops()
    if (ratio > 0) this.scroller.scrollTop = ratio * this.scroller.scrollHeight
    this.repaintNear()
  }

  zoomBy(factor: number) {
    this.setScale(this.scale * factor)
  }

  // ---- navigation -------------------------------------------------------------------------------------------------

  goTo(index: number, smooth = true) {
    if (!this.items.length) return
    const target = Math.min(this.items.length - 1, Math.max(0, index))
    this.current = target
    this.items[target].el.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' })
    this.updateCurrent(false)
  }

  private updateCurrent(force: boolean) {
    if (!this.items.length) {
      this.pageTotal.textContent = '0'
      this.pageInput.value = '0'
      return
    }
    this.measureTops()
    const top = this.scroller.scrollTop + this.scroller.clientHeight * 0.3 - this.host.offsetTop
    let index = 0
    for (let i = 0; i < this.tops.length; i += 1) if (this.tops[i] <= top) index = i
    if (force || index !== this.current) this.current = index
    this.pageInput.value = String(this.current + 1)
    this.pageTotal.textContent = String(this.items.length)
    this.pageInput.max = String(this.items.length)
    this.app.querySelector<HTMLButtonElement>('[data-nav="prev"]')!.disabled = this.current <= 0
    this.app.querySelector<HTMLButtonElement>('[data-nav="next"]')!.disabled = this.current >= this.items.length - 1
    this.pageInput.setAttribute('aria-label', t('Seite {n} von {total}', { n: this.current + 1, total: this.items.length }))
  }

  // ---- fallback and banner ----------------------------------------------------------------------------------------

  private showBanner(failed: string) {
    const note = this.note
    const text = q<HTMLElement>('[data-banner-text]', this.banner)
    const action = q<HTMLButtonElement>('[data-banner-action]', this.banner)
    const remote = q<HTMLButtonElement>('[data-banner-remote]', this.banner)
    const messages: string[] = []
    action.hidden = true
    remote.hidden = true
    if (note && this.mode === 'preview') {
      if (note.readOnly) messages.push(t('Diese Datei braucht eine neuere FaNotes-Version. Angezeigt wird die Vorschau (preview.pdf).'))
      else messages.push(t('Angezeigt wird die Vorschau (preview.pdf), nicht die Seiten der Notiz.'))
      if (note.previewStale) messages.push(t('Die Vorschau ist älter als der letzte Stand der Notiz.'))
      action.hidden = note.readOnly || note.kind === 'unknown'
      action.textContent = t('Seiten der Notiz zeigen')
    } else if (note && (this.problems.length || failed)) {
      messages.push(t('Ein Teil der Notiz lässt sich hier nicht darstellen.'))
      if (note.hasPreview) {
        messages.push(t('Die Vorschau (preview.pdf) zeigt die Notiz vollständig.'))
        action.hidden = false
        action.textContent = t('Vorschau anzeigen')
      }
    }
    if (note?.broken.size) messages.push(t('Das Archiv enthält beschädigte Einträge: {names}.', { names: [...note.broken].slice(0, 4).join(', ') }))
    if (this.blocked.count && this.mode === 'pages') {
      messages.push(t('{n} externe Bilder wurden nicht geladen.', { n: this.blocked.count }))
      remote.hidden = false
      remote.textContent = t('Externe Bilder laden')
    }
    this.banner.hidden = messages.length === 0
    text.textContent = messages.join(' ')
    for (const button of this.app.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === this.mode))
      if (button.dataset.mode === 'preview') button.disabled = !note?.hasPreview
      if (button.dataset.mode === 'pages') button.disabled = Boolean(note && (note.readOnly || note.kind === 'unknown'))
    }
  }

  private updateToolbar() {
    const note = this.note
    const download = q<HTMLButtonElement>('[data-act="download-pdf"]', this.app)
    download.title = note?.hasPreview ? t('Vorschau als PDF herunterladen') : t('Als PDF speichern (Druckdialog)')
  }

  // ---- information panel ------------------------------------------------------------------------------------------

  private fillInfo() {
    const note = this.note
    const meta = q<HTMLElement>('[data-meta]', this.info)
    const list = q<HTMLElement>('[data-attachments]', this.info)
    const notes = q<HTMLElement>('[data-info-notes]', this.info)
    meta.replaceChildren()
    list.replaceChildren()
    notes.replaceChildren()
    if (!note) return
    const date = (iso: string | undefined | null) => {
      const parsed = iso ? new Date(iso) : null
      return parsed && Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(parsed) : ''
    }
    const rows: Array<[string, string]> = []
    rows.push([t('Titel'), note.title])
    rows.push([t('Datei'), note.fileName])
    rows.push([t('Format'), note.source === 'fanote' ? `.fanote (v${note.manifest?.formatVersion ?? 1})` : note.source === 'famd' ? '.famd' : '.md'])
    rows.push([t('Art'), t(KIND_LABEL[note.kind] ?? KIND_LABEL.unknown)])
    if (note.manifest) {
      rows.push([t('Erstellt'), date(note.manifest.created)])
      rows.push([t('Geändert'), date(note.manifest.modified)])
      const generator = note.manifest.generator
      rows.push([t('Erstellt mit'), `${generator.app} ${generator.version} (${generator.platform})`])
      rows.push([t('Inhalts-Prüfsumme'), note.manifest.contentHash.slice(0, 16)])
      rows.push([t('Vorschau'), note.hasPreview ? (note.previewStale ? t('veraltet') : t('aktuell')) : t('keine')])
    } else if (note.payload?.updatedAt) {
      rows.push([t('Geändert'), date(note.payload.updatedAt)])
    }
    rows.push([t('Grösse'), formatBytes(note.size)])
    const strokes = typeof (note.payload?.ink as { strokes?: unknown[] } | null)?.strokes?.length === 'number' ? ((note.payload!.ink as { strokes: unknown[] }).strokes.length) : 0
    if (note.markdown.trim()) rows.push([t('Text'), t('{n} Wörter', { n: note.markdown.trim().split(/\s+/u).length })])
    if (strokes) rows.push([t('Tinte'), t('{n} Striche', { n: strokes })])
    const fields = note.payload?.textFields?.length ?? 0
    if (fields) rows.push([t('Textfelder'), String(fields)])
    const annotations = note.payload?.annotations?.length ?? 0
    if (annotations) rows.push([t('Anmerkungen'), String(annotations)])
    const links = note.payload?.noteLinks?.length ?? 0
    if (links) rows.push([t('Verknüpfungen'), String(links)])
    if (note.pictures.size) rows.push([t('Bilder'), String(note.pictures.size)])
    for (const [label, value] of rows) {
      if (!value) continue
      const dt = document.createElement('dt')
      dt.textContent = label
      const dd = document.createElement('dd')
      dd.textContent = value
      meta.append(dt, dd)
    }
    if (note.warnings.length) {
      const warning = document.createElement('p')
      warning.className = 'vw-warning'
      warning.textContent = t('Das Archiv wurde mit einem anderen Programm bearbeitet; die Prüfsummen stimmen nicht ganz.')
      notes.append(warning)
    }
    if (note.source !== 'fanote') {
      const hint = document.createElement('p')
      hint.textContent = t('Ältere Datei ohne Archiv: Bilder und Arbeitsblätter aus dem Vault sind darin nicht enthalten.')
      notes.append(hint)
    }
    const entries: EntryInfo[] = note.entries
    if (note.legacyBytes) entries.length = 0
    if (note.legacyBytes) {
      list.append(this.entryRow({ name: note.fileName, size: note.size, role: t('Originaldatei') }))
    }
    for (const entry of entries) list.append(this.entryRow(entry))
  }

  private entryRow(entry: EntryInfo) {
    const item = document.createElement('li')
    const name = document.createElement('span')
    name.className = 'vw-entry-name'
    name.textContent = entry.name
    const detail = document.createElement('span')
    detail.className = 'vw-entry-detail'
    detail.textContent = `${t(entry.role)} · ${formatBytes(entry.size)}`
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn btn-quiet vw-entry-download'
    button.textContent = t('Herunterladen')
    button.setAttribute('aria-label', `${t('Herunterladen')}: ${entry.name}`)
    if (this.note?.broken.has(entry.name)) {
      button.disabled = true
      detail.textContent = `${t('beschädigt')} · ${formatBytes(entry.size)}`
    }
    button.addEventListener('click', () => { void this.downloadEntry(entry) })
    item.append(name, detail, button)
    return item
  }

  private download(data: Uint8Array | string, name: string) {
    const blob = new Blob([data as BlobPart], { type: 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = safeFileName(name, 'FaNotes-Datei')
    anchor.rel = 'noopener'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  private async downloadEntry(entry: EntryInfo) {
    const note = this.note
    if (!note) return
    try {
      if (note.legacyBytes) this.download(note.legacyBytes, note.fileName)
      else if (entry.name === 'manifest.json') this.download(JSON.stringify(note.manifest, null, 2), 'manifest.json')
      else this.download(await note.read(entry.name, ENTRY_CAPS.pdf), entry.name)
    } catch {
      this.setStatus(t('Der Eintrag konnte nicht gelesen werden.'))
    }
  }

  private async downloadPdf() {
    const note = this.note
    if (!note) return
    try {
      if (note.hasPreview) {
        const bytes = await note.read('preview.pdf', ENTRY_CAPS.pdf)
        this.downloadTyped(bytes, `${note.title}.pdf`, 'application/pdf')
        return
      }
      if (note.hasDocumentPdf && note.kind === 'pdf' && !note.payload && !note.sidePages) {
        this.downloadTyped(await note.read('document.pdf', ENTRY_CAPS.pdf), `${note.title}.pdf`, 'application/pdf')
        return
      }
    } catch {
      // Fall through to printing.
    }
    await this.print()
  }

  private downloadTyped(bytes: Uint8Array, name: string, type: string) {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = safeFileName(name, 'Notiz.pdf')
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  private async print() {
    const previous = { scale: this.scale, fit: this.fit }
    if (this.items.length) {
      const widest = Math.max(...this.items.map((item) => item.naturalWidth))
      this.setScale(Math.min(2, 700 / widest))
      await Promise.all(this.items.map((item) => item.paint()))
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const restore = () => {
      window.removeEventListener('afterprint', restore)
      this.setScale(previous.scale, previous.fit)
    }
    window.addEventListener('afterprint', restore)
    window.print()
  }

  private setStatus(text: string) {
    this.status.textContent = text
  }

  // ---- wiring -----------------------------------------------------------------------------------------------------

  private bind() {
    const app = this.app
    const on = (selector: string, handler: (event: Event) => void) => {
      for (const node of app.querySelectorAll(selector)) node.addEventListener('click', handler)
    }
    on('[data-nav="prev"]', () => this.goTo(this.current - 1))
    on('[data-nav="next"]', () => this.goTo(this.current + 1))
    on('[data-zoom="in"]', () => this.zoomBy(1.2))
    on('[data-zoom="out"]', () => this.zoomBy(1 / 1.2))
    on('[data-zoom="fit-width"]', () => this.setScale(this.fitScale('width'), 'width'))
    on('[data-zoom="fit-page"]', () => this.setScale(this.fitScale('page'), 'page'))
    on('[data-act="download-pdf"]', () => { void this.downloadPdf() })
    on('[data-act="print"]', () => { void this.print() })
    on('[data-act="info"]', () => {
      const open = this.info.hidden
      this.info.hidden = !open
      app.classList.toggle('has-info', open)
      app.querySelector('[data-act="info"]')?.setAttribute('aria-expanded', String(open))
      window.setTimeout(() => this.applyFitIfFitting(), 60)
    })
    on('[data-act="info-close"]', () => {
      this.info.hidden = true
      app.classList.remove('has-info')
      app.querySelector('[data-act="info"]')?.setAttribute('aria-expanded', 'false')
      window.setTimeout(() => this.applyFitIfFitting(), 60)
    })
    on('[data-act="theme"]', () => {
      const root = document.documentElement
      const dark = root.dataset.theme === 'dark' || (root.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
      const next = dark ? 'light' : 'dark'
      root.dataset.theme = next
      try { localStorage.setItem('fanotes-site-theme', next) } catch { /* storage can be blocked */ }
      app.querySelector('[data-act="theme"]')?.setAttribute('aria-pressed', String(next === 'dark'))
    })
    on('[data-mode]', (event) => {
      const mode = (event.currentTarget as HTMLElement).dataset.mode === 'preview' ? 'preview' : 'pages'
      if (mode === this.mode) return
      this.mode = mode
      void this.rebuild()
    })
    q<HTMLButtonElement>('[data-banner-action]', this.banner).addEventListener('click', () => {
      this.mode = this.mode === 'preview' ? 'pages' : 'preview'
      void this.rebuild()
    })
    q<HTMLButtonElement>('[data-banner-remote]', this.banner).addEventListener('click', () => {
      this.allowRemote = true
      void this.rebuild()
    })
    this.pageInput.addEventListener('change', () => this.goTo((Number(this.pageInput.value) || 1) - 1))
    this.pageInput.addEventListener('keydown', (event) => event.stopPropagation())
    let frame = 0
    this.scroller.addEventListener('scroll', () => {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = 0; this.updateCurrent(false) })
    }, { passive: true })
    this.scroller.addEventListener('wheel', (event) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      this.zoomBy(event.deltaY < 0 ? 1.08 : 1 / 1.08)
    }, { passive: false })
    window.addEventListener('resize', () => this.applyFitIfFitting())
    this.bindPinch()
    document.addEventListener('keydown', (event) => {
      if (!this.note || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && /^(?:input|textarea|select)$/iu.test(target.tagName)) return
      if (event.key === '+' || event.key === '=') { this.zoomBy(1.2); event.preventDefault() }
      else if (event.key === '-') { this.zoomBy(1 / 1.2); event.preventDefault() }
      else if (event.key === '0') this.setScale(this.fitScale('width'), 'width')
      else if (event.key === 'PageDown' || event.key === 'ArrowRight') { if (event.key === 'PageDown' || !this.scroller.contains(target)) this.goTo(this.current + 1) }
      else if (event.key === 'PageUp' || event.key === 'ArrowLeft') { if (event.key === 'PageUp' || !this.scroller.contains(target)) this.goTo(this.current - 1) }
    })
  }

  private applyFitIfFitting() {
    if (this.fit && this.items.length) this.setScale(this.fitScale(this.fit), this.fit)
  }

  private bindPinch() {
    const pointers = new Map<number, { x: number; y: number }>()
    let start = 0
    let startScale = 1
    this.scroller.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()]
        start = Math.hypot(a.x - b.x, a.y - b.y)
        startScale = this.scale
      }
    })
    this.scroller.addEventListener('pointermove', (event) => {
      if (!pointers.has(event.pointerId)) return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size === 2 && start > 0) {
        const [a, b] = [...pointers.values()]
        const distance = Math.hypot(a.x - b.x, a.y - b.y)
        this.setScale(startScale * distance / start)
      }
    })
    const end = (event: PointerEvent) => { pointers.delete(event.pointerId); if (pointers.size < 2) start = 0 }
    this.scroller.addEventListener('pointerup', end)
    this.scroller.addEventListener('pointercancel', end)
  }
}
