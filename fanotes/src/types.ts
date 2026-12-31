import type { NoteBackupSnapshot, NoteBackupSummary } from './lib/noteBackup'
import type { SendDataLinuxRuntime } from './lib/sendData'
import type { NoteLinkRecord } from './lib/noteLink'
import type { GrownMarks, NoteTextField } from './lib/noteTextField'
import type { NoteTextFieldOps } from '../electron/noteTextFieldMerge.mjs'
import type { NoteAnnotation } from '../electron/noteAnnotation.mjs'
import type { SubjectBookRecord } from './lib/subjectBook'

export type DisplayModeChoice = 'auto' | 'x11' | 'wayland'
export type DisplayModeState = {
  supported: boolean
  mode: DisplayModeChoice
  active: 'x11' | 'wayland'
  reason: string
  /** The start command names --ozone-platform: the choice in the settings has no effect. */
  byStartCommand?: boolean
  waylandFailed: boolean
  waylandSession: boolean
  hyprland: boolean
  penPresent: boolean
  monitorScale: number | null
  zeroScaling: boolean
}

export type OfficeImportResult = { pdfPath: string; created: boolean; changed: boolean; engine: 'word' | 'powerpoint' | 'libreoffice' | 'builtin' | 'image'; fallback: boolean }
export type OfficeSourceStatus = { sourcePath: string; engine: OfficeImportResult['engine']; fallback: boolean; missing: boolean; changed: boolean }

/** Main process -> renderer: render preview.pdf of a .fanote note for exactly this content (docs/FANOTE_FORMAT.md 6). */
/** `markdown`: the text of a note being converted (its preview is rendered from it, not from what `path` reads now). */
export type FanotePreviewRequest = { requestId: number; path: string; kind: 'markdown' | 'famd' | 'pdf' | 'story'; contentHash: string; markdown?: string }

export type VaultEntry = {
  name: string
  relativePath: string
  kind: 'file' | 'folder'
  extension?: string
  modifiedAt?: string
  /** File birth time when the filesystem recorded one. Absent when it did not. */
  createdAt?: string
  size?: number
  color?: string
  /** Absolute directories on the desktop, or other vault folders in the browser, whose files appear in this folder. */
  locations?: string[]
  children?: VaultEntry[]
  /** Desktop: the note is stored in this .fanote archive (vault path); `relativePath` is its logical path (docs/FANOTE_FORMAT.md 2.7). */
  archivePath?: string
  /** Desktop: an old-format file with the name of a note that is an archive already; the other mark is on that archive. */
  oldFile?: boolean
  besideOldFile?: boolean
  /** Desktop: old paths of a note that got a numbered name in the conversion (electron/note-aliases.cjs); a link may still name them. */
  formerPaths?: string[]
  /** The same of an archive that cannot be opened yet, because an old file has its name (`besideOldFile`). */
  waitingPaths?: string[]
}

export type DesktopThemeState = {
  available: boolean
  source: { kind: string; label: string } | null
  dark: boolean
  /** CSS custom properties (and color-scheme) derived from the palette. */
  vars: Record<string, string> | null
  windowBackground: string | null
  preview: { background: string; surface: string; accent: string; text: string } | null
}

export type ThemeMode = 'dark' | 'light' | 'system' | 'midnight' | 'forest' | 'aurora' | 'sepia' | 'snow' | 'oled' | 'hyprland'
export type WorkspaceBackground = 'clean' | 'gradient' | 'mesh' | 'paper'
export type PaperStyle = 'blank' | 'dots' | 'squares' | 'grid' | 'lines' | 'millimeter'
export type UiLanguagePreference = 'system' | 'de' | 'en' | 'fr' | 'it'

export type SpellingLanguage = 'de' | 'en'
/** Languages the editor spellchecks. French has a dictionary for spelling only (no handwriting recognition). */
export type TextLanguage = SpellingLanguage | 'fr'
export type DetectedTextLanguage = SpellingLanguage | 'fr' | 'mixed' | 'unknown'

export type SpellingFilterManifest = {
  format: 'fanotes-spelling-bloom-v2'
  bitsPerWord: number
  hashes: number
  languages: Record<SpellingLanguage, {
    file: string
    bitCount: number
    wordCount: number
    sha256: string
    candidates: {
      file: string
      size: number
      wordCount: number
      sha256: string
    }
  }>
  /** Optional French dictionary (`fr.bloom`, `fr.words`); older builds do not carry it. */
  french?: SpellingFilterManifest['languages'][SpellingLanguage]
}

export type SpellingResources = {
  manifest: SpellingFilterManifest
  de: Uint8Array
  en: Uint8Array
  /** The French Bloom filter when the manifest lists one and it passed validation. */
  fr?: Uint8Array
}

export type SpellingWordCandidatesResource = {
  language: TextLanguage
  descriptor: SpellingFilterManifest['languages'][SpellingLanguage]['candidates']
  bytes: Uint8Array
}

export type HandwritingRecognitionManifest = {
  format: 'fanotes-neural-handwriting-v3'
  models: {
    desktop: { name: 'PyLaia_IAM_CTC'; precision: 'fp32'; file: string; size: number; sha256: string }
    web: { name: 'PyLaia_IAM_CTC'; precision: 'q8-dynamic'; file: string; size: number; sha256: string }
  }
  runtime: { name: 'onnxruntime-web'; version: '1.22.0'; file: string; size: number; sha256: string }
  characters: { file: string; count: number; size: number; sha256: string }
}

export type HandwritingRecognitionResources = {
  manifest: HandwritingRecognitionManifest
  model: Uint8Array
  wasm: Uint8Array
  characters: string[]
}

export type LocalMcpInfo = {
  httpRunning: boolean
  httpUrl: string
  /** Masked hint such as `fnmcp_…ab12`; the token itself is only returned by the one-shot `reveal` action. */
  httpTokenHint: string
  httpError: string
  stdio: { packaged: boolean; appImage: string; execPath: string; entryPath: string; copied?: boolean; platform: string; userData: string }
}

