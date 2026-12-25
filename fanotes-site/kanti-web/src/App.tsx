import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { weekMonday } from './lib/agenda'
import { useEntries } from './vault/entries'
import { useVault } from './vault/store'
import { VaultNotice, EditorHost } from './vault/ui'
import { courseSummaries } from './lib/grades'
import { dateLabel } from './lib/i18n'
import { kantiPalette, paletteVariables } from './lib/palette'
import { search, type Hit } from './lib/search'
import { isTypingTarget, shortcutFor, visibleViews, type View } from './lib/shortcuts'
import { useKanti } from './state'
import { Banner, Button, Dialog, Icon, IconButton, Kbd, Logo, type IconName } from './components/ui'
import { ago } from './views/common'
import { SignIn } from './views/SignIn'
import { Today } from './views/Today'
import { zurichToday } from '@shared/schulnetz-logic'

// Only the first screens ship in the main bundle; every other view loads when it is opened.
const AdminTimetable = lazy(() => import('./views/AdminTimetable').then((module) => ({ default: module.AdminTimetable })))
const Commute = lazy(() => import('./views/Commute').then((module) => ({ default: module.Commute })))
const Absences = lazy(() => import('./views/Absences').then((module) => ({ default: module.Absences })))
const Agenda = lazy(() => import('./views/Agenda').then((module) => ({ default: module.Agenda })))
const Mensa = lazy(() => import('./views/Mensa').then((module) => ({ default: module.Mensa })))
const Grades = lazy(() => import('./views/Grades').then((module) => ({ default: module.Grades })))
const Notes = lazy(() => import('./views/Notes').then((module) => ({ default: module.Notes })))
const Settings = lazy(() => import('./views/Settings').then((module) => ({ default: module.Settings })))
const Timetable = lazy(() => import('./views/Timetable').then((module) => ({ default: module.Timetable })))
const Stats = lazy(() => import('./views/Stats').then((module) => ({ default: module.Stats })))
const Updates = lazy(() => import('./views/Updates').then((module) => ({ default: module.Updates })))

const ViewLoading = () => <div className="loading"><span className="spinner" /></div>

/** Where a new group starts in the sidebar: school, on the way, then the settings at the bottom. */
const NAV_CLASS: Partial<Record<View, string>> = { timetable: 'nav-group', commute: 'nav-group', settings: 'nav-end' }

const ICONS: Record<View, IconName> = { today: 'navToday', timetable: 'navTimetable', grades: 'navGrades', agenda: 'navAgenda', absences: 'navAbsences', updates: 'navUpdates', mensa: 'navMensa', commute: 'navCommute', notes: 'navNotes', settings: 'navSettings', stats: 'navStats' }

/** The theme as CSS variables on the root, following the system light/dark switch for "system". */
const useTheme = () => {
  const { prefs } = useKanti()
  const [systemDark, setSystemDark] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    const onChange = () => setSystemDark(query.matches)
    query?.addEventListener('change', onChange)
    return () => query?.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    const palette = kantiPalette(prefs.theme, systemDark, prefs.accent)
    const root = document.documentElement
    for (const [name, value] of Object.entries(paletteVariables(palette))) root.style.setProperty(name, value)
    root.dataset.theme = palette.id
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', `#${palette.background.toString(16).padStart(6, '0')}`)
  }, [prefs.theme, prefs.accent, systemDark])
}

const Onboarding = ({ onDone }: { onDone: () => void }) => {
  const { t, prefs } = useKanti()
  const [step, setStep] = useState(0)
  const last = step === t.onboardingTitles.length - 1
  return (
    <div className="onboarding" role="dialog" aria-modal="true" aria-label={t.onboardingTitles[step]}>
      <div className="onboarding-card">
        <div className="onboarding-head">
          <Logo size={52} />
          <div className="onboarding-progress" aria-hidden="true">
            <span className="onboarding-dots">{t.onboardingTitles.map((title, index) => <span key={title} className={index === step ? 'on' : index < step ? 'past' : ''} />)}</span>
            <span className="onboarding-step tabular">{step + 1} / {t.onboardingTitles.length}</span>
          </div>
        </div>
        <h1>{t.onboardingTitles[step]}</h1>
        <p>{t.onboardingBodies[step]}</p>
        {step === 2 ? <p className="onboarding-keys muted small"><Kbd>1</Kbd>–<Kbd>{visibleViews(prefs.showMensa).length}</Kbd> {t.keyNav} · <Kbd>←</Kbd> <Kbd>→</Kbd> {t.keyWeek} · <Kbd>/</Kbd> {t.keySearch} · <Kbd>?</Kbd> {t.keyHelp}</p> : null}
        <div className="onboarding-actions">
          <Button tone="quiet" onClick={onDone}>{t.skip}</Button>
          <Button onClick={() => (last ? onDone() : setStep(step + 1))} autoFocus>{last ? t.start : t.next}</Button>
        </div>
      </div>
    </div>
  )
}

