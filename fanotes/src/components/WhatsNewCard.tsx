import {
  AppWindow, Bell, BookOpen, Bug, Calculator, Cloud, Clock, Download, FileText, FileUp, Folder, Heart, Highlighter, Image as ImageIcon, Keyboard,
  Languages, Layers, LayoutDashboard, LayoutPanelLeft, Menu, MousePointerClick, Moon, PenTool, Palette, Pin, Presentation, Replace, Rocket, Search,
  Settings, Share2, ShieldCheck, Sparkles, Star, Sun, Tablet, Undo2, Users, WandSparkles, X, Zap, type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useModalFocus } from '../lib/useModalFocus'
import './whatsNew.css'
import { compareStable, type WhatsNewCard, type WhatsNewIcon, type WhatsNewIllustration, type WhatsNewPlatform } from '../lib/whatsNew'
import { loadWhatsNewCard, WHATS_NEW_CARD_VERSIONS } from '../lib/whatsNewCards'

const ICONS: Record<WhatsNewIcon, LucideIcon> = {
  sparkles: Sparkles, 'file-text': FileText, 'file-up': FileUp, presentation: Presentation, zap: Zap, keyboard: Keyboard, 'undo-2': Undo2,
  'mouse-pointer-click': MousePointerClick, pin: Pin, clock: Clock, palette: Palette, 'pen-tool': PenTool, highlighter: Highlighter,
  'layout-dashboard': LayoutDashboard, 'layout-panel-left': LayoutPanelLeft, tablet: Tablet, users: Users, search: Search, replace: Replace,
  menu: Menu, 'app-window': AppWindow, moon: Moon, sun: Sun, 'shield-check': ShieldCheck, cloud: Cloud, 'share-2': Share2, folder: Folder,
  image: ImageIcon, 'wand-2': WandSparkles, bell: Bell, rocket: Rocket, heart: Heart, bug: Bug, languages: Languages, 'book-open': BookOpen,
  calculator: Calculator, download: Download, settings: Settings, star: Star, layers: Layers,
}

const PLATFORM: WhatsNewPlatform = 'desktop'
const forPlatform = <T extends { platforms?: WhatsNewPlatform[] }>(items: T[] | undefined) => (items ?? []).filter((item) => !item.platforms || item.platforms.includes(PLATFORM))

/** Small inline illustrations (no network, no image files); they draw with theme variables. */
function Illustration({ name }: { name: WhatsNewIllustration }) {
  return (
    <svg className={`wn-illustration wn-illustration--${name}`} viewBox="0 0 240 132" role="presentation" aria-hidden="true" focusable="false">
      <rect x="20" y="14" width="200" height="104" rx="12" className="wn-ill-sheet" />
      {name === 'collab' && <>
        <rect x="38" y="34" width="110" height="7" rx="3.5" className="wn-ill-line" />
        <rect x="38" y="50" width="150" height="7" rx="3.5" className="wn-ill-line" />
        <rect x="38" y="66" width="90" height="7" rx="3.5" className="wn-ill-line" />
        <rect x="38" y="82" width="130" height="7" rx="3.5" className="wn-ill-line" />
        <g className="wn-ill-cursor wn-ill-cursor--a"><rect x="150" y="30" width="2.5" height="15" rx="1" /><rect x="153" y="22" width="34" height="11" rx="5.5" /></g>
        <g className="wn-ill-cursor wn-ill-cursor--b"><rect x="130" y="78" width="2.5" height="15" rx="1" /><rect x="133" y="95" width="34" height="11" rx="5.5" /></g>
      </>}
      {name === 'documents' && <>
        <rect x="46" y="32" width="64" height="76" rx="8" className="wn-ill-line" />
        <rect x="130" y="32" width="64" height="76" rx="8" className="wn-ill-accent" />
        <path d="M62 56h32M62 68h24M146 56h32M146 68h22" className="wn-ill-stroke" />
      </>}
      {name === 'layout' && <>
        <rect x="34" y="28" width="44" height="76" rx="8" className="wn-ill-line" />
        <rect x="88" y="28" width="118" height="76" rx="8" className="wn-ill-accent" />
        <path d="M104 52h72M104 66h50M104 80h62" className="wn-ill-stroke" />
      </>}
      {name === 'theme' && <>
        <circle cx="86" cy="66" r="32" className="wn-ill-line" />
        <circle cx="130" cy="66" r="32" className="wn-ill-accent" />
        <circle cx="158" cy="66" r="22" className="wn-ill-line" />
      </>}
      {name === 'fanote' && <>
        <rect x="60" y="30" width="120" height="72" rx="8" className="wn-ill-line" />
        <g className="wn-ill-pack"><rect x="76" y="44" width="40" height="7" rx="3.5" className="wn-ill-accent" /><rect x="76" y="58" width="64" height="7" rx="3.5" className="wn-ill-accent" /><rect x="76" y="72" width="50" height="7" rx="3.5" className="wn-ill-accent" /></g>
        <rect x="150" y="44" width="18" height="46" rx="4" className="wn-ill-accent" />
      </>}
      {name === 'ai' && <>
        <rect x="38" y="34" width="90" height="7" rx="3.5" className="wn-ill-line" />
        <rect x="38" y="52" width="140" height="7" rx="3.5" className="wn-ill-accent wn-ill-pulse" />
        <rect x="38" y="70" width="110" height="7" rx="3.5" className="wn-ill-accent wn-ill-pulse wn-ill-pulse--b" />
        <rect x="38" y="88" width="70" height="7" rx="3.5" className="wn-ill-line" />
      </>}
      {name === 'toolbar' && <>
        <rect x="42" y="30" width="156" height="26" rx="13" className="wn-ill-line" />
        <circle cx="64" cy="43" r="7" className="wn-ill-accent wn-ill-pulse" /><circle cx="92" cy="43" r="7" className="wn-ill-accent" /><circle cx="120" cy="43" r="7" className="wn-ill-accent wn-ill-pulse wn-ill-pulse--b" /><circle cx="176" cy="43" r="7" className="wn-ill-accent" />
        <rect x="42" y="72" width="70" height="34" rx="8" className="wn-ill-line" /><rect x="128" y="72" width="70" height="34" rx="8" className="wn-ill-accent" />
      </>}
      {name === 'pdf' && <>
        <rect x="56" y="26" width="60" height="80" rx="6" className="wn-ill-line" />
        <rect x="124" y="38" width="60" height="68" rx="6" className="wn-ill-accent wn-ill-pulse" />
        <path d="M70 48h32M70 60h24M138 58h32M138 70h22" className="wn-ill-stroke" />
      </>}
      {name === 'storage' && <>
        <rect x="40" y="52" width="160" height="22" rx="11" className="wn-ill-line" />
        <rect x="40" y="52" width="104" height="22" rx="11" className="wn-ill-accent wn-ill-fill" />
        <rect x="40" y="88" width="28" height="10" rx="5" className="wn-ill-accent wn-ill-pulse" /><rect x="74" y="88" width="28" height="10" rx="5" className="wn-ill-accent wn-ill-pulse wn-ill-pulse--b" /><rect x="108" y="88" width="28" height="10" rx="5" className="wn-ill-accent" />
      </>}
      {name === 'languages' && <>
        <rect x="42" y="34" width="68" height="40" rx="12" className="wn-ill-accent" />
        <rect x="130" y="58" width="68" height="40" rx="12" className="wn-ill-line wn-ill-pulse" />
        <path d="M58 50h36M58 60h22M146 74h36M146 84h22" className="wn-ill-stroke" />
      </>}
    </svg>
  )
}