export type AppSettings = {
  uiLanguage: UiLanguagePreference
  theme: ThemeMode
  workspaceBackground: WorkspaceBackground
  accent: string
  accentSecondary: string
  uiFont: string
  editorFont: string
  editorFontSize: number
  previewFontSize: number
  lineHeight: number
  readableLineLength: boolean
  contentWidth: number
  storiesEnabled: boolean
  showLineNumbers: boolean
  spellcheck: boolean
  /** Fix a clear typo when the word is finished (space, punctuation, Enter); Backspace reverts. */
  autocorrect: boolean
  autosaveDelay: number
  sidebarWidth: number
  rightPanelWidth: number
  compactMode: boolean
  glassEffects: boolean
  reduceMotion: boolean
  /** 1 = langsam, 5 = normal, 10 = schnell. Steuert Mausrad- und Trackpad-Zoom. */
  viewZoomSpeed: number
  /** Oberes Zoom-Limit in Prozent (50–600). Standard 325. */
  viewZoomMax: number
  /** True once a profile on the old 325 % default has moved to the 800 % default. */
  viewZoomMaxMigrated?: boolean
  addonSource: string
  addonsAutoUpdate: boolean
  /** Sync runs on its own once a device is signed in; off keeps the account but only syncs on demand. */
  syncAutomatic: boolean
  /** Cloud sync of the vault. New accounts start with it off; accounts that existed before keep it on. */
  syncVaultEnabled: boolean
  /** Display name of this device in the account's device list. */
  syncDeviceName: string
  /** Newline-separated vault folders that stay on this device. */
  syncExcludedFolders: string
  mcpEnabled: boolean
  mcpWriteAccess: boolean
  mcpHttpEnabled: boolean
  mcpExcludedFolders: string
  /** Desktop: keep plain-text search files of the notes for Windows Search, GNOME, KRunner, rofi and file indexers. */
  osSearchEnabled: boolean
  /** Upload the personal handwriting model as its own encrypted file. */
  syncHandwritingModel: boolean
  /** Also synchronise the local note-history folder. */
  syncNoteHistory: boolean
  /** Kanti+ notifications (only used while the FaNotes account is linked with Kanti+): master switch and one per kind. */
  schoolNotify: boolean
  schoolNotifyGrades: boolean
  schoolNotifyTimetable: boolean
  schoolNotifyExams: boolean
  /** Put the grade value into the notification text. Off: "Neue Note in Mathe". */
  schoolNotifyShowGrade: boolean
  /** Also upload attachments (images and other files). Off: notes only (md, famd, PDFs, side pages). */
  syncAttachments: boolean
  /** Public share links. `copy` freezes the upload; `live` follows later edits; `edit` is a shared document. */
  shareMode: 'copy' | 'live' | 'edit'
  /** JSON list of recent public shares. Empty until the first link is created. */
  shareRecent: string
  /**
   * The username of this device while no FaNotes account is signed in (3 to 32 characters). Local only: it is never
   * stored on a server and is used as an unverified name on link shares. Signed in, the account's username replaces
   * it everywhere; this value stays as the fallback for when the device is signed out.
   */
  deviceUsername: string
  /** Stable id for the public username. Empty until the first claim on this device. */
  profileOwnerId: string
  /** Unique public name. Empty until it is claimed. The overview lives at /user/ plus this name. */
  profileUsername: string
  /** When true, /user/<name> shows joined time, note count, duration, and active days. */
  profilePublic: boolean
  /** Show the invisible handwriting transcript in the margin. */
  marginTranscript: boolean
  showWordCount: boolean
  /** Hides the toolbar buttons for Markdown that can simply be typed (bold, headings, lists …). */
  hideMarkdownKeyButtons: boolean
  /** Shows the Markdown markers (`**`, `<sup>`, `#` …) as text instead of hiding them Word-like. Missing means false. */
  showFormattingMarks?: boolean
  /** PDF notes: find the places meant to be written in (lines, boxes, cells, form fields) and offer them for typing. */
  pdfFormFields?: boolean
  pdfFormFieldsMigrated?: boolean
  /** Editor toolbar placement: horizontal bar on top or vertical bar at the left edge. */
  toolbarPosition: 'top' | 'side'
  showOutline: boolean
  defaultFolder: string
  dateFormat: string
  paperStyle: PaperStyle
  /** 0 keeps the built-in square size. Otherwise the side of Häuschen and Kariert, in millimetres. */
  paperSquareMm: number
  penColor: string
  penWidth: number
  pressureEnabled: boolean
  /** When true, only pointerType "pen" can ink. A finger pans the sheet; palm and mouse do not. */
  penOnly: boolean
  /** Wacom pen and pad button → FaNotes action. */
  tabletButtons: import('./lib/tabletButtons').TabletButtonMap
  /** Per-tablet overrides of the pen buttons plus learned ExpressKeys, rings and dials. */
  penBindings: import('./lib/penBindings').PenBindings
  smoothing: number
  /** Desktop: gently smooth and align finished handwriting. Off by default. */
  beautifyHandwriting: boolean
  beautifyStrength: 'subtle' | 'medium' | 'strong'
  scribbleEraseSensitivity: number
  /** 0 = nur sehr klare Figuren, 50 = normal, 100 = früher und großzügiger glätten. */
  shapeSnapSensitivity: number
  /** "Einrasten beim Drehen": how far (degrees) the pen may be from a 15 degree detent of the lasso rotate handle and the compass sweep and still be held there. 0 = Aus. */
  turnSnapDegrees: 0 | 1 | 3 | 6
  recognitionMode: 'auto' | 'math' | 'text'
  lastRecognitionMode: 'math' | 'text'
  recognitionLanguage: 'de' | 'en' | 'fr'
  keepDrawingAfterInsert: boolean
  autoCheckUpdates: boolean
  autoDownloadUpdates: boolean
  installUpdatesOnQuit: boolean
  /** Desktop: a Scheduled Task / systemd user timer installs updates while FaNotes is closed. */
  backgroundUpdates: boolean
  updateChannel: 'stable' | 'beta' | 'nightly'
  /** Version that ran the one-time Beta-to-Stable channel migration; empty until then. Never edited by the UI. */
  channelAutoStableDoneAt: string
  /** 0 keeps Chromium/V8's normal renderer heap budget. */
  memoryBudgetMb: number
  /** 0 selects a conservative hardware-adaptive TrOCR thread count. */
  ocrThreadLimit: number
  /** Desktop can add the larger contextual model to the native compact model. */
  desktopOcrModel: 'compact' | 'extended'
  /** Optional native 2-D handwritten-formula sequence recognizer. */
  enhancedMathRecognition: boolean
  /** Records explicit acceptance of the separately downloaded model license. */
  enhancedMathLicenseAccepted: boolean
  /** Optional Qwen3-VL vision recognizer (Intel NPU only, OpenVINO INT4). */
  qwenVisionRecognition: boolean
  /** Records explicit acceptance of the Qwen3-VL / OpenVINO model license. */
  qwenVisionLicenseAccepted: boolean
  /**
   * Experimental: convert handwriting to text (page/region convert, search
   * transcript, math solver/corrector). Off by default — missing saved values
   * stay off so existing vaults remain off after an update.
   */
  experimentalHandwritingToText: boolean
  /** App version that last applied the experimental H2T default. */
  experimentalHandwritingToTextSeenVersion: string
  /** Newest stable version whose "Was ist neu" card was shown (or skipped as a fresh install). Empty = never. */
  whatsNewSeenVersion: string
  /** Experimental: publish the homework list to fanotes.fasrv.ch. Off by default. */
  experimentalHomeworkApi: boolean
  /** Experimental: opt-in Remote Support session. Off by default; no session until Start. */
  experimentalRemoteSupport: boolean
  /** Experimental: explicit Backup of the current note in the top bar. Off by default. */
  experimentalNoteBackup: boolean
  /** The .fanote note format (docs/FANOTE_FORMAT.md): conversion, new notes as archives, the capability header. Off until the lead enables it. */
  experimentalFanoteFormat: boolean
  /** Experimental: ongoing batched diagnostics to fasrv. Off by default. */
  experimentalSendData: boolean
  /** Send data: master switch. On by default (migrated once, see diagnosticsSettingsVersion). */
  diagnosticsEnabled: boolean
  /** Send data: crash reports (main, renderer, child processes). */
  diagnosticsCrashes: boolean
  /** Send data: error diagnostics (error class, code and app code lines; never the message). */
  diagnosticsLogs: boolean
  /** Send data: performance stats (startup time, pen latency percentiles, memory), at most daily. */
  diagnosticsPerf: boolean
  /** Send data: anonymous usage stats (feature counters, rough vault size in steps). */
  diagnosticsUsage: boolean
  /** 0 until the one-time migration to "on" ran. A later OFF choice is never overwritten. */
  diagnosticsSettingsVersion: number
  /** The one-time "FaNotes now sends anonymous diagnostics" notice was shown. */
  diagnosticsNoticeSeen: boolean
  /** Last opened note path. Restored on launch when the file still exists. */
  lastOpenNotePath: string
  /** Public channel id (32 hex) used in the homework query URL. */
  homeworkApiChannelId: string
  /** Local-only homework API secret. Never sent to backups. */
  homeworkApiSecret: string
  /** Seconds to retain the large TrOCR worker after the last conversion. */
  ocrModelKeepAliveSeconds: number
  /** 0 uses the normal desktop I/O scheduler; otherwise caps parallel work. */
  backgroundTaskLimit: number
  lmStudioBaseUrl: string
  lmStudioModel: string
  lmStudioApiToken: string
  aiProvider: AiProviderId
  /** Comma-separated provider ids: the first connected one is the default, the rest are fallbacks. */
  aiProviderOrder: string
  /** Comma-separated subscription CLI provider ids that are switched on. */
  aiCliProviders: string
  ollamaBaseUrl: string
  ollamaModel: string
  ollamaApiToken: string
  openAiModel: string
  openAiApiKey: string
  geminiModel: string
  geminiApiKey: string
  anthropicModel: string
  anthropicApiKey: string
  grokModel: string
  grokApiKey: string
  /** `build` spends the Grok subscription via Grok Build. `api` keeps the xAI API key. */
  grokUsage: 'api' | 'build'
  /** Desktop-only Grok Build access token. Never sent to backups or the website. */
  grokBuildAccessToken: string
  /** Desktop-only Grok Build refresh token. Never sent to backups or the website. */
  grokBuildRefreshToken: string
  /** Epoch milliseconds when the Grok Build access token expires. */
  grokBuildExpiresAt: number
  openCodeBaseUrl: string
  openCodeModel: string
  openCodeUsername: string
  openCodePassword: string
  customCss: string
}

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error'

export type UpdateBlock = {
  kind: 'redirect' | 'http-filter' | 'rate-limit' | 'captive-portal' | 'tls-intercept' | 'dns' | 'dns-hijack' | 'connection' | 'timeout' | 'offline' | 'http' | 'unknown'
  summary: string
  host: string
  status: number | null
  locationHost: string | null
  pageTitle: string | null
  code: string | null
  resolvedAddress: string | null
}

export type UpdateState = {
  /** Set by the desktop main process: false in unpackaged runs without FANOTES_QA_VERSION (no "Was ist neu" card). */
  whatsNewEnabled?: boolean
  status: UpdateStatus
  supported: boolean
  currentVersion: string
  latestVersion: string | null
  publishedAt: string | null
  releaseNotes: string[]
  downloadedBytes: number
  totalBytes: number
  progress: number
  error: string | null
  block: UpdateBlock | null
  checkedAt: string | null
  installationKind: 'appimage' | 'managed-appimage' | 'windows-installer' | 'windows-portable' | 'differential-appimage' | 'differential-windows'
  autoCheckUpdates: boolean
  autoDownloadUpdates: boolean
  installUpdatesOnQuit: boolean
  backgroundUpdates?: boolean
  updateChannel: 'stable' | 'beta' | 'nightly'
  /** Set once after an update was installed; the app shows a short note. */
  justUpdated?: { from: string | null; to: string; at: string | null } | null
  /** A version whose install was rolled back; it is not installed automatically again. */
  failedInstallVersion?: string | null
  /** Set once after an install failed and the previous version was restored. */
  rolledBack?: { version: string; reason: string; message: string; at: string | null } | null
  /** Set once when a full installer update was installed but failed its start self-test; the previous version could not be restored. */
  installedFault?: { version: string; reason: string; message: string; at: string | null } | null
  /** Set once when the last install never completed (its helper did not start, or it ended without installing). */
  installNotCompleted?: { version: string; reason: string; message: string; at: string | null } | null
  /** Which step failed while status is 'error'. */
  failedPhase?: 'check' | 'download' | null
  /** The user chose "install when FaNotes closes" for this session. */
  installOnQuitRequested?: boolean
  background?: BackgroundUpdateInfo | null
}

export type OsSearchUnit = { kind: string; source: string; page?: number; text: string }
export type OsSearchPayload = {
  upserts?: Array<{ path: string; title: string; units: OsSearchUnit[] }>
  removes?: string[]
  /** Every document path of the index: sidecars of other paths are deleted. */
  keep?: string[]
}
export type OsSearchSetupResult = { platform: string; files: string[]; scriptsPath: string; hint: string }
export type OsSearchStatus = {
  supported: boolean
  platform: string
  enabled: boolean
  folder: string
  count: number
  integrated: boolean
  scriptsPath: string
  hint: string
  warning: '' | 'cloud-moved' | 'cloud-off' | 'not-indexed'
  /** The cloud service Documents lives in (OneDrive, Dropbox, ...), or ''. */
  cloud: string
}

export type BackgroundUpdateResult = 'installing' | 'staged' | 'up-to-date' | 'available' | 'metered' | 'busy' | 'blocked' | 'error'

export type BackgroundUpdateInfo = {
  /** False for portable and development builds: they update only while open. */
  supported: boolean
  enabled: boolean
  registered: boolean
  scheduler: 'task' | 'systemd' | 'autostart' | null
  registrationError: string | null
  lastRunAt: string | null
  lastCheckAt: string | null
  lastResult: BackgroundUpdateResult | null
  lastMessage: string | null
}

export type EnhancedMathRecognitionState = {
  supported: boolean
  installed: boolean
  downloading: boolean
  modelId: 'posformer-crohme-q4-k'
  size: number
  license: 'CC-BY-NC-SA-3.0'
  homepage: string
}

export type QwenVisionState = {
  supported: boolean
  installed: boolean
  downloading: boolean
  /** True while FaNotes auto-installs OpenVINO packages into its isolated venv. */
  runtimeInstalling?: boolean
  /** True when the isolated OpenVINO venv imports cleanly. */
  runtimeReady?: boolean
  runtimePhase?: 'idle' | 'preparing' | 'installing' | 'ready' | 'error' | string
  runtimeMessage?: string | null
  npu: boolean
  genai: boolean
  devices: string[]
  npuDevice?: string | null
  host?: { driverPaths?: string[]; hints?: string[] } | null
  openvinoVersion: string | null
  modelId: 'qwen3-vl-2b-int4-npu'
  label: string
  recommended?: boolean
  precision: 'int4'
  device: 'NPU'
  license: 'Apache-2.0'
  homepage: string
  repo: string
  error: string | null
  /** Optional pip/install command (legacy fallback; runtime auto-install is preferred). */
  installHint?: string | null
}

export type BootstrapData = {
  vaultPath: string
  vaultName: string
  settings: AppSettings
  /** Desktop: the share list is stored protected and not in `settings` yet; `loadSecureSettings` returns it. */
  protectedShares?: boolean
  onboardingRequired: boolean
  starterSubjects: StarterSubject[]
  linuxRuntime?: SendDataLinuxRuntime | null
}

export type StarterSubject = {
  name: string
  color: string
}

export type NoteKind = 'markdown' | 'pdf'

export type NoteTab = {
  path: string
  title: string
  content: string
  savedContent: string
  kind?: NoteKind
  pinned?: boolean
  /** The preview tab: the next note clicked in the sidebar takes its place (lib/workspaceNav.ts, `keepTab`). */
  preview?: boolean
  /** Id of the note's own window, while it has one (lib/notePopout.ts). */
  popout?: string
  /** Open only in that window: not in the tab bar. */
  hidden?: boolean
}

export type CreateResult = {
  relativePath: string
  entry: VaultEntry
}

