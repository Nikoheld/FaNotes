# FaNotes user surfaces

Inventory walked from the shipped UI entry points. Each row names a user-visible surface and the source that implements it. The check `scripts/check-user-surfaces.cjs` re-reads those files and fails if a listed needle disappears.

Command-palette action ids walked from `src/App.tsx`: `new-note`, `import-pdf-note`, `new-folder`, `new-subfolder`, `save`, `search`, `drawing`, `note-link`, `subject-book`, `worksheet`, `insert-pdf`, `insert-note`, `onenote-import`, `ai-assistant`, `ai-provider`, `ai-select-area`, `glyphenwerk`, `overview`, `homework`, `study`, `flashcards`, `flashcard-from-selection`, `flashcard-cloze`, `calendar`, `kanti-plus`, `export-note`, `history`, `open-fanote-files`, `quick-open`, `nav-back`, `nav-forward`, `reopen-tab`, `close-all-tabs`, `pop-out`, `split`, `split-swap`, `split-orientation`, `sidebar`, `inspector`, `settings`, `sync-now`, `sync-settings`, `addon-store`, `reveal`, `bug-report`, `new-story`, `import-story`, `text-field`, `work-requests`, `pdf-side-pages`, `pdf-form-fields`, `whats-new`, `pen-buttons`, `duplicate-note`, `move-note`, `quick-capture`, `copy-wiki-link`, `insert-date`, `insert-date-time`, `toggle-task`, `shortcuts`, `toggle-theme`, `ui-zoom-in`, `ui-zoom-out`, `ui-zoom-reset`, `quit`. Commands contributed by add-ons appear under `Add-on: <name>` and are prefixed `addon:` internally.

## Notes / vault