/** Reduced motion: the OS preference or the app setting (App toggles `motion-off` on the root element). */
const motionReduced = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('motion-off') } catch { return false }
}

type Props = {
  /** Card to open first. */
  version: string
  /** Called once when the card is skipped, finished or closed. */
  onClose: () => void
}

/**
 * "Was ist neu": a centred card per stable release. One page of highlights; extra spotlight pages only for a feature
 * that needs extra highlighting. The close X and the footer (skip, dots, next) are pinned: the content scrolls inside
 * the card and the chrome never animates in, so skipping works from the very first frame at any window size or zoom.
 */
export function WhatsNewCard({ version, onClose }: Props) {
  const [shownVersion, setShownVersion] = useState(version)
  const [cards, setCards] = useState<Record<string, WhatsNewCard>>({})
  const [view, setView] = useState<'card' | 'older'>('card')
  const [pageIndex, setPageIndex] = useState(0)
  const [direction, setDirection] = useState<'next' | 'prev'>('next')
  const dialogRef = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [reduced] = useState(motionReduced)
  const titleId = useId()
  const liveId = useId()

  useEffect(() => {
    let alive = true
    const load = loadWhatsNewCard(shownVersion)
    if (!load) { onClose(); return undefined }
    void load.then((card) => { if (alive) setCards((current) => ({ ...current, [shownVersion]: card })) }).catch(() => { if (alive) onClose() })
    return () => { alive = false }
  }, [shownVersion, onClose])

  useEffect(() => {
    if (view !== 'older') return
    for (const v of WHATS_NEW_CARD_VERSIONS) {
      if (cards[v]) continue
      void loadWhatsNewCard(v)?.then((card) => setCards((current) => ({ ...current, [v]: card }))).catch(() => undefined)
    }
  }, [view, cards])

  const card = cards[shownVersion]
  const highlights = useMemo(() => forPlatform(card?.highlights), [card])
  const spotlights = useMemo(() => forPlatform(card?.pages), [card])
  const pageCount = 1 + spotlights.length
  const older = WHATS_NEW_CARD_VERSIONS.filter((v) => compareStable(v, shownVersion) < 0)

  useModalFocus(dialogRef, { onEscape: onClose, active: Boolean(card) })

  const goTo = useCallback((next: number) => {
    setPageIndex((current) => {
      const clamped = Math.max(0, Math.min(pageCount - 1, next))
      if (clamped !== current) setDirection(clamped > current ? 'next' : 'prev')
      return clamped
    })
    scrollRef.current?.scrollTo({ top: 0 })
  }, [pageCount])

  const lastPage = pageIndex >= pageCount - 1
  const primary = () => {
    if (view === 'older') { setView('card'); return }
    if (lastPage) onClose()
    else goTo(pageIndex + 1)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target as HTMLElement
    if (event.key === 'ArrowRight' && view === 'card') { event.preventDefault(); goTo(pageIndex + 1) }
    else if (event.key === 'ArrowLeft' && view === 'card') { event.preventDefault(); goTo(pageIndex - 1) }
    else if (event.key === 'Enter' && !target.closest('button')) { event.preventDefault(); primary() }
  }

  if (!card) return null
  const spotlight = pageIndex > 0 ? spotlights[pageIndex - 1] : null
  const pageLabel = spotlight ? spotlight.headline : card.title

  return (
    <div className={`wn-backdrop${reduced ? ' wn-reduced' : ''}`} role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section
        ref={dialogRef}
        className="wn-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={liveId}
        data-testid="whats-new"
        data-page={pageIndex}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button type="button" className="wn-close" aria-label="Neuigkeiten schließen" data-testid="whats-new-close" onClick={onClose}><X size={18} /></button>
        <div className="wn-scroll" ref={scrollRef}>
          {view === 'older' ? (
            <div className="wn-page wn-page--older" key="older">
              <h2 id={titleId} className="wn-title">Frühere Neuigkeiten</h2>
              <ul className="wn-older">
                {older.map((v) => (
                  <li key={v}>
                    <button type="button" className="wn-older__item" onClick={() => { setShownVersion(v); setView('card'); setPageIndex(0); setDirection('next') }}>
                      <span className="wn-older__version" data-i18n-ignore="">{v}</span>
                      <span>{cards[v]?.title ?? ''}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : pageIndex === 0 ? (
            <div className={`wn-page wn-page--${direction}`} key={`${shownVersion}-0`}>
              <header className="wn-hero">
                <span className="wn-hero__icon" aria-hidden="true"><Sparkles size={26} /></span>
                <h2 id={titleId} className="wn-title">{card.title}</h2>
                <p className="wn-intro">{card.intro}</p>
              </header>
              <ul className="wn-list">
                {highlights.map((item, index) => {
                  const Icon = ICONS[item.icon] ?? Sparkles
                  return (
                    <li key={`${item.title}-${index}`} className="wn-item" style={{ ['--i' as string]: index }}>
                      <span className="wn-item__icon" aria-hidden="true"><Icon size={18} /></span>
                      <span className="wn-item__copy">
                        <strong>{item.title}{item.draft && <em className="wn-draft">Entwurf</em>}</strong>
                        <span>{item.text}</span>
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : spotlight && (
            <div className={`wn-page wn-page--spot wn-page--${direction}`} key={`${shownVersion}-${pageIndex}`}>
              <h2 id={titleId} className="sr-only">{card.title}</h2>
              {spotlight.illustration && <div className="wn-spot__art"><Illustration name={spotlight.illustration} /></div>}
              <div className="wn-spot__copy">
                <span className="wn-hero__icon wn-hero__icon--small" aria-hidden="true">{(() => { const Icon = ICONS[spotlight.icon] ?? Sparkles; return <Icon size={20} /> })()}</span>
                <h3 className="wn-title wn-title--spot">{spotlight.headline}{spotlight.draft && <em className="wn-draft">Entwurf</em>}</h3>
                <p className="wn-spot__text">{spotlight.text}</p>
              </div>
            </div>
          )}
        </div>
        <p id={liveId} className="sr-only" aria-live="polite">{view === 'card' && pageCount > 1 ? `Seite ${pageIndex + 1} von ${pageCount}: ${pageLabel}` : ''}</p>
        <footer className="wn-footer">
          <div className="wn-footer__side">
            {view === 'card' && older.length > 0 && <button type="button" className="wn-link" onClick={() => setView('older')}>Frühere Neuigkeiten</button>}
            {view === 'older' && <button type="button" className="wn-link" onClick={() => setView('card')}>Zurück zur Karte</button>}
          </div>
          {view === 'card' && pageCount > 1 && (
            <div className="wn-dots" role="group" aria-label="Seite">
              {Array.from({ length: pageCount }, (_, index) => (
                <button key={index} type="button" className="wn-dot" aria-label={`Seite ${index + 1}`} aria-current={index === pageIndex ? 'step' : undefined} onClick={() => goTo(index)}><span /></button>
              ))}
            </div>
          )}
          <div className="wn-footer__actions">
            <button type="button" className="secondary-button wn-skip" data-testid="whats-new-skip" onClick={onClose}>Überspringen</button>
            <button type="button" className="primary-button wn-primary" data-autofocus="" data-testid="whats-new-primary" onClick={primary}>
              {view === 'older' ? 'Zurück zur Karte' : lastPage ? 'Los geht’s' : 'Weiter'}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}