export type SearchHit = {
  relativePath: string
  title: string
  excerpt: string
  matches: number
  kind?: 'note' | 'drawing'
  drawingId?: string
  /** Note that already owns this drawing. Opening the hit must not retarget another note. */
  notePath?: string
  /** The text box of the note the hit is in. */
  textFieldId?: string
  /** 0–1 page position when the hit is handwriting. */
  inkAnchor?: { y: number }
  /** Document index: 1-based PDF page or worksheet number of the match. */
  page?: number
  /** Document index: where the text came from. */
  source?: 'text' | 'text-layer' | 'ocr' | 'transcript'
  /** Document index: what part of the document matched. */
  unit?: 'note' | 'ink' | 'pdf-page' | 'worksheet' | 'annotations' | 'scene' | 'bible'
  /** Document index: the story scene of a writing-mode hit. */
  sceneId?: string
  /** Document index: estimated OCR confidence 0–1. */
  confidence?: number
  /** Document index: [start, end) ranges of matched words in `excerpt`. */
  highlights?: Array<[number, number]>
  /** Document index: identical page text in this many other files. */
  alsoIn?: number
  /** Document index: the query that produced the hit, for in-page marking. */
  query?: string
}

export type DrawingAsset = {
  id: string
  imageRelativePath: string
  dataRelativePath: string
  title?: string
  updatedAt?: string
  /** The version of the note's page the saved strokes are now (see `inkBase` of `saveDrawing`). */
  inkVersion?: string
  /** The file held strokes of another device that this page did not have: they are in the file beside the saved ones. */
  arrivedInk?: boolean
}

export type DrawingLibraryItem = {
  id: string
  title: string
  updatedAt: string
  imageRelativePath: string
  dataRelativePath: string
}

/**
 * Samples for a heavy page. The drawing JSON only names each stroke;
 * coordinates live in this column so opening does not build one object per point.
 */
export type PackedInk = {
  stride: number
  columns: ArrayLike<number>
}

export type DrawingLibraryDocument = DrawingLibraryItem & {
  drawingJson: string
  packedInk?: PackedInk | null
  /** Names this version of the page; the board gives it back with its saves (`inkBase`). */
  inkVersion?: string
  /** Not from the file: a page that waits to be saved (lib/unsavedInk.ts). The board that takes it has it from then on. */
  pageKey?: string
}

export type WorksheetTextBox = {
  id: string
  page: number
  x: number
  y: number
  width: number
  text: string
  fontSize: number
}

export type WorksheetHighlight = {
  id: string
  page: number
  x: number
  y: number
  width: number
  height: number
  color: string
}

/**
 * Where a picture worksheet floats on the sheet. Optional and additive: a
 * worksheet without it stays a full-width block below the text, as before.
 * x and width are fractions of the paper width, y is paper widths from the top.
 * On a PDF note the picture belongs to a page (`page`, 1-based; `side`: the
 * blank page beside it) and the numbers count in that page's width instead
 * (see lib/pdfSheetImage.ts). Readers that do not know `page` ignore it.
 */
export type WorksheetPlacement = { x: number; y: number; width: number; page?: number; side?: boolean }

export type WorksheetDocument = {
  schemaVersion: 1
  id: string
  title: string
  kind: 'image' | 'pdf' | 'html'
  mimeType: string
  sourceRelativePath: string
  dataRelativePath: string
  createdAt: string
  updatedAt: string
  pageWidth?: number
  pageHeight?: number
  textBoxes: WorksheetTextBox[]
  highlights?: WorksheetHighlight[]
  /** Picture worksheets only: floating position and size on the sheet. */
  placement?: WorksheetPlacement
  /** Picture worksheets only: height / width of the picture, so the sheet can reserve room before it loads. */
  aspect?: number
}

export type NoteHistorySnapshot = {
  id: string
  createdAt: string
  bytes: number
  /** The name the note had when this version was kept, when it was renamed or moved since. */
  former?: string
}

/** Kept versions no note leads to (the note was deleted, or it cannot be told which one it is). `path`: where it was, or empty. */
export type OtherNoteHistory = { key: string; path: string; versions: NoteHistorySnapshot[] }

export type NoteHistoryVersion = {
  id: string
  createdAt: string
  content: string
  companion?: string
  /** Only as a new note, not put into this one. */
  copyOnly?: boolean
  /** The PDF, its extra pages or a picture were others then: those only come with the new note. */
  parts?: boolean
}

export type OneNoteScanPage = {
  id: string
  title: string
  /** Nesting below the section (sub-pages), 0 for top-level pages. */
  depth: number
  hasInk: boolean
  imageCount: number
  alreadyImported: boolean
}

export type OneNoteScanSection = { path: string[]; name: string; pages: OneNoteScanPage[] }

/** A converted OneNote source waiting for the user to pick pages. */
export type OneNoteScan = {
  sessionId: string
  notebookName: string
  sourceName: string
  pageCount: number
  inkPageCount: number
  warnings: string[]
  sections: OneNoteScanSection[]
}

export type OneNoteImportProgress = { done: number; total: number; title: string; status: 'working' | 'done' | 'finished' }

export type OneNoteImportResult = {
  imported: Array<{ id: string; title: string; path: string; ink: boolean; strokes: number }>
  skipped: Array<{ id: string; title: string; path: string; reason: 'already-imported' }>
  failed: Array<{ id: string; title: string; error: string }>
  cancelled: boolean
  inkPages: number
  layoutPages: number
  imageCount: number
  strokeCount: number
  warnings: string[]
}

export type LmStudioAction =
  | 'instruction'
  | 'spelling'
  | 'links'
  | 'facts'
  | 'style'
  | 'structure'
  | 'expand'
  | 'summary'
  | 'study'
  | 'markImportant'

export type LmStudioModel = {
  key: string
  displayName: string
  publisher: string
  quantization: string | null
  params: string | null
  loaded: boolean
  maxContextLength: number | null
  description?: string | null
}

export type LmStudioTransformResult = {
  markdown: string
  model: string
  stats: {
    inputTokens?: number
    outputTokens?: number
    tokensPerSecond?: number
  }
}

export type AiProviderId = 'lmstudio' | 'ollama' | 'openai' | 'gemini' | 'anthropic' | 'grok' | 'opencode' | 'claudecli' | 'codexcli' | 'geminicli'

/** State of a subscription CLI; `loggedIn` is null when it could not be determined. */
export type AiCliState = { installed: boolean; path: string; loggedIn: boolean | null; label: string; install: string; docs: string }

export type AiConnection = {
  provider: AiProviderId
  baseUrl: string
  apiKey: string
  username?: string
  model: string
  /** Grok only. `build` calls the subscription proxy; omitted and `api` keep the API key. */
  grokUsage?: 'api' | 'build'
}

export type AiModel = LmStudioModel & {
  provider: AiProviderId
  /** `vlm` accepts images. Absent on providers that do not say. */
  type?: 'llm' | 'vlm'
  /** True when the model accepts image input (false: known not to, undefined: unknown). */
  vision?: boolean
  /** Context length of the loaded instance (LM Studio), when different from `maxContextLength`. */
  loadedContextLength?: number | null
}

/**
 * Why a provider call failed, as a stable code. The message is already a
 * user-facing (German, translated by the UI) sentence naming the provider.
 */
export type AiErrorCode =
  | 'unreachable' | 'unauthorized' | 'noCredit' | 'rateLimit' | 'modelMissing' | 'noModel' | 'loadFailed'
  | 'timeout' | 'stalled' | 'cancelled' | 'contextTooLong' | 'notVision' | 'badResponse' | 'empty'
  | 'reasoningOnly' | 'truncated' | 'serverError' | 'http' | 'tooBig' | 'noModels' | 'badUrl' | 'cliMissing' | 'cliLoggedOut' | 'cliUntrusted' | 'cliFailed'

/** What a provider can do; the UI and the callers read this instead of branching on the provider id. */
export type AiCapabilities = {
  /** Text arrives in pieces (`onAiStream` events). */
  streaming: boolean
  /** Some of its models accept images; check `AiModel.vision` per model. */
  vision: boolean
  /** Runs on this device or in the LAN; nothing leaves the private network. */
  local: boolean
  /** The model list reports whether a model is loaded. */
  reportsLoadState: boolean
}

/** Result of the connection test: one precise state for the status dot and the message under it. */
export type AiTestResult = {
  ok: boolean
  /** ready: usable; idle: reachable but no model loaded yet (loads on first use); error: see `code`. */
  state: 'ready' | 'idle' | 'error'
  code?: AiErrorCode
  message: string
  modelCount: number
  loadedCount: number
  models: AiModel[]
}

/** One turn of a provider-independent conversation. `images` are PNG/JPEG/WebP data URLs. */
export type AiChatMessage = { role: 'system' | 'user' | 'assistant'; content: string; images?: string[] }

/** A provider-independent chat request: `connection` picks the provider, everything else is the same for all of them. */
export type AiChatRequest = {
  connection: AiConnection
  messages: AiChatMessage[]
  maxTokens?: number
  temperature?: number
  /** Id chosen by the caller; `onAiStream` events and `aiCancel` use it. */
  requestId?: string
  /** Other connected providers, in order: tried when the main one fails for network, login, rate-limit or 5xx reasons. */
  fallbacks?: AiConnection[]
}

export type AiChatResult = {
  /** The answer with reasoning blocks removed. */
  text: string
  provider: AiProviderId
  model: string
  stats: { inputTokens?: number; outputTokens?: number }
  /** True when the model stopped at the token limit. */
  truncated: boolean
  /** Set when a fallback provider answered: the provider that failed first. */
  fallbackFrom?: AiProviderId
}

/** Progress of a request that has a `requestId`; sent from the main process while the call is running. */
export type AiStreamEvent = {
  requestId: string
  kind: 'text' | 'status'
  /** `text`: everything visible so far (reasoning already removed). */
  text?: string
  /** `status`: loading = model is being loaded; retrying = waiting after a rate limit or server error; generating = first token arrived. */
  status?: 'loading' | 'retrying' | 'generating'
}

export type AiTransformResult = LmStudioTransformResult & {
  provider: AiProviderId
}

/** "Answer with AI" on a selection: selected text, handwriting as a PNG data URL, or both. */
export type AiAskPayload = {
  connection: AiConnection
  source: 'pdf' | 'note' | 'ink'
  title: string
  text?: string
  imageDataUrl?: string
  /** Optional follow-up question; empty asks for a short answer to the selection itself. */
  question?: string
  /** Streams partial text through `onAiStream` and lets `aiCancel` stop the request. */
  requestId?: string
  /** The whole note or PDF text, as context; long documents are cut around the selection. */
  context?: string
  fallbacks?: AiConnection[]
}

export type AiAskResult = { answer: string; provider: AiProviderId; model: string; fallbackFrom?: AiProviderId }

export type ServerBackupState = {
  supported: boolean
  enabled: boolean
  status: 'disabled' | 'ready' | 'syncing' | 'error'
  lastBackupAt: string | null
  sizeBytes: number
  recoveryCode: string | null
  automatic: boolean
  error: string | null
}

export type PdfiumRasterRequest = {
  path: string
  pageIndex: number
  pixelWidth: number
  pixelHeight: number
  pagePixelWidth: number
  pagePixelHeight: number
  originX: number
  originY: number
  rotation: number
  password?: string
}