const ShortcutHelp = ({ onClose }: { onClose: () => void }) => {
  const { t, prefs } = useKanti()
  const views = visibleViews(prefs.showMensa)
  const rows: [string[], string][] = [
    [['1', '…', String(views.length)], t.keyNav],
    [['g', prefs.showMensa ? 'h / s / n / p / a / m / l / w / e' : 'h / s / n / p / a / m / w / e'], t.keyNav],
    [['←', '→'], t.keyWeek],
    [['↑', '↓'], t.grades],
    [['t'], t.keyToday],
    [['/'], t.keySearch],
    [['Ctrl', 'K'], t.keySearch],
    [['r'], t.keyRefresh],
    [['c'], t.keyConnection],
    [['?'], t.keyHelp],
    [['Esc'], t.keyEscape],
  ]
  return (
    <Dialog title={t.shortcuts} onClose={onClose}>
      <table className="shortcuts">
        <tbody>{rows.map(([keys, label]) => <tr key={keys.join() + label}><td>{keys.map((key) => (key === '…' ? ' … ' : <Kbd key={key}>{key}</Kbd>))}</td><td>{label}</td></tr>)}</tbody>
      </table>
      <p className="muted small">{views.map((view, index) => `${index + 1} ${t[view]}`).join(' · ')}</p>
    </Dialog>
  )
}

const CommandPalette = ({ onClose }: { onClose: () => void }) => {
  const kanti = useKanti()
  const { t, data, language, prefs } = kanti
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const entries = useEntries()
  const { own } = useVault()
  const courses = useMemo(() => courseSummaries(data.snapshot?.grades || [], { book: own.book }), [data.snapshot, own.book])
  const today = zurichToday()
  const hits = useMemo(() => search(query, { entries, courses, snapshot: data.snapshot, today, views: visibleViews(prefs.showMensa).map((view) => ({ id: view, title: t[view] })) }), [query, entries, courses, data.snapshot, today, t, prefs.showMensa])
  const open = (hit: Hit) => {
    onClose()
    if (hit.type === 'view') kanti.navigate(hit.key as View)
    if (hit.type === 'course') kanti.navigate('grades', { fach: hit.key })
    if (hit.type === 'entry') kanti.navigate('timetable', { woche: weekMonday(hit.day), eintrag: hit.key })
    if (hit.type === 'message') kanti.navigate('updates')
  }
  return (
    <div className="backdrop backdrop-top" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t.search}>
        <div className="palette-input">
          <Icon name="search" />
          <input
            autoFocus
            value={query}
            placeholder={t.searchPlaceholder}
            onChange={(event) => { setQuery(event.target.value); setIndex(0) }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(Math.min(hits.length - 1, index + 1)) }
              if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, index - 1)) }
              if (event.key === 'Enter' && hits[index]) open(hits[index])
              if (event.key === 'Escape') onClose()
            }}
            aria-label={t.search}
          />
        </div>
        <ul className="palette-results" role="listbox">
          {hits.length ? hits.map((hit, position) => (
            <li key={`${hit.type}:${hit.key}`} role="option" aria-selected={position === index}>
              <button type="button" className={position === index ? 'selected' : ''} onMouseEnter={() => setIndex(position)} onClick={() => open(hit)}>
                <Icon name={hit.type === 'course' ? 'navGrades' : hit.type === 'entry' ? (hit.kind === 'exam' ? 'navAgenda' : 'navTimetable') : hit.type === 'message' ? 'navUpdates' : ICONS[hit.key as View] || 'right'} size={18} />
                <span className="palette-title">{hit.title}</span>
                <span className="palette-detail">{hit.type === 'entry' ? `${dateLabel(hit.day, language)} ${hit.detail}` : hit.detail}</span>
              </button>
            </li>
          )) : <li className="palette-empty">{t.noResults}</li>}
        </ul>
      </div>
    </div>
  )
}