| Surface | Source | Needle |
| --- | --- | --- |
| Note tabs, dirty marker, close | `src/App.tsx` | `NoteTabButton` |
| Insert a note or `.fanote` file into the open note, drop choice | `src/components/InsertNoteDialog.tsx` | `Hier einfügen` |
| New note / folder | `src/App.tsx` | `id: 'new-note'` |
| File tree create / rename / trash / color | `src/components/FileTree.tsx` | `file-tree__menu-label">Erstellen` |
| Tag filter (#tag search) and note tags | `src/App.tsx` | `title="Schlagwörter"` |
| Tag parse / apply | `src/lib/noteTags.ts` | `export const applyNoteTags` |
| First-run subject folders | `src/components/FirstRunOnboarding.tsx` | `FirstRunOnboarding` |
| Vault overview | `src/components/VaultOverview.tsx` | `VaultOverview` |
| FAMD companion files | `src/lib/famd.ts` | `export const parseFamd` |
| Placed note Verlinkung | `src/lib/noteLink.ts` | `export const placeNewNoteLink` |
| Verlinkung overlay | `src/components/NoteLinkLayer.tsx` | `export function NoteLinkLayer` |
| Remove placed Verlinkung | `src/lib/noteLink.ts` | `export const removeNoteLink` |
| Zurück / Vorwärts through the visited-note history | `src/App.tsx` | `note-nav-back` |
| Visited-note history helpers | `src/lib/workspaceNav.ts` | `export const visitNote` |
| Split view: second pane, head, divider | `src/App.tsx` | `split-divider` |
| Note or PDF in its own window (palette, Ctrl+Shift+O, tab menu, "..." menu) | `src/App.tsx` | `id: 'pop-out'` |
| Note or PDF in its own window (sidebar menu) | `src/components/FileTree.tsx` | `onPopOut(path)` |
| The note window: title row, search, zoom, mark, edit, on top, back | `src/NotePopoutWindow.tsx` | `note-popout-bar` |
| Note window: size, place and "on top" per note | `electron/note-popouts.cjs` | `note-popout-on-top` |
| Split layout ratio / orientation helpers | `src/lib/workspaceNav.ts` | `export const clampSplitRatio` |
| Read-only ink in the second pane | `src/components/InkPreviewLayer.tsx` | `export function InkPreviewLayer` |
| Per-pane sheet camera (split zoom stays in its pane) | `src/lib/paperView.ts` | `export const createPaperViewStore` |
| Device-pixel-snapped split tracks | `src/lib/workspaceNav.ts` | `export const splitFirstPaneSize` |
| Second-pane ink re-rasters at the pane zoom | `src/components/InkPreviewLayer.tsx` | `PREVIEW_ZOOM_SETTLE_MS` |
| Tab shortcuts, pin, reorder, context menu | `src/App.tsx` | `tab-context-menu` |
| Reopen closed tab / tab order / workspace memory helpers | `src/lib/workspaceNav.ts` | `export const rememberClosedTab` |
| Quick switcher (Strg+O) | `src/components/CommandPalette.tsx` | `mode === 'notes'` |
| Fuzzy recent-first note ranking | `src/lib/workspaceNav.ts` | `export const rankSwitcherNotes` |
| Open note tabs fill the tab row | `src/App.tsx` | `tabs-scroll` |
| File tree keyboard navigation | `src/components/FileTree.tsx` | `event.key === 'Delete'` |
| Autocorrect while typing (space, punctuation, Enter; Backspace reverts) | `src/lib/spellingCorrections.ts` | `key: 'Backspace', run: revertAutocorrect` |
| Spelling suggestion menu (click / right-click / Strg+.) with Ignore and Add to dictionary | `src/lib/spellingCorrections.ts` | `cm-spelling-menu__learn` |
| Correction candidates, ranking and the autocorrect decision | `src/lib/spellingSuggest.ts` | `export const decideAutocorrect` |
| Autokorrektur setting | `src/components/SettingsModal.tsx` | `title="Autokorrektur"` |
| Lernzeit | `src/App.tsx` | `id: 'study'` |
| Karteikarten | `src/App.tsx` | `id: 'flashcards'` |
| Karteikarte aus Auswahl | `src/App.tsx` | `id: 'flashcard-from-selection'` |
| Lückenkarte aus Auswahl | `src/App.tsx` | `id: 'flashcard-cloze'` |
| Duplicate a note (text, ink, links, worksheets) | `src/App.tsx` | `id: 'duplicate-note'` |
| Move a note or folder to a searched folder (`Verschieben nach …`) | `src/App.tsx` | `id: 'move-note'` |
| Quick capture to the Inbox note (Ctrl+Shift+N) | `src/App.tsx` | `id: 'quick-capture'` |
| Duplicate name, wiki link, date stamp, recent notes | `src/lib/noteQoL.ts` | `export const duplicatePreferredStem` |
| Copy wiki link | `src/App.tsx` | `id: 'copy-wiki-link'` |
| Insert date | `src/App.tsx` | `id: 'insert-date'` |
| Insert date and time | `src/App.tsx` | `id: 'insert-date-time'` |
| Collapse or expand every folder | `src/components/FileTree.tsx` | `Alle Ordner einklappen` |
| Recent notes on the empty page | `src/App.tsx` | `placeholder-recent` |
| Note backup snapshots | `src/lib/noteBackup.ts` | `export const createNoteBackup` |
| Backup control policy | `src/lib/noteBackup.ts` | `export const noteBackupControlPolicy` |
| Backup top chrome | `src/App.tsx` | `note-backup-control` |
| Toggle the task on the current line | `src/App.tsx` | `id: 'toggle-task'` |
| Task line toggle | `src/lib/noteEveryday.ts` | `export const toggleTaskLine` |
| Notiz-Backup Experimentell | `src/components/SettingsModal.tsx` | `title="Notiz-Backup"` |
| Send Data Experimentell | `src/components/SettingsModal.tsx` | `title="Laufende Logs senden"` |
| Send Data policy | `src/lib/sendData.ts` | `export const sendDataPolicy` |
| Send Data payload | `src/lib/sendData.ts` | `export const buildSendDataPayload` |
| Send Data battery schedule | `src/lib/sendData.ts` | `export const decideSendDataTick` |
| Send Data server accept | `../fanotes-site/send-data-api.mjs` | `export const acceptSendDataPayload` |
| Subject PDF book attach | `src/lib/subjectBook.ts` | `export const attachSubjectBook` |
| Subject book view policy | `src/lib/subjectBook.ts` | `export const subjectBookViewPolicy` |
| Subject book last page | `src/lib/subjectBook.ts` | `export const recordSubjectBookPage` |
| Subject book notes | `src/lib/subjectBook.ts` | `export const persistSubjectBookNotes` |
| Book top chrome | `src/App.tsx` | `subject-book-control` |
| Book pane | `src/components/SubjectBookPane.tsx` | `export function SubjectBookPane` |
| Book pop-out window | `electron/main.cjs` | `openSubjectBookPopout` |
| Attach book in folder menu | `src/components/FileTree.tsx` | `Buch hinzufügen` |
| Desktop vault IPC | `electron/preload.cjs` | `createNote: 'fanotes:create-note'` |

## Paper / ink

| Surface | Source | Needle |
| --- | --- | --- |
| Drawing board / pen mode | `src/components/DrawingBoard.tsx` | `export const DrawingBoard` |
| Visible ink paint | `src/lib/inkStrokePaint.ts` | `export const drawInkStroke` |
| Markdown note Stift path | `src/lib/inkStrokePaint.ts` | `export const paintMarkdownNoteStiftStroke` |
| Markdown overlay size | `src/lib/pdfInkHit.ts` | `markdownNoteInkOverlaySize` |
| OneNote-like write page | `src/lib/noteCanvas.ts` | `export const growPageFromMark` |
| Split / window-width cut keeps typed text on paper | `src/lib/noteCanvas.ts` | `export const stayPutAfterColumnResize` |
| Overlay covers write page | `src/lib/noteCanvas.ts` | `export const inkOverlaySize` |
| Ink map and paint share the write page | `src/lib/noteCanvas.ts` | `export const markdownInkPageBox` |
| Page grows at every edge | `src/lib/noteCanvas.ts` | `export const growWriteOrigin` |
| Pen and tablet button bindings and 3D configurator | `src/components/PenBindingsDialog.tsx` | `export function PenBindingsDialog` |
| Paper layout | `src/lib/paperCanvas.ts` | `export const paperCanvasLayout` |
| Paper styles | `src/lib/paperStyles.ts` | `export const PAPER_STYLES` |
| Paper zoom / rotation | `src/lib/paperView.ts` | `export const clampViewZoom` |
| 500% zoom handwriting sharpness | `src/lib/paperGrow.ts` | `export const inkOverlayPixelSize` / `inkViewQualityZoom` |
| 500% zoom keep-vs-window | `src/lib/inkWindowPlan.ts` | `export const planInkWindow` |
| Ink slice in paper layout px (bottom of the sheet at zoom) | `src/lib/inkWindowPlan.ts` | `export const measureVisibleInkLayout` |
| Slice move copies the bitmap, paints one band | `src/components/DrawingBoard.tsx` | `const shiftInkWindowBitmap` |
| Lasso rotate handle (drag with detents, Alt free, arrow keys, typed angle) | `src/components/DrawingBoard.tsx` | `className="lw-selection-rotate"` |
| Lasso ±90° buttons, Ctrl+R / Ctrl+Shift+R | `src/components/DrawingBoard.tsx` | `const rotateSelectedInk` |
| Lasso rotation math (page aspect, clamp) | `src/lib/inkSelect.ts` | `export const planInkRotation` |
| Slice box + bitmap change in one pass (no jump frame) | `src/components/DrawingBoard.tsx` | `const planInkWindowNow` |
| Ink window CSS follows the paper | `src/lib/pdfInkHit.ts` | `export const inkWindowLayoutStyle` |
| Grow then redraw stays on paper | `src/components/DrawingBoard.tsx` | `drawFrameRef.current = null` |
| 500% zoom PDF page sharpness | `src/lib/pdfDocument.ts` | `export const paintBoxForPage` / `visiblePageCssWindow` |
| Zoom-in writing stay-put | `src/lib/paperView.ts` | `export const applyPaperZoomStayPut` |
| Fast paper-scroll text stay-put | `src/lib/paperCaretScroll.ts` | `export const lockPaperViewportScrollStayPut` |
| Pen-write text stay-put | `src/lib/noteCanvas.ts` | `export const markdownAndInkAfterMinEdgeGrow` |
| Long downward write stay-put | `src/lib/noteCanvas.ts` | `export const markdownAndInkAfterGrowSequence` |
| Corner write stay-put | `src/lib/noteCanvas.ts` | `export const paintedStayExtent` / `markdownAndInkAfterGrowSequence` |
| Corner grow ruling lattice | `src/lib/paperRuling.ts` | `originPad` |
| Paper grow while writing | `src/lib/noteCanvas.ts` | `export const growWriteExtent` |
| Finite extra-paper scroll | `src/lib/noteCanvas.ts` | `export const canvasScrollBounds` |
| Clamp pan to extra paper | `src/lib/noteCanvas.ts` | `export const clampCanvasScroll` |
| Paper ruling fill on the page | `src/lib/paperRuling.ts` | `export const paperRulingFillBox` |
| Ink pointer session (Wacom lift) | `src/lib/inkPointerSession.ts` | `shouldHardEndInkPointerSession` |
| Wheel / pen-up cleanup | `src/lib/inkPointerPolicy.ts` | `applyPenUpInkCleanup` |
| Scribble erase | `src/lib/scribbleErase.ts` | `detectScribbleErase` |
| Tool erase | `src/lib/toolErase.ts` | `applyToolErase` |
| Shape snap | `src/lib/shapeSnap.ts` | `strokeLooksLikeShape` |
| Drafting tools (ruler / set square / compass) | `src/lib/draftingTools.ts` | `millimetresAlongEdge` |
| Drafting guides UI | `src/components/DraftingGuides.tsx` | `DraftingGuides` |
| Collapsible handwriting sections (title band, infinite body, fold arrow) | `src/lib/inkSections.ts` | `export const collapseSection` |
| Section bands on the sheet + „Abschnitt“ tool in the pen toolbar | `src/components/DrawingBoard.tsx` | `lw-ink-section-toggle` |
| Text to handwriting | `src/lib/textToHandwriting.ts` | `synthesizeHandwriting` |
| Text-to-handwriting grows the page up to the write cap | `src/lib/textToHandwriting.ts` | `WRITE_CAP_HEIGHT` |
| Text-to-handwriting dialog (text, sliders, paste) | `src/components/TextToHandwritingDialog.tsx` | `data-tth-control="text"` |
| Dialog chrome on an inline pen board | `src/lib/overlayInteract.ts` | `DRAWING_MODAL_CHROME_SELECTOR` |
| Pen-only factory default | `src/defaults.ts` | `defaultSettingsForPlatform` |
| Hand gestures (pinch, two-finger pan, rotate, swipe) | `../src/lib/handGestures.ts` | `export const bindHandGestures` |

## Recognition

| Surface | Source | Needle |
| --- | --- | --- |
| GlyphenWerk workspace | `src/components/GlyphenWerkWorkspace.tsx` | `GlyphenWerkWorkspace` |
| GlyphenWerk teaching by lines | `src/components/HandwritingTeach.tsx` | `HandwritingTeach` |
| Optional AI reading of one handwriting line (conversion card) | `src/components/ConversionAiLine.tsx` | `export function ConversionAiLine` |
| GlyphenWerk bridge | `src/lib/glyphenWerkRecognitionBridge.ts` | `validatedGlyphenWerkTextPrefixHint` |
| Recognition mode | `src/lib/recognitionModeSelection.ts` | `recognitionModeSelection` |
| Desktop ink recognition | `src/lib/inkRecognition.ts` | `recognizeInk` |
| Ink line tokens | `src/lib/inkTokens.ts` | `inkRecognitionTokens` |
| Ink personalization | `src/lib/inkPersonalization.ts` | `fitInkPersonalStyle` |
| Ink personalization settings | `src/components/InkPersonalizationCard.tsx` | `InkPersonalizationCard` |
| Neural text recognition | `src/lib/neuralTextRecognition.ts` | `recognizeNeuralText` |
| Personalized recognition | `src/lib/personalizedTextRecognition.ts` | `fusePersonalizedTextRecognition` |
| Native OCR IPC | `electron/preload.cjs` | `recognizeInkLine` |
| Enhanced math model | `src/lib/enhancedMathRecognition.ts` | `renderEnhancedMathImage` |
| Formula rows of a page conversion | `src/lib/inkFormulaModel.ts` | `formulaChars` |
| Formula row model settings | `src/components/FormulaRowModelCard.tsx` | `FormulaRowModelCard` |
| Qwen vision | `src/lib/qwenVisionRecognition.ts` | `renderQwenVisionImage` |

## Math solver / corrector

| Surface | Source | Needle |
| --- | --- | --- |
| Math solver | `src/lib/mathSolver.ts` | `solveMathExpression` |
| Math solver input | `src/lib/mathSolverInput.ts` | `normalizeMathInput` |
| Math corrector | `src/lib/mathChecker.ts` | `checkMathSteps` |
| Math ink selection | `src/lib/mathInkSelection.ts` | `selectMathInkAtPoint` |

## Settings / AI

| Surface | Source | Needle |
| --- | --- | --- |
| Settings modal sections | `src/components/SettingsModal.tsx` | `id: 'appearance'` |
| Public note and folder share | `src/lib/sync/share.ts` | `export async function publishShare` |
| Share settings page | `src/components/ShareSettingsPage.tsx` | `data-share-stop` |
| Share settings destination | `src/components/SettingsModal.tsx` | `id: 'share'` |
| Browser share viewer | `public/share/share.js` | `share-note-title` |
| Public username and activity overview | `src/lib/sync/profile.ts` | `export async function claimUsername` |
| Public overview settings | `src/components/ProfileSettingsCard.tsx` | `id="settings-profile"` |
| Browser profile overview | `../fanotes-site/public/user/profile.js` | `profile-joined` |
| Blocked-update diagnosis | `src/components/SettingsModal.tsx` | `update-block-report` |
| Update download failure log | `electron/updater.cjs` | `download-failures.log` |
| Theme / zoom / updates / experimental | `src/components/SettingsModal.tsx` | `id: 'experimental'` |
| Remote Support session | `src/lib/remoteSupport.ts` | `startRemoteSupportSession` |
| Remote Support Experimentell row | `src/components/SettingsModal.tsx` | `title="Remote Support"` |
| Accessibility / advanced settings | `src/components/SettingsModal.tsx` | `id: 'accessibility'` |
| AI panel | `src/components/AiPanel.tsx` | `AiPanel` |
| AI area selection (frame over the page, sent as a picture) | `src/components/AreaSelectOverlay.tsx` | `AreaSelectOverlay` |
| AI provider browser | `src/lib/aiProviderBrowser.ts` | `transformWithBrowserAi` |
| AI action "Konstruieren" (plan DSL, geometry, ink at true cm) | `src/lib/aiConstruct/plan.ts` | `export const evaluatePlan` |
| AI construction placement ghost | `src/components/AiConstructionGhost.tsx` | `data-ai-construction-ghost` |
| Formatting toolbar | `src/components/FormattingToolbar.tsx` | `FormattingToolbar` |
| Markdown editor | `src/components/MarkdownEditor.tsx` | `MarkdownEditorHandle` |
| Markdown preview | `src/components/MarkdownPreview.tsx` | `MarkdownPreview` |
| Outline jump / tags | `src/lib/noteOutline.ts` | `parseNoteOutline` |
| Right inspector | `src/components/RightInspector.tsx` | `onJumpToLine` |
| Quiet page statistics in `.famd` (dwell, sessions, typing, ink, document shape) | `src/lib/pageStats.ts` | `export const openPageStats` |
| Edit activity reported to the statistics | `src/components/MarkdownEditor.tsx` | `export const editActivityFromTransaction` |
| Ink activity and layer summary reported to the statistics | `src/components/DrawingBoard.tsx` | `onInkActivity?: (activity: InkActivity) => void` |
| Convert old notes to current ink quality | `src/lib/noteStandard.ts` | `export const convertNoteToCurrentStandard` |
| Convert control in settings | `src/components/SettingsModal.tsx` | `Alte Notizen auf den aktuellen Standard` |
| In-app delete confirm | `src/components/ConfirmDialog.tsx` | `role="alertdialog"` |
| Send Data chooses in-app confirm | `src/lib/confirmUx.ts` | `export const deleteConfirmHost` |
| App version | `src/lib/appVersion.ts` | `APP_VERSION` |

## Calendar

| Surface | Source | Needle |
| --- | --- | --- |
| Calendar | `src/components/CalendarView.tsx` | `export function CalendarView` |
| Calendar model | `src/lib/calendarModel.ts` | `export const CALENDAR_NOTE_PATH` |
| Calendar command | `src/App.tsx` | `id: 'calendar'` |
| Kanti+ tab | `src/components/KantiView.tsx` | `export function KantiView` |
| Kanti+ grade averages | `src/lib/schulnetz/grades.ts` | `export const courseSummaries` |
| Kanti+ command | `src/App.tsx` | `id: 'kanti-plus'` |
| Study time | `src/components/StudyOverview.tsx` | `export function StudyOverview` |
| Flashcards | `src/components/FlashcardReview.tsx` | `export function FlashcardReview` |

## Homework

| Surface | Source | Needle |
| --- | --- | --- |
| Homework board | `src/components/HomeworkBoard.tsx` | `HomeworkBoard` |
| Homework store | `src/lib/homeworkStore.ts` | `HOMEWORK_NOTE_PATH` |
| Homework API | `src/lib/homeworkApi.ts` | `publishHomeworkList` |
| Homework API control | `src/lib/homeworkApi.ts` | `export const setHomeworkApiTaskDone` |

## PDF notes

| Surface | Source | Needle |
| --- | --- | --- |
| PDF as note | `src/components/PdfNoteView.tsx` | `PdfNoteView` |
| PDF chrome in top bar | `src/lib/pdfInkHit.ts` | `PDF_TOOLBAR_SLOT_ID` |
| Last opened note | `src/lib/lastOpenNote.ts` | `chooseRestoredNote` |
| PDF document loader | `src/lib/pdfDocument.ts` | `openPdfDocument` |
| PDF text recognition | `src/lib/pdfOcr.ts` | `export const pageNeedsLocalOcr` |
| PDF open camera centers the page | `src/lib/pdfOpenCamera.ts` | `export const pdfOpenCamera` |
| PDF open camera on tall pages | `src/lib/pdfOpenCamera.ts` | `export const pdfOpenCameraFromScroller` |
| Form fields in PDFs (Formularfelder): detection | `src/lib/pdfForm/analyze.ts` | `export const analyzePdfFormPage` |
| Form fields in PDFs: hover ghost and click | `src/components/PdfFormFields.tsx` | `export const PdfFormPageLayer` |
| Form fields in PDFs: text box fitted to a field | `src/lib/pdfForm/fit.ts` | `export const formFieldTextBox` |
| Form fields in PDFs: palette toggle | `src/App.tsx` | `id: 'pdf-form-fields'` |
| Worksheet layer | `src/components/WorksheetLayer.tsx` | `WorksheetLayer` |
| Import worksheet / PDF IPC | `electron/preload.cjs` | `importPdfNote: 'fanotes:import-pdf-note'` |

## Search / palette

| Surface | Source | Needle |
| --- | --- | --- |
| Vault search | `src/components/SearchPanel.tsx` | `SearchPanel` |
| Editor suchen und ersetzen | `src/lib/editorFindBar.ts` | `export const createEditorFindPanel` |
| Command palette | `src/components/CommandPalette.tsx` | `CommandPalette` |
| Palette actions | `src/App.tsx` | `id: 'bug-report'` |
| Reveal in folder | `src/App.tsx` | `id: 'reveal'` |
| Palette ids | `src/App.tsx` | `id: 'new-folder'` |
| Palette: Tastenkürzel (Strg+/), Design hell/dunkel, Oberflächen-Zoom | `src/App.tsx` | `id: 'toggle-theme'` |
| Palette ids (shortcuts, zoom) | `src/App.tsx` | `id: 'shortcuts'` |
| Palette ids (zoom in/out/reset) | `src/App.tsx` | `id: 'ui-zoom-in'` |
| Palette ids (zoom out, reset) | `src/App.tsx` | `id: 'ui-zoom-out'` |
| Palette ids (zoom reset) | `src/App.tsx` | `id: 'ui-zoom-reset'` |
| Place Verlinkung palette | `src/App.tsx` | `id: 'note-link'` |
| Subject book palette | `src/App.tsx` | `id: 'subject-book'` |
| Editor more menu | `src/App.tsx` | `file: 'Datei'` |

## Sync

End-to-end encrypted synchronisation of the whole vault (notes, `.famd` companions, PDFs, images and the shared `.fanotes/` metadata; local history stays local) through an account on `fanotes.fasrv.ch`. Design and threat model: `docs/SYNC.md`.

| Surface | Source | Needle |
| --- | --- | --- |
| Settings section: account, devices, password, deletion | `src/components/SettingsModal.tsx` | `id: 'sync'` |
| Sign-in / create-account form, status hero, device list, conflict list, log | `src/components/SyncSettingsSection.tsx` | `export function SyncSettingsSection` |
| Palette: „Jetzt synchronisieren“ | `src/App.tsx` | `id: 'sync-now'` |
| Palette: „Sync einrichten“ / „Sync-Einstellungen“ | `src/App.tsx` | `id: 'sync-settings'` |
| Status-bar item (state, conflict badge, opens the Sync section) | `src/App.tsx` | `sync-status-item` |
| Remote changes: tree refresh, reload of clean tabs, tabs of deleted notes | `src/App.tsx` | `const applyRemoteChanges` |
| Busy notes are never overwritten mid-edit | `src/App.tsx` | `const isSyncPathBusy` |
| Engine: pull → scan → push, conflict copies, tombstones, cursor hold | `src/lib/sync/engine.ts` | `export class SyncEngine` |
| Crypto: PBKDF2 → wrapping/auth key, HKDF → data/id keys, AES-256-GCM | `src/lib/sync/crypto.ts` | `export const deriveFromPassword` |
| HTTP client (Bearer session, If-Match revisions) | `src/lib/sync/api.ts` | `export class SyncApi` |
| Desktop host: raw vault access, safeStorage secrets | `electron/sync.cjs` | `function createSyncHost` |
| Web host: IndexedDB stores mapped to vault paths | `src/lib/sync/browserSyncHost.ts` | `export const createBrowserSyncHost` |
| Server: accounts, sessions, encrypted blob store, change feed | `../fanotes-site/sync-api.mjs` | `export const handleSyncRequest` |
| Settings: automatic sync, device name | `src/types.ts` | `syncAutomatic: boolean` |

## Add-ons

| Surface | Source | Needle |
| --- | --- | --- |
| Add-on-Store (Entdecken / Installiert / Entwickeln) | `src/components/addons/AddonStoreModal.tsx` | `export function AddonStoreModal` |
| Store palette entry and settings section | `src/App.tsx` | `id: 'addon-store'` |
| Add-on settings (source, auto-update) | `src/components/SettingsModal.tsx` | `id: 'addons'` |
| Registry: index.json from GitHub with contents-API fallback | `src/lib/addons/registry.ts` | `export const fetchAddonIndex` |
| Manifest schema and permission labels | `src/lib/addons/manifest.ts` | `export const parseAddonManifest` |
| Worker runtime: permissions, rate limit, ping, restarts | `src/lib/addons/runtime.ts` | `export class AddonRuntime` |
| Worker SDK (`fanotes` global) | `src/lib/addons/workerBootstrap.ts` | `export const ADDON_WORKER_BOOTSTRAP` |
| Host bridge to App state (safe settings view) | `src/lib/addons/appBridge.ts` | `export const safeSettingsView` |
| Declarative panel blocks | `src/lib/addons/blocks.ts` | `export const normaliseAddonBlocks` |
| Panel dock beside the editor | `src/components/addons/AddonPanelDock.tsx` | `export function AddonPanelDock` |
| Block renderer | `src/components/addons/AddonBlocks.tsx` | `export function AddonBlocks` |
| Add-on prompt dialog | `src/components/addons/AddonPromptDialog.tsx` | `export function AddonPromptDialog` |
| Status-bar items and dock toggle | `src/App.tsx` | `addon-status-item` |
| Auto-update on start | `src/App.tsx` | `addonsAutoUpdate` |
| Electron: GitHub fetch allow-list, on-disk store, add-on https proxy | `electron/addons.cjs` | `registerAddonIpc` |
| Web: same-origin registry proxy paths | `src/lib/addons/browserAddonsApi.ts` | `rewriteAddonUrlForProxy` |

## Bug report

| Surface | Source | Needle |
| --- | --- | --- |
| Bug report modal | `src/components/BugReportModal.tsx` | `BugReportModal` |
| 5-minute log + fasrv cap | `src/lib/bugReport.ts` | `MAX_BODY_BYTES` |

## Linux / Windows desktop

| Surface | Source | Needle |
| --- | --- | --- |
| Ozone X11 / Hyprland scale | `electron/startup-preflight.cjs` | `linuxOzoneLaunchPlan` |
| Native window frame | `electron/startup-preflight.cjs` | `linuxWindowFrameOptions` |
| BrowserWindow | `electron/main.cjs` | `linuxWindowFrameOptions()` |
| AppImage AppRun Ozone | `scripts/harden-appimage.cjs` | `linuxOzoneAppRunExecLine` |
| Desktop Exec | `packaging/fanotes.desktop` | `Exec=fanotes %U` |
| Windows pen-only default | `electron/ink-defaults.cjs` | `defaultPenOnlyForPlatform` |
| Wacom pen/tablet button map | `src/lib/tabletButtons.ts` | `export const tabletButtonActionFromPointer` |
| Wacom button Settings | `src/components/SettingsModal.tsx` | `settings-tablet-buttons` |
| Auto-updater | `electron/updater.cjs` | `update` |