export type PdfiumRasterResult = {
  unavailable?: boolean
  width?: number
  height?: number
  rgba?: Uint8Array
  rgbaBase64?: string
}

/** Why the main process asks a window to close. `quiet`: save and answer, but ask nothing (the main window does). */
export type CloseRequest = { sessionEnding?: boolean; quiet?: boolean }

export type UnsavedReason = 'vault-missing' | 'read-only' | 'disk-full' | 'offline' | 'missing' | 'changed' | 'slow' | 'replaced' | 'gone' | 'unclear' | 'unread' | 'beside' | 'other'

/** What a closing window could not save. Ink, text boxes and worksheets are known to the main process from their failed writes. */
export type UnsavedSidePages = { path: string; source: string; known: string | null; pageKey?: string; apart?: boolean; why?: string }

export type UnsavedReport = {
  /** `saving`: the saves still run; a snapshot for the case that they never end. */
  stage?: 'saving' | 'failed'
  waitingForInsert?: boolean
  quiet?: boolean
  activePath?: string | null
  /** `base`: the text the note had on disk before the edit (unknown for a note whose tab is closed). `unsaved: false`: only context for the note's unsaved ink. */
  notes: Array<{ path: string; content: string; base?: string; unsaved: boolean }>
  /** Handwriting that was never sent because its note is paused. */
  ink?: Array<Record<string, unknown>>
  /** Pages beside a PDF, oldest first; `known`: the text of the file they come from. `apart`: another PDF has the name. */
  sidePages?: UnsavedSidePages[]
  stories?: Array<{ path: string; content: string }>
  /** Parts that failed, with the message of the error. */
  failed?: Array<{ path: string; message: string }>
  settings?: boolean
}

export type UnsavedSummary = {
  notes: Array<{ path: string; title: string; reason: UnsavedReason; message?: string }>
  settings: boolean
  /** The content is in the profile and will be offered at the next start. */
  stored: boolean
  exportable: boolean
  vaultPath: string | null
  vaultReachable: boolean
}

export type UnsavedBatch = { id: string; at: string; vaultPath: string | null; sameVault: boolean; reachable: boolean; notes: Array<{ path: string; title: string }> }

export type UnsavedRestoreResult = {
  notes: Array<{ path: string; outcome: 'restored' | 'copy' | 'unchanged' | 'kept'; copyPath?: string; reason?: UnsavedReason }>
  stories: Array<{ batch: string; key: string; path: string; content: string }>
}

/** electron/share-source.cjs: facts about the file behind a shared path; src/lib/sync/shareSource.ts decides on them. */
export type ShareSourceAnswer = {
  vaultId: string
  source: 'file' | 'folder' | 'archive' | 'none'
  /** The conversions of earlier files of this path, as a short code; absent when there were none. */
  past?: string
  /** The `past` values ('' for none) this very file was seen with. */
  pasts?: string[]
  /** What a folder holds, to be remembered; absent when not all of it could be looked at. */
  held?: string
  /** Asked about certain files of a folder that the app is about to change: what they are now (`lookAtFiles`). */
  there?: string
  /** When most of the remembered notes are gone: the archives in it that certainly are remembered ones. */
  own?: { path: string; archive: string }[]
  /** The archives in it that the app wrote back after their file was gone, and conflict copies: they prove nothing about the folder. */
  back?: string[]
  /** How many of the remembered notes of a folder are still in it: by their identity, or by their place alone. */
  kept?: { archives: number; files: number; unreadable?: number; unsure?: number }
  /** The app still has another note open for this archive, which was just replaced. */
  stale?: boolean
  /** A folder in the shared one cannot be looked into now and could before: its notes are not gone. */
  away?: boolean
  reason?: 'missing' | 'unreadable'
  /** With 'unreadable': nothing is there, but perhaps only because a drive is away. */
  gone?: boolean
  readPath?: string
  archive?: string
  created?: string
  proven?: boolean
  /** With a proven archive: since when it lies where it is (ms), as far as the file system tells. */
  restsSince?: number
  rival?: string
  /** Which file it is: a loose file, or the archive this device made of it. */
  seen?: string
  /** The hash of what is in the archive. */
  content?: string
  hidden?: boolean
}

/** `since`: the oldest day kept (YYYY-MM-DD). `failure`: why nothing can be written at the moment. */
export type AuditJournalStatus = { on: boolean; bytes: number; files: number; since: string | null; failure: string | null }

/** Whether an agent may look (electron/audit/session.cjs), in ms since 1970. */
export type AuditAccessState = { on: false } | { on: true; from: number; until: number }
/** One line of the list (electron/audit/access-log.cjs): `n` equal calls together, `more`: older ones without note text. */
export type AuditAccessEntry = { t: number; s: string; k: 'start' | 'end' | 'call' | 'more'; reason?: string; tool?: string; names?: boolean; text?: boolean; ok?: boolean; b?: number; n?: number; who?: string }
/** A file a tool left on this device (electron/audit/kept.cjs). `names`: names of notes are in it. */
export type AuditKeptFile = { id: string; kind: 'snapshot' | 'report' | 'picture' | 'preview'; at: number; names: boolean; bytes: number }
/** `blocked`: why it cannot be switched on here. `failed`: why it was not switched on just now. `tool`: how an agent starts it, null when that is not possible. */
export type AuditAccessStatus = AuditAccessState & { choices: number[]; blocked: 'in-vault' | 'no-vault' | 'no-watch' | 'portable' | null; failed?: string; tool: McpLaunchInfo | null; entries: AuditAccessEntry[]; files: AuditKeptFile[] }
/** How a program starts one of the tools of the app over stdin and stdout. */
export type McpLaunchInfo = { packaged: boolean; appImage: string; execPath: string; entryPath: string; platform: string }

export type StorageRow = { id: 'history' | 'kept' | 'onenote' | 'backups' | 'worksheets'; bytes: number; free: number; count: number; before?: number }

