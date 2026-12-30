import { readableError } from '../lib/fileErrors'
import { penWidthShown, penWidthStored } from '../lib/penWidthScale'
import { settingsSearchTargetAvailable } from '../lib/settingsSearch'
import { FanoteFormatSettings } from './FanoteFormatSettings'
import { SETTINGS_PAGE_KEYS, changedSettingCount, changedSettingKeys, describeDefault, resetSettingKeys } from '../lib/settingsReset'
import { defaultSettingsForPlatform } from '../defaults'
import {
  Accessibility,
  Archive,
  ArrowLeft,
  BarChart3,
  Bug,
  Brush,
  Check,
  ChevronRight,
  Cloud,
  Bot,
  GitCompareArrows,
  Code2,
  Copy,
  Cpu,
  Database,
  Download,
  FileInput,
  FileText,
  FlaskConical,
  FolderOpen,
  Keyboard,
  KeyRound,
  LayoutTemplate,
  LoaderCircle,
  MemoryStick,
  NotebookTabs,
  Palette,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Rocket,
  Search,
  Settings2,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Radio,
  TriangleAlert,
  UploadCloud,
  X,
} from 'lucide-react'
import { colorSwatchName } from '../lib/colorNames'
import { useModalFocus } from '../lib/useModalFocus'
import { BehaviourResetDialog } from './BehaviourResetDialog'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getUiDateLocale, getUiLocale, translateUiText, uiText, uiFormat } from '../i18n'
import { LinuxDisplaySettingsSection } from './LinuxDisplaySettingsSection'
import {
  generateHomeworkApiChannelId,
  generateHomeworkApiSecret,
  HOMEWORK_API_HOST,
  homeworkApiQueryUrl,
  homeworkApiSecretReady,
} from '../lib/homeworkApi'
import { bestContrastText } from '../lib/colorContrast'
import { isCustomCssBlocked } from '../lib/customCss'
import { applyThemeChoice } from '../lib/snowTheme'
import { useDesktopTheme } from '../lib/desktopTheme'
import { clampPaperSquareMm, paperSquareSizeLabel } from '../lib/paperSquare'
import type { RemoteSupportSession } from '../lib/remoteSupport'
import {
  tabletButtonActionLabel,
  tabletButtonControlsInGroup,
  type TabletButtonAction,
} from '../lib/tabletButtons'
import { PEN_ACTION_GROUPS, PEN_ACTIONS, PALETTE_ACTION_PREFIX } from '../lib/penActions'
import { activeProfileId, assignControlAction, resolveControlAction } from '../lib/penBindings'
import { getDetectedTablet, subscribeDetectedTablet } from '../lib/penBindingsRuntime'
import { FormulaRowModelCard } from './FormulaRowModelCard'
import type { AppSettings, BackgroundUpdateInfo, EnhancedMathRecognitionState, QwenVisionState, ServerBackupState, UpdateState } from '../types'
import type { SyncEngine, SyncPublicState } from '../lib/sync/engine'
import { fanoteMigration } from '../lib/fanote/migrationClient'
import { StorageSettings } from './StorageSettings'
import { SyncSettingsSection } from './SyncSettingsSection'
import { SYNC_PAGE_TITLES, resolveSyncPage, syncPageForTarget, type SyncPage } from '../lib/syncSettingsPages'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import { ProfileSettingsCard } from './ProfileSettingsCard'
import { McpSettingsSection } from './McpSettingsSection'
import { OsSearchSettingsSection } from './OsSearchSettingsSection'
import { MarkdownDefaultSettings } from './MarkdownDefaultSettings'
import { PersonalDictionarySection } from './PersonalDictionarySection'
import { StatisticsPage } from './StatisticsPage'
import { DiagnosticsCard } from './DiagnosticsCard'
import { AuditAccessSection } from './AuditAccessSection'
import { AuditSettingsSection } from './AuditSettingsSection'
import { SyncConflictsPage } from './SyncConflictsPage'
import { ShareSettingsPage, type ShareTarget } from './ShareSettingsPage'
import { InkPersonalizationCard } from './InkPersonalizationCard'
import {
  acceptShareRenewal,
  applyShareSources,
  createFetchSharePort,
  INCOMPLETE_NOTES_MESSAGE,
  liveShareLoader,
  loadNewShare,
  offerShareRenewal,
  parseShareDirectory,
  rebaseShareDirectory,
  publishShare,
  refreshSharesOpenedInSettings,
  resolveShareOrigin,
  serializeShareDirectory,
  type ShareRenewal,
  type ShareSourceChange,
} from '../lib/sync/share'
import { findPickedShare, pickShare, pickedShareSource, SHARE_CHANGED_MESSAGE, type SharePick } from '../lib/sync/shareSource'
import { createFetchProfilePort, resolveProfileOrigin } from '../lib/sync/profile'
import { keyOf } from '../lib/shortcutGuards'
import { normalizeBeautifyStrength } from '../lib/inkBeautify'
import { normalizeTurnSnap, TURN_SNAP_CHOICES } from '../lib/inkTurnAngle'

const UPDATE_CHANNEL_COPY = {
  stable: {
    small: 'Signierter Stable-Kanal',
    description: 'Stable bündelt gründlich geprüfte Änderungen in zwei bis höchstens vier Releases pro Monat.',
    auto: 'Prüft kurz nach dem Start und danach alle sechs Stunden den signierten Stable-Kanal.',
  },
  beta: {
    small: 'Signierter Beta-Kanal',
    description: 'Beta erhält neue Funktionen früher. Vorabversionen können noch Fehler enthalten; der nächste Stable-Stand wird automatisch bevorzugt, sobald er neuer ist.',
    auto: 'Prüft kurz nach dem Start und danach alle sechs Stunden den signierten Beta-Kanal.',
  },
  nightly: {
    small: 'Signierter Nightly-Kanal',
    description: 'Nightly folgt jedem Commit auf main, auch ohne Stable- oder Beta-Release. Diese Stände können unfertig sein. Ein neuerer Stable-Stand wird automatisch bevorzugt.',
    auto: 'Prüft kurz nach dem Start und danach alle sechs Stunden den signierten Nightly-Kanal.',
  },
} as const

const updateChannelCopy = (channel: AppSettings['updateChannel']) => UPDATE_CHANNEL_COPY[channel] ?? UPDATE_CHANNEL_COPY.stable

export type SettingsSection = 'appearance' | 'editor' | 'drawing' | 'files' | 'sync' | 'conflicts' | 'mcp' | 'statistics' | 'share' | 'addons' | 'updates' | 'accessibility' | 'experimental' | 'advanced' | 'senddata'

export type SettingsModalProps = {
  platform?: string
  settings: AppSettings
  vaultPath: string
  onChange: (settings: AppSettings) => void
  onClose: () => void
  onSelectVault: () => void
  onOpenGlyphenWerk?: () => void
  /** Closes the settings and opens the backup browser. */
  onOpenBackups?: () => void
  onOpenAddonStore?: () => void
  /** Opens the toolbar customize dialog (desktop). */
  onCustomizeToolbar?: () => void
  /** Desktop: open the 3D pen and tablet button configurator. */
  onConfigurePen?: () => void
  addonSummary?: { installed: number; running: number }
  syncEngine?: SyncEngine
  syncState?: SyncPublicState
  initialSection?: SettingsSection
  /** Element id of a card to scroll to and highlight on open (deep link, e.g. 'settings-update-channel'). */
  initialTarget?: string
  onImportTraining?: (file: File) => Promise<void>
  onImportOneNote?: () => Promise<unknown>
  updateState: UpdateState
  onCheckUpdate: () => Promise<void>
  onDownloadUpdate: () => Promise<void>
  onInstallUpdate: () => Promise<void>
  onInstallUpdateOnQuit?: (requested: boolean) => Promise<void>
  onResetSettings: () => void
  onResetAppData: () => Promise<void>
  onOpenBugReport?: () => void
  /** Opens the "Was ist neu" card (desktop). */
  onOpenWhatsNew?: () => void
  onConvertNotes?: () => Promise<{ converted: number; skipped: number; failed: number }>
  onConvertFamd?: () => Promise<{ converted: number; skipped: number; failed: number }>
  remoteSupportSession?: RemoteSupportSession | null
  onRemoteSupportStart?: () => void
  onRemoteSupportStop?: () => void
}

const SECTIONS: { id: SettingsSection; label: string; description: string; icon: typeof Palette }[] = [
  { id: 'appearance', label: 'Darstellung', description: 'Farben, Schriften und Dichte', icon: Palette },
  { id: 'editor', label: 'Editor', description: 'Markdown und Schreiben', icon: FileText },
  { id: 'accessibility', label: 'Bedienung', description: 'Bewegung und Lesbarkeit', icon: Accessibility },
  { id: 'drawing', label: 'Stift & Erkennung', description: 'Tablet, Papier und Handschrift', icon: Brush },
  { id: 'files', label: 'Dateien & Vault', description: 'Import, Ordner und Speichern', icon: FolderOpen },
  { id: 'sync', label: 'Konto & Sync', description: 'Benutzername, Synchronisierung, Geräte und Profil', icon: Cloud },
  { id: 'mcp', label: 'MCP-Server', description: 'Claude, Cursor und andere AI-Programme', icon: Bot },
  { id: 'conflicts', label: 'Konflikte', description: 'Zwei Fassungen vergleichen und eine behalten', icon: GitCompareArrows },
  { id: 'statistics', label: 'Statistik', description: 'Vault, Aktivität und Schule', icon: BarChart3 },
  { id: 'senddata', label: 'Daten senden', description: 'Absturzberichte, Fehler- und Leistungsdaten', icon: ShieldCheck },
  { id: 'share', label: 'Teilen', description: 'Link, Kopie oder Live', icon: Share2 },
  { id: 'addons', label: 'Add-ons', description: 'Store, Quelle und Updates', icon: Puzzle },
  { id: 'updates', label: 'Updates', description: 'Stable, Beta und Sicherheit', icon: RefreshCw },
  { id: 'experimental', label: 'Experimentell', description: 'Neue Funktionen, die sich noch ändern können', icon: FlaskConical },
  { id: 'advanced', label: 'Erweitert', description: 'Ressourcen, Datenschutz und App-Daten', icon: Code2 },
]

// Page rows in the nav are one compact line each. Groups are separated by a thin divider and carry no visible
// header (the label only names the group for assistive technology); the page's own header shows its description.
const SECTION_GROUPS: Array<{ label: string; sections: SettingsSection[] }> = [
  { label: 'Schreiben & Arbeitsbereich', sections: ['appearance', 'editor', 'accessibility', 'drawing', 'files'] },
  { label: 'Sync & Verbindungen', sections: ['sync', 'conflicts', 'mcp'] },
  { label: 'Konto & Daten', sections: ['statistics', 'senddata', 'share'] },
  { label: 'App', sections: ['addons', 'updates', 'experimental', 'advanced'] },
]

type SettingsSearchItem = {
  label: string
  detail: string
  section: SettingsSection
  target: string
  keywords: string
}

/** The search entry that opens the dialog instead of a place on a page. */
const BEHAVIOUR_RESET_TARGET = 'behaviour-reset'

