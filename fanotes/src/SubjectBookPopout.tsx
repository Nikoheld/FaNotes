import { CheckCircle2, CircleAlert, LoaderCircle, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { defaultSettingsForPlatform, migrateSavedSettings } from './defaults'
import { appCssVars, effectiveTheme, useSystemDark } from './lib/appTheme'
import { useDesktopTheme } from './lib/desktopTheme'
import { parseSubjectBooks, patchSubjectBookPage, subjectBookMountRecord, subjectBookPopoutPath, type SubjectBookRecord } from './lib/subjectBook'
import type { AppSettings, BootstrapData } from './types'
import { UnsavedAtCloseDialog } from './components/UnsavedWorkDialogs'
import { useBookInk } from './lib/bookInk'
import { runCloseSavers } from './lib/closeSavers'
import type { BookInk } from './lib/inkStore'
import { useCloseGuard } from './lib/useCloseGuard'

const SubjectBookPane = lazy(() => import('./components/SubjectBookPane').then((module) => ({ default: module.SubjectBookPane })))

/**
 * The subject-book pop-out window. It renders the book and remembers its page, nothing else: the full app in this
 * window ran a second sync engine, settings writer and workspace writer next to the main window (QA D-5).
 */
export default function SubjectBookPopout({ startupBootstrap }: { startupBootstrap?: Promise<BootstrapData> }) {
  const [bookPath, setBookPath] = useState(() => subjectBookPopoutPath(window.location.hash))
  const [settings, setSettings] = useState<AppSettings>(() => defaultSettingsForPlatform(window.fanotes?.platform))
  const [books, setBooks] = useState<SubjectBookRecord[] | null>(null)
  const [failed, setFailed] = useState(false)
  const systemDark = useSystemDark()
  const desktopTheme = useDesktopTheme(settings.theme === 'hyprland')

  // Marks the window (checks and styles can tell the pop-out from a main window that shows a book).
  useEffect(() => {
    document.documentElement.dataset.window = 'subject-book'
    return () => { delete document.documentElement.dataset.window }
  }, [])

  // The main window points this window at another book by changing only the hash.
  useEffect(() => {
    const update = () => setBookPath(subjectBookPopoutPath(window.location.hash))
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  useEffect(() => {
    let alive = true
    void (startupBootstrap ?? window.fanotes.bootstrap()).then((data) => {
      if (alive) setSettings({ ...defaultSettingsForPlatform(window.fanotes.platform), ...migrateSavedSettings(data.settings) })
    }).catch(() => undefined)
    return () => { alive = false }
  }, [startupBootstrap])

  useEffect(() => {
    let alive = true
    setBooks(null)
    setFailed(false)
    void (window.fanotes.readSubjectBooks?.() ?? Promise.resolve([]))
      .then((list) => { if (alive) setBooks(parseSubjectBooks(list)) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [bookPath])

  const book = useMemo(
    () => (books ? subjectBookMountRecord({ memory: books, disk: books, ready: true, hydrating: false, bookPath }) : null),
    [bookPath, books],
  )
  const bookRef = useRef(book)
  useEffect(() => { bookRef.current = book }, [book])
  const writeQueue = useRef(Promise.resolve())

  // The page is written into the list as it is on disk now, so books the main window added or removed meanwhile stay.
  const handlePage = useCallback((page: number, pageCount: number) => {
    const current = bookRef.current
    if (!current || !window.fanotes.readSubjectBooks || !window.fanotes.writeSubjectBooks) return
    writeQueue.current = writeQueue.current.then(async () => {
      const disk = parseSubjectBooks(await window.fanotes.readSubjectBooks!())
      const before = disk.find((entry) => entry.subjectPath === current.subjectPath)
      // This window is the one turning the pages: the record on disk is the base, not the one read at mount.
      const patched = patchSubjectBookPage(disk, before ?? current, page, pageCount)
      const after = patched.find((entry) => entry.subjectPath === current.subjectPath)
      if (!after || after.lastPage === before?.lastPage) return
      await window.fanotes.writeSubjectBooks!(patched)
    }).catch(() => undefined)
  }, [])

  const theme = effectiveTheme(settings, systemDark, desktopTheme)
  const desktopVars = theme === 'hyprland' ? desktopTheme?.vars ?? null : null
  const cssVars = useMemo(() => appCssVars(settings, theme, desktopVars, false), [settings, theme, desktopVars])

  // Same as the main window: the theme class and tokens live on <body> so portaled menus are themed too.
  useEffect(() => {
    const body = document.body
    const themeClass = `app-theme-${theme}`
    body.classList.add(themeClass)
    const names = Object.keys(cssVars)
    for (const name of names) body.style.setProperty(name, String((cssVars as Record<string, unknown>)[name]))
    const root = document.documentElement
    const scheme = getComputedStyle(body).colorScheme.includes('light') ? 'light' : 'dark'
    root.dataset.theme = scheme
    root.style.colorScheme = scheme
    root.classList.toggle('motion-off', settings.reduceMotion)
    return () => {
      body.classList.remove(themeClass)
      for (const name of names) body.style.removeProperty(name)
      root.style.colorScheme = ''
      root.classList.remove('motion-off')
    }
  }, [theme, cssVars, settings.reduceMotion])

  const inkRef = useRef<BookInk | null>(null)
  const { ink, notices, dismiss, unsaved } = useBookInk(inkRef)
  // This window saves its ink before it closes, and asks here when that is not possible.
  const closeGuard = useCloseGuard({
    flush: async () => {
      const { failed } = await runCloseSavers()
      const pages = await unsaved()
      return failed.length || pages.length ? { activePath: bookPath, notes: [], ink: pages, failed } : null
    },
  })

  if (!book) {
    return (
      <div className="subject-book-popout-root">
        <div className="subject-book-loading">
          {failed || (books && !book)
            ? 'Das Buch ist nicht mehr verknüpft.'
            : <><LoaderCircle className="spin" size={18} /> Buchseite wird geladen …</>}
        </div>
      </div>
    )
  }
  return (
    <div className="subject-book-popout-root">
      <Suspense fallback={<div className="subject-book-loading"><LoaderCircle className="spin" size={18} /> Buch wird geladen …</div>}>
        <SubjectBookPane book={book} settings={settings} ink={ink} inkRef={inkRef} popout onPageChange={handlePage} />
      </Suspense>
      <div className="toast-stack" aria-live="polite" aria-relevant="additions">{notices.filter(({ kind }) => kind !== 'error' || !closeGuard.active).map(({ id, kind, text }) => <div className={`toast ${kind}`} role={kind === 'error' ? 'alert' : 'status'} key={id}>{kind === 'success' ? <CheckCircle2 size={16} /> : <CircleAlert size={16} />}<span>{text}</span><button type="button" aria-label="Meldung schließen" onClick={() => dismiss(id)}><X size={13} /></button></div>)}</div>
      <UnsavedAtCloseDialog guard={closeGuard} popout />
    </div>
  )
}