export type FaNotesApi = {
  bootstrap: () => Promise<BootstrapData>
  reportRendererReady: () => void
  diagnostics?: {
    record: (event: Record<string, unknown>) => void
    status: () => Promise<{ installId: string; lastSentAt: number } | null>
    preview: () => Promise<unknown>
    resetInstallId: () => Promise<string>
    deleteRemote: () => Promise<boolean>
  }
  /** Desktop only: the journal on this device (electron/audit). */
  audit?: {
    record: (event: Record<string, unknown>) => void
    journal: (action: 'status' | 'on' | 'off' | 'clear' | 'folder') => Promise<AuditJournalStatus>
    /** Questions of the main process while the access is on (src/lib/audit/bridge.ts). `cancel` ends the one with this id. */
    requests: {
      onAsk: (callback: (question: { id: number; what: 'state' | 'compare' | 'cancel'; wish?: Record<string, unknown> }) => void) => () => void
      answer: (id: number, text: string) => void
    }
    access: {
      state: () => Promise<AuditAccessState>
      status: () => Promise<AuditAccessStatus>
      /** Asks the owner in a dialog of the system; the answer is how it stands afterwards. */
      ask: (minutes: number) => Promise<AuditAccessStatus>
      stop: () => Promise<AuditAccessState>
      /** The folder with the files the tools left, and all of them deleted. */
      openFiles: () => Promise<void>
      clearFiles: () => Promise<AuditAccessStatus>
      onChange: (callback: (state: AuditAccessState) => void) => () => void
    }
  }
  completeOnboarding: (subjects: string[]) => Promise<BootstrapData>
  selectVault: () => Promise<BootstrapData | null>
  getCachedTree: () => Promise<VaultEntry[] | null>
  getFastTree: () => Promise<VaultEntry[]>
  /**
   * `fromWatcher`: reuse the vault walk the file watcher just did (desktop). `shown`: the caller puts this tree in the
   * sidebar. Without it a file that is new in the answer is still reported to the sidebar by the watcher.
   */
  getTree: (options?: { fromWatcher?: boolean; shown?: boolean; fresh?: boolean }) => Promise<VaultEntry[]>
  /** True only when the file is certainly gone: its folder (and every linked location above it) answers and does not list it. An unreachable drive or share is never "missing". */
  entryMissing: (relativePath: string) => Promise<boolean>
  readFile: (relativePath: string) => Promise<string>
  /** Desktop: for each Markdown note its remembered tags, or its text to find them in; null when it cannot be read (electron/note-tags.cjs). */
  readNoteTagSources?: (paths: readonly string[]) => Promise<Array<{ tags?: string[]; text?: string; key?: string | null } | null>>
  rememberNoteTags?: (records: ReadonlyArray<{ path: string; key: string; tags: string[] }>) => Promise<void>
  /** Which file stands for a shared path, or what became of the archive a share remembers (electron/share-source.cjs). */
  shareSource?: (relativePath: string, archivePath?: string, held?: string, files?: readonly string[], wanted?: string) => Promise<ShareSourceAnswer>
  readAssetDataUrl: (relativePath: string) => Promise<string>
  readAssetBytes: (relativePath: string) => Promise<Uint8Array>
  loadSpellingResources: () => Promise<SpellingResources>
  loadSpellingWordCandidates: (language: TextLanguage) => Promise<SpellingWordCandidatesResource>
  loadHandwritingRecognitionResources: () => Promise<HandwritingRecognitionResources>
  recognizeNativeHandwritingLine?: (request: {
    input: Float32Array
    width: number
    height: number
    threads: number
  }) => Promise<{ probabilities: Float32Array; dims: number[]; characters: string[]; engine: 'fanotes-ort-cpu' }>
  /** Desktop only: runs the ink line model in the native sidecar and returns the CTC logits. */
  recognizeInkLine?: (request: {
    input: Float32Array
    width: number
    height: number
    threads: number
    model?: 'base' | 'personal'
  }) => Promise<{ logits: Float32Array; dims: number[]; engine: 'fanotes-ink' }>
  /** Desktop only: reads, installs or removes the natively-stored fine-tuned personal model. */
  inkPersonalModel?: (request: {
    action: 'state' | 'install' | 'remove'
    bytes?: Uint8Array
    report?: Record<string, unknown>
  }) => Promise<{
    installed: boolean
    baseVersion: string | null
    currentBaseVersion: string | null
    compatible: boolean
    size: number | null
    name: string | null
    importedAt: string | null
    sampleCount: number | null
    errorBefore: number | null
    errorAfter: number | null
  }>
  getEnhancedMathRecognitionState?: () => Promise<EnhancedMathRecognitionState>
  installEnhancedMathRecognitionModel?: (request: { acceptLicense: true }) => Promise<EnhancedMathRecognitionState>
  recognizeEnhancedMath?: (request: {
    pixels: Uint8Array
    width: number
    height: number
  }) => Promise<{
    latex: string
    engine: 'posformer-crohme-q4-k'
    durationMs: number
    /** True only when the sequence contains a genuine 2-D construct. */
    structured: boolean
    /** Conservative holdout-calibrated decision to prefer it over the fallback. */
    recommended: boolean
    /** Mean top-1/top-2 decoder-logit margin; deliberately not a probability. */
    meanTokenMargin: number
    weakTokenRatio: number
    decodedTokens: number
  }>
  getQwenVisionState?: () => Promise<QwenVisionState>
  installQwenVisionModel?: (request: { acceptLicense: true }) => Promise<QwenVisionState>
  recognizeQwenVision?: (request: {
    pixels: Uint8Array
    width: number
    height: number
    maxNewTokens?: number
    language?: 'de' | 'en'
    lineCount?: number
    hasGlyphLegend?: boolean
  }) => Promise<{
    text: string
    device: 'NPU'
    precision: 'int4'
    modelId: 'qwen3-vl-2b-int4-npu'
    confidence: number
  }>
  /** `expect`: fingerprints (noteTextFingerprint) of the texts the file may hold; another one refuses the save (NOTE_STALE).
   * `statisticsOnly`: nobody edited the note, only its page statistics moved on (desktop: the sync does not wait for it).
   * `untouched`: the text is the one the tab read or saved last, so the file keeps its own to the last byte and nothing else is added to the note (desktop). */
  writeFile: (relativePath: string, content: string, guard?: { expect?: string[]; statisticsOnly?: boolean; untouched?: boolean; /** The version of the handwriting (`inkVersion`) the one in `content` was made from. */ inkBase?: string }) => Promise<{ modifiedAt: string }>
  handwritingLearning?: (op?: 'snapshot' | 'scan' | 'enabled' | 'templates' | 'retrieve', value?: unknown) => Promise<import('./lib/personalHandwritingClient').LearningSnapshot | null>
  readRecognitionModel?: () => Promise<string | null>
  writeRecognitionModel?: (content: string) => Promise<{ modifiedAt: string }>
  readPdfOcr?: (relativePath: string) => Promise<import('./lib/pdfOcr').PdfOcrCache | null>
  writePdfOcr?: (payload: import('./lib/pdfOcr').PdfOcrWrite) => Promise<import('./lib/pdfOcr').PdfOcrCache | null>
  /** `fanotes-page-text-v1` sidecar of a PDF (document search contract). */
  readPageText?: (relativePath: string) => Promise<import('./lib/docSearch/pageText').PageTextRecord | null>
  writePageText?: (record: import('./lib/docSearch/pageText').PageTextRecord) => Promise<import('./lib/docSearch/pageText').PageTextRecord | null>
  /** Desktop: reads one text line in the low-priority OCR host process (background indexing only). */
  recognizeIndexLine?: (request: { pixels: Uint8ClampedArray; width: number; height: number }) => Promise<string>
  /** Desktop: how many lines the OCR host reads in parallel. */
  getOcrIndexInfo?: () => Promise<{ workers: number; onBattery?: boolean }>
  /** `exact`: fails when the name is taken instead of making `Name 2`. */
  createNote: (parentPath?: string, preferredName?: string, options?: { exact?: boolean }) => Promise<CreateResult>
  convertFamdNotes?: () => Promise<{ converted: number; skipped: number; failed: number }>
  createFolder: (parentPath?: string, preferredName?: string) => Promise<CreateResult>
  setFolderColor: (relativePath: string, color: string | null) => Promise<{ color: string | null }>
  /** Writing mode: a JSON or Markdown file inside a `Name.story/` folder (null when missing). */
  storyRead?: (relativePath: string) => Promise<string | null>
  /** `expect`: the versions (noteTextFingerprint) the file may hold, none: it may not be there. Another one refuses the write with NOTE_STALE (desktop). */
  storyWrite?: (relativePath: string, content: string, guard?: { expect: string[] }) => Promise<void>
  /** Files inside a `.story` folder, relative to it. */
  storyList?: (storyPath: string) => Promise<string[]>
  /** Creates an empty `Name.story` folder (a free name) and returns its path. */
  /** `files`: everything the new story holds, by its path in the story. Hosts that do not take them leave them out; they are written again. */
  storyCreate?: (parentFolder: string, name: string, files?: Record<string, string>) => Promise<string>
  /** Colours a note or PDF in the tree. Stored in `.fanotes/file-colors.json`. Hosts without it omit the option. */
  setFileColor?: (relativePath: string, color: string | null) => Promise<{ color: string | null }>
  getFolderLocations: (relativePath: string) => Promise<{ paths: string[] }>
  pickFolderLocation: () => Promise<string | null>
  setFolderLocations: (relativePath: string, paths: string[], moveContents?: boolean) => Promise<{ paths: string[]; moved: number; conflicts: string[] }>
  /** `vaultId`: the vault the entry is in; refused when another one is open by then (desktop). The same for a move and the trash. */
  renameEntry: (relativePath: string, nextName: string, vaultId?: string) => Promise<string>
  /** Copies a folder with everything in it (notes, sidecars, images) next to it as "<name> Kopie"; desktop only. */
  duplicateFolder?: (relativePath: string) => Promise<{ relativePath: string }>
  moveEntry: (relativePath: string, destFolder?: string | null, vaultId?: string, restoreName?: string) => Promise<string>
  /** Resolves to an undo token (desktop) when the entry can be restored shortly afterwards. */
  trashEntry: (relativePath: string, vaultId?: string) => Promise<string | null | void>
  /** Desktop only: the other files that the last rename, move or trash of this path really took along; null when there was none. */
  filesGoneWith?: (relativePath: string) => Promise<string[] | null>
  /** A note or PDF whose name the other kind has too: null when it has its handwriting for itself (docs/FANOTE_FORMAT.md 11.6). */
  famdOwner?: (relativePath: string, operation?: 'share' | 'duplicate', copyTo?: string) => Promise<FamdOwnerInfo | null>
  /** The name for "Give the PDF its own name": `X (PDF).pdf`, or the next free one. The rename takes `X.famd` along only when it is the PDF's. */
  pdfOwnName?: (pdfPath: string) => Promise<string | null>
  /** Desktop only: puts back what `trashEntry` returned a token for; resolves to the restored vault paths. */
  restoreTrashed?: (token: string) => Promise<string[]>
  /** `supersede`: a newer call with the same key replaces one still running (that one resolves to `[]`). */
  /** `quick`: from the index as it was saved, without looking for changed files first (the first search after a start). */
  search: (query: string, options?: { supersede?: string; quick?: boolean }) => Promise<SearchHit[]>
  /** `inkBase`: the version of the page the strokes come from ('' for none), so strokes that reached the file since are kept. */
  saveDrawing: (payload: { id?: string; title: string; imageData?: string; drawingJson: string; inkBase?: string; noteRelativePath?: string; grownMarks?: GrownMarks }) => Promise<DrawingAsset>
  listDrawings: () => Promise<DrawingLibraryItem[]>
  readDrawing: (id: string) => Promise<DrawingLibraryDocument>
  readFamdInk: (relativePath: string) => Promise<DrawingLibraryDocument | null>
  /** Desktop only: names the version of a note without handwriting; null when it has some. */
  readBareInk?: (relativePath: string, unread?: boolean) => Promise<string | null>
  /** Desktop only: whether the note at this path is the one the version `base` belongs to. */
  readInkJudgement?: (relativePath: string, base: string) => Promise<'same' | 'other' | 'unsure'>
  /** The open tab shows the text of this file now (`shown`: its fingerprint, null for a PDF). `seen`: the versions of its pages without unsaved strokes. */
  inkNoteTaken?: (relativePath: string, shown: string | null, seen: string[]) => Promise<void>
  /** The search's readings of handwritten pages on this device, named by their ink (`inkReadingKey`). Desktop only. */
  hasInkReading?: (key: string) => Promise<boolean>
  saveInkReading?: (key: string, text: string) => Promise<void>
  /** Handwriting of the vault without a reading, on the 1/65535 grid of the note file; `wait`: ask again in so many ms; null: all read. `failed`: keys to leave out. */
  nextUnreadInk?: (failed: string[]) => Promise<{ key: string; width: number; height: number; counts: Uint32Array; grid: Uint16Array } | { wait: number } | null>
  /** Text of the PDF note's side-page companion (`.fanotes/pdf-side/<pdf>.famd`), null when there is none. Desktop only. */
  readPdfSidePages?: (relativePath: string) => Promise<string | null>
  /** Ink frame of a PDF note: 'legacy' (pages shown without their own /Rotate) or 'page'. `record` writes the frame into the note when it has none yet. */
  resolvePdfFrame?: (relativePath: string, record?: 'legacy' | 'page', later?: boolean) => Promise<{ frame: 'legacy' | 'page'; marked: boolean }>
  /** `known`: the text of the file these pages come from, null for none; what the file has gained since stays. The answer is the text of the file when that is not `source`. */
  writePdfSidePages?: (relativePath: string, source: string, known?: string | null, of?: { inkBase?: string; late?: boolean }) => Promise<boolean | string>
  readNotePageStats?: (relativePath: string) => Promise<unknown>
  /** Which file a PDF note has now; other words once that file was replaced or rewritten. */
  notePdfFile?: (relativePath: string) => Promise<string>
  /** Account statistics files of the vault (`.fanotes/stats/<device>.json`), desktop only. */
  readAccountStats?: () => Promise<Array<{ device: string; text: string; unreadable?: boolean }>>
  writeAccountStats?: (device: string, text: string) => Promise<boolean>
  readNotePaperStyle?: (relativePath: string) => Promise<PaperStyle | null>
  setNotePaperStyle?: (relativePath: string, paperStyle: PaperStyle) => Promise<PaperStyle>
  readNoteLinks?: (relativePath: string) => Promise<NoteLinkRecord[]>
  /** `base`: the list before the change. Only the change is written, entries the window never saw stay. Without it nothing is removed. Resolves to the stored list. */
  writeNoteLinks?: (relativePath: string, links: NoteLinkRecord[], base?: readonly NoteLinkRecord[]) => Promise<NoteLinkRecord[]>
  readNoteBackups?: (relativePath: string) => Promise<NoteBackupSnapshot[]>
  /** Backups of one note without their text (id, time, label, length). Null when the note has none. */
  readNoteBackupSummary?: (relativePath: string) => Promise<NoteBackupSummary | null>
  /** `base` as for the links. */
  writeNoteBackups?: (relativePath: string, backups: NoteBackupSnapshot[], base?: readonly NoteBackupSnapshot[]) => Promise<NoteBackupSnapshot[]>
  writeNoteTextFields?: (relativePath: string, fields: NoteTextField[]) => Promise<NoteTextField[]>
  /**
   * Merges one window's text box changes into the boxes on disk right now (see `electron/noteTextFieldMerge.mjs`)
   * and returns the stored boxes. Without changes it only reads them; `null` means the note has no companion yet.
   * Hosts without it omit the option and the app replaces the whole list with `writeNoteTextFields`.
   */
  mergeNoteTextFields?: (relativePath: string, ops: NoteTextFieldOps<NoteTextField>) => Promise<NoteTextField[] | null>
  writeNoteAnnotations?: (relativePath: string, list: NoteAnnotation[], base?: readonly NoteAnnotation[]) => Promise<NoteAnnotation[]>
  /**
   * Ink, page stats, links, paper style, backups, and text fields from one companion parse. `whole` (desktop): handwriting that is
   * there but cannot be read rejects instead of being left out.
   */
  readNoteCompanion?: (relativePath: string, whole?: boolean) => Promise<{
    ink: DrawingLibraryDocument | null
    pageStats: unknown
    paperStyle: PaperStyle | null
    noteLinks: NoteLinkRecord[]
    noteBackups: NoteBackupSnapshot[]
    textFields?: NoteTextField[]
    annotations?: NoteAnnotation[]
  } | null>
  readSubjectBooks?: () => Promise<SubjectBookRecord[]>
  writeSubjectBooks?: (books: SubjectBookRecord[]) => Promise<SubjectBookRecord[]>
  /** `.fanotes/toolbar.json`: toolbar profiles and folder assignments (desktop only; see src/lib/toolbar/profiles.ts). */
  readToolbarProfiles?: () => Promise<unknown>
  writeToolbarProfiles?: (document: unknown) => Promise<unknown>
  /** `.fanotes/schulnetz/subjects.json`: school subject ↔ note folder, shared with Kanti+ (desktop only; src/lib/schulnetz/subjects.ts). */
  readSchoolSubjects?: () => Promise<unknown>
  /** Writes the given entries (by subject key); the file's other entries stay. */
  writeSchoolSubjects?: (entries: Record<string, unknown>) => Promise<unknown>
  importSubjectBook?: (subjectPath: string) => Promise<CreateResult | null>
  openSubjectBookPopout?: (relativePath: string) => Promise<{ open: boolean; bookPath?: string }>
  closeSubjectBookPopout?: () => Promise<{ open: boolean }>
  onSubjectBookPopoutClosed?: (callback: () => void) => () => void
  importWorksheet: () => Promise<WorksheetDocument | null>
  importWorksheetFromData?: (payload: { name: string; mimeType: string; bytes: Uint8Array }) => Promise<WorksheetDocument>
  importPdfNote: (parentPath?: string) => Promise<CreateResult | null>
  /** Desktop: native multi-select dialog; copies PDFs, notes, pictures and Office files into the vault (null when cancelled). */
  importFiles?: (parentPath?: string) => Promise<ImportFilesOutcome | null>
  /** Desktop only: asks for one PDF and returns its bytes (the page dialog comes before anything is stored). */
  pickPdfToInsert?: () => Promise<{ name: string; bytes: Uint8Array } | null>
  /** Desktop only: swaps a PDF note's PDF for the same PDF with pages appended; refuses when the file changed since `expectedSha256`. */
  appendPdfNoteBytes?: (payload: { relativePath: string; expectedSha256: string; bytes: Uint8Array }) => Promise<{ sha256: string; backupId: string; size: number }>
  /** Desktop only: takes an append back while the PDF is still exactly its result. */
  restorePdfNoteBytes?: (payload: { relativePath: string; backupId: string; expectedSha256: string }) => Promise<{ sha256: string }>
  /** Desktop only: Word/PowerPoint file in the vault -> PDF note next to it (reuses an earlier conversion). `lookupOnly` never converts and resolves null when there is no PDF note yet. */
  /** Word, PowerPoint and picture files. For a picture the renderer builds the PDF and passes it as `pdf`. */
  importOfficeDocument?: (relativePath: string, options?: { reconvert?: boolean; lookupOnly?: boolean; pdf?: Uint8Array }) => Promise<OfficeImportResult>
  readOfficeSource?: (pdfRelativePath: string) => Promise<OfficeSourceStatus | null>
  /** Saves edited PDF bytes (page subset / new order) as a new PDF note. Desktop only. */
  importDroppedFile?: (payload: { name: string; bytes: Uint8Array; parentPath?: string }) => Promise<{ relativePath: string; kind: 'pdf' | 'note' | 'office' | 'html' }>
  /** Desktop only: Markdown files outside the vault, edited in place. `path` is the tab's virtual path (src/lib/externalNote.ts). */
  externalFile?: {
    describe: (path: string) => Promise<{ name: string; directory: string; path: string }>
    changed: (path: string) => Promise<boolean>
    reveal: (path: string) => Promise<boolean>
    write: (path: string, content: string, options?: { overwrite?: boolean; recreate?: boolean }) => Promise<{ modifiedAt: string }>
    readAsset: (path: string, source: string) => Promise<string>
    resolveLink: (path: string, href: string) => Promise<string>
    keepCopy: (path: string, content: string) => Promise<{ path: string }>
  }
  /** Desktop only: "FaNotes als Standard für Markdown-Dateien" (Linux: xdg-mime default; Windows: the system's default apps page). */
  markdownDefault?: {
    status: () => Promise<{ supported: boolean; platform: string; isDefault: boolean }>
    set: () => Promise<{ ok: boolean; kind: 'set' | 'settings' | 'unsupported' | 'error' }>
  }
  /** Desktop only: web pages in the vault (read-only view, "Als Notiz übernehmen"); see src/lib/htmlFile.ts. */
  htmlFile?: {
    read: (relativePath: string) => Promise<string>
    readStylesheet: (relativePath: string) => Promise<string>
    fetchRemote: (items: Array<{ url: string; kind: 'image' | 'css' }>) => Promise<Array<{ url: string; ok: boolean; dataUrl?: string; css?: string }>>
    storeImage: (source: { path: string } | { dataUrl: string }) => Promise<{ relativePath: string }>
  }
  createPdfNoteFromBytes?: (payload: { bytes: Uint8Array; name: string; parentPath?: string }) => Promise<CreateResult>
  /** Asks for a OneNote file, converts it and returns the page tree to choose from (null when cancelled). */
  importOneNote: () => Promise<OneNoteScan | null>
  importOneNotePages: (request: { sessionId: string; pageIds: string[]; destination: string; sectionFolders: boolean }) => Promise<OneNoteImportResult>
  cancelOneNoteImport: (sessionId: string) => Promise<{ cancelled: boolean }>
  closeOneNote: (sessionId: string) => Promise<{ closed: boolean }>
  onOneNoteProgress: (callback: (progress: OneNoteImportProgress) => void) => () => void
  readWorksheet: (id: string) => Promise<WorksheetDocument>
  /** The verified, policy-guarded OneNote page of a worksheet, for a sandboxed srcdoc frame. */
  readWorksheetHtml: (id: string) => Promise<string>
  saveWorksheet: (document: WorksheetDocument) => Promise<WorksheetDocument>
  deleteWorksheet: (id: string) => Promise<{ id: string }>
  /** Desktop only: journal of pictures removed with an undo toast (add / remove an id, sweep leftovers at start). */
  worksheetJournal?: (request: { op: 'add' | 'remove'; id: string; notePath: string } | { op: 'sweep' }) => Promise<{ count: number; deleted?: string[] }>
  /** Desktop only: every readable saved text of the task list or the calendar, newest first (both names of the file). */
  managedNoteVersions?: (relativePath: string) => Promise<Array<{ createdAt: string; content: string }>>
  /** `archive` (desktop): with the versions of the note's `.fanote` file. */
  listNoteHistory?: (relativePath: string, options?: { archive?: boolean }) => Promise<NoteHistorySnapshot[]>
  /** Desktop only: keeps the note's current state (text and handwriting) as a history entry before a restore replaces it. */
  keepNoteHistoryPoint?: (relativePath: string) => Promise<boolean>
  readNoteHistory?: (relativePath: string, snapshotId: string) => Promise<NoteHistoryVersion>
  /** Desktop only. */
  listOtherNoteHistories?: () => Promise<OtherNoteHistory[]>
  /** Desktop only: a kept version as a new note, with its handwriting, pictures and PDF. */
  copyNoteHistory?: (relativePath: string, snapshotId: string, createdAt: string) => Promise<{ relativePath: string }>
  /** Desktop only: what the stores beside the notes take on the disk, and what of it may go by a click. */
  storageUse?: () => Promise<StorageRow[]>
  /** Desktop only: deletes what `storageUse` offered for this store (`before` from its row). */
  freeStorage?: (id: StorageRow['id'], before?: number) => Promise<{ bytes: number }>
  /** Desktop only: puts back pictures the version shows and the note has lost. */
  restoreNoteHistoryFiles?: (relativePath: string, snapshotId: string) => Promise<number>
  exportNotePdf?: () => Promise<{ filePath: string } | null>
  /** Desktop only: prints a self-contained note HTML page to PDF bytes from a hidden window. */
  renderNoteHtmlToPdf?: (payload: { id: string; html: string; title: string; pageSize: 'A4' | 'Letter'; landscape?: boolean; margins: { top: number; bottom: number; left: number; right: number }; pageNumbers: boolean }) => Promise<Uint8Array>
  cancelNoteHtmlToPdf?: (id: string) => Promise<void>
  lmStudioListModels: (baseUrl: string, apiToken?: string) => Promise<LmStudioModel[]>
  lmStudioTransform: (payload: {
    baseUrl: string
    apiToken?: string
    model: string
    title: string
    relativePath: string
    markdown: string
    actions: LmStudioAction[]
    instruction: string
    vaultNotes: Array<{ title: string; relativePath: string }>
  }) => Promise<LmStudioTransformResult>
  aiListModels: (connection: AiConnection) => Promise<AiModel[]>
  aiTransform: (payload: {
    connection: AiConnection
    title: string
    relativePath: string
    markdown: string
    actions: LmStudioAction[]
    instruction: string
    vaultNotes: Array<{ title: string; relativePath: string }>
    requestId?: string
  }) => Promise<AiTransformResult>
  aiAsk?: (payload: AiAskPayload) => Promise<AiAskResult>
  /** Connection test with a precise state (bad key, no credit, rate limit, server down, no model loaded ...). Desktop only. */
  aiTest?: (connection: AiConnection) => Promise<AiTestResult>
  /** Provider-independent chat; streams through `onAiStream` when `requestId` is set. Desktop only. */
  aiChat?: (request: AiChatRequest) => Promise<AiChatResult>
  /** Cancels a running aiChat / aiAsk / aiTransform with that `requestId`. */
  aiCancel?: (requestId: string) => Promise<void>
  onAiStream?: (callback: (event: AiStreamEvent) => void) => () => void
  /** Static capabilities of a provider. */
  aiCapabilities?: (provider: AiProviderId) => Promise<AiCapabilities>
  /** Subscription CLI (Claude Code, Codex, Gemini CLI): state, or its own login in a terminal window. Desktop only. */
  aiCli?: (request: { action: 'status' | 'login'; provider: AiProviderId }) => Promise<AiCliState | { started: boolean; reason?: string }>
  grokBuild: (request: {
    action: 'start' | 'status' | 'take' | 'cancel' | 'refresh'
    refreshToken?: string
    accessToken?: string
    expiresAt?: number
  }) => Promise<{
    status?: 'idle' | 'pending' | 'ready' | 'error'
    error?: string
    userCode?: string
    verificationUri?: string
    verificationUriComplete?: string
    expiresIn?: number
    accessToken?: string
    refreshToken?: string
    expiresAt?: number
    rotated?: boolean
  } | null>
  /** Local MCP server (Electron only): connection info for Settings → MCP-Server. */
  mcpLocal?: {
    (request: { action: 'info' | 'regenerate' }): Promise<LocalMcpInfo>
    (request: { action: 'reveal' }): Promise<{ token: string }>
  }
  /** `protectedShares`: the share list in it is only a part, the rest cannot be read yet (a locked keyring). */
  loadSecureSettings?: () => Promise<Partial<AppSettings> & { protectedShares?: boolean }>
  /** Desktop: false when there is no system keyring, so that API keys are stored readable (only for this user). */
  secretsEncrypted?: () => Promise<boolean>
  saveSettings: (settings: AppSettings, options?: { clearProtectedSecrets?: boolean }) => Promise<AppSettings>
  getServerBackupState?: () => Promise<ServerBackupState>
  enableServerBackup?: (enrollmentCode: string) => Promise<ServerBackupState>
  connectServerBackup?: (recoveryCode: string) => Promise<ServerBackupState>
  syncServerBackup?: () => Promise<ServerBackupState>
  restoreServerBackup?: () => Promise<ServerBackupState>
  deleteServerBackup?: () => Promise<ServerBackupState>
  resetAppData: () => Promise<{ restarting: boolean }>
  getUpdateState: () => Promise<UpdateState>
  checkForUpdates: () => Promise<UpdateState>
  downloadUpdate: () => Promise<UpdateState>
  installUpdate: () => Promise<UpdateState>
  /** Desktop only: install the verified update when FaNotes closes, even with automatic installs off. */
  installUpdateOnQuit?: (requested?: boolean) => Promise<UpdateState>
  onUpdateState: (callback: (state: UpdateState) => void) => () => void
  revealInFolder: (relativePath: string) => Promise<void>
  /** Desktop: a vault file FaNotes cannot show, in its default app; a type that could run code is only shown in its folder. */
  openOutside?: (relativePath: string) => Promise<'opened' | 'revealed'>
  /** Desktop only: extracts a read-only copy of a .fanote note and opens the folder ("Inhalt anzeigen"). */
  showFanoteContents?: (relativePath: string) => Promise<void>
  /** Desktop only: packs the open working copy of a `.fanote` (its vault path), so the archive holds every saved edit. */
  flushFanoteArchive?: (archivePath: string) => Promise<{ written: boolean }>
  /** Desktop only: the notes in tabs (note paths), so that another note never takes their place unseen. */
  reportWindowNotes?: (notes: { open: string[] }) => Promise<void>
  /** Desktop only: another note took the place of an open one. Its working copy waits for `takeReplacedNote` (lib/replacedNote.ts). */
  onNoteReplaced?: (callback: (note: { archivePath: string; notePath: string }) => void) => () => void
  /** Keeps what the working copy of the old note has as `copyPath` (when it was edited), then the path is the new note. `taken` false: nothing changed. `current`: nothing waits any more. */
  takeReplacedNote?: (archivePath: string) => Promise<{ taken: boolean; current?: boolean; notePath?: string | null; copyPath?: string }>
  /** The window has nothing of the old note any more: from here on its saves mean the new one. */
  showsReplacedNote?: (archivePath: string) => Promise<void>
  openExternal: (url: string) => Promise<void>
  /** Desktop only: Kanti+ routes of the FaNotes account (`/status`, `/snapshot`), fetched by the main process; null when unavailable. */
  schoolFetch?: (route: '/status' | '/snapshot', headers: Record<string, string>) => Promise<unknown | null>
  /** Desktop only: shows a native notification; a click comes back through onSchoolOpen. */
  schoolNotify?: (payload: { title: string, body: string, target: string, tag?: string }) => Promise<boolean>
  onSchoolOpen?: (callback: (target: string) => void) => () => void
  onBeforeClose: (callback: (request?: CloseRequest) => void) => () => void
  /** `kept`: the window closes with unsaved work, which stays in the profile for the next start. */
  confirmClose: (options?: { kept?: boolean }) => void
  cancelClose: () => void
  requestClose: () => void
  /** Desktop only: something remembered in localStorage may have changed; the main process writes it to disk soon. */
  rememberedWritten?: () => void
  /** Desktop only: work that could not be saved when the window closed (electron/unsaved-work.cjs). */
  unsaved?: {
    /** After the window saved everything it has: packs open .fanote notes; null when that is on disk too. */
    check: () => Promise<UnsavedSummary | null>
    /** Stores what could not be saved and describes it for the dialog; null when nobody is to be asked. */
    report: (report: UnsavedReport) => Promise<UnsavedSummary | null>
    /** Stores one page of handwriting now (null: it is saved). True: it is on this device and comes back at the next start. */
    keep: (key: string, page: Record<string, unknown> | { side: UnsavedSidePages } | null) => Promise<boolean>
    /** Writes the work as files into a folder the user picks (`ids`: stored batches); null when cancelled. */
    exportCopy: (ids?: string[]) => Promise<{ directory: string } | null>
    list: () => Promise<UnsavedBatch[]>
    restore: (ids: string[]) => Promise<UnsavedRestoreResult>
    discard: (request: { ids: string[] } | { keys: string[] }) => Promise<boolean>
  }
  /** Desktop only: run a native edit command on the focused text, like Ctrl+X, Ctrl+C or Ctrl+V. */
  editCommand?: (command: 'cut' | 'copy' | 'paste') => Promise<void>
  /** Desktop only: step the whole interface zoom (remembered across restarts). Resolves to the new factor. */
  uiZoom?: (action: 'in' | 'out' | 'reset') => Promise<number>
  /** Desktop only: names of the connected drawing tablets and pens (Linux input devices, Windows PnP). */
  tabletDetect?: () => Promise<{ names: string[] }>
  /** Linux desktop only: X11 or native Wayland. The choice applies at the next start (electron/display-mode.cjs). */
  getDisplayMode?: () => Promise<DisplayModeState>
  setDisplayMode?: (mode: DisplayModeChoice) => Promise<DisplayModeState>
  onSheetZoom?: (callback: (direction: 'in' | 'out') => void) => () => void
  captureWindow?: () => Promise<string>
  /** Desktop only: a lossless PNG of one rectangle of the window (CSS px), for the tab snapshots. */
  captureRect?: (rect: { x: number; y: number; width: number; height: number }) => Promise<{ png: Uint8Array; width: number; height: number } | null>
  /** Desktop (Linux) only: the "Desktop (Hyprland)" palette. `onChange` fires when the source files change. */
  desktopTheme?: {
    get: () => Promise<DesktopThemeState>
    onChange: (callback: (state: DesktopThemeState) => void) => () => void
  }
  /** Desktop only: puts the window in (or out of) fullscreen and resolves to the new state. */
  setFullscreen?: (on: boolean) => Promise<boolean>
  onFullscreenChange?: (callback: (on: boolean) => void) => () => void
  /** PDFium bitmap for one camera window. Absent in the browser; pdf.js paints instead. */
  renderPdfPage?: (request: PdfiumRasterRequest) => Promise<PdfiumRasterResult>
  addons?: AddonsHostApi
  sync?: SyncHostApi
  /** Desktop only: conversion of the vault to .fanote and back (docs/FANOTE_FORMAT.md 11). */
  fanoteConvert?: FanoteConvertHostApi
  /** The importer for old-format notes (electron/fanote-import.cjs). */
  fanoteImport?: FanoteImportHostApi
  /** An editable share opened from fanotes://share/<id>. Missing until the desktop build that registers the protocol. */
  /** Files added, changed or removed outside FaNotes. Desktop only. `imported`: written by the import of old notes.
   * `importHint`: a physical import candidate was added; internal paths are deliberately not sent. Existing-file
   * changes/autosaves do not set it; a first creation can set it once. */
  onVaultChanged?: (callback: (change: { added: string[]; removed: string[]; changed: string[]; truncated?: boolean; imported?: string[]; importHint?: boolean }) => void) => () => void
  /** Desktop: a .fanote archive was written (packed, `reason` says why); sync should look at the vault. */
  onFanoteArchiveWritten?: (callback: (change: { archivePath: string; reason?: string }) => void) => () => void
  /** Desktop: handwriting, text boxes, highlights, pages beside a PDF or a worksheet were saved, in whichever window. */
  onNoteLayerSaved?: (callback: (path?: string) => void) => () => void
  /** Desktop: notes and PDFs in windows of their own. */
  notePopout?: import('./lib/notePopout').NotePopoutApi
  /** Desktop: the main process asks for preview.pdf of a .fanote note (logical path); answer with fanotePreviewResult. */
  onFanotePreviewRequest?: (callback: (request: FanotePreviewRequest) => void) => () => void
  /** The request reached this window (before its render is queued). */
  fanotePreviewAck?: (requestId: number) => Promise<boolean>
  fanotePreviewResult?: (requestId: number, bytes: Uint8Array | null) => Promise<boolean>
  onShareOpen?: (callback: (id: string) => void) => () => void
  /** Desktop only: the share id a fanotes://share/<id> link started FaNotes with, once ('' when none). */
  takePendingShareOpen?: () => Promise<string>
  /** A fanotes://open link or search-index file asked for this note (vault-relative path, already checked by the main process). */
  onNoteOpen?: (callback: (paths: string[] | string) => void) => () => void
  takePendingNoteOpen?: () => Promise<string[]>
  /** Desktop only: asks for one or several .fanote files; each opens in its own tab. Resolves to the number chosen. */
  /** "Notiz einfügen": another note's content into the open one (desktop). */
  noteInsert?: import('./lib/noteInsert/api').NoteInsertApi
  pickFanoteFiles?: () => Promise<number>
  /** Desktop only: opens dropped .fanote files (File objects of a drop), each in its own tab. */
  openFanoteFiles?: (files: File[]) => Promise<number>
  syncOsSearch?: (payload: OsSearchPayload) => Promise<{ changed: number; total: number; off?: boolean; deferred?: string[]; failed?: string[] }>
  setupOsSearch?: () => Promise<OsSearchSetupResult>
  getOsSearchStatus?: () => Promise<OsSearchStatus>
  platform: string
  /** Desktop: FANOTES_FANOTE_FORMAT=1 turns the .fanote format on without the setting. */
  fanoteFormatForced?: boolean
}