const Sidebar = () => {
  const kanti = useKanti()
  const { t, route, connections, active, data, demo, prefs } = kanti
  return (
    <nav className="sidebar" aria-label="Kanti+">
      <a className="brand" href="/" onClick={(event) => { event.preventDefault(); kanti.navigate('today') }}><Logo size={36} /><span className="brand-name">Kanti+</span></a>
      {connections.length > 1 ? (
        <label className="connection-switch">
          <span className="sr-only">{t.connections}</span>
          <select value={active?.id || ''} onChange={(event) => kanti.select(event.target.value)}>
            {connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.label}</option>)}
          </select>
        </label>
      ) : active ? <p className="connection-name" title={active.label}><i className={`connection-dot${data.status?.needsReauth || kanti.offline ? ' off' : ''}`} aria-hidden="true" /><span>{active.label}</span></p> : null}
      <ul className="nav">
        {visibleViews(prefs.showMensa).map((view, index) => (
          <Fragment key={view}>
          <li className={NAV_CLASS[view]}>
            <a
              href={view === 'today' ? '/' : undefined}
              className={route.view === view ? 'active' : ''}
              aria-current={route.view === view ? 'page' : undefined}
              onClick={(event) => { event.preventDefault(); kanti.navigate(view) }}
              role="link"
              tabIndex={0}
              onKeyDown={(event) => { if (event.key === 'Enter') kanti.navigate(view) }}
            >
              <Icon name={ICONS[view]} />
              <span className="nav-label" title={t[view]}>{t[view]}</span>
              <Kbd>{index + 1}</Kbd>
            </a>
          </li>
          {view === 'grades' ? (
            <li>
              <a className={route.view === 'stats' ? 'active' : ''} aria-current={route.view === 'stats' ? 'page' : undefined} role="link" tabIndex={0}
                onClick={(event) => { event.preventDefault(); kanti.navigate('stats') }} onKeyDown={(event) => { if (event.key === 'Enter') kanti.navigate('stats') }}>
                <Icon name={ICONS.stats} />
                <span className="nav-label" title={t.stats}>{t.stats}</span>
              </a>
            </li>
          ) : null}
          </Fragment>
        ))}
      </ul>
      <div className="sidebar-foot">
        <span className="sidebar-status">
          {demo ? <span className="demo-badge">Demo</span> : data.loading && data.snapshot ? <><span className="spinner spinner-small" aria-hidden="true" /><span className="sidebar-text">{t.updating}</span></> : data.snapshot?.fetchedAt ? <span className="sidebar-text">{t.lastUpdated(ago(data.snapshot.fetchedAt, t))}</span> : null}
        </span>
        <a href="/about/">{t.aboutKanti}</a>
      </div>
    </nav>
  )
}

/** Phone tab bar: four main destinations plus "More", a sheet with the rest (settings included). */
const MAIN_TABS: View[] = ['today', 'timetable', 'grades', 'agenda']