const SETTINGS_SEARCH_ITEMS: SettingsSearchItem[] = [
  { label: 'MCP-Server', detail: 'Claude, Cursor und andere AI-Programme', section: 'mcp', target: 'settings-mcp-local', keywords: 'mcp ki ai claude cursor chatgpt grok server stdio http token lokal notizen aufgaben schreibzugriff' },
  { label: 'Statistik', detail: 'Statistik', section: 'statistics', target: 'settings-stat-activity', keywords: 'statistik aktivität kalender heatmap serie streak wörter notizen größe fächer lernzeit hausaufgaben karteikarten sync' },
  { label: 'Daten senden', detail: 'Absturzberichte, Fehler- und Leistungsdaten', section: 'senddata', target: 'settings-diagnostics', keywords: 'diagnose logs senden nutzungsstatistik telemetrie anonym absturz fehlerbericht daten löschen datenschutz' },
  { label: 'Protokoll auf diesem Gerät', detail: 'Daten senden', section: 'senddata', target: 'settings-audit-journal', keywords: 'protokoll führen gespeichertes log journal fehlersuche ereignisse löschen ordner lokal' },
  { label: 'Prüfzugriff', detail: 'Daten senden', section: 'senddata', target: 'settings-audit-access', keywords: 'prüfzugriff audit ki programm agent claude fehlersuche nachsehen zugriff protokoll einschalten beenden mcp' },
  { label: 'Konto & Benutzername', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-account', keywords: 'sync konto anmelden abmelden registrieren account login benutzername username name profil e-mail geräte nur auf diesem gerät' },
  { label: 'Synchronisierung', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-status', keywords: 'sync synchronisieren jetzt cloud status notizen speicher belegt' },
  { label: 'Sync-Optionen', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-options', keywords: 'sync synchronisieren automatisch anhänge bilder ordner ausgeschlossen nur auf diesem gerät versionsverlauf handschriftmodell' },
  { label: 'Gelöschte Notizen in der Cloud', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-deleted', keywords: 'speicher voll frei platz endgültig löschen gelöscht cloud storage full free space deleted permanently' },
  { label: 'Konto & Sicherheit', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-security', keywords: 'sync konto abmelden e-mail adresse verschlüsselung ende-zu-ende sicherheit passwort benutzername' },
  { label: 'Öffentliche Aktivitätsübersicht', detail: 'Konto & Sync', section: 'sync', target: 'settings-profile', keywords: 'profil benutzername user übersicht aktivität notizen zeit beigetreten tage öffentlich' },
  { label: 'Kanti+ Benachrichtigungen', detail: 'Konto & Sync', section: 'sync', target: 'settings-school', keywords: 'kanti schulnetz noten stundenplan prüfung ausfall vertretung benachrichtigung' },
  { label: 'Geräte', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-devices', keywords: 'sync geräte angemeldete devices laptop tablet abmelden gerätename name dieses geräts' },
  { label: 'Freigaben an Benutzer', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-shares', keywords: 'sync teilen freigabe benutzer blockiert profil' },
  { label: 'Sync-Protokoll', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-log', keywords: 'sync protokoll log verlauf fehler meldungen' },
  { label: 'Passwort ändern', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-password', keywords: 'sync passwort ändern password schlüssel konto' },
  { label: 'Konto löschen', detail: 'Konto & Sync', section: 'sync', target: 'settings-sync-delete', keywords: 'sync konto löschen account delete server' },
  { label: 'Sync-Konflikte lösen', detail: 'Konflikte', section: 'conflicts', target: 'settings-conflicts', keywords: 'konflikt konfliktkopie fassung version vergleichen behalten sync zwei geräte' },
  { label: 'Freigaben', detail: 'Teilen', section: 'share', target: 'settings-share', keywords: 'teilen freigabe link kopie live ordner notiz öffentlich stoppen beenden' },
  { label: 'Anzeigesystem (Wayland, X11)', detail: 'Darstellung', section: 'appearance', target: 'settings-linux-display', keywords: 'wayland x11 xwayland hyprland linux fenster scharf unscharf skalierung fractional stift anzeige' },
  { label: 'App-Sprache', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'sprache language system deutsch englisch english' },
  { label: 'Farbschema & Themes', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'theme dunkel hell system graphit klar mitternacht wald aurora sepia schnee farbe hyprland omarchy desktop wal matugen' },
  { label: 'Arbeitsflächen-Design', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'hintergrund verlauf mesh papier clean' },
  { label: 'Akzentfarben', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'farbe primär sekundär eigene accent zweite akzentfarbe' },
  { label: 'Kompakte Oberfläche', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'dichte platz klein kompakt' },
  { label: 'Glas-Effekte', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'transparenz blur unschärfe glass' },
  { label: 'Schriften & Textgrößen', detail: 'Darstellung', section: 'appearance', target: 'settings-typography', keywords: 'typografie font editor schrift zeilenhöhe vorschau oberflächen-schrift editor-schrift editor-schriftgröße ki-vorschau-schriftgröße ai-vorschau-schriftgröße schriftgrösse' },
  { label: 'Inhaltsbreite & Zeilenlänge', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'breite lesen zeile word seite lesbare zeilenlänge maximale inhaltsbreite' },
  { label: 'Zoom-Geschwindigkeit', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'zoom geschwindigkeit mausrad pinch trackpad' },
  { label: 'Zoom-Limit', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'zoom limit maximum hinein 50 325 600 prozent' },
  { label: 'Rechtschreibprüfung', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'rechtschreibung sprache deutsch englisch rot unterstreichen fehler spellcheck' },
  { label: 'Wörterbuch', detail: 'Editor', section: 'editor', target: 'settings-dictionary', keywords: 'eigene wörter wörterbuch rechtschreibung importieren exportieren dictionary' },
  { label: 'Autokorrektur', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'autokorrektur tippfehler korrigieren vorschläge wörterbuch autocorrect' },
  { label: 'Zeilennummern', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'markdown zeilen nummern werkzeugleiste oben seitlich vertikal' },
  { label: 'Werkzeugleisten anpassen', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'werkzeugleiste toolbar symbole ausblenden anordnen profil ordner anpassen menü mehr' },
  { label: 'Markdown-Tasten ausblenden', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'werkzeugleiste fett kursiv überschrift schaltflächen tippen toolbar' },
  { label: 'Geschichten', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'story stories schreibmodus schreiben kapitel szenen importieren' },
  { label: 'Formatierungszeichen anzeigen', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'markdown zeichen absatzmarke pilcrow word sup sub quelltext formatting marks' },
  { label: 'Formularfelder in PDFs', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'pdf formular ausfüllen arbeitsblatt linie kästchen feld tabelle ankreuzen textfeld form fields fill worksheet' },
  { label: 'GlyphenWerk & Training', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-glyphenwerk', keywords: 'handschrift trainieren import zip symbole mathematik' },
  { label: 'Präzises Formelmodell', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-enhanced-math', keywords: 'mathematik formel latex posformer q4 sequenzmodell lokal download' },
  { label: 'Formelzeilen beim Konvertieren', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-formula-rows', keywords: 'mathematik formel seite konvertieren pix2text modell lokal download' },
  { label: 'Empfohlen: Qwen3-VL Texterkennung (Intel NPU)', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-qwen-vision', keywords: 'qwen3-vl qwen vision npu intel openvino texterkennung handschrift modell' },
  { label: 'Papier & Stift', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet', keywords: 'tablet karos linien punkte gepunktet häuschen kästchen millimeter farbe breite druck glättung hintergrund kästchengrösse stiftfarbe stiftbreite druckempfindlichkeit nur stift strichglättung zeichnung behalten' },
  { label: 'Stifte- und Tablett-Tasten', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet-buttons', keywords: 'wacom tablett taste barrel radierer expresskey stift knopf mapping handschrift verschönern stärke der verschönerung beautify' },
  { label: 'Durchkritzel-Empfindlichkeit', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet', keywords: 'löschen radierer scribble sensitivity' },
  { label: 'Form-Erkennung', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet', keywords: 'form zirkel kreis linie rechteck dreieck glätten snap stillhalten empfindlichkeit' },
  { label: 'Einrasten beim Drehen', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet', keywords: 'drehen rotieren drehgriff lasso auswahl zirkel winkel einrasten raster grad snap' },
  { label: 'Handschrifterkennung', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-recognition', keywords: 'ocr text mathematik automatisch sprache konvertieren suchindex desktop zeilenmodell erkennungsmodus textsprache' },
  { label: 'Persönliche Handschrift', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-ink-personal', keywords: 'handschrift stil wortschatz training export import persönliches modell desktop unsichtbarer suchindex zeichnung nach einfügen behalten' },
  { label: 'Randtranskript', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-recognition', keywords: 'transkript rand erkennung wort korrigieren handschrift tinte unsichtbar' },
  { label: 'Lokales Kontextlernen', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-recognition', keywords: 'kontext lernen wortschatz konvertierung stiftbreite neigung handschrift lokal' },
  { label: 'Handschrift in der Suche', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-recognition', keywords: 'suche suchen finden suchindex handschrift erkennung notizen hintergrund' },
  { label: 'Neues Notizformat (.fanote)', detail: 'Experimentell', section: 'experimental', target: 'settings-experimental', keywords: 'fanote notizformat format umwandeln sicherung rückgängig exportieren archiv' },
  { label: 'Handschrift zu Text', detail: 'Experimentell', section: 'experimental', target: 'settings-experimental', keywords: 'experimentell ocr konvertieren mathe korrigierer löser qwen vision handschrift text' },
  { label: 'Hausaufgaben API', detail: 'Experimentell', section: 'experimental', target: 'settings-homework-api', keywords: 'hausaufgaben api fasrv passwort auth termine liste erledigt patch post delete' },
  { label: 'Remote Support', detail: 'Experimentell', section: 'experimental', target: 'settings-remote-support', keywords: 'remote support sitzung debug test code token fernwartung' },
  { label: 'Notiz-Backup', detail: 'Dateien & Vault', section: 'files', target: 'settings-note-backup', keywords: 'backup sichern wiederherstellen snapshot notiz experimentell' },
  { label: 'Laufende Logs senden', detail: 'Experimentell', section: 'experimental', target: 'settings-send-data', keywords: 'send data laufend logs nutzerdaten hyprland telemetry diagnostik server' },
  { label: 'Speicherplatz', detail: 'Dateien & Vault', section: 'files', target: 'settings-storage', keywords: 'speicher platz grösse größe löschen aufräumen verlauf versionen onenote sicherung backup' },
  { label: 'Vault & Speicherort', detail: 'Dateien & Vault', section: 'files', target: 'settings-vault', keywords: 'ordner wechseln pfad notizen markdown nas browser' },
  { label: 'FaNotes als Standard für Markdown-Dateien', detail: 'Dateien & Vault', section: 'files', target: 'settings-markdown-default', keywords: 'markdown md standard programm öffnen mit default app xdg-mime datei' },
  { label: 'Systemsuche (Windows-Suche, GNOME, KRunner, rofi)', detail: 'Dateien & Vault', section: 'files', target: 'settings-os-search', keywords: 'os search windows suche spotlight krunner gnome rofi walker ml4w hyprland tracker baloo recoll ocr' },
  { label: 'Microsoft OneNote importieren', detail: 'Dateien & Vault', section: 'files', target: 'settings-onenote', keywords: 'one onetoc2 onepkg onedrive zip notizbuch migration' },
  { label: 'Backups & Versionen', detail: 'Dateien & Vault', section: 'files', target: 'settings-backups', keywords: 'backup sicherung wiederherstellen version verlauf zurücksetzen alt früher snapshot' },
  { label: 'Server-Backup', detail: 'Dateien & Vault', section: 'files', target: 'settings-backup', keywords: 'sicherung cloud wiederherstellen recovery kopie' },
  { label: 'Automatisches Speichern', detail: 'Dateien & Vault', section: 'files', target: 'settings-files', keywords: 'autosave verzögerung dateiverhalten' },
  { label: 'Standardordner & Datumsformat', detail: 'Dateien & Vault', section: 'files', target: 'settings-files', keywords: 'datum format folder datumsformat' },
  { label: 'Add-on-Quelle', detail: 'Add-ons', section: 'addons', target: 'settings-addon-source', keywords: 'addon add-ons quelle automatisch aktualisieren erweiterungen store' },
  { label: 'Automatische Updates', detail: 'Updates', section: 'updates', target: 'settings-update-automation', keywords: 'download installieren starten prüfen version delta automatische web-updates offline verfügbar update-kanal automatisch nach updates suchen updates automatisch herunterladen updates im hintergrund installieren' },
  { label: 'Stable-, Beta- oder Nightly-Kanal', detail: 'Updates', section: 'updates', target: 'settings-update-channel', keywords: 'stable beta nightly prerelease vorabversion kanal channel release commit' },
  { label: 'Update-Sicherheit', detail: 'Updates', section: 'updates', target: 'settings-update-security', keywords: 'signatur sha ed25519 integrität differenziell' },
  { label: 'Bewegung reduzieren', detail: 'Bedienung', section: 'accessibility', target: 'settings-comfort', keywords: 'animation transition barrierefrei fokus' },
  { label: 'Seitenleisten-Breite', detail: 'Bedienung', section: 'accessibility', target: 'settings-comfort', keywords: 'sidebar informationsleiste panel breite layout' },
  { label: 'Breite der Gliederung', detail: 'Bedienung', section: 'accessibility', target: 'settings-comfort', keywords: 'outline struktur informationsleiste rechte leiste panel layout' },
  { label: 'RAM- und Leistungslimits', detail: 'Erweitert', section: 'advanced', target: 'settings-resources', keywords: 'ram speicher memory cpu kerne threads leistung performance energie hintergrund modell cache ram-limit pro renderer ocr-rechenkerne desktop-erkennungsmodell ocr-modell im ram behalten parallele hintergrundaufgaben' },
  { label: 'Anonyme Nutzungsstatistik', detail: 'Erweitert', section: 'advanced', target: 'settings-privacy', keywords: 'datenschutz statistik anonym land app start downloads analytics privacy tägliche summen' },
  { label: 'Datenschutz und Konto löschen', detail: 'Erweitert', section: 'advanced', target: 'settings-privacy', keywords: 'datenschutz datenschutzerklärung privacy konto löschen ohne anmeldung delete account' },
  { label: 'Eigenes CSS', detail: 'Erweitert', section: 'advanced', target: 'settings-css', keywords: 'custom style design code variablen' },
  { label: 'Fehler melden', detail: 'Erweitert', section: 'advanced', target: 'settings-bug-report', keywords: 'bug report fehler melden problem absturz protokoll' },
  { label: 'Verhalten zurücksetzen', detail: 'Einstellungen', section: 'advanced', target: BEHAVIOUR_RESET_TARGET, keywords: 'reset standard wiederherstellen einstellungen verhalten' },
  { label: 'App-Daten zurücksetzen', detail: 'Erweitert', section: 'advanced', target: 'settings-reset', keywords: 'reset löschen cache ausgangszustand werkseinstellung' },
]

/** Search text of an entry in the active language: the German label, detail and keywords plus their English translations. */
const settingsSearchText = (item: SettingsSearchItem) => {
  const english = [item.label, item.detail, ...item.keywords.split(/\s+/u).map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)]
    .map((part) => translateUiText(part))
  return `${item.label} ${item.detail} ${item.keywords} ${english.join(' ')}`
}

const normalizeSearch = (value: string) => value
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/gu, '')
  .replace(/ß/gu, 'ss')
  .toLocaleLowerCase('de-CH')
  .trim()

// The page the settings were left on; reopening without a deep link continues there.
let lastSettingsSection: SettingsSection | null = null

const ACCENTS = ['#2a6f97', '#6b7280', '#0f7b6c', '#d9730d', '#c4554d', '#9065b0', '#ba9b4a']
const THEMES: Array<{
  id: AppSettings['theme']
  label: string
  detail: string
  background: string
  surface: string
  accent: string
  secondary: string
}> = [
  { id: 'system', label: 'System', detail: 'Automatisch', background: 'linear-gradient(135deg,#191919 50%,#ffffff 50%)', surface: '#f7f6f3', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'dark', label: 'Dunkel', detail: 'Graphit', background: '#191919', surface: '#202020', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'light', label: 'Hell', detail: 'Papier', background: '#ffffff', surface: '#f7f6f3', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'midnight', label: 'Mitternacht', detail: 'Schiefer', background: '#17181b', surface: '#1e1f23', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'forest', label: 'Wald', detail: 'Stein', background: '#171a18', surface: '#1e221f', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'aurora', label: 'Aurora', detail: 'Nebel', background: '#18181c', surface: '#1f1f24', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'sepia', label: 'Studierzimmer', detail: 'Warm', background: '#fbfaf7', surface: '#f4f1ea', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'snow', label: 'Schnee', detail: 'Schnee mit Physik zum Spielen', background: '#eef5fc', surface: '#dfecf8', accent: '#2a6f97', secondary: '#6b7280' },
  { id: 'oled', label: 'OLED', detail: 'Reines Schwarz, spart Akku', background: '#000000', surface: '#000000', accent: '#2a6f97', secondary: '#6b7280' },
]

const BACKGROUNDS: Array<{ id: AppSettings['workspaceBackground']; label: string }> = [
  { id: 'clean', label: 'Klar' },
  { id: 'gradient', label: 'Farbverlauf' },
  { id: 'mesh', label: 'Aurora' },
  { id: 'paper', label: 'Papier' },
]

const DISABLED_BACKUP_STATE: ServerBackupState = {
  supported: true,
  enabled: false,
  status: 'disabled',
  lastBackupAt: null,
  sizeBytes: 0,
  recoveryCode: null,
  automatic: false,
  error: null,
}

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '–'
  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${new Intl.NumberFormat(getUiLocale(), { maximumFractionDigits: exponent > 1 ? 1 : 0 }).format(bytes / 1024 ** exponent)} ${units[exponent]}`
}

const BACKGROUND_RESULT_LABELS: Record<NonNullable<BackgroundUpdateInfo['lastResult']>, string> = {
  installing: 'Update im Hintergrund installiert',
  staged: 'Update vorbereitet, wird beim Beenden installiert',
  'up-to-date': 'Aktuell',
  available: 'Update verfügbar, automatischer Download ist aus',
  metered: 'Getaktete Verbindung, Download verschoben',
  busy: 'Übersprungen, FaNotes war gerade beschäftigt',
  blocked: 'Version zurückgesetzt, wartet auf die nächste',
  error: 'Fehlgeschlagen, neuer Versuch später',
}

const BACKGROUND_SCHEDULER_LABELS: Record<NonNullable<BackgroundUpdateInfo['scheduler']>, string> = {
  task: 'Windows-Aufgabenplanung',
  systemd: 'systemd-Benutzertimer',
  autostart: 'Autostart bei der Anmeldung',
}

const formatUpdateMoment = (value: string | null) => {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat(getUiDateLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

const backgroundUpdateDescription = (state: UpdateState) => {
  if (state.background && !state.background.supported) {
    return state.installationKind === 'windows-portable'
      ? 'In der portablen Ausgabe nicht verfügbar: Sie aktualisiert sich, während sie geöffnet ist.'
      : 'Nur in der installierten Desktop-App verfügbar (Windows-Installer oder AppImage).'
  }
  return 'Sucht auch bei geschlossenem FaNotes bei der Anmeldung und alle 6 Stunden nach Updates und installiert sie still, nur mit Netz und unter Windows nur am Strom. Der nächste Start ist dann schon aktuell. Läuft FaNotes gerade, wird das Update nur vorbereitet.'
}

const updateStatusText = (state: UpdateState, isWeb = false) => {
  if (isWeb && state.status === 'checking') return 'Web-Version wird geprüft …'
  if (isWeb && state.status === 'available') return `FaNotes Web ${state.latestVersion} ist verfügbar`
  if (isWeb && state.status === 'downloaded') return 'Neue Web-Version ist bereit'
  if (isWeb && state.status === 'installing') return 'Web-App wird neu geladen …'
  if (isWeb && state.status === 'up-to-date') return `FaNotes Web ${state.currentVersion} ist aktuell`
  if (isWeb && state.status === 'error') return 'Web-Version konnte nicht geprüft werden'
  if (isWeb) return 'Web-App lädt Aktualisierungen automatisch'
  if (!state.supported) return 'In der installierten Linux-App aktiv'
  if (state.status === 'checking') return 'Suche nach einer neuen Version …'
  if (state.status === 'available') return `FaNotes ${state.latestVersion} ist verfügbar${state.totalBytes > 0 ? ` · ${formatBytes(state.totalBytes)}` : ''}`
  if (state.status === 'downloading') return `Update wird geladen · ${Math.round(state.progress * 100)} %`
  if (state.status === 'downloaded') return `FaNotes ${state.latestVersion} ist geprüft und bereit`
  if (state.status === 'installing') return 'Update wird installiert, FaNotes startet neu …'
  if (state.status === 'up-to-date') return `FaNotes ${state.currentVersion} ist aktuell`
  if (state.status === 'error') return state.failedPhase === 'download' ? 'Update-Download fehlgeschlagen' : 'Updateprüfung fehlgeschlagen'
  return 'Automatische Updateprüfung ist bereit'
}

// Names every bare form control of a row after the row title, so selects, sliders and colour pickers are
// not announced as unlabeled fields. Controls that already carry a label, id or wrapping <label> are kept.
const labelRowControls = (container: HTMLElement | null, titleId: string) => {
  if (!container) return
  for (const control of container.querySelectorAll<HTMLElement>('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), select, textarea')) {
    if (control.hasAttribute('aria-label') || control.hasAttribute('aria-labelledby') || control.closest('label')) continue
    if (control.id && container.ownerDocument.querySelector(`label[for="${CSS.escape(control.id)}"]`)) continue
    control.setAttribute('aria-labelledby', titleId)
  }
}

type SettingsResetContextValue = { settings: AppSettings; defaults: AppSettings; reset: (keys: ReadonlyArray<keyof AppSettings>) => void }
const SettingsResetContext = createContext<SettingsResetContextValue | null>(null)

const SettingRow = ({
  title,
  description,
  keys,
  more,
  children,
}: {
  title: string
  description?: string
  /** Secondary detail, folded into a native "Mehr erfahren" disclosure under the description. */
  more?: string
  /** AppSettings keys this row edits: enables the per-setting "back to default" button and the changed marker. */
  keys?: ReadonlyArray<keyof AppSettings>
  children: React.ReactNode
}) => {
  const titleId = useId()
  const resetContext = useContext(SettingsResetContext)
  const changed = resetContext && keys ? changedSettingKeys(resetContext.settings, resetContext.defaults, keys) : []
  const defaultText = changed.length === 1 && resetContext ? describeDefault(resetContext.defaults[changed[0]]) : null
  return (
    <div className={`setting-row${changed.length ? ' is-changed' : ''}`} data-changed={changed.length ? 'true' : undefined}>
      <div className="setting-copy">
        <span>
          <span id={titleId}>{title}</span>
          {changed.length > 0 && resetContext && (
            <button
              type="button"
              className="setting-reset"
              title={defaultText ? `Auf Standard zurücksetzen (${defaultText})` : 'Auf Standard zurücksetzen'}
              aria-label="Auf Standard zurücksetzen"
              onClick={() => resetContext.reset(keys!)}
            ><RotateCcw size={12} /></button>
          )}
        </span>
        {description && <small>{description}</small>}
        {more && <details className="setting-more"><summary>Mehr erfahren</summary><small>{more}</small></details>}
      </div>
      <div className="setting-control" ref={(node) => labelRowControls(node, titleId)}>{children}</div>
    </div>
  )
}

const Toggle = ({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) => (
  <button
    type="button"
    className={`toggle ${checked ? 'is-on' : ''}`}
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
  >
    <span />
  </button>
)

const Range = ({
  value,
  min,
  max,
  step = 1,
  suffix = '',
  onChange,
}: {
  value: number
  min: number
  max: number
  step?: number
  suffix?: string
  onChange: (value: number) => void
}) => (
  <div className="range-setting">
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
    <output>{value}{suffix}</output>
  </div>
)

/** The pen-button action choices, grouped like the configurator; a bound palette command stays selectable. */
const penActionOptions = (current: string) => (
  <>
    {PEN_ACTION_GROUPS.filter((group) => group.id !== 'palette').map((group) => (
      <optgroup key={group.id} label={group.label}>
        {PEN_ACTIONS.filter((action) => action.group === group.id).map((action) => <option key={action.id} value={action.id}>{action.label}</option>)}
      </optgroup>
    ))}
    {current.startsWith(PALETTE_ACTION_PREFIX) && <option value={current}>{tabletButtonActionLabel(current)}</option>}
  </>
)

export function SettingsModal({
  platform,
  settings,
  vaultPath,
  onChange,
  onClose,
  onSelectVault,
  onOpenGlyphenWerk,
  onOpenBackups,
  onOpenAddonStore,
  onCustomizeToolbar,
  onConfigurePen,
  addonSummary,
  syncEngine,
  syncState,
  initialSection,
  initialTarget,
  onImportTraining,
  onImportOneNote,
  updateState,
  onCheckUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onInstallUpdateOnQuit,
  onResetSettings,
  onResetAppData,
  onOpenBugReport,
  onOpenWhatsNew,
  onConvertNotes,
  onConvertFamd,
  remoteSupportSession = null,
  onRemoteSupportStart,
  onRemoteSupportStop,
}: SettingsModalProps) {
  const isWeb = platform === 'web'
  const desktopTheme = useDesktopTheme(platform === 'linux')
  const desktopChoiceVisible = platform === 'linux' && (Boolean(desktopTheme?.available) || settings.theme === 'hyprland')
  const desktopPreview = desktopTheme?.available ? desktopTheme.preview : null
  // The Profil page became part of Konto & Sync; the old name still opens it.
  const [active, setActive] = useState<SettingsSection>(initialSection === ('profile' as string) ? 'sync' : initialSection ?? lastSettingsSection ?? 'appearance')
  // Konto & Sync is an overview plus sub-pages. The wanted page is kept apart from the one shown: a deep link to
  // Kanti+ or a device list waits on the overview until that page exists.
  const [wantedSyncPage, setWantedSyncPage] = useState<SyncPage>(() => syncPageForTarget(initialTarget))
  const { linked: schoolLinked } = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const signedIn = Boolean(syncState?.account)
  const syncPage: SyncPage = active === 'sync' && syncEngine && syncState ? resolveSyncPage(wantedSyncPage, {
    available: syncState.status !== 'unavailable',
    signedIn,
    schoolLinked,
    hasLog: syncState.log.length > 0,
    foreignVault: (syncState.foreignVault ?? null) !== null,
  }) : 'overview'
  const [searchQuery, setSearchQuery] = useState('')
  const [trainingImportBusy, setTrainingImportBusy] = useState(false)
  const [trainingImportStatus, setTrainingImportStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [oneNoteImportBusy, setOneNoteImportBusy] = useState(false)
  const [oneNoteImportStatus, setOneNoteImportStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)
  const [backupState, setBackupState] = useState<ServerBackupState>(DISABLED_BACKUP_STATE)
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupNotice, setBackupNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [backupEnrollmentCode, setBackupEnrollmentCode] = useState('')
  const [recoveryInput, setRecoveryInput] = useState('')
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false)
  const [deleteBackupConfirmOpen, setDeleteBackupConfirmOpen] = useState(false)
  const [convertBusy, setConvertBusy] = useState(false)
  const [convertStatus, setConvertStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [famdConvertBusy, setFamdConvertBusy] = useState(false)
  const [famdConvertStatus, setFamdConvertStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [enhancedMathState, setEnhancedMathState] = useState<EnhancedMathRecognitionState | null>(null)
  const [enhancedMathBusy, setEnhancedMathBusy] = useState(false)
  const [enhancedMathError, setEnhancedMathError] = useState<string | null>(null)
  const [qwenVisionState, setQwenVisionState] = useState<QwenVisionState | null>(null)
  const [qwenVisionBusy, setQwenVisionBusy] = useState(false)
  const [qwenVisionError, setQwenVisionError] = useState<string | null>(null)
  const [shareTargets, setShareTargets] = useState<ShareTarget[]>([])
  const [sharePath, setSharePath] = useState('')
  /** Which note was chosen: it can be converted, renamed or moved while this page is open, and another one can get its name. */
  const sharePickRef = useRef<Promise<SharePick | null> | null>(null)
  const selectSharePath = (path: string) => {
    const tree = async () => window.fanotes.getTree()
    sharePickRef.current = path ? tree().then((entries) => pickShare(path, pickedShareSource(entries, path).archive, tree)).catch(() => null) : null
    setSharePath(path)
  }
  const [sharePublishing, setSharePublishing] = useState(false)
  const [shareLink, setShareLink] = useState<string | null>(null)
  const [shareNotice, setShareNotice] = useState<string | null>(null)
  const sharePort = useMemo(() => createFetchSharePort(), [])
  const shareOrigin = useMemo(() => resolveShareOrigin(), [])
  const profilePort = useMemo(() => createFetchProfilePort(), [])
  const profileOrigin = useMemo(() => resolveProfileOrigin(), [])
  const trainingInputRef = useRef<HTMLInputElement>(null)
  // The settings as of the latest render. A download or upload that finishes later writes onto these, not onto
  // the copy it started with, so a setting changed meanwhile is not undone.
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const modalRef = useRef<HTMLElement>(null)
  useModalFocus(modalRef)
  const section = SECTIONS.find((candidate) => candidate.id === active)!
  const ActiveSectionIcon = section.icon
  const searchResults = useMemo(() => {
    const terms = normalizeSearch(searchQuery).split(/\s+/u).filter(Boolean)
    if (!terms.length) return []
    // The desktop app has the running logs under "Daten senden", the web app under "Experimentell".
    const items = isWeb ? SETTINGS_SEARCH_ITEMS : SETTINGS_SEARCH_ITEMS.map((item) => (item.target === 'settings-send-data' ? { ...item, detail: 'Daten senden', section: 'senddata' as const } : item))
    return items.filter((item) => {
      if (isWeb && (item.section === 'senddata' || item.section === 'addons')) return false
      // The row only exists in the desktop app.
      if (isWeb && item.label === 'Formularfelder in PDFs') return false
      // The models run in the desktop app only.
      if (isWeb && ['settings-enhanced-math', 'settings-formula-rows', 'settings-qwen-vision'].includes(item.target ?? '')) return false
      if (!settingsSearchTargetAvailable(item.target, Boolean(syncState?.account))) return false
      const haystack = normalizeSearch(settingsSearchText(item))
      return terms.every((term) => haystack.includes(term))
    })
  }, [isWeb, searchQuery, syncState?.account])
  const revealTarget = (target: string) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const element = modalRef.current?.querySelector<HTMLElement>(`#${CSS.escape(target)}`)
      if (!element) return
      const node = element.closest<HTMLElement>('.setting-row') ?? element
      node.scrollIntoView({ block: 'start', behavior: settings.reduceMotion ? 'auto' : 'smooth' })
      node.classList.remove('setting-flash')
      void node.offsetWidth
      node.classList.add('setting-flash')
      window.setTimeout(() => node.classList.remove('setting-flash'), 1900)
    }))
  }
  const openSection = (next: SettingsSection, target?: string) => {
    setActive(next)
    setWantedSyncPage(syncPageForTarget(target))
  }
  const openSearchResult = (result: SettingsSearchItem) => {
    if (result.target === BEHAVIOUR_RESET_TARGET) {
      setSearchQuery('')
      setFullResetOpen(true)
      return
    }
    openSection(result.section, result.target)
    setSearchQuery('')
    revealTarget(result.target)
  }
  const searchInputRef = useRef<HTMLInputElement>(null)
  const defaults = useMemo(() => defaultSettingsForPlatform(platform), [platform])
  const resetKeys = useCallback((keys: ReadonlyArray<keyof AppSettings>) => onChange(resetSettingKeys(settings, defaults, keys)), [defaults, onChange, settings])
  const resetContext = useMemo(() => ({ settings, defaults, reset: resetKeys }), [settings, defaults, resetKeys])
  const pageChangedKeys = changedSettingKeys(settings, defaults, SETTINGS_PAGE_KEYS[active] ?? [])
  const headingNote = active === 'conflicts' ? `${syncState?.openConflicts ?? 0} offen` : active === 'statistics' ? 'Nur auf diesem Gerät berechnet' : ''
  const [pageResetArmed, setPageResetArmed] = useState(false)
  const [fullResetOpen, setFullResetOpen] = useState(false)
  useEffect(() => { setPageResetArmed(false) }, [active])
  useEffect(() => {
    if (!pageResetArmed) return
    const timer = window.setTimeout(() => setPageResetArmed(false), 4000)
    return () => window.clearTimeout(timer)
  }, [pageResetArmed])
  useEffect(() => { lastSettingsSection = active }, [active])
  useEffect(() => { if (initialTarget) revealTarget(initialTarget) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Keyboard: Ctrl+F jumps to the settings search, Escape first clears a search before it closes the dialog.
  // Listens on the document (capture) so it also works when focus was lost, e.g. after a reset button vanished.
  // On a sub-page of Konto & Sync, Escape, Alt+← and the mouse's back button go to its overview.
  const searchQueryRef = useRef(searchQuery)
  searchQueryRef.current = searchQuery
  const syncPageRef = useRef(syncPage)
  syncPageRef.current = syncPage
  const wasSignedIn = useRef(signedIn)
  useEffect(() => {
    // After signing out (or a session that ended) the next sign-in starts on the overview, not on the page left open.
    if (wasSignedIn.current && !signedIn) setWantedSyncPage('overview')
    wasSignedIn.current = signedIn
  }, [signedIn])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'f') {
        event.preventDefault()
        event.stopPropagation()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      } else if (event.key === 'Escape' && searchQueryRef.current) {
        event.preventDefault()
        event.stopPropagation()
        setSearchQuery('')
        searchInputRef.current?.focus()
      } else if (syncPageRef.current !== 'overview' && !event.isComposing && (event.key === 'Escape' || (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowLeft'))) {
        // A dialog above the settings keeps its own Escape.
        const focused = document.activeElement
        if (focused && focused !== document.body && !modalRef.current?.contains(focused)) return
        event.preventDefault()
        event.stopPropagation()
        setWantedSyncPage('overview')
      }
    }
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 || syncPageRef.current === 'overview') return
      event.preventDefault()
      event.stopPropagation()
      setWantedSyncPage('overview')
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('mouseup', onMouseUp, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('mouseup', onMouseUp, true)
    }
  }, [])
  // Arrow keys walk the sidebar (pages or search results); Home/End jump to the ends. Pages open as focus moves.
  const handleNavKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')].filter((node) => node.getClientRects().length > 0)
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (!buttons.length || index < 0) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : Math.min(buttons.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))
    buttons[next].focus()
    if (!searchQuery) buttons[next].click()
  }
  useEffect(() => {
    if (!isWeb || !window.fanotes.getServerBackupState) return
    let activeRequest = true
    window.fanotes.getServerBackupState().then((state) => { if (activeRequest) setBackupState(state) }).catch((error) => {
      if (activeRequest) setBackupNotice({ kind: 'error', text: readableError(error, 'Der Backup-Status konnte nicht gelesen werden.') })
    })
    return () => { activeRequest = false }
  }, [isWeb])
  useEffect(() => {
    if (isWeb || !window.fanotes.getEnhancedMathRecognitionState) return
    let activeRequest = true
    window.fanotes.getEnhancedMathRecognitionState().then((state) => {
      if (activeRequest) setEnhancedMathState(state)
    }).catch(() => {
      if (activeRequest) setEnhancedMathState(null)
    })
    return () => { activeRequest = false }
  }, [isWeb])
  useEffect(() => {
    if (isWeb || !window.fanotes.getQwenVisionState) return
    let activeRequest = true
    window.fanotes.getQwenVisionState().then((state) => {
      if (activeRequest) setQwenVisionState(state)
    }).catch(() => {
      if (activeRequest) setQwenVisionState(null)
    })
    return () => { activeRequest = false }
  }, [isWeb])
  const detectedTablet = useSyncExternalStore(subscribeDetectedTablet, getDetectedTablet, getDetectedTablet)
  const penProfileId = activeProfileId(settings.penBindings, detectedTablet.model)
  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    onChange({ ...settings, [key]: value })
  }
  const loadLiveShares = () => liveShareLoader(() => window.fanotes.getTree(), () => ({
    fontSize: settings.editorFontSize,
    lineHeight: settings.lineHeight,
    contentWidth: settings.contentWidth,
    readable: settings.readableLineLength,
  }))
  const noteShareSources = (changes: ShareSourceChange[]) => {
    const before = parseShareDirectory(settingsRef.current.shareRecent)
    const next = applyShareSources(before, changes)
    if (next !== before) onChange({ ...settingsRef.current, shareRecent: serializeShareDirectory(next) })
  }
  /** A link that stands still: what is there now, and "yes, show that" (ShareSettingsPage). */
  const shareRenewal = {
    look: async (id: string) => {
      const share = parseShareDirectory(settingsRef.current.shareRecent).shares.find((item) => item.id === id)
      return share ? offerShareRenewal(share, loadLiveShares()) : null
    },
    accept: (offer: ShareRenewal) => acceptShareRenewal({
      offer,
      readDirectory: () => parseShareDirectory(settingsRef.current.shareRecent),
      onDirectory: (directory) => {
        settingsRef.current = { ...settingsRef.current, shareRecent: serializeShareDirectory(directory) }
        onChange(settingsRef.current)
      },
      onSources: noteShareSources,
      loadEntries: loadLiveShares(),
      port: sharePort,
      origin: shareOrigin,
    }),
  }
  useEffect(() => {
    if (active !== 'share' || typeof window === 'undefined' || !window.fanotes?.getTree || !window.fanotes.readFile) return
    let cancelled = false
    void refreshSharesOpenedInSettings({
      loadEntries: loadLiveShares(),
      onSources: noteShareSources,
      readDirectory: () => settings.shareRecent,
      port: sharePort,
      origin: shareOrigin,
      onEntries: (entries) => {
        if (!cancelled) setShareTargets(entries.map((entry) => ({ path: entry.path, kind: entry.kind })))
      },
    }).then((result) => {
      if (cancelled || result === 'ok' || result === 'skipped') return
      setShareNotice(result === 'read-failed' ? 'Die Notizen konnten nicht gelesen werden.' : 'Die Freigabe konnte nicht hochgeladen werden.')
    })
    return () => { cancelled = true }
  }, [active, settings.shareRecent, shareOrigin, sharePort])
  const publishFromSettings = async () => {
    if (!sharePath || typeof window === 'undefined' || !window.fanotes?.getTree || !window.fanotes.readFile) return
    setSharePublishing(true)
    setShareNotice(null)
    const shareBase = parseShareDirectory(settings.shareRecent)
    try {
      const chosen = sharePickRef.current
      const picked = await chosen
      const note = picked && await findPickedShare(picked, () => window.fanotes.getTree())
      if (!note) {
        // Only the person can say which one is meant: it is chosen again.
        if (sharePickRef.current === chosen) selectSharePath('')
        throw new Error(SHARE_CHANGED_MESSAGE)
      }
      const shareTree = await window.fanotes.getTree()
      const { entries, gone, incomplete } = await loadNewShare(shareTree, note.path, {
        fontSize: settings.editorFontSize,
        lineHeight: settings.lineHeight,
        contentWidth: settings.contentWidth,
        readable: settings.readableLineLength,
      })
      // As before, a note that is gone fails the share here.
      if (gone.length) throw new Error('Die Notiz wurde verschoben oder gelöscht und lässt sich nicht teilen.')
      const published = await publishShare({
        entries,
        rootPath: note.path,
        mode: settings.shareMode === 'live' ? 'live' : settings.shareMode === 'edit' ? 'edit' : 'copy',
        port: sharePort,
        origin: shareOrigin,
        directory: shareBase,
        source: note.chosen,
      })
      if (note.path !== picked.path && sharePickRef.current === chosen) {
        sharePickRef.current = Promise.resolve(note)
        setSharePath(note.path)
      }
      onChange({ ...settingsRef.current, shareRecent: serializeShareDirectory(rebaseShareDirectory(parseShareDirectory(settingsRef.current.shareRecent), shareBase, published.directory)) })
      setShareLink(published.record.link)
      setShareNotice(incomplete.length ? INCOMPLETE_NOTES_MESSAGE : 'Die Freigabe wurde erstellt.')
    } catch (error) {
      setShareNotice(readableError(error, 'Die Freigabe konnte nicht hochgeladen werden.'))
    } finally {
      setSharePublishing(false)
    }
  }
  const installEnhancedMathModel = async () => {
    if (!window.fanotes.installEnhancedMathRecognitionModel) return
    setEnhancedMathBusy(true)
    setEnhancedMathError(null)
    try {
      const nextState = await window.fanotes.installEnhancedMathRecognitionModel({ acceptLicense: true })
      setEnhancedMathState(nextState)
      onChange({
        ...settingsRef.current,
        enhancedMathLicenseAccepted: true,
        enhancedMathRecognition: true,
      })
    } catch (error) {
      setEnhancedMathError(readableError(error, 'Das Formelmodell konnte nicht installiert werden.'))
    } finally {
      setEnhancedMathBusy(false)
    }
  }
  const installQwenVisionModel = async () => {
    if (!window.fanotes.installQwenVisionModel) return
    setQwenVisionBusy(true)
    setQwenVisionError(null)
    const poll = window.setInterval(() => {
      void window.fanotes.getQwenVisionState?.()
        .then((state) => setQwenVisionState(state))
        .catch(() => {})
    }, 1_200)
    try {
      const nextState = await window.fanotes.installQwenVisionModel({ acceptLicense: true })
      setQwenVisionState(nextState)
      onChange({
        ...settingsRef.current,
        qwenVisionLicenseAccepted: true,
        qwenVisionRecognition: true,
      })
    } catch (error) {
      setQwenVisionError(readableError(error, 'Qwen3-VL konnte nicht installiert werden.'))
      try {
        const latest = await window.fanotes.getQwenVisionState?.()
        if (latest) setQwenVisionState(latest)
      } catch {
        // ignore refresh errors after failed install
      }
    } finally {
      window.clearInterval(poll)
      setQwenVisionBusy(false)
    }
  }
  const handleTrainingFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file || !onImportTraining) return
    setTrainingImportBusy(true)
    setTrainingImportStatus(null)
    try {
      await onImportTraining(file)
      setTrainingImportStatus({ kind: 'success', text: 'Training wurde importiert und ist sofort aktiv.' })
    } catch (error) {
      setTrainingImportStatus({
        kind: 'error',
        text: readableError(error, 'Training konnte nicht importiert werden.'),
      })
    } finally {
      setTrainingImportBusy(false)
      input.value = ''
    }
  }
  const handleOneNoteImport = async () => {
    if (!onImportOneNote || oneNoteImportBusy) return
    setOneNoteImportBusy(true)
    setOneNoteImportStatus(null)
    try {
      await onImportOneNote()
    } catch (error) {
      setOneNoteImportStatus({ kind: 'error', text: readableError(error, 'Das OneNote-Notizbuch konnte nicht geöffnet werden.') })
    } finally {
      setOneNoteImportBusy(false)
    }
  }
  const handleAppDataReset = async () => {
    setResetBusy(true)
    setResetError(null)
    try {
      await onResetAppData()
    } catch (error) {
      setResetError(readableError(error, 'Die App-Daten konnten nicht zurückgesetzt werden.'))
      setResetBusy(false)
    }
  }
  const runBackupAction = async (action: () => Promise<ServerBackupState>, success: string) => {
    setBackupBusy(true)
    setBackupNotice(null)
    try {
      const next = await action()
      setBackupState(next)
      setBackupNotice({ kind: 'success', text: success })
      return next
    } catch (error) {
      setBackupNotice({ kind: 'error', text: readableError(error, 'Der Backup-Vorgang ist fehlgeschlagen.') })
      const localState = await window.fanotes.getServerBackupState?.().catch(() => null)
      if (localState) setBackupState(localState)
      return null
    } finally {
      setBackupBusy(false)
    }
  }
  const enableBackup = async () => {
    if (!window.fanotes.enableServerBackup) return
    const next = await runBackupAction(() => window.fanotes.enableServerBackup!(backupEnrollmentCode), 'Das erste, vollständig geprüfte Server-Backup wurde gespeichert.')
    if (next) setBackupEnrollmentCode('')
    if (next?.recoveryCode) setRecoveryInput(next.recoveryCode)
  }
  const copyRecoveryCode = async () => {
    if (!backupState.recoveryCode) return
    try {
      await navigator.clipboard.writeText(backupState.recoveryCode)
      setBackupNotice({ kind: 'success', text: 'Wiederherstellungscode wurde kopiert. Bewahre ihn außerhalb dieses Browsers sicher auf.' })
    } catch {
      setBackupNotice({ kind: 'error', text: 'Der Browser hat den Zwischenablagezugriff blockiert. Markiere und kopiere den Code manuell.' })
    }
  }

  // Beside the other diagnostics switches; the web app has no such page and keeps it under "Experimentell".
  const sendDataRow = (
    <div id="settings-send-data">
      <SettingRow
        title="Laufende Logs senden"
        description="Schickt laufend gebündelte Logs und Linux/Hyprland-Kontext an fanotes.fasrv.ch. Standard aus; der Vault geht nie ganz mit."
        more="Eigener Schalter, unabhängig von „Daten senden“. Inklusive Laufzeit-Nutzerdaten. Ist er an, nutzt FaNotes denselben Hyprland-Kontext lokal: Löschfragen bleiben im Fenster. Intervalle und Grösse sind begrenzt, damit der Akku nicht leidet."
      >
        <Toggle
          label="Laufende Logs senden"
          checked={settings.experimentalSendData}
          onChange={(value) => update('experimentalSendData', value)}
        />
      </SettingRow>
    </div>
  )

  return (
    <div className="modal-backdrop settings-backdrop" role="presentation" onPointerDown={onClose}>
      <SettingsResetContext.Provider value={resetContext}>
      <section ref={modalRef} className="settings-modal" role="dialog" aria-modal="true" aria-label="Einstellungen" onPointerDown={(event) => event.stopPropagation()}>
        <aside className="settings-nav" aria-label="Einstellungsnavigation">
          <div className="settings-brand">
            <span className="brand-glyph"><Settings2 size={14} /></span>
            <div><strong>Einstellungen</strong><small>FaNotes an dich anpassen</small></div>
          </div>
          <label className="settings-search">
            <Search size={14} />
            <input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              placeholder="Einstellungen suchen" title="Strg+F"
              aria-label="Einstellungen durchsuchen"
              aria-keyshortcuts="Control+F"
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && searchResults.length) { event.preventDefault(); openSearchResult(searchResults[0]) }
                else if (event.key === 'ArrowDown') { event.preventDefault(); event.currentTarget.closest('.settings-nav')?.querySelector<HTMLButtonElement>('nav button')?.focus() }
              }}
            />
            {searchQuery && <button type="button" onClick={() => setSearchQuery('')} aria-label="Einstellungssuche leeren"><X size={13} /></button>}
          </label>
          <nav aria-label="Einstellungsbereiche" onKeyDown={handleNavKeyDown}>
            {searchQuery ? (
              <div className="settings-search-results" aria-live="polite">
                <small>{searchResults.length ? `${searchResults.length} Treffer` : 'Keine Treffer'}</small>
                {searchResults.map((result) => {
                  const Icon = SECTIONS.find((item) => item.id === result.section)?.icon ?? Settings2
                  return (
                    <button key={`${result.section}-${result.label}`} type="button" onClick={() => openSearchResult(result)}>
                      <Icon size={15} />
                      <span><b>{result.label}</b><small>{result.detail}</small></span>
                      <ChevronRight size={14} />
                    </button>
                  )
                })}
                {!searchResults.length && <p>Versuche zum Beispiel „Schrift“, „Backup“ oder „Handschrift“.</p>}
              </div>
            ) : SECTION_GROUPS.map((group) => ({ ...group, sections: isWeb ? group.sections.filter((id) => id !== 'addons') : group.sections })).filter((group) => !(isWeb && group.sections.includes('senddata'))).map((group) => (
              <div className="settings-nav-group" key={group.label} role="group" aria-label={group.label}>
                {group.sections.map((sectionId) => {
                  const item = SECTIONS.find((candidate) => candidate.id === sectionId)!
                  const Icon = item.icon
                  return (
                    <button key={item.id} type="button" className={active === item.id ? 'active' : ''} title={item.description} aria-label={item.id === 'conflicts' && (syncState?.openConflicts ?? 0) > 0 ? `${item.label}, ${syncState?.openConflicts} offen` : item.label} aria-current={active === item.id ? 'page' : undefined} onClick={() => openSection(item.id)}>
                      <Icon size={14} />
                      <span><b>{item.label}</b></span>
                      {item.id === 'conflicts' && (syncState?.openConflicts ?? 0) > 0 && <em className="settings-nav-badge" aria-hidden="true">{syncState?.openConflicts}</em>}
                      {changedSettingCount(settings, defaults, item.id) > 0 && <i className="settings-nav-changed" title={`${changedSettingCount(settings, defaults, item.id)} geändert`} aria-hidden="true" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </nav>
          <button
            type="button"
            className="reset-settings"
            aria-label="Verhalten zurücksetzen"
            title="Setzt nur Verhaltens- und Feinabstimmungs-Optionen auf ihren Standard. Farbschema, Sprache, Konto, Sync, Pfade, AI-Zugänge, Werkzeugleisten und Fensteraufteilung bleiben."
            onClick={() => setFullResetOpen(true)}
          ><RotateCcw size={15} /> <span>Verhalten zurücksetzen</span></button>
        </aside>

        <div className="settings-content">
          <header>
            <div className="settings-heading">
              {syncPage === 'overview'
                ? <>
                    <span className="settings-heading-icon"><ActiveSectionIcon size={17} /></span>
                    <div><h2>{section.label}</h2><p>{section.description}{headingNote && <> · <span className="settings-heading-note">{headingNote}</span></>}</p></div>
                  </>
                : <>
                    <button type="button" className="icon-button settings-back" aria-label="Zurück zu Konto & Sync" title="Zurück (Esc)" onClick={() => setWantedSyncPage('overview')}><ArrowLeft size={19} /></button>
                    <div><h2>{SYNC_PAGE_TITLES[syncPage]}</h2><p>{section.label}</p></div>
                  </>}
            </div>
            {pageChangedKeys.length > 0 && (
              <button
                type="button"
                className={`settings-page-reset${pageResetArmed ? ' is-armed' : ''}`}
                title="Alle geänderten Einstellungen dieser Seite auf ihren Standard setzen"
                onClick={() => { if (pageResetArmed) { resetKeys(pageChangedKeys); setPageResetArmed(false) } else setPageResetArmed(true) }}
              >{pageResetArmed ? `${pageChangedKeys.length} zurücksetzen?` : <><span className="settings-changed-count">{`${pageChangedKeys.length} geändert`}</span> · <span className="settings-page-reset-action">Zurücksetzen</span></>}</button>
            )}
            <button type="button" className="icon-button" onClick={onClose} aria-label="Schließen"><X size={19} /></button>
          </header>

          <div className="settings-scroll">
            {active === 'appearance' && (
              <>
                <div id="settings-surface" className="setting-card visual-theme-card">
                  <div className="setting-card-title"><LayoutTemplate size={16} /><span>Oberfläche</span></div>
                  <SettingRow title="App-Sprache" keys={['uiLanguage']} description="Folgt automatisch der System- oder Browsersprache oder bleibt fest eingestellt.">
                    <div className="segmented compact language-options" role="group" aria-label="App-Sprache auswählen">
                      <button type="button" className={settings.uiLanguage === 'system' ? 'active' : ''} onClick={() => update('uiLanguage', 'system')}>System</button>
                      <button type="button" className={settings.uiLanguage === 'de' ? 'active' : ''} onClick={() => update('uiLanguage', 'de')}>Deutsch</button>
                      <button type="button" className={settings.uiLanguage === 'en' ? 'active' : ''} onClick={() => update('uiLanguage', 'en')}>English</button>
                      <button type="button" className={settings.uiLanguage === 'fr' ? 'active' : ''} onClick={() => update('uiLanguage', 'fr')}>Français</button>
                      <button type="button" className={settings.uiLanguage === 'it' ? 'active' : ''} onClick={() => update('uiLanguage', 'it')}>Italiano</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Farbschema" keys={['theme']} description="Kann automatisch dem System folgen.">
                    <div className="theme-grid">
                      {THEMES.map((theme) => (
                        <button
                          type="button"
                          key={theme.id}
                          className={`theme-choice ${settings.theme === theme.id ? 'active' : ''}`}
                          onClick={() => onChange(applyThemeChoice(settings, theme))}
                        >
                          <span className="theme-choice-preview" style={{ background: theme.background }}>
                            <i style={{ background: theme.surface }} />
                            <b style={{ background: theme.accent }} />
                          </span>
                          <span><strong>{theme.label}</strong><small>{theme.detail}</small></span>
                        </button>
                      ))}
                      {desktopChoiceVisible && (
                        <button
                          type="button"
                          className={`theme-choice theme-choice-desktop ${settings.theme === 'hyprland' ? 'active' : ''}`}
                          data-theme-id="hyprland"
                          onClick={() => onChange({ ...settings, theme: 'hyprland' })}
                        >
                          <span className="theme-choice-preview" style={desktopPreview ? { background: desktopPreview.background } : undefined}>
                            <i style={desktopPreview ? { background: desktopPreview.surface } : undefined} />
                            <b style={desktopPreview ? { background: desktopPreview.accent } : undefined} />
                          </span>
                          <span><strong>Desktop (Hyprland)</strong><small>Farben deines Desktops</small></span>
                        </button>
                      )}
                    </div>
                    {desktopChoiceVisible && (
                      <p className="theme-desktop-source" data-desktop-theme-source={desktopTheme?.source?.kind ?? 'none'}>
                        {desktopTheme?.available && desktopTheme.source
                          ? <><span>Erkannt:</span> <strong>{desktopTheme.source.label}</strong></>
                          : <span>Kein Desktop-Farbschema gefunden. FaNotes folgt dem System.</span>}
                      </p>
                    )}
                  </SettingRow>
                  <SettingRow title="Arbeitsflächen-Design" keys={['workspaceBackground']} description="Dekoriert den Hintergrund dezent, ohne vom Inhalt abzulenken.">
                    <div className="segmented compact background-options">
                      {BACKGROUNDS.map((background) => (
                        <button type="button" key={background.id} className={settings.workspaceBackground === background.id ? 'active' : ''} onClick={() => update('workspaceBackground', background.id)}>
                          {background.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>
                  <SettingRow title="Akzentfarbe" keys={['accent']} description="Färbt Auswahl, Fokus und interaktive Elemente.">
                    <div className="color-swatches">
                      {ACCENTS.map((color) => (
                        <button
                          type="button"
                          key={color}
                          aria-label={uiFormat('Akzent {p1}', 'Accent {p1}', { p1: colorSwatchName(color) })}
                          className={settings.accent === color ? 'active' : ''}
                          style={{ '--swatch': color, '--swatch-contrast': bestContrastText(color) } as React.CSSProperties}
                          onClick={() => update('accent', color)}
                        >{settings.accent === color && <Check size={13} />}</button>
                      ))}
                      <input aria-label="Eigene Akzentfarbe" title="Eigene Akzentfarbe" className={ACCENTS.includes(settings.accent) ? '' : 'is-custom'} type="color" value={settings.accent} onChange={(event) => update('accent', event.target.value)} />
                    </div>
                  </SettingRow>
                  <SettingRow title="Zweite Akzentfarbe" keys={['accentSecondary']} description="Für Verläufe und Hervorhebungen in Formeln.">
                    <input className="color-input" type="color" value={settings.accentSecondary} onChange={(event) => update('accentSecondary', event.target.value)} />
                  </SettingRow>
                  <SettingRow title="Kompakte Oberfläche" keys={['compactMode']} description="Mehr Inhalt auf kleineren Displays.">
                    <Toggle label="Kompakte Oberfläche" checked={settings.compactMode} onChange={(value) => update('compactMode', value)} />
                  </SettingRow>
                  <SettingRow title="Glas-Effekte" keys={['glassEffects']} description="Transparente Ebenen und weiche Unschärfe.">
                    <Toggle label="Glas-Effekte" checked={settings.glassEffects} onChange={(value) => update('glassEffects', value)} />
                  </SettingRow>
                </div>

                {platform === 'linux' && <LinuxDisplaySettingsSection />}

                <div id="settings-typography" className="setting-card">
                  <div className="setting-card-title"><Keyboard size={16} /><span>Typografie</span></div>
                  <SettingRow title="Oberflächen-Schrift" keys={['uiFont']} description="Schrift der Menüs, Listen und Einstellungen.">
                    <select value={settings.uiFont} onChange={(event) => update('uiFont', event.target.value)}>
                      <option value="'DM Sans', ui-sans-serif, system-ui">DM Sans</option>
                      <option value="Inter, ui-sans-serif, system-ui">Inter / System</option>
                      <option value="'IBM Plex Sans', ui-sans-serif, system-ui">IBM Plex Sans</option>
                      <option value="'Source Sans 3', ui-sans-serif, system-ui">Source Sans 3</option>
                      <option value="Atkinson Hyperlegible, ui-sans-serif, system-ui">Atkinson Hyperlegible</option>
                    </select>
                  </SettingRow>
                  <SettingRow title="Editor-Schrift" keys={['editorFont']} description="Schrift beim Schreiben von Markdown.">
                    <select value={settings.editorFont} onChange={(event) => update('editorFont', event.target.value)}>
                      <option value="'JetBrains Mono', ui-monospace, monospace">JetBrains Mono</option>
                      <option value="'Fira Code', ui-monospace, monospace">Fira Code</option>
                      <option value="'IBM Plex Mono', ui-monospace, monospace">IBM Plex Mono</option>
                      <option value="ui-monospace, SFMono-Regular, monospace">System Mono</option>
                    </select>
                  </SettingRow>
                  <SettingRow title="Editor-Schriftgröße" keys={['editorFontSize']} description="Textgröße im Editor."><Range value={settings.editorFontSize} min={12} max={26} suffix=" px" onChange={(value) => update('editorFontSize', value)} /></SettingRow>
                  <SettingRow title="AI-Vorschau-Schriftgröße" keys={['previewFontSize']} description="Textgröße der Vorschau und der AI-Ergebnisse."><Range value={settings.previewFontSize} min={13} max={28} suffix=" px" onChange={(value) => update('previewFontSize', value)} /></SettingRow>
                  <SettingRow title="Zeilenhöhe" keys={['lineHeight']} description="Abstand zwischen den Textzeilen."><Range value={settings.lineHeight} min={1.3} max={2.2} step={0.05} onChange={(value) => update('lineHeight', value)} /></SettingRow>
                </div>
              </>
            )}

            {active === 'editor' && (
              <>
                <div id="settings-editor" className="setting-card">
                  <div className="setting-card-title"><FileText size={16} /><span>Markdown-Arbeitsbereich</span></div>
                  <SettingRow title="Lesbare Zeilenlänge" keys={['readableLineLength']} description="Begrenzt lange Textzeilen für angenehmes Lesen.">
                    <Toggle label="Lesbare Zeilenlänge" checked={settings.readableLineLength} onChange={(value) => update('readableLineLength', value)} />
                  </SettingRow>
                  <SettingRow title="Maximale Inhaltsbreite" keys={['contentWidth']} description="Breite der Textspalte im Editor."><Range value={settings.contentWidth} min={560} max={1200} step={20} suffix=" px" onChange={(value) => update('contentWidth', value)} /></SettingRow>
                  <SettingRow title="Zoom-Geschwindigkeit" keys={['viewZoomSpeed']} description="Wie stark Strg+Mausrad oder Pinch zoomt: 1 langsam, 5 normal, 10 schnell.">
                    <Range value={settings.viewZoomSpeed ?? 5} min={1} max={10} onChange={(value) => update('viewZoomSpeed', value)} />
                  </SettingRow>
                  <SettingRow title="Zoom-Limit" keys={['viewZoomMax']} description="Wie nah du ans Blatt heranzoomen kannst. 800 % ist Standard, 1600 % ist sehr nah.">
                    <Range value={settings.viewZoomMax ?? 800} min={50} max={1600} step={5} suffix=" %" onChange={(value) => update('viewZoomMax', value)} />
                  </SettingRow>
                  <SettingRow title="Geschichten" keys={['storiesEnabled']} description="Zeigt Befehle zum Erstellen und Importieren von Geschichten.">
                    <Toggle label="Geschichten" checked={settings.storiesEnabled} onChange={(value) => update('storiesEnabled', value)} />
                  </SettingRow>
                  <SettingRow title="Zeilennummern" keys={['showLineNumbers']} description="Nummeriert die Zeilen am linken Rand des Editors."><Toggle label="Zeilennummern" checked={settings.showLineNumbers} onChange={(value) => update('showLineNumbers', value)} /></SettingRow>
                  <SettingRow title="Rechtschreibprüfung" keys={['spellcheck']} description="Unterstreicht Tippfehler lokal rot und erkennt Deutsch, Englisch und Französisch automatisch, auch gemischt in einer Notiz. Mathematik und Code bleiben unberührt."><Toggle label="Rechtschreibprüfung" checked={settings.spellcheck} onChange={(value) => update('spellcheck', value)} /></SettingRow>
                  <SettingRow title="Autokorrektur" keys={['autocorrect']} description="Ersetzt eindeutige Tippfehler beim Abschliessen des Wortes. Rückschritt direkt danach stellt dein Wort wieder her." more="Rechtsklick oder Strg+. auf ein unterstrichenes Wort zeigt Vorschläge, „Ignorieren“ und „Zum Wörterbuch hinzufügen“."><Toggle label="Autokorrektur" checked={settings.autocorrect} onChange={(value) => update('autocorrect', value)} disabled={!settings.spellcheck} /></SettingRow>
                  <SettingRow title="Werkzeugleiste" keys={['toolbarPosition']} description="Legt die Werkzeugleiste des Editors oben (horizontal) oder am linken Rand (vertikal) ab.">
                    <select aria-label="Werkzeugleiste" value={settings.toolbarPosition === 'side' ? 'side' : 'top'} onChange={(event) => update('toolbarPosition', event.target.value === 'side' ? 'side' : 'top')}>
                      <option value="top">Oben (horizontal)</option>
                      <option value="side">Seitlich (vertikal)</option>
                    </select>
                  </SettingRow>
                  <SettingRow title="Formatierungszeichen anzeigen" keys={['showFormattingMarks']} description="Zeigt die Markdown-Zeichen wie ** oder <sup> im Text, statt sie wie in Word auszublenden. Umschalten auch mit dem ¶-Knopf oder Strg+Umschalt+8."><Toggle label="Formatierungszeichen anzeigen" checked={Boolean(settings.showFormattingMarks)} onChange={(value) => update('showFormattingMarks', value)} /></SettingRow>
                  {onCustomizeToolbar && <SettingRow title="Werkzeugleisten anpassen" description="Symbole ein- oder ausblenden, ordnen und ins Menü verschieben. Ein eigenes Profil gilt für einen Ordner und alles darin."><button type="button" className="secondary-button" onClick={onCustomizeToolbar}>Anpassen …</button></SettingRow>}
                  <SettingRow title="Markdown-Tasten ausblenden" keys={['hideMarkdownKeyButtons']} description="Blendet in der Werkzeugleiste alle Schaltflächen aus, die du auch einfach tippen kannst: Fett, Kursiv, Überschriften, Listen, Zitat, Code und Link."><Toggle label="Markdown-Tasten ausblenden" checked={Boolean(settings.hideMarkdownKeyButtons)} onChange={(value) => update('hideMarkdownKeyButtons', value)} /></SettingRow>
                  {!isWeb && <SettingRow title="Formularfelder in PDFs" keys={['pdfFormFields']} description="Erkennt in PDF-Notizen Linien, Kästchen, Tabellenzellen und Formularfelder, in die man schreiben soll. Beim Darüberfahren siehst du, wo der Text stehen wird; ein Klick setzt ein passendes Textfeld. Umschalten auch in der PDF-Leiste."><Toggle label="Formularfelder in PDFs" checked={Boolean(settings.pdfFormFields)} onChange={(value) => update('pdfFormFields', value)} /></SettingRow>}
                </div>
                <PersonalDictionarySection />
              </>
            )}

            {active === 'drawing' && (
              <>
                <div id="settings-glyphenwerk" className="setting-callout">
                  <span><Sparkles size={18} /></span>
                  <div><strong>GlyphenWerk ist in FaNotes integriert</strong><p>Trainiere Zeichen und mathematische Layouts, teste ganze Ausdrücke und verwalte deinen Datensatz direkt in FaNotes.</p></div>
                  <div className="setting-callout-actions">
                    {onOpenGlyphenWerk && <button type="button" className="primary-button" onClick={onOpenGlyphenWerk}>
                      <Database size={15} /> GlyphenWerk öffnen
                    </button>}
                    {onImportTraining && <>
                    <button type="button" className="secondary-button" onClick={() => trainingInputRef.current?.click()} disabled={trainingImportBusy}>
                      {trainingImportBusy ? <LoaderCircle className="spin" size={15} /> : <FileInput size={15} />}
                      {trainingImportBusy ? 'Importiert …' : 'ZIP importieren'}
                    </button>
                    <input ref={trainingInputRef} type="file" accept=".zip,application/zip" hidden onChange={(event) => void handleTrainingFile(event)} />
                    </>}
                  </div>
                </div>
                {trainingImportStatus && <div className={`setting-import-status is-${trainingImportStatus.kind}`} role="status">
                  {trainingImportStatus.kind === 'success' ? <Check size={15} /> : <X size={15} />}
                  <span>{trainingImportStatus.text}</span>
                </div>}
                <div id="settings-tablet" className="setting-card">
                  <div className="setting-card-title"><Brush size={16} /><span>Grafiktablett</span></div>
                  <SettingRow title="Papier" keys={['paperStyle']} description="Standard für neue Notizen. Jede Notiz kann ihren Hintergrund selbst wählen.">
                    <select value={settings.paperStyle} onChange={(event) => update('paperStyle', event.target.value as AppSettings['paperStyle'])}>
                      <option value="blank">Leer</option>
                      <option value="dots">Gepunktet</option>
                      <option value="squares">Häuschen</option>
                      <option value="grid">Kariert</option>
                      <option value="lines">Liniert</option>
                      <option value="millimeter">Millimeterpapier</option>
                    </select>
                  </SettingRow>
                  <SettingRow title="Kästchengrösse" keys={['paperSquareMm']} description="Seitenlänge der Quadrate auf Häuschen- und Kariertpapier. Automatisch behält Häuschen bei 5 mm und Kariert bei 7,5 mm.">
                    <div className="range-setting">
                      <input
                        type="range"
                        min={0}
                        max={20}
                        step={0.5}
                        aria-label="Kästchengrösse"
                        value={clampPaperSquareMm(settings.paperSquareMm)}
                        onChange={(event) => update('paperSquareMm', clampPaperSquareMm(Number(event.target.value)))}
                      />
                      <output>{paperSquareSizeLabel(settings.paperSquareMm)}</output>
                    </div>
                  </SettingRow>
                  <SettingRow title="Stiftfarbe" keys={['penColor']} description="Farbe für neue Striche."><input className="color-input" type="color" value={settings.penColor} onChange={(event) => update('penColor', event.target.value)} /></SettingRow>
                  <SettingRow title="Stiftbreite" keys={['penWidth']} description="Strichstärke für neue Striche."><Range value={Math.round(penWidthShown(settings.penWidth) * 10) / 10} min={1} max={penWidthShown(18)} step={0.1} suffix=" px" onChange={(value) => update('penWidth', penWidthStored(value))} /></SettingRow>
                  <SettingRow title="Druckempfindlichkeit" keys={['pressureEnabled']} description="Nutzt den Druckwert deines Stifts."><Toggle label="Druckempfindlichkeit" checked={settings.pressureEnabled} onChange={(value) => update('pressureEnabled', value)} /></SettingRow>
                  <SettingRow title="Nur Stift" keys={['penOnly']} description="Im Handschriftmodus schreiben nur echte Stifte; ein Finger verschiebt das Blatt. Unter Windows standardmäßig an." more="Finger, Handfläche und Maus zeichnen nicht (pointerType pen). Zoom und Tasten bleiben nutzbar."><Toggle label="Nur Stift" checked={settings.penOnly} onChange={(value) => update('penOnly', value)} /></SettingRow>
                  <div id="settings-tablet-buttons" className="tablet-button-map">
                    <div className="tablet-button-head">
                      <strong>Stift- und Tablett-Tasten</strong>
                      <p className="tablet-button-note">Belegt die Tasten, die FaNotes vom Stift und vom Tablett wirklich empfängt. ExpressKeys, Ringe und Drehräder sendet der Treiber als Tastenkürzel oder Scrollen; im 3D-Konfigurator lernst du sie an.</p>
                      {onConfigurePen && <button type="button" className="secondary-button" data-testid="open-pen-bindings" onClick={onConfigurePen}>Tablett in 3D konfigurieren …</button>}
                    </div>
                    {(['pen', 'tablet'] as const).map((group) => (
                      <div key={group} className={`tablet-button-group is-${group}`}>
                        <div className="tablet-button-group-label">{group === 'pen' ? 'Stift' : 'Tablett'}</div>
                        {tabletButtonControlsInGroup(group).map((control) => {
                          // The action in force for the active tablet, exactly as the 3D configurator shows it.
                          const value = resolveControlAction(settings.tabletButtons, settings.penBindings, penProfileId, control.id)
                          return (
                            <label key={control.id} className="tablet-button-row" data-control={control.id}>
                              <span>
                                <strong>{control.label}</strong>
                                <small>{control.hint}</small>
                              </span>
                              <select
                                aria-label={`${control.label} Aktion`}
                                value={value}
                                onChange={(event) => {
                                  const next = assignControlAction(settings.tabletButtons, settings.penBindings, penProfileId, control.id, event.target.value as TabletButtonAction)
                                  onChange({ ...settings, tabletButtons: next.tabletButtons, penBindings: next.penBindings })
                                }}
                              >
                                {penActionOptions(value)}
                              </select>
                            </label>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                  <SettingRow title="Strichglättung" keys={['smoothing']} description="Glättet zittrige Striche; 0 lässt die Linie unverändert."><Range value={settings.smoothing} min={0} max={1} step={0.05} onChange={(value) => update('smoothing', value)} /></SettingRow>
                  {!isWeb && (
                    <SettingRow title="Handschrift verschönern" keys={['beautifyHandwriting']} description="Glättet fertige Handschrift behutsam: Ecken, Punkte und Strichenden bleiben, Zeilen werden leicht begradigt, auf die Papierlinie gesetzt und die Buchstabenhöhe angeglichen. Zeichnungen, Mathe, Formen und Textmarker bleiben unberührt. Jeder Schritt lässt sich mit Strg+Z rückgängig machen (Verschönern rückgängig).">
                      <Toggle label="Handschrift verschönern" checked={settings.beautifyHandwriting === true} onChange={(value) => update('beautifyHandwriting', value)} />
                    </SettingRow>
                  )}
                  {!isWeb && settings.beautifyHandwriting === true && (
                    <SettingRow title="Stärke der Verschönerung" keys={['beautifyStrength']} description="Dezent verändert kaum etwas; Mittel glättet und richtet etwas deutlicher aus; Stark gleicht zusätzlich Grundlinie, Schräglage und Abstände der Buchstaben an. Es bleibt deine Handschrift.">
                      <select aria-label="Stärke der Verschönerung" value={normalizeBeautifyStrength(settings.beautifyStrength)} onChange={(event) => update('beautifyStrength', normalizeBeautifyStrength(event.target.value))}>
                        <option value="subtle">Dezent</option>
                        <option value="medium">Mittel</option>
                        <option value="strong">Stark</option>
                      </select>
                    </SettingRow>
                  )}
                  <SettingRow title="Durchkritzel-Empfindlichkeit" keys={['scribbleEraseSensitivity']} description="Niedrig verlangt mehr Überkreuzungen; hoch löscht schon nach einem kürzeren, eindeutigen Durchkritzeln."><Range value={settings.scribbleEraseSensitivity} min={0} max={100} step={5} suffix=" %" onChange={(value) => update('scribbleEraseSensitivity', value)} /></SettingRow>
                  <SettingRow title="Form-Erkennung" keys={['shapeSnapSensitivity']} description="Wie bereitwillig Stillhalten eine Linie, einen Kreis oder ein Vieleck glättet. Niedrig nur bei sehr klaren Figuren; hoch früher und auch bei unsaubereren Strichen."><Range value={settings.shapeSnapSensitivity ?? 50} min={0} max={100} step={5} suffix=" %" onChange={(value) => update('shapeSnapSensitivity', value)} /></SettingRow>
                  <SettingRow title="Einrasten beim Drehen" keys={['turnSnapDegrees']} description="Wie nah der Drehgriff einer Lasso-Auswahl und der Zirkel an 0°, 15°, 45° … sein müssen, damit der Winkel dort stehen bleibt. Mit 1° zeigt der Winkel nur bis ±1° genau 0°. Umschalt dreht in 15°-Schritten, Alt immer frei.">
                    <select aria-label="Einrasten beim Drehen" data-testid="turn-snap-setting" value={normalizeTurnSnap(settings.turnSnapDegrees)} onChange={(event) => update('turnSnapDegrees', normalizeTurnSnap(Number(event.target.value)))}>
                      {TURN_SNAP_CHOICES.map((degrees) => <option key={degrees} value={degrees}>{degrees === 0 ? 'Aus' : `${degrees}°`}</option>)}
                    </select>
                  </SettingRow>
                  <SettingRow
                    title="Alte Notizen auf den aktuellen Standard"
                    description="Bringt vorhandene Handschrift auf die aktuelle scharfe Anzeige. Text, Handschrift, Arbeitsblätter und Seitenstatistik bleiben erhalten. Es wird zuerst eine Kopie geprüft, bevor die Notiz ersetzt wird."
                  >
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={convertBusy || !onConvertNotes}
                      onClick={() => {
                        if (!onConvertNotes) return
                        setConvertBusy(true)
                        setConvertStatus(null)
                        void onConvertNotes()
                          .then((result) => {
                            setConvertStatus({
                              kind: 'success',
                              text: `${result.converted} Notizen aktualisiert, ${result.skipped} schon aktuell, ${result.failed} übersprungen.`,
                            })
                          })
                          .catch((error: unknown) => {
                            setConvertStatus({
                              kind: 'error',
                              text: readableError(error, 'Die Notizen konnten nicht umgestellt werden.'),
                            })
                          })
                          .finally(() => setConvertBusy(false))
                      }}
                    >
                      {convertBusy ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}
                      {convertBusy ? 'Wird geprüft …' : 'Alles umstellen'}
                    </button>
                  </SettingRow>
                  {convertStatus && (
                    <div className={`setting-import-status is-${convertStatus.kind}`} role="status">
                      {convertStatus.kind === 'success' ? <Check size={15} /> : <X size={15} />}
                      <span>{convertStatus.text}</span>
                    </div>
                  )}
                  <SettingRow
                    title="Notizen ins kompakte Format"
                    description="Speichert vorhandene Notizen platzsparender. Text und Handschrift bleiben gleich. Eine Datei wird erst ersetzt, wenn sie neu gelesen und verglichen wurde."
                  >
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={famdConvertBusy || !onConvertFamd}
                      onClick={() => {
                        if (!onConvertFamd) return
                        setFamdConvertBusy(true)
                        setFamdConvertStatus(null)
                        void onConvertFamd()
                          .then((result) => {
                            setFamdConvertStatus({
                              kind: 'success',
                              text: `${result.converted} Notizen umgestellt, ${result.skipped} schon kompakt, ${result.failed} unverändert.`,
                            })
                          })
                          .catch((error: unknown) => {
                            setFamdConvertStatus({
                              kind: 'error',
                              text: readableError(error, 'Die Notizen konnten nicht umgestellt werden.'),
                            })
                          })
                          .finally(() => setFamdConvertBusy(false))
                      }}
                    >
                      {famdConvertBusy ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}
                      {famdConvertBusy ? 'Wird geprüft …' : 'Kompakt speichern'}
                    </button>
                  </SettingRow>
                  {famdConvertStatus && (
                    <div className={`setting-import-status is-${famdConvertStatus.kind}`} role="status">
                      {famdConvertStatus.kind === 'success' ? <Check size={15} /> : <X size={15} />}
                      <span>{famdConvertStatus.text}</span>
                    </div>
                  )}
                </div>
                <div id="settings-recognition" className="setting-card">
                  <div className="setting-card-title"><Sparkles size={16} /><span>Handschrifterkennung</span></div>
                  <SettingRow title="Erkennungsmodus" keys={['recognitionMode']} description="Automatisch vergleicht Text- und Mathematikerkennung und merkt sich unklare Fälle.">
                    <div className="segmented compact"><button type="button" className={settings.recognitionMode === 'auto' ? 'active' : ''} onClick={() => update('recognitionMode', 'auto')}>Automatisch</button><button type="button" className={settings.recognitionMode === 'text' ? 'active' : ''} onClick={() => onChange({ ...settings, recognitionMode: 'text', lastRecognitionMode: 'text' })}>Text</button><button type="button" className={settings.recognitionMode === 'math' ? 'active' : ''} onClick={() => onChange({ ...settings, recognitionMode: 'math', lastRecognitionMode: 'math' })}>Mathematik</button></div>
                  </SettingRow>
                  <SettingRow title="Textsprache" keys={['recognitionLanguage']} description="Steuert Wörter und Buchstabenfolgen. Die Desktop-Stifterkennung liest Deutsch und Englisch; Französisch nutzt das englische Sprachmodell.">
                    <div className="segmented compact">
                      <button type="button" className={settings.recognitionLanguage === 'de' ? 'active' : ''} onClick={() => update('recognitionLanguage', 'de')}>Deutsch</button>
                      <button type="button" className={settings.recognitionLanguage === 'en' ? 'active' : ''} onClick={() => update('recognitionLanguage', 'en')}>Englisch</button>
                      <button type="button" className={settings.recognitionLanguage === 'fr' ? 'active' : ''} onClick={() => update('recognitionLanguage', 'fr')}>Französisch</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Randtranskript" keys={['marginTranscript']} description="Nach dem Schreiben steht die unsichtbare Erkennung am Rand. Ein Wort antippen korrigiert es, die Tinte bleibt.">
                    <button type="button" className={`toggle ${settings.marginTranscript ? 'is-on' : ''}`} role="switch" aria-checked={settings.marginTranscript} aria-label="Randtranskript" onClick={() => update('marginTranscript', !settings.marginTranscript)}><span /></button>
                  </SettingRow>
                  <SettingRow title="Lokales Kontextlernen" description="Bestätigte Konvertierungen erweitern lokal den Wortschatz. Ab acht Zeilen passt die Desktop-App Stiftbreite, Neigung und Grösse an die eigene Schrift an."><span className="setting-static-pill">Automatisch aktiv</span></SettingRow>
                  {!isWeb && <div id="settings-ink-personal"><InkPersonalizationCard /></div>}
                  {!isWeb && <SettingRow title="Handschrift in der Suche" description="Die Suche findet handgeschriebene Wörter in allen Notizen. FaNotes liest sie im Hintergrund auf diesem Gerät, während du nichts tust; die Notizen ändern sich dabei nicht."><span className="setting-static-pill">Automatisch aktiv</span></SettingRow>}
                  {isWeb && <SettingRow title="Unsichtbarer Suchindex" keys={['experimentalHandwritingToText']} description="Nur aktiv, wenn „Handschrift zu Text“ unter Experimentell eingeschaltet ist. Die Seite bleibt Handschrift; die Vault-Suche nutzt dann im Hintergrund eine lokale Transkription."><span className="setting-static-pill">{settings.experimentalHandwritingToText ? 'Lokal aktiv' : 'Experimentell aus'}</span></SettingRow>}
                  <SettingRow title="Zeichnung nach Einfügen behalten" keys={['keepDrawingAfterInsert']} description="Behält die Handschrift, nachdem der erkannte Text eingefügt wurde."><Toggle label="Zeichnung behalten" checked={settings.keepDrawingAfterInsert} onChange={(value) => update('keepDrawingAfterInsert', value)} /></SettingRow>
                  {!isWeb && <div id="settings-enhanced-math">
                    <SettingRow
                      title="Präzises Formelmodell"
                      description="Liest eine komplette zweidimensionale Formel gemeinsam statt Zeichen einzeln zu erraten. Das etwa 10 MB grosse Q4-Modell wird nur nach deiner Bestätigung geladen und nie beim App-Start ausgeführt."
                    >
                      {enhancedMathState?.installed ? (
                        <Toggle
                          label="Präzises Formelmodell"
                          checked={settings.enhancedMathRecognition}
                          onChange={(value) => update('enhancedMathRecognition', value)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="settings-inline-button"
                          disabled={enhancedMathBusy || enhancedMathState?.supported === false}
                          onClick={() => void installEnhancedMathModel()}
                        >
                          {enhancedMathBusy ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
                          {enhancedMathBusy ? 'Wird geprüft und geladen …' : 'Lizenz akzeptieren & laden'}
                        </button>
                      )}
                    </SettingRow>
                    <div className="settings-resource-note">
                      <ShieldCheck size={14} />
                      <span>
                        PosFormer · CC BY-NC-SA 3.0 · nur lokal · SHA-256-geprüft.{' '}
                        <button type="button" className="settings-link-button" onClick={() => void window.fanotes.openExternal(enhancedMathState?.homepage ?? 'https://huggingface.co/cstr/posformer-crohme-GGUF')}>Modellkarte und Lizenz</button>
                        {enhancedMathState?.supported === false && ' · Native Laufzeit ist in diesem Paket nicht enthalten.'}
                      </span>
                    </div>
                    {enhancedMathError && <div className="settings-inline-error">{enhancedMathError}</div>}
                  </div>}
                  {!isWeb && <div id="settings-formula-rows">
                    <SettingRow
                      title="Formelzeilen beim Konvertieren"
                      description="Liest beim Konvertieren einer Seite oder Auswahl die Formelzeilen genauer, braucht dafür aber etwa 1 Sekunde mehr pro Formelzeile. Das Präzise Formelmodell liest eine einzelne Formel."
                    >
                      <FormulaRowModelCard />
                    </SettingRow>
                    <div className="settings-resource-note">
                      <ShieldCheck size={14} />
                      <span>
                        pix2text-mfr · MIT · nur lokal · SHA-256-geprüft.{' '}
                        <button type="button" className="settings-link-button" onClick={() => void window.fanotes.openExternal('https://huggingface.co/breezedeus/pix2text-mfr')}>Modellkarte und Lizenz</button>
                      </span>
                    </div>
                  </div>}
                  {!isWeb && <div id="settings-qwen-vision">
                    <SettingRow
                      title="Empfohlen: Qwen3-VL Texterkennung (Intel NPU)"
                      description="Empfohlene lokale Texterkennung für Handschrift. Qwen3-VL 2B liest die Notiz als Bild auf der Intel-NPU (OpenVINO INT4). Nach der Lizenzbestätigung werden Laufzeit und das ~1,8 GB-Modell automatisch geladen; jederzeit deaktivierbar."
                    >
                      {qwenVisionState?.installed && qwenVisionState?.supported ? (
                        <Toggle
                          label="Qwen3-VL · empfohlen"
                          checked={settings.qwenVisionRecognition}
                          onChange={(value) => update('qwenVisionRecognition', value)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="settings-inline-button"
                          disabled={qwenVisionBusy}
                          onClick={() => void installQwenVisionModel()}
                        >
                          {qwenVisionBusy ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
                          {qwenVisionBusy
                            ? (qwenVisionState?.runtimeInstalling
                              ? 'OpenVINO-Laufzeit wird geladen …'
                              : 'NPU-Modell wird geladen …')
                            : qwenVisionState?.installed
                              ? 'OpenVINO-Laufzeit reparieren'
                              : 'Lizenz akzeptieren & alles laden'}
                        </button>
                      )}
                    </SettingRow>
                    <div className="settings-resource-note">
                      <ShieldCheck size={14} />
                      <span>
                        Empfohlen für Text · Qwen3-VL 2B · OpenVINO INT4 · nur Intel-NPU · Apache-2.0 · OpenVINO-Pakete auto · Modell ~1,8 GB · SHA-256-geprüft.
                        {' '}
                        <button type="button" className="settings-link-button" onClick={() => void window.fanotes.openExternal(qwenVisionState?.homepage ?? 'https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct')}>Modellkarte</button>
                        {qwenVisionState?.supported && qwenVisionState?.npu && (
                          qwenVisionState.openvinoVersion
                            ? ` · NPU bereit · OpenVINO ${qwenVisionState.openvinoVersion}.`
                            : ' · NPU bereit.'
                        )}
                        {qwenVisionState?.runtimeReady && !qwenVisionState?.supported && ' · OpenVINO installiert, NPU prüfen.'}
                      </span>
                    </div>
                    {(qwenVisionBusy || qwenVisionState?.runtimeInstalling) && qwenVisionState?.runtimeMessage && (
                      <div className="settings-resource-note" role="status">
                        <LoaderCircle className="spin" size={14} />
                        <span>{qwenVisionState.runtimeMessage}</span>
                      </div>
                    )}
                    {qwenVisionState?.supported === false && qwenVisionState?.error && !qwenVisionBusy && (
                      <div className="settings-inline-error" role="status">
                        <strong>Laufzeit / Hardware</strong>
                        <span>{qwenVisionState.error}</span>
                        {Array.isArray(qwenVisionState.devices) && qwenVisionState.devices.length > 0 && (
                          <span>OpenVINO-Geräte: {qwenVisionState.devices.join(', ')}</span>
                        )}
                        {Array.isArray(qwenVisionState.host?.hints) && qwenVisionState.host.hints.length > 0 && (
                          qwenVisionState.host.hints.map((hint) => <span key={hint}>{hint}</span>)
                        )}
                      </div>
                    )}
                    {qwenVisionError && <div className="settings-inline-error">{qwenVisionError}</div>}
                  </div>}
                </div>
              </>
            )}

            {active === 'files' && (
              <>
                <div id="settings-vault" className="setting-card vault-card">
                  <div className="setting-card-title"><FolderOpen size={16} /><span>Aktueller Vault</span></div>
                  <div className="vault-path"><code data-i18n-ignore="">{vaultPath}</code><button type="button" className="secondary-button" onClick={onSelectVault}>{isWeb ? 'Vault neu laden' : 'Ordner wechseln'}</button></div>
                  <p>{isWeb ? 'Notizen, Handschrift und Arbeitsblätter werden dauerhaft im privaten Browser-Speicher dieses Geräts abgelegt. Einzelne Notizen kannst du über die Download-Schaltfläche als Markdown exportieren.' : 'Jede Notiz ist eine eigene Datei in diesem Ordner. Du kannst den Ordner sichern oder verschieben. Für mehrere Geräte gibt es „Konto & Sync“.'}</p>
                </div>
                {!isWeb && window.fanotes.storageUse && <StorageSettings onOpenBackups={() => openSection('experimental')} />}
                {!isWeb && <OsSearchSettingsSection settings={settings} update={update} />}
                {!isWeb && <MarkdownDefaultSettings />}
                {isWeb ? (
                  <div id="settings-onenote" className="setting-card onenote-import-card is-desktop-only">
                    <div className="setting-card-title"><NotebookTabs size={16} /><span>Microsoft OneNote Import</span></div>
                    <p className="setting-desktop-only">Nur in der Desktop-App verfügbar.</p>
                  </div>
                ) : (
                  <div id="settings-onenote" className="setting-card onenote-import-card">
                    <div className="setting-card-title"><NotebookTabs size={16} /><span>Microsoft OneNote Import</span><small className="settings-feature-badge">Seiten wählen</small></div>
                    <div className="onenote-import-intro">
                      <span><NotebookTabs size={20} /></span>
                      <div><strong>Ein Notizbuch, vollständig in deinem Vault</strong><p>Wähle Seiten und Zielordner. Jede OneNote-Seite wird eine normale FaNotes-Notiz mit Überschriften, Listen, Tabellen, Aufgaben, Links, Formeln und Bildern; Handschrift bleibt Handschrift.</p></div>
                    </div>
                    <div className="onenote-preservation-grid">
                      <div><b>Struktur</b><small>Notizbuch · Gruppen · Abschnitte · Seiten</small></div>
                      <div><b>Normale Notizen</b><small>Markdown · Tabellen · Formeln · Bilder</small></div>
                      <div><b>Handschrift</b><small>Bleibt Handschrift, wo die Datei sie enthält</small></div>
                    </div>
                    <div className="onenote-import-actions">
                      <div><strong>.one · .onetoc2 · .onepkg · OneDrive-ZIP</strong><small>Für aktuelle OneNote- und OneDrive-Exporte unter Linux und Windows.</small></div>
                      <button type="button" className="primary-button" disabled={!onImportOneNote || oneNoteImportBusy} onClick={() => void handleOneNoteImport()}>
                        {oneNoteImportBusy ? <LoaderCircle className="spin" size={15} /> : <FileInput size={15} />}
                        {oneNoteImportBusy ? 'Wird gelesen …' : 'OneNote öffnen'}
                      </button>
                    </div>
                    {oneNoteImportStatus && <div className={`setting-import-status is-${oneNoteImportStatus.kind}`} role={oneNoteImportStatus.kind === 'error' ? 'alert' : 'status'}>
                      {oneNoteImportStatus.kind === 'success' ? <Check size={15} /> : <X size={15} />}
                      <span>{oneNoteImportStatus.text}</span>
                    </div>}
                  </div>
                )}
                <div id="settings-backups" className="setting-card">
                  <div className="setting-card-title"><Archive size={16} /><span>{'Backups & Versionen'}</span></div>
                  <p className="setting-card-lede">Gesicherte Stände deiner Notizen ansehen, vergleichen und wiederherstellen. Vor jeder Wiederherstellung wird der aktuelle Stand gesichert.</p>
                  <div className="setting-card-actions">
                    <button type="button" className="primary-button" disabled={!onOpenBackups} onClick={onOpenBackups}>Backups öffnen</button>
                  </div>
                </div>
                {isWeb && <div id="settings-backup" className="setting-card server-backup-card">
                  <div className="setting-card-title"><Cloud size={16} /><span>Optionales Server-Backup</span><small className={`backup-state-badge is-${backupState.status}`}>{backupState.status === 'syncing' ? 'Sichert …' : backupState.enabled ? backupState.automatic ? 'Automatisch' : 'Verbunden' : 'Aus'}</small></div>
                  {!backupState.enabled ? <div className="server-backup-body">
                    <div className="server-backup-intro">
                      <span><ShieldCheck size={19} /></span>
                      <div><strong>Zusätzliche Kopie auf diesem FaNotes-Server</strong><p>Bleibt standardmäßig ausgeschaltet. Medien werden auf Malware geprüft und serverseitig neu aufgebaut; aktive PDF-Inhalte, fremde Dateitypen und unsichere Pfade werden blockiert.</p></div>
                    </div>
                    <div className="backup-enrollment-field"><label htmlFor="server-backup-enrollment"><KeyRound size={14} /> Privater Einrichtungs-Code</label><div><input id="server-backup-enrollment" type="password" autoComplete="off" spellCheck={false} value={backupEnrollmentCode} placeholder="Code vom Server-Administrator" onChange={(event) => setBackupEnrollmentCode(event.target.value)} /><button type="button" className="primary-button" disabled={backupBusy || !backupEnrollmentCode.trim()} onClick={() => void enableBackup()}>{backupBusy ? <LoaderCircle className="spin" size={15} /> : <UploadCloud size={15} />} {backupBusy ? 'Wird eingerichtet …' : 'Aktivieren'}</button></div><small>Der Code verhindert, dass Fremde diesen Server als anonymen Dateispeicher missbrauchen. Er wird nicht im Browser gespeichert.</small></div>
                    <div className="backup-recovery-connect">
                      <label htmlFor="server-backup-recovery"><KeyRound size={14} /> Vorhandenes Backup wiederherstellen</label>
                      <div><input id="server-backup-recovery" type="password" autoComplete="off" spellCheck={false} value={recoveryInput} placeholder="fanotes1_…" onChange={(event) => setRecoveryInput(event.target.value)} /><button type="button" className="secondary-button" disabled={backupBusy || !recoveryInput.trim() || !window.fanotes.connectServerBackup} onClick={() => void runBackupAction(() => window.fanotes.connectServerBackup!(recoveryInput), 'Backup-Schlüssel geprüft. Du kannst die Daten nun wiederherstellen.')}>Verbinden</button></div>
                    </div>
                  </div> : <div className="server-backup-body">
                    <div className="server-backup-summary">
                      <div><small>Letzte Sicherung</small><strong>{backupState.lastBackupAt ? new Intl.DateTimeFormat(getUiDateLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(backupState.lastBackupAt)) : 'Noch keine'}</strong></div>
                      <div><small>Gesicherter Umfang</small><strong>{formatBytes(backupState.sizeBytes)}</strong></div>
                      <div><small>Synchronisation</small><strong>{backupState.automatic ? 'Nach Änderungen automatisch' : 'Wartet auf Wiederherstellung'}</strong></div>
                    </div>
                    <div className="backup-recovery-code">
                      <div><KeyRound size={15} /><span><strong>Wiederherstellungscode</strong><small>Nur dieser Code öffnet dein Backup. FaNotes kann ihn nicht zurücksetzen.</small></span></div>
                      <div><input readOnly spellCheck={false} value={backupState.recoveryCode ?? ''} aria-label="Wiederherstellungscode" /><button type="button" className="secondary-button" onClick={() => void copyRecoveryCode()}><Copy size={14} /> Kopieren</button></div>
                    </div>
                    <div className="server-backup-actions">
                      <button type="button" className="secondary-button" disabled={backupBusy || !window.fanotes.syncServerBackup} onClick={() => void runBackupAction(() => window.fanotes.syncServerBackup!(), 'Der aktuelle Vault wurde vollständig geprüft und gesichert.')}><UploadCloud size={14} /> Jetzt sichern</button>
                      {!restoreConfirmOpen ? <button type="button" className="secondary-button" disabled={backupBusy || !backupState.lastBackupAt} onClick={() => setRestoreConfirmOpen(true)}><RefreshCw size={14} /> Wiederherstellen</button> : <div className="backup-inline-confirm" role="alert"><span>Lokalen Web-Vault durch dieses Backup ersetzen?</span><button type="button" className="secondary-button" onClick={() => setRestoreConfirmOpen(false)}>Abbrechen</button><button type="button" className="primary-button" disabled={backupBusy || !window.fanotes.restoreServerBackup} onClick={() => void runBackupAction(() => window.fanotes.restoreServerBackup!(), 'Backup wird wiederhergestellt …')}>Ja, wiederherstellen</button></div>}
                      {!deleteBackupConfirmOpen ? <button type="button" className="backup-delete-button" disabled={backupBusy} onClick={() => setDeleteBackupConfirmOpen(true)}><Trash2 size={14} /> Server-Kopie löschen</button> : <div className="backup-inline-confirm is-danger" role="alert"><span>Server-Kopie und Schlüssel endgültig löschen?</span><button type="button" className="secondary-button" onClick={() => setDeleteBackupConfirmOpen(false)}>Abbrechen</button><button type="button" className="danger-button" disabled={backupBusy || !window.fanotes.deleteServerBackup} onClick={() => void runBackupAction(() => window.fanotes.deleteServerBackup!(), 'Die Server-Kopie und der lokale Schlüssel wurden gelöscht.')}>Endgültig löschen</button></div>}
                    </div>
                  </div>}
                  {backupNotice && <div className={`backup-notice is-${backupNotice.kind}`} role={backupNotice.kind === 'error' ? 'alert' : 'status'}>{backupNotice.kind === 'success' ? <Check size={14} /> : <TriangleAlert size={14} />}<span>{backupNotice.text}</span></div>}
                  {backupState.error && backupNotice?.text !== backupState.error && <div className="backup-notice is-error" role="alert"><TriangleAlert size={14} /><span>{backupState.error}</span></div>}
                </div>}
                <div id="settings-note-backup" className="setting-card">
                  <SettingRow
                    title="Notiz-Backup"
                    keys={['experimentalNoteBackup']}
                    description="Zeigt oben in der Notizleiste Backup. Die aktuelle Notiz lässt sich so sichern, wie sie gerade ist, und später wiederherstellen. Standard aus. Der automatische Versionsverlauf bleibt unabhängig davon."
                  >
                    <small className="settings-feature-badge">Experimentell</small>
                    <Toggle
                      label="Notiz-Backup"
                      checked={settings.experimentalNoteBackup}
                      onChange={(value) => update('experimentalNoteBackup', value)}
                    />
                  </SettingRow>
                </div>
                <div id="settings-files" className="setting-card">
                  <div className="setting-card-title"><SlidersHorizontal size={16} /><span>Dateiverhalten</span></div>
                  <SettingRow title="Automatisch speichern" keys={['autosaveDelay']} description="Wartezeit nach der letzten Eingabe, bevor gespeichert wird."><Range value={settings.autosaveDelay} min={250} max={3000} step={250} suffix=" ms" onChange={(value) => update('autosaveDelay', value)} /></SettingRow>
                  <SettingRow title="Standardordner" keys={['defaultFolder']} description="Ordner, in dem neue Notizen landen."><input value={settings.defaultFolder} placeholder="z. B. Eingang" onChange={(event) => update('defaultFolder', event.target.value)} /></SettingRow>
                  <SettingRow title="Datumsformat" keys={['dateFormat']} description="Format für eingefügte Datumsangaben, zum Beispiel YYYY-MM-DD."><input value={settings.dateFormat} placeholder="YYYY-MM-DD" onChange={(event) => update('dateFormat', event.target.value)} /></SettingRow>
                </div>
              </>
            )}

            {active === 'sync' && (
              syncEngine && syncState
                ? <SyncSettingsSection engine={syncEngine} syncState={syncState} settings={settings} update={update} platform={platform} page={syncPage} onPage={setWantedSyncPage} onOpenConflicts={() => openSection('conflicts')} onOpenFormat={() => { if (settings.experimentalFanoteFormat || window.fanotes.fanoteFormatForced) void fanoteMigration.retry(); openSection('experimental') }} onChange={onChange} profilePort={profilePort} profileOrigin={profileOrigin} />
                : (
                  <>
                    <div className="setting-card"><div className="setting-card-title"><Cloud size={16} /><span>Konto & Sync</span></div><div className="setting-row"><div className="setting-copy"><span>Sync steht in dieser Umgebung nicht zur Verfügung.</span></div></div></div>
                    <ProfileSettingsCard settings={settings} onChange={onChange} port={profilePort} origin={profileOrigin} account={null} />
                  </>
                )
            )}

            {active === 'mcp' && <McpSettingsSection settings={settings} update={update} />}

            {active === 'conflicts' && (
              <div id="settings-conflicts">
                {syncEngine && syncState
                  ? <SyncConflictsPage engine={syncEngine} syncState={syncState} />
                  : <div className="setting-card"><div className="setting-card-title"><Cloud size={16} /><span>Sync</span></div><div className="setting-row"><div className="setting-copy"><span>Sync steht in dieser Umgebung nicht zur Verfügung.</span></div></div></div>}
              </div>
            )}

            {active === 'statistics' && (
              <StatisticsPage settings={settings} update={update} syncState={syncState} />
            )}

            {active === 'senddata' && !isWeb && (
              <>
                <DiagnosticsCard settings={settings} update={update} />
                <div className="setting-card">
                  <div className="setting-card-title"><Radio size={16} /><span>Laufende Logs</span></div>
                  {sendDataRow}
                </div>
                <AuditSettingsSection />
                <AuditAccessSection />
              </>
            )}

            {active === 'share' && (
              <ShareSettingsPage
                mode={settings.shareMode === 'live' ? 'live' : settings.shareMode === 'edit' ? 'edit' : 'copy'}
                onModeChange={(shareMode) => update('shareMode', shareMode)}
                directory={parseShareDirectory(settings.shareRecent)}
                targets={shareTargets}
                selectedPath={sharePath}
                onSelectPath={selectSharePath}
                publishing={sharePublishing}
                lastLink={shareLink}
                notice={shareNotice}
                onPublish={() => { void publishFromSettings() }}
                onDirectory={(next, base) => onChange({
                  ...settingsRef.current,
                  shareRecent: serializeShareDirectory(rebaseShareDirectory(parseShareDirectory(settingsRef.current.shareRecent), base, next)),
                })}
                renewal={typeof window !== 'undefined' && window.fanotes?.shareSource ? shareRenewal : undefined}
                port={sharePort}
                origin={shareOrigin}
              />
            )}

            {active === 'addons' && (
              <>
                <div id="settings-addon-store" className="setting-callout">
                  <span><Puzzle size={18} /></span>
                  <div><strong>Add-ons erweitern FaNotes ohne Update</strong><p>Der Store liest das GitHub-Repository {settings.addonSource || 'Nikoheld/FaNotes-Addons'} direkt. Jedes Add-on läuft in einem eigenen Worker mit nur den Berechtigungen aus seinem Manifest – ein Fehler darin kann FaNotes nicht zum Absturz bringen.</p>
                  <div className="setting-callout-actions">
                    {onOpenAddonStore && <button type="button" className="primary-button" onClick={onOpenAddonStore}>
                      <Puzzle size={15} /> Add-on-Store öffnen
                    </button>}
                    {addonSummary && <small>{addonSummary.installed === 0 ? 'Noch keine Add-ons installiert.' : `${addonSummary.installed} installiert · ${addonSummary.running} aktiv`}</small>}
                  </div></div>
                </div>
                <div id="settings-addon-source" className="setting-card">
                  <div className="setting-card-title"><Puzzle size={16} /><span>Quelle & Updates</span></div>
                  <SettingRow title="Add-on-Quelle" keys={['addonSource']} description="GitHub-Repository als besitzer/repo, optional #branch, oder https-Adresse einer index.json."><input data-i18n-ignore type="text" value={settings.addonSource} placeholder="Nikoheld/FaNotes-Addons#main" spellCheck={false} onChange={(event) => update('addonSource', event.target.value)} /></SettingRow>
                  <SettingRow title="Automatisch aktualisieren" keys={['addonsAutoUpdate']} description="Installierte Add-ons beim Start auf neue Versionen im Repository prüfen und still aktualisieren."><Toggle label="Add-ons automatisch aktualisieren" checked={settings.addonsAutoUpdate} onChange={(value) => update('addonsAutoUpdate', value)} /></SettingRow>
                </div>
              </>
            )}

            {active === 'updates' && (
              <>
                <div className={`update-hero is-${updateState.status}`}>
                  <span className="update-hero-icon">
                    {updateState.status === 'downloading' || updateState.status === 'checking'
                      ? <LoaderCircle className="spin" size={22} />
                      : updateState.status === 'downloaded' || updateState.status === 'up-to-date'
                        ? <ShieldCheck size={22} />
                        : <RefreshCw size={22} />}
                  </span>
                  <div>
                    <small>{isWeb ? 'Automatisch aktualisierte Web-App' : updateChannelCopy(settings.updateChannel).small}</small>
                    <strong>{updateStatusText(updateState, isWeb)}</strong>
                    <p>{isWeb ? 'Web-Version' : 'Installiert'}: {updateState.currentVersion}{updateState.latestVersion && updateState.latestVersion !== updateState.currentVersion ? ` · Neu: ${updateState.latestVersion}` : ''}</p>
                  </div>
                  <div className="update-actions">
                    <button type="button" className="secondary-button" disabled={updateState.status === 'checking' || updateState.status === 'downloading' || updateState.status === 'installing'} onClick={() => void onCheckUpdate()}>
                      <RefreshCw className={updateState.status === 'checking' ? 'spin' : ''} size={15} /> Jetzt prüfen
                    </button>
                    {updateState.status === 'available' && <button type="button" className="primary-button" onClick={() => void onDownloadUpdate()}><Download size={15} /> {isWeb ? 'Vorbereiten' : 'Herunterladen'}</button>}
                    {updateState.status === 'error' && updateState.failedPhase === 'download' && <button type="button" className="primary-button" onClick={() => void onDownloadUpdate()}><RefreshCw size={15} /> Erneut versuchen</button>}
                    {!isWeb && updateState.status === 'downloaded' && !updateState.installUpdatesOnQuit && onInstallUpdateOnQuit && (
                      updateState.installOnQuitRequested
                        ? <button type="button" className="secondary-button" onClick={() => void onInstallUpdateOnQuit(false)}>Nicht beim Beenden installieren</button>
                        : <button type="button" className="secondary-button" onClick={() => void onInstallUpdateOnQuit(true)}>Beim Beenden installieren</button>
                    )}
                    {!isWeb && onOpenWhatsNew && <button type="button" className="secondary-button" onClick={onOpenWhatsNew}><Sparkles size={15} /> Was ist neu</button>}
                    {updateState.status === 'downloaded' && <button type="button" className="primary-button" onClick={() => void onInstallUpdate()}><Rocket size={15} /> {isWeb ? 'Neu laden' : 'Jetzt neu starten'}</button>}
                  </div>
                </div>

                {(updateState.status === 'downloading' || updateState.status === 'downloaded' || updateState.status === 'installing') && (
                  <div className={`update-progress ${updateState.status === 'downloading' ? 'is-active' : ''}`} role="status" aria-live="polite" aria-busy={updateState.status === 'downloading'}>
                    <div>
                      <span>
                        {updateState.status === 'downloaded'
                          ? 'Download geprüft und bereit'
                          : updateState.status === 'installing'
                            ? 'Update wird installiert …'
                            : 'Download läuft …'}
                      </span>
                      <b>
                        {Math.round(Math.max(0, Math.min(1, updateState.progress || 0)) * 100)} %
                        {updateState.totalBytes > 0 ? ` · ${formatBytes(updateState.downloadedBytes)} / ${formatBytes(updateState.totalBytes)}` : ''}
                      </b>
                    </div>
                    <progress value={Math.max(0, Math.min(1, updateState.progress || 0))} max={1}>
                      {Math.round(Math.max(0, Math.min(1, updateState.progress || 0)) * 100)} %
                    </progress>
                    <small>
                      {updateState.status === 'downloading'
                        ? (updateState.installationKind.startsWith('differential-')
                          ? 'Nur geänderte Binärblöcke werden übertragen; der Fortschritt aktualisiert sich während des Downloads.'
                          : 'Der Fortschritt aktualisiert sich während des Downloads. Bei Abbruch wird fortgesetzt.')
                        : updateState.installationKind.startsWith('differential-')
                          ? 'Nur geänderte Binärblöcke wurden übertragen; unveränderte Daten kamen aus der installierten Version.'
                          : (updateState.installUpdatesOnQuit || updateState.installOnQuitRequested)
                            ? 'Wird beim Beenden von FaNotes installiert. „Jetzt neu starten“ speichert zuerst alle Notizen und öffnet danach die neue Version.'
                            : 'Der Neustart speichert zuerst alle Notizen und dauert wenige Sekunden. Die bisherige Version bleibt erhalten, bis die neue gestartet ist.'}
                    </small>
                  </div>
                )}

                {updateState.installNotCompleted && !updateState.rolledBack && (
                  <div className="update-rollback-note" role="alert">
                    <div className="setting-import-status is-error">
                      <X size={15} />
                      <span><strong>FaNotes {updateState.installNotCompleted.version} wurde nicht installiert.</strong> {updateState.installNotCompleted.message} Die bisherige Version {updateState.currentVersion} läuft weiter und das Update wird nicht erneut automatisch versucht.</span>
                    </div>
                    <small>Details stehen im Update-Protokoll unter updates/install.log.</small>
                  </div>
                )}

                {updateState.installedFault && !updateState.rolledBack && (
                  <div className="update-rollback-note" role="alert">
                    <div className="setting-import-status is-error">
                      <X size={15} />
                      <span><strong>FaNotes {updateState.installedFault.version} wurde installiert, hat den Start-Test aber nicht bestanden.</strong> Die bisherige Version konnte nicht wiederhergestellt werden. Installiere FaNotes bei Problemen neu von der Download-Seite.</span>
                    </div>
                    <small>Details stehen im Update-Protokoll unter updates/install.log.</small>
                  </div>
                )}

                {updateState.rolledBack && (
                  <div className="update-rollback-note" role="alert">
                    <div className="setting-import-status is-error">
                      <X size={15} />
                      <span><strong>FaNotes {updateState.rolledBack.version} wurde zurückgesetzt.</strong> {updateState.rolledBack.message} Die bisherige Version {updateState.currentVersion} läuft weiter und das Update wird nicht erneut automatisch versucht.</span>
                    </div>
                    <small>Details stehen im Update-Protokoll unter updates/install.log.</small>
                  </div>
                )}

                {updateState.error && (
                  <div className="update-block-report" role="alert">
                    <div className="setting-import-status is-error">
                      <X size={15} />
                      <span><strong>{updateState.block?.summary || 'Update fehlgeschlagen'}</strong> {updateState.error}</span>
                    </div>
                    {updateState.block && (
                      <dl className="update-block-facts">
                        <div><dt>Ziel</dt><dd>{updateState.block.host}</dd></div>
                        {updateState.block.status != null && <div><dt>HTTP</dt><dd>{updateState.block.status}</dd></div>}
                        {updateState.block.locationHost && <div><dt>Umgeleitet nach</dt><dd>{updateState.block.locationHost}</dd></div>}
                        {updateState.block.pageTitle && <div><dt>Filterseite</dt><dd>{updateState.block.pageTitle}</dd></div>}
                        {updateState.block.code && <div><dt>Technik</dt><dd>{updateState.block.code}</dd></div>}
                        {updateState.block.resolvedAddress && <div><dt>DNS</dt><dd>{updateState.block.resolvedAddress}</dd></div>}
                      </dl>
                    )}
                    <p className="update-block-log">Der Vorgang steht im Update-Protokoll unter updates/download-failures.log.</p>
                  </div>
                )}

                <div id="settings-update-automation" className="setting-card">
                  <div className="setting-card-title"><RefreshCw size={16} /><span>Automatisierung</span></div>
                  {isWeb ? <>
                    <SettingRow title="Automatische Web-Updates" description="Neue FaNotes-Versionen werden im Hintergrund vorgeladen und beim nächsten Öffnen aktiv."><span className="setting-static-pill">Immer aktiv</span></SettingRow>
                    <SettingRow title="Offline verfügbar" description="Die installierbare Web-App behält Oberfläche, Schriften, Mathematik und Erkennungsengine sicher im lokalen Cache."><span className="setting-static-pill">Service Worker</span></SettingRow>
                  </> : <>
                    <SettingRow title="Update-Kanal" keys={['updateChannel']} description={updateChannelCopy(settings.updateChannel).description}>
                      <select id="settings-update-channel" value={settings.updateChannel} disabled={updateState.status === 'downloading' || updateState.status === 'installing'} onChange={(event) => update('updateChannel', event.target.value as AppSettings['updateChannel'])}>
                        <option value="stable">Stable · empfohlen</option>
                        <option value="beta">Beta · neue Funktionen früher</option>
                        <option value="nightly">Nightly · jeder Commit</option>
                      </select>
                    </SettingRow>
                    <SettingRow title="Automatisch nach Updates suchen" keys={['autoCheckUpdates']} description={updateChannelCopy(settings.updateChannel).auto}><Toggle label="Automatisch nach Updates suchen" checked={settings.autoCheckUpdates} onChange={(value) => update('autoCheckUpdates', value)} /></SettingRow>
                    <SettingRow title="Updates automatisch herunterladen" keys={['autoDownloadUpdates']} description="Lädt geprüfte Updates sofort im Hintergrund (bevorzugt nur geänderte Blöcke) und setzt abgebrochene Übertragungen fort – ohne Popup und ohne Unterbrechung."><Toggle label="Updates automatisch herunterladen" checked={settings.autoDownloadUpdates} onChange={(value) => update('autoDownloadUpdates', value)} /></SettingRow>
                    <SettingRow title="Automatisch installieren" keys={['installUpdatesOnQuit']} description="Installiert ein fertig geprüftes Update nahtlos: beim Beenden nach dem Speichern aller Notizen, oder still beim nächsten Start, wenn der Download schon abgeschlossen war."><Toggle label="Update automatisch installieren" checked={settings.installUpdatesOnQuit} onChange={(value) => update('installUpdatesOnQuit', value)} /></SettingRow>
                    <SettingRow title="Updates im Hintergrund installieren" keys={['backgroundUpdates']} description={backgroundUpdateDescription(updateState)}>
                      <Toggle
                        label="Updates im Hintergrund installieren"
                        checked={settings.backgroundUpdates && updateState.background?.supported !== false}
                        disabled={updateState.background?.supported === false || !settings.autoCheckUpdates}
                        onChange={(value) => update('backgroundUpdates', value)}
                      />
                    </SettingRow>
                    {updateState.background?.supported && settings.backgroundUpdates && (
                      <div className="update-background-status" role="status">
                        <div><span>Installierte Version</span><strong>{updateState.currentVersion}</strong></div>
                        <div>
                          <span>Letzte Hintergrundprüfung</span>
                          <strong>{formatUpdateMoment(updateState.background.lastCheckAt) ?? 'Noch keine'}</strong>
                          {updateState.background.lastResult && <small>{BACKGROUND_RESULT_LABELS[updateState.background.lastResult]}</small>}
                        </div>
                        <div>
                          <span>Zeitplan</span>
                          <strong>{updateState.background.scheduler ? BACKGROUND_SCHEDULER_LABELS[updateState.background.scheduler] : 'Nicht eingerichtet'}</strong>
                        </div>
                        {(updateState.background.registrationError || (updateState.background.lastResult === 'error' && updateState.background.lastMessage)) && (
                          <p className="update-background-error">{updateState.background.registrationError ?? updateState.background.lastMessage}</p>
                        )}
                      </div>
                    )}
                  </>}
                </div>

                <div id="settings-update-security" className="setting-card update-security-card">
                  <div className="setting-card-title"><ShieldCheck size={16} /><span>Integrität und Installation</span></div>
                  <div className="update-security-grid">
                    <div><strong>{isWeb ? 'Gleicher Ursprung' : 'Ed25519-signiert'}</strong><small>{isWeb ? 'Programmcode wird ausschließlich verschlüsselt von fanotes.fasrv.ch geladen.' : 'Manipulierte Manifeste werden vor jedem Download blockiert.'}</small></div>
                    <div><strong>{isWeb ? 'Privater Browser-Vault' : 'SHA-256-geprüft'}</strong><small>{isWeb ? 'Notizen und Handschrift verlassen dein Gerät nicht durch FaNotes.' : 'Die App prüft das Paket nach dem Download und nochmals vor dem Neustart.'}</small></div>
                    <div><strong>{isWeb ? 'Offline-Cache' : 'Differentieller Download'}</strong><small>{isWeb ? 'Gehashte App-Ressourcen werden versionsgebunden gespeichert und atomar ausgetauscht.' : 'FaNotes übernimmt unveränderte Blöcke lokal und lädt ausschließlich Änderungen.'}</small></div>
                    <div>
                      <strong>{isWeb ? 'Neu laden ohne Datenverlust' : updateState.installationKind.startsWith('differential-') ? 'Atomarer Delta-Wechsel' : updateState.installationKind === 'windows-installer' ? 'Windows-Installer' : updateState.installationKind === 'appimage' ? 'AppImage direkt' : 'Verwaltete Installation'}</strong>
                      <small>{isWeb ? 'Der Web-Vault liegt getrennt vom Programmcache und bleibt bei Aktualisierungen vollständig erhalten.' : updateState.installationKind.startsWith('differential-') ? 'Die neue Datei wird lokal rekonstruiert, vollständig geprüft und erst beim Neustart ausgetauscht.' : updateState.installationKind === 'windows-installer' ? 'Das geprüfte Update ersetzt die Benutzerinstallation und startet FaNotes danach neu.' : updateState.installationKind === 'appimage' ? 'Der vorhandene AppImage-Pfad bleibt erhalten.' : 'FaNotes installiert Updates benutzersicher unter ~/.local.'}</small>
                    </div>
                  </div>
                </div>

                {updateState.releaseNotes.length > 0 && (
                  <div className="setting-card update-notes-card">
                    <div className="setting-card-title"><Rocket size={16} /><span>Neu in FaNotes {updateState.latestVersion}</span></div>
                    <ul>{updateState.releaseNotes.map((note, index) => <li key={`${index}-${note}`}>{note.replaceAll('**', '').replaceAll('`', '')}</li>)}</ul>
                  </div>
                )}
              </>
            )}

            {active === 'accessibility' && (
              <div id="settings-comfort" className="setting-card">
                <div className="setting-card-title"><Accessibility size={16} /><span>Komfort & Fokus</span></div>
                <SettingRow title="Bewegung reduzieren" keys={['reduceMotion']} description="Deaktiviert dekorative Übergänge und Animationen. Ohne Haken gilt die Einstellung des Betriebssystems."><Toggle label="Bewegung reduzieren" checked={settings.reduceMotion} onChange={(value) => update('reduceMotion', value)} /></SettingRow>
                <SettingRow title="Seitenleiste" keys={['sidebarWidth']} description="Breite der linken Dateiliste."><Range value={settings.sidebarWidth} min={210} max={430} step={10} suffix=" px" onChange={(value) => update('sidebarWidth', value)} /></SettingRow>
                <SettingRow title="Breite der Gliederung" keys={['rightPanelWidth']} description="Breite der rechten Leiste."><Range value={settings.rightPanelWidth} min={220} max={430} step={10} suffix=" px" onChange={(value) => update('rightPanelWidth', value)} /></SettingRow>
              </div>
            )}

            {active === 'experimental' && (
              <div id="settings-experimental" className="setting-card">
                <div className="setting-card-title">
                  <FlaskConical size={16} />
                  <span>Experimentelle Funktionen</span>
                </div>
                {!isWeb && window.fanotes.fanoteConvert && <FanoteFormatSettings settings={settings} onToggle={(value) => update('experimentalFanoteFormat', value)} />}
                <SettingRow
                  title="Handschrift zu Text"
                  description="Schaltet Konvertieren, Bereichserkennung und Mathe-Werkzeuge ein. Die Erkennung bleibt lokal auf diesem Gerät."
                  more="Dazu gehören Mathe-Löser und Mathe-Korrigierer. Nach jedem Update bleibt der Schalter aus, bis du ihn hier wieder aktivierst."
                >
                  <Toggle
                    label="Handschrift zu Text"
                    checked={settings.experimentalHandwritingToText}
                    onChange={(value) => update('experimentalHandwritingToText', value)}
                  />
                </SettingRow>
                <div className="settings-resource-note">
                  <TriangleAlert size={14} />
                  <span>
                    Ergebnisse können falsch sein und bleiben vor dem Einfügen korrigierbar. Die Desktop-Stifterkennung liest Deutsch und Englisch lokal. GlyphenWerk und Text → Handschrift bleiben unabhängig von diesem Schalter nutzbar.
                    {settings.experimentalHandwritingToText ? ' Qwen3-VL nutzt deine GlyphenWerk-Buchstaben als Legende, wenn das NPU-Modell geladen ist.' : ''}
                  </span>
                </div>
                <SettingRow
                  title="Hausaufgaben API"
                  description="Steuert Hausaufgaben und Termine über die API auf fanotes.fasrv.ch. Standard aus; ohne Passwort und Schalter gibt die API nichts zurück."
                  more="Die API kann Einträge abfragen, anlegen, ändern, als erledigt markieren und löschen."
                >
                  <Toggle
                    label="Hausaufgaben API"
                    checked={settings.experimentalHomeworkApi}
                    onChange={(value) => onChange({
                      ...settings,
                      experimentalHomeworkApi: value,
                      homeworkApiChannelId: settings.homeworkApiChannelId || generateHomeworkApiChannelId(),
                    })}
                  />
                </SettingRow>
                {settings.experimentalHomeworkApi && (
                  <div id="settings-homework-api" className="settings-resource-note" style={{ display: 'grid', gap: 10 }}>
                    <label>
                      <span>API-Passwort</span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={settings.homeworkApiSecret}
                        minLength={12}
                        placeholder="Mindestens 12 Zeichen"
                        onChange={(event) => update('homeworkApiSecret', event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => onChange({
                        ...settings,
                        homeworkApiChannelId: settings.homeworkApiChannelId || generateHomeworkApiChannelId(),
                        homeworkApiSecret: generateHomeworkApiSecret(),
                      })}
                    >
                      <KeyRound size={14} /> Passwort erzeugen
                    </button>
                    {homeworkApiSecretReady(settings.homeworkApiSecret) && settings.homeworkApiChannelId && (
                      <div>
                        <strong>API-Infos</strong>
                        <p>Abfrage und Steuerung nur mit diesem Passwort. Die API ändert nur Hausaufgaben und Termine, sonst nichts aus dem Vault.</p>
                        <code>{homeworkApiQueryUrl(settings.homeworkApiChannelId)}</code>
                        <p>GET Liste · POST /tasks anlegen · PATCH /tasks/&lt;id&gt; ändern · DELETE /tasks/&lt;id&gt; löschen</p>
                        <p>PATCH mit done true markiert auch Termine als erledigt.</p>
                        <p>Authorization: Bearer &lt;Passwort&gt;</p>
                        <small>Host: {HOMEWORK_API_HOST}</small>
                      </div>
                    )}
                  </div>
                )}
                {isWeb && sendDataRow}
                <SettingRow
                  title="Remote Support"
                  description="Erlaubt einer Support-Sitzung, FaNotes auf diesem Gerät zu prüfen und zu steuern. Standard aus; ohne Start gibt es keine Sitzung."
                  more="Sichtbar für die Sitzung: Version, Einstellungen, geöffnete Notiz, Vault-Namen, Werkzeug, Bild und Testeingaben."
                >
                  <Toggle
                    label="Remote Support"
                    checked={settings.experimentalRemoteSupport}
                    onChange={(value) => {
                      onChange({ ...settings, experimentalRemoteSupport: value })
                      if (!value) onRemoteSupportStop?.()
                    }}
                  />
                </SettingRow>
                {settings.experimentalRemoteSupport && (
                  <div id="settings-remote-support" className="settings-resource-note" style={{ display: 'grid', gap: 10 }}>
                    <p>Die Sitzung läuft nur, solange du sie hier startest. Nach dem Beenden oder mit ausgeschaltetem Schalter sind Prüfen und Steuern gesperrt.</p>
                    {remoteSupportSession ? (
                      <>
                        <div>
                          <strong>Sitzungscode</strong>
                          <p>Diesen Code nur an den Support weitergeben, der gerade mit dir arbeitet.</p>
                          <code>{remoteSupportSession.code}</code>
                        </div>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => void navigator.clipboard?.writeText(remoteSupportSession.code)}
                        >
                          <Copy size={14} /> Code kopieren
                        </button>
                        <button type="button" className="secondary-button" onClick={() => onRemoteSupportStop?.()}>
                          Sitzung beenden
                        </button>
                      </>
                    ) : (
                      <button type="button" className="secondary-button" onClick={() => onRemoteSupportStart?.()}>
                        Sitzung starten
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {active === 'advanced' && (
              <>
                <div id="settings-resources" className="setting-card">
                  <div className="setting-card-title"><Cpu size={16} /><span>RAM & Leistung</span></div>
                  {!isWeb ? (
                    <SettingRow title="RAM-Limit pro Renderer" keys={['memoryBudgetMb']} description="Begrenzt den JavaScript-Heap jedes Renderer-Prozesses. ONNX/WASM und Grafikdaten benötigen zusätzlich eigenen Speicher; zu kleine Werte können grosse Seiten abbrechen.">
                      <select value={settings.memoryBudgetMb} onChange={(event) => update('memoryBudgetMb', Number(event.target.value))}>
                        <option value={0}>Automatisch</option>
                        <option value={1536}>1,5 GB</option>
                        <option value={2048}>2 GB</option>
                        <option value={3072}>3 GB</option>
                        <option value={4096}>4 GB</option>
                        <option value={6144}>6 GB</option>
                        <option value={8192}>8 GB</option>
                      </select>
                    </SettingRow>
                  ) : (
                    <SettingRow title="RAM-Limit" description="Im Web bestimmt der Browser das Prozesslimit. Die Modellhaltezeit unten steuert weiterhin, wie schnell FaNotes den grossen OCR-Speicher freigibt."><span className="setting-static-pill">Vom Browser verwaltet</span></SettingRow>
                  )}
                  <SettingRow title="OCR-Rechenkerne" keys={['ocrThreadLimit']} description={isWeb ? 'Begrenzt die CPU-Threads der lokalen WASM-Erkennung. Im Browser verwendet FaNotes maximal zwei Kerne.' : 'Begrenzt die CPU-Threads der nativen ONNX-Erkennung. Automatisch nutzt höchstens die Hälfte der logischen Kerne und maximal vier.'}>
                    <select value={settings.ocrThreadLimit} onChange={(event) => update('ocrThreadLimit', Number(event.target.value))}>
                      <option value={0}>Automatisch</option>
                      <option value={1}>1 Kern · sparsam</option>
                      <option value={2}>2 Kerne</option>
                      <option value={3}>3 Kerne</option>
                      <option value={4}>4 Kerne · schnell</option>
                    </select>
                  </SettingRow>
                  {!isWeb && <SettingRow title="Desktop-Erkennungsmodell" keys={['desktopOcrModel']} description="Rückfallebene ohne NPU. Kompakt ist das schnelle 21-MB-Zeilenmodell. Erweitert ergänzt schwierige Zeilen mit dem Kontextmodell.">
                    <select value={settings.desktopOcrModel} onChange={(event) => update('desktopOcrModel', event.target.value as AppSettings['desktopOcrModel'])}>
                      <option value="compact">Kompakt · weniger RAM</option>
                      <option value="extended">Erweitert · ohne NPU</option>
                    </select>
                  </SettingRow>}
                  <SettingRow title="OCR-Modell im RAM behalten" keys={['ocrModelKeepAliveSeconds']} description="Kürzere Zeiten geben den grossen lokalen Erkennungsworker früher frei; die nächste Konvertierung muss das Modell dann neu laden.">
                    <select value={settings.ocrModelKeepAliveSeconds} onChange={(event) => update('ocrModelKeepAliveSeconds', Number(event.target.value))}>
                      <option value={0}>Nach der Konvertierung freigeben</option>
                      <option value={30}>30 Sekunden</option>
                      <option value={120}>2 Minuten · Standard</option>
                      <option value={300}>5 Minuten</option>
                      <option value={600}>10 Minuten</option>
                    </select>
                  </SettingRow>
                  {!isWeb && <SettingRow title="Parallele Hintergrundaufgaben" keys={['backgroundTaskLimit']} description="Begrenzt gleichzeitige Vault- und Dateisystemarbeiten. Ein kleiner Wert reduziert Lastspitzen, kann grosse Ordner aber langsamer aktualisieren.">
                    <select value={settings.backgroundTaskLimit} onChange={(event) => update('backgroundTaskLimit', Number(event.target.value))}>
                      <option value={0}>Automatisch</option>
                      <option value={1}>1 Aufgabe</option>
                      <option value={2}>2 Aufgaben</option>
                      <option value={4}>4 Aufgaben</option>
                      <option value={8}>8 Aufgaben</option>
                      <option value={16}>16 Aufgaben</option>
                      <option value={24}>24 Aufgaben · Maximum</option>
                    </select>
                  </SettingRow>}
                  <div className="settings-resource-note"><MemoryStick size={14} /><span>{isWeb ? 'OCR-Limits wirken ab der nächsten Konvertierung.' : 'OCR- und Hintergrundlimits wirken sofort; das RAM-Limit wird beim nächsten App-Start aktiv.'}</span></div>
                </div>
                <div id="settings-privacy" className="setting-card">
                  <div className="setting-card-title"><ShieldCheck size={16} /><span>Anonyme Nutzungsstatistik</span></div>
                  <SettingRow title="Tägliche Summen" description="FaNotes zählt Website-Sitzungen, Downloads und App-Starts nach Land, Plattform und Version. Es werden keine IP-Adressen, Cookies, Gerätekennungen oder einzelnen Rohereignisse in der Statistik gespeichert."><span className="setting-static-pill">Keine Kennung</span></SettingRow>
                  <SettingRow title="Datenschutz und Konto löschen" description="Die Datenschutzerklärung und die Seite zum Löschen deines Kontos, auch ohne Anmeldung.">
                    <button type="button" className="secondary-button" onClick={() => { void window.fanotes.openExternal('https://fanotes.fasrv.ch/privacy').catch(() => undefined) }}>Datenschutzerklärung</button>
                    <button type="button" className="secondary-button" onClick={() => { void window.fanotes.openExternal('https://fanotes.fasrv.ch/delete-account').catch(() => undefined) }}>Konto löschen (ohne Anmeldung)</button>
                  </SettingRow>
                </div>
                <div id="settings-bug-report" className="setting-card">
                  <div className="setting-card-title"><Bug size={16} /><span>Fehler melden</span></div>
                  <SettingRow title="Fehler melden" description="Schreib kurz, was schiefging. Die letzten fünf Minuten (Stiftposition, Notiz, Werkzeug, Version) werden automatisch angehängt und nur an fanotes.fasrv.ch geschickt.">
                    <button type="button" className="secondary-button" onClick={() => onOpenBugReport?.()}>
                      <Bug size={15} /> Fehler melden
                    </button>
                  </SettingRow>
                </div>
                <div id="settings-css" className="setting-card custom-css-card">
                  <div className="setting-card-title"><Code2 size={16} /><span>Eigenes CSS</span></div>
                  <p>Wird nur innerhalb der Oberfläche angewandt. Damit kannst du Abstände, Farben und Markdown-Elemente weiter personalisieren.</p>
                  <textarea spellCheck={false} value={settings.customCss} placeholder={":root {\n  --radius: 14px;\n}"} onChange={(event) => update('customCss', event.target.value)} />
                  {isCustomCssBlocked(settings.customCss) && <p className="custom-css-warning" role="alert"><TriangleAlert size={14} /><span>Dieses CSS wird nicht angewandt und beim Speichern entfernt: Es enthält url(), image(), @import oder eine andere Anweisung, die externe Dateien laden könnte. Entferne diese Teile, sonst geht der Text verloren.</span></p>}
                </div>
                <div id="settings-reset" className="setting-card danger-zone">
                  <div className="setting-card-title"><TriangleAlert size={16} /><span>App-Daten zurücksetzen</span></div>
                  <div className="danger-zone-body">
                    <div>
                      <strong>FaNotes auf den Ausgangszustand setzen</strong>
                      <p>Löscht Einstellungen, das persönliche Handschrifttraining, lokale Browserdaten, Caches und heruntergeladene Updates. Deine Notizen, Bilder, PDFs und Zeichnungen im Vault bleiben erhalten.</p>
                      {!isWeb && <p>Dein Sync-Konto mit dem Geräteschlüssel und die verknüpften Ordnerpfade bleiben erhalten. Zum Entfernen des Kontos melde dich vorher unter „Konto & Sync“ ab.</p>}
                    </div>
                    {!resetConfirmOpen ? (
                      <button type="button" className="danger-button" onClick={() => { setResetConfirmOpen(true); setResetError(null) }}><Trash2 size={15} /> App-Daten zurücksetzen</button>
                    ) : (
                      <div className="reset-confirm" role="alert">
                        <span><TriangleAlert size={15} /> FaNotes wird danach automatisch {isWeb ? 'neu geladen' : 'neu gestartet'}.</span>
                        <div>
                          <button type="button" className="secondary-button" disabled={resetBusy} onClick={() => { setResetConfirmOpen(false); setResetError(null) }}>Abbrechen</button>
                          <button type="button" className="danger-button" disabled={resetBusy} onClick={() => void handleAppDataReset()}>{resetBusy ? <LoaderCircle className="spin" size={15} /> : <Trash2 size={15} />}{resetBusy ? 'Wird zurückgesetzt …' : 'Endgültig zurücksetzen'}</button>
                        </div>
                      </div>
                    )}
                    {resetError && <div className="reset-error"><TriangleAlert size={14} /> {resetError}</div>}
                  </div>
                </div>
              </>
            )}
          </div>

          <footer><span><Check size={14} /> Änderungen werden automatisch lokal gespeichert.</span><button type="button" className="primary-button" onClick={onClose}>Fertig</button></footer>
        </div>
      </section>
      {fullResetOpen && <BehaviourResetDialog onClose={() => setFullResetOpen(false)} onReset={() => { setFullResetOpen(false); onResetSettings() }} />}
      </SettingsResetContext.Provider>
    </div>
  )
}