/**
 * Backend for the add-on store: registry downloads (GitHub only, allow-listed
 * in the main process) and the per-add-on file/data storage outside the vault.
 * Records are opaque JSON here; src/lib/addons/runtime.ts owns their shape.
 */
/** One file as the sync engine sees the vault: path relative to the vault root with forward slashes, size and modification time (0 when unknown). */
export type SyncScanEntry = { path: string; size: number; mtimeMs: number; /** Status-change time: moves even when an external tool restores the modification time. Optional (web build). */ ctimeMs?: number; /** Only in a `complete` scan: listed, but it could not be looked at; `gone`: it went a moment later. A folder stands for everything in it. */ unexamined?: 'gone' | 'closed' }

/**
 * What the host (Electron main or the browser vault) gives the sync engine:
 * a raw view of every file in the vault – including the hidden `.fanotes/`
 * folder and `.famd` companions the tree hides – plus a place for the
 * engine's own state and for the account secrets (safeStorage on desktop).
 */
export type SyncHostApi = {
  /** Stable id of the current vault so that state is kept per vault. */
  vaultId: () => Promise<string>
  /** The file operations take the vault id the caller started with; the desktop host refuses them once the vault root changed. */
  /** `complete`: rejects also when a single file could not be looked at or the folder changed meanwhile, so what is not listed is not there. */
  scan: (expectedVaultId?: string, complete?: boolean) => Promise<SyncScanEntry[]>
  read: (path: string, expectedVaultId?: string) => Promise<Uint8Array>
  /**
   * `expect` makes the write a compare-and-swap inside the host's write queue: the file must still hold bytes with this
   * SHA-256 (`null`: the file must not exist). Otherwise nothing is written and the error message starts with `SYNC_STALE`.
   */
  write: (path: string, bytes: Uint8Array, mtimeMs: number, expectedVaultId?: string, expect?: { sha256: string | null }) => Promise<SyncScanEntry>
  /** `expect` as for `write`: the file must still hold bytes with this SHA-256, else nothing is removed and the error starts with `SYNC_STALE`. */
  remove: (path: string, expectedVaultId?: string, expect?: { sha256: string | null }) => Promise<void>
  /**
   * Folders whose files cannot be reached right now (a linked folder on an unplugged drive). What is missing under
   * them is not gone: nothing there is restored, deleted or written until they are back. Desktop only.
   */
  unavailable?: (expectedVaultId?: string) => Promise<string[]>
  /**
   * Size and modification time of one file (as `scan` reports them), or null when it is gone. A chunked upload checks
   * it between chunks, so a file changed meanwhile is not committed in its old form. Optional.
   */
  stat?: (path: string, expectedVaultId?: string) => Promise<{ size: number; mtimeMs: number } | null>
  /** Tells the vault folder itself from another one (kept when it is renamed or moved, new for a copy); empty when the file system gives none. Desktop only. */
  vaultMark?: (expectedVaultId?: string) => Promise<string>
  /** True when a kept state other than `exceptId` has `name` as a key: a share that was synced in another vault as well. Desktop only. */
  otherStateNames?: (name: string, exceptId: string) => Promise<boolean>
  /** The files still on their way whose name a PDF and a text note share: until they came, nobody says whose `X.famd` is. The whole list each time. */
  arriving?: (paths: string[], vaultId: string) => Promise<void>
  readState: (vaultId: string) => Promise<string | null>
  writeState: (vaultId: string, json: string | null) => Promise<void>
  /** `slot` names a separate secret file ('device-keys'); the default slot holds the account session. */
  readSecrets: (slot?: string) => Promise<string | null>
  writeSecrets: (json: string | null, slot?: string) => Promise<void>
  /** True when secrets are protected by the OS keychain (Electron). Accounts without a password need this. */
  secretsProtected?: boolean
}