const BottomBar = () => {
  const kanti = useKanti()
  const { t, route, prefs } = kanti
  const [open, setOpen] = useState(false)
  const bar = useRef<HTMLElement>(null)
  const rest = [...visibleViews(prefs.showMensa).filter((view) => !MAIN_TABS.includes(view)), 'stats' as View]
  useEffect(() => { setOpen(false) }, [route.view])
  useEffect(() => {
    if (!open) return
    const onDown = (event: Event) => { if (!bar.current?.contains(event.target as Node)) setOpen(false) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  const moreActive = rest.includes(route.view)
  return (
    <nav className="bottombar" aria-label="Kanti+" ref={bar}>
      {open ? (
        <ul className="more-sheet" id="more-sheet">
          {rest.map((view) => (
            <li key={view}>
              <button type="button" className={route.view === view ? 'active' : ''} aria-current={route.view === view ? 'page' : undefined} onClick={() => { setOpen(false); kanti.navigate(view) }}>
                <Icon name={ICONS[view]} size={20} /><span>{t[view]}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {MAIN_TABS.map((view) => (
        <button type="button" key={view} className={route.view === view ? 'active' : ''} aria-current={route.view === view ? 'page' : undefined} onClick={() => kanti.navigate(view)} aria-label={t[view]}>
          <Icon name={ICONS[view]} /><span>{view === 'agenda' ? t.agendaShort : t[view]}</span>
        </button>
      ))}
      <button type="button" className={moreActive || open ? 'active' : ''} aria-current={moreActive ? 'page' : undefined} aria-expanded={open} aria-controls="more-sheet" onClick={() => setOpen(!open)} aria-label={t.more}>
        <Icon name="navMore" /><span>{t.more}</span>
      </button>
    </nav>
  )
}

export const App = () => {
  const kanti = useKanti()
  useTheme()
  const { t, route, phase, data, active, demo, prefs } = kanti
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  const pending = useRef(false)
  const pendingTimer = useRef(0)

  // The Mensa view has its own public feed: it reloads on the same shortcut and button.
  const refreshAll = () => { void kanti.refresh(); window.dispatchEvent(new CustomEvent('kanti:action', { detail: 'refresh' })) }

  useEffect(() => { document.documentElement.lang = kanti.language }, [kanti.language])
  useEffect(() => { document.title = phase === 'ready' ? `${t[route.view]} · Kanti+` : 'Kanti+' }, [route.view, phase, t])

  useEffect(() => {
    if (phase !== 'ready') return
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('.backdrop, .onboarding') && event.key !== 'Escape' && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) return
      const action = shortcutFor({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, typing: isTypingTarget(event.target) }, pending.current, visibleViews(prefs.showMensa))
      pending.current = false
      window.clearTimeout(pendingTimer.current)
      if (action === 'g') {
        pending.current = true
        pendingTimer.current = window.setTimeout(() => { pending.current = false }, 1200)
        return
      }
      if (!action) return
      if (action.type === 'escape') { setPalette(false); setHelp(false); return }
      event.preventDefault()
      switch (action.type) {
        case 'view': kanti.navigate(action.view); break
        case 'search': setPalette(true); break
        case 'help': setHelp(true); break
        case 'refresh': refreshAll(); break
        case 'connection': kanti.cycleConnection(); break
        case 'today':
          if (route.view === 'timetable') window.dispatchEvent(new CustomEvent('kanti:action', { detail: 'today' }))
          else kanti.navigate('today')
          break
        default: window.dispatchEvent(new CustomEvent('kanti:action', { detail: action.type }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, kanti, route.view, prefs.showMensa])

  // The operator's upload page needs no Kanti+ session and is in no menu.
  if (route.admin === 'timetable') return <Suspense fallback={<div className="boot"><Logo size={56} /></div>}><AdminTimetable /></Suspense>
  if (phase === 'loading') return <div className="boot"><Logo size={56} /></div>
  if (phase === 'signedOut') {
    return (
      <>
        <SignIn />
        {!prefs.onboarded ? <Onboarding onDone={() => kanti.setPrefs({ onboarded: true })} /> : null}
      </>
    )
  }

  const views: Record<View, ComponentType> = { today: Today, timetable: Timetable, grades: Grades, agenda: Agenda, absences: Absences, updates: Updates, mensa: Mensa, commute: Commute, notes: Notes, settings: Settings, stats: Stats }
  const Current = views[route.view]
  const status = data.status
  return (
    <EditorHost>
      <div className="shell">
        <Sidebar />
        <main className="main">
          <header className="topbar">
            <div className="topbar-title">
              <h1>{t[route.view]}</h1>
              <span className="topbar-sub">{[dateLabel(zurichToday(), kanti.language, { weekday: 'long', day: 'numeric', month: 'long' }), active && kanti.connections.length > 1 ? active.label : ''].filter(Boolean).join(' · ')}</span>
            </div>
            {demo ? <div className="demo-chip" title={t.demoActive}><Icon name="play" size={16} /><span>{t.demoActive}</span><Button tone="outline" onClick={kanti.endDemo}>{t.demoEnd}</Button></div> : null}
            <button type="button" className="search-box" onClick={() => setPalette(true)}>
              <Icon name="search" size={18} /><span>{t.search}</span><Kbd>/</Kbd>
            </button>
            <div className="topbar-actions">
              {!demo ? <IconButton icon="refresh" label={`${t.refresh} (r)`} onClick={refreshAll} /> : null}
              <IconButton icon="keyboard" label={`${t.shortcuts} (?)`} onClick={() => setHelp(true)} />
            </div>
          </header>
          <div className="content">
          <div className="banners">
            <VaultNotice view={route.view} />
            {kanti.offline ? <Banner tone="warning" icon="warning">{t.offline}</Banner> : null}
            {status?.needsReauth ? <Banner tone="warning" icon="phone">{t.reauth}</Banner> : null}
            {status && !status.linked && !demo ? <Banner icon="info">{t.notLinked}</Banner> : null}
            {data.error && !kanti.offline ? <Banner tone="danger" icon="warning" action={<Button tone="outline" onClick={() => void kanti.refresh()}>{t.tryAgain}</Button>}>{data.error}</Banner> : null}
            {data.snapshot?.readErrors?.length ? <Banner tone="warning" icon="info">{t.readErrors}: {data.snapshot.readErrors.join(' · ')}</Banner> : null}
          </div>
          {data.loading && !data.snapshot ? <ViewLoading /> : <Suspense fallback={<ViewLoading />}><Current /></Suspense>}
          <footer className="foot">
            <span>{data.loading && data.snapshot ? <span className="updating" role="status"><span className="spinner spinner-small" aria-hidden="true" />{t.updating}</span> : data.snapshot?.fetchedAt ? t.lastUpdated(dateLabel(data.snapshot.fetchedAt.slice(0, 10), kanti.language) + ' ' + new Date(data.snapshot.fetchedAt).toLocaleTimeString(kanti.language === 'de' ? 'de-CH' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich' })) : ''}</span>
            <a href="https://fanotes.fasrv.ch/kantiplus/datenschutz/" target="_blank" rel="noopener noreferrer">{t.privacy}</a>
          </footer>
          </div>
        </main>
        <BottomBar />
        {palette ? <CommandPalette onClose={() => setPalette(false)} /> : null}
        {help ? <ShortcutHelp onClose={() => setHelp(false)} /> : null}
      </div>
    </EditorHost>
  )
}