export type FanoteBackupInfo = {
  id: string
  createdAt: string | null
  device: string | null
  notes: number | null
  files: number
  bytes: number
  ageDays: number
  /** 90 days old or more: Settings offers to delete it (never deleted silently). */
  offerDelete: boolean
  reverted: boolean
  inProgress: boolean
  /** A run of this device that can be restored from this backup (false for an undo's or another folder). */
  revertible?: boolean
  /** Of an import: versions beside their note as "Konflikt" that are still there (vault paths), and removed old copies. */
  conflicts?: string[]
  duplicates?: number
}
export type FanoteConvertStatus = {
  enabled: boolean
  phase: 'none' | 'running' | 'finished' | 'reverted'
  migrationId: string | null
  total: number
  done: number
  failed: number
  pending: number
  backups: FanoteBackupInfo[]
  /** An undo started and did not finish: no automatic run converts again. */
  revertPending?: boolean
  /** Conversion runs that are not converted back yet. */
  runsToRevert?: number
  /** Handwriting and side pages of a note that is not converted, put beside it because another file is at their place. */
  apart?: Array<{ note: string; path: string }>
  /** Handwriting and side pages (`path`) of a note that were in the backup only, where the file is gone or damaged. */
  lost?: Array<{ note: string; path: string; backup: string }>
}
export type FanoteBatchResult = {
  migrationId: string | null
  total: number
  done: number
  failed: number
  pending: number
  finished: boolean
  converted: number
  deferred: number
  stopped: boolean
  empty: boolean
  /** Vault paths this batch removed (legacy files, archives moved into the backup): marked deleted for sync. */
  removedPaths?: string[]
  skipped?: Array<{ path: string; reason: string; bytes?: number }>
}
/** Shared roots to leave alone, the sync server's per-file limit, and whether the user started the run. */
export type FanoteRunOptions = { exclude?: string[]; maxArchiveBytes?: number; explicit?: boolean; /** Notes the window has open. */ open?: string[]; /** Old list files that cannot be united with their archive (looseLists.ts), path -> SHA-256: only these become a copy of their own. */ listCopies?: Record<string, string> }
export type FanoteRevertResult = { migrationId: string; restored: number; rewritten: number; gone?: string[]; /** Of `gone`: notes whose folder is not there. */ goneFolders?: number; failed: Array<{ path: string; error: string; /** The folder that is not there. Asked again, its notes count as gone. */ folder?: string }>; total: number; removedPaths?: string[]; stopped?: boolean; /** Whole-vault undo: archives still in the vault afterwards (the server's `done` waits for none). */ remainingArchives?: string[] }
export type FanoteConvertError = { error: { code: string; message: string; needed?: number; free?: number } }
/** `archives`: new notes may be .fanote (a local vault, or the account is converted); never under `excluded` roots or "Mit mir geteilt/". */
export type FanoteNewNotePolicy = { archives: boolean; excluded: string[]; /** The server could not be asked: main keeps the policy it has. */ unknown?: boolean }
export type FanoteConvertHostApi = {
  status: () => Promise<FanoteConvertStatus | FanoteConvertError>
  /** `limit: 0` only plans (journal, backup folder) and reports the total. */
  batch: (options?: { limit?: number; stragglers?: boolean } & FanoteRunOptions) => Promise<FanoteBatchResult | FanoteConvertError>
  stragglers: (options?: FanoteRunOptions) => Promise<{ converted: number; /** Of `converted`, legacy copies of notes whose archive existed already. */ duplicates?: number; skipped?: string; removedPaths?: string[] } | FanoteConvertError>
  /** Before the claim: what would be converted and whether there is room (throws no-space as an error result). */
  preflight?: (options?: FanoteRunOptions) => Promise<{ total: number; bytes: number; needed: number; free: number | null; tooLarge: Array<{ path: string; bytes: number }> } | FanoteConvertError>
  /** Moves `Hausaufgaben.md` or `Kalender.md` beside its archive into the backup folder, when it still has these bytes. */
  setAsideList?: (path: string, sha256: string) => Promise<{ moved: boolean } | FanoteConvertError>
  /** Of `paths`, the legacy files a conversion removed (still absent). */
  removed?: (paths: string[]) => Promise<{ paths: string[] } | FanoteConvertError>
  /** `allArchives`: the account-level undo also converts back archives no run of this device wrote (review 2, H2). */
  revert: (migrationId?: string | null, options?: { allArchives?: boolean }) => Promise<FanoteRevertResult | FanoteConvertError>
  /** The .fanote archives in the vault now. */
  archives?: () => Promise<{ paths: string[] } | FanoteConvertError>
  /** Whether new notes may be archives (review 2, H1): main creates legacy notes unless told otherwise. */
  setNewNotePolicy?: (policy: FanoteNewNotePolicy) => Promise<{ ok: true } | FanoteConvertError>
  backups: () => Promise<FanoteBackupInfo[] | FanoteConvertError>
  deleteBackup: (id: string) => Promise<{ deleted: string } | FanoteConvertError>
  exportLegacy: (archivePath: string) => Promise<{ canceled: true } | { directory: string; written: string[]; skipped: string[] } | FanoteConvertError>
}

/** What a note or PDF may do with the `.famd` of its name. `says`: why nothing can be written there, null when it can. */
export type FamdOwnerInfo = {
  outcome: 'note' | 'pdf' | 'pdf-not-here' | 'unclear' | 'contradiction' | 'pending-claimed' | 'newer' | 'damaged' | 'unreadable'
  says: 'maybe-hidden' | 'name-taken' | 'pdf-has-name' | 'note-has-name' | 'pdf-not-here' | 'damaged' | 'newer' | 'unreadable' | null
  /** The handwriting goes along with this note or PDF (sharing, duplicating). */
  withFamd: boolean
  /** The PDF of the name, when it is here: the one the button gives its own name. */
  pdfPath: string | null
  /** Only because the sync is still bringing a file of the name: another answer follows by itself. */
  waits?: true
}

/** An old-format note that stays as it is, and why. */
export type FanoteImportLeft = { path: string; reason: 'damaged' | 'empty' | 'incomplete' | 'unreadable' | 'too-large' | 'read-only' | 'unsupported-name' | 'no-name' | 'failed' | 'busy' | 'changed' | 'locked' | 'offline' | 'converted-back' | 'unclear' | 'same-name' }
export type FanoteImportResult = {
  imported: number
  /** Of `imported`, those that stand beside their note as a "Konflikt" archive. */
  conflicts: number
  /** Old files an archive held already: only removed, nothing new. */
  duplicates: number
  /** Notes that got another name, by the path the app knows them by. */
  renamed: Array<{ from: string; to: string }>
  /** Archives that have the path of a removed old file now: an open note is read again. */
  reread: string[]
  left: FanoteImportLeft[]
  more: boolean
  /** Vault paths this call removed: marked deleted for the sync before its next cycle. */
  removedPaths: string[]
  backup: string | null
}
type FanoteImportRefusal = { waiting: 'conversion-open' | 'other-vault' | 'disabled' } | { error: FanoteConvertError['error']; partial?: FanoteImportResult }
export type FanoteImportHostApi = {
  /** `exclude`: the vault paths in a share. `vault`: the id the answer is for. Required: without them nothing is imported. */
  pending: (options: { exclude: string[]; vault: string }) => Promise<{ notes: number; stamp: string; unfinished: boolean } | FanoteImportRefusal>
  run: (options: { exclude: string[]; vault: string; synced: boolean; maxArchiveBytes?: number; explicit?: boolean; limit?: number; listCopies?: Record<string, string> }) => Promise<FanoteImportResult | FanoteImportRefusal>
  removed: (paths: string[], vault: string) => Promise<{ paths: string[] } | FanoteImportRefusal>
}

export type AddonsHostApi = {
  fetchText: (url: string) => Promise<string>
  list: () => Promise<unknown[]>
  save: (record: unknown) => Promise<void>
  remove: (id: string) => Promise<void>
  readFile: (id: string, name: string) => Promise<string | null>
  writeFiles: (id: string, files: Record<string, string>) => Promise<void>
  readData: (id: string) => Promise<string | null>
  writeData: (id: string, value: string) => Promise<void>
  /** Outbound https on behalf of an add-on with the "network" permission (Electron only; the web CSP is same-origin). */
  netFetch?: (url: string, init: { method: string; headers: Record<string, string>; body?: string; allowedHosts?: string[] }) => Promise<{ status: number; statusText: string; headers: Record<string, string>; body: string; url: string }>
}

declare global {
  interface Window {
    fanotes: FaNotesApi
  }
}

export type ImportFilesOutcome = {
  imported: Array<{ name: string; relativePath: string; kind: 'pdf' | 'note' | 'office' | 'image' | 'html' }>
  skipped: Array<{ name: string }>
  failed: Array<{ name: string; reason: string }>
  /** Number of .fanote files that were opened. */
  fanote: number
  /** OneNote files picked; the OneNote import dialog takes over. */
  onenote: string[]
}
