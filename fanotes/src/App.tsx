import { originalName, originalPath, hiddenEntry } from '../electron/windowsNames.mjs'
import { detachWorksheet } from './lib/detachWorksheet'
import {
  Archive,
  Inbox,
  FolderInput,
  ClipboardList,
  BarChart3,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Bot,
  Bug,
  Lightbulb,
  BookOpen,
  CalendarDays,
  GraduationCap,
  CheckCircle2,
  CircleAlert,
  Clock,
  Cloud,
  CloudOff,
  Columns2,
  SquareArrowOutUpRight,
  SquareSplitHorizontal,
  TextCursorInput,
  RectangleEllipsis,
  Command,
  Copy,
  Database,
  Download,
  File,
  FileDown,
  FilePlus2,
  Files,
  FileText,
  FileInput,
  FileUp,
  History,
  FolderOpen,
  HardDrive,
  FolderTree,
  FolderPlus,
  Info,
  Keyboard,
  Sun,
  ZoomIn,
  ZoomOut,
  Link2,
  ListChecks,
  LoaderCircle,
  LayoutGrid,
  Maximize,
  SlidersHorizontal,
  Maximize2,
  Minimize,
  MoreHorizontal,
  MoreVertical,
  Network,
  NotebookTabs,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Puzzle,
  Rows2,
  Save,
  ScanLine,
  Search,
  Settings,
  Shapes,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Type,
  X,
  ListX,
  Globe,
  SquareDashedMousePointer,
} from 'lucide-react'
import { notifyStoryWritten, storySyncBusy } from './writing/liveSync'
import { Fragment, lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, startTransition, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { useCallback } from './lib/useContextFreeCallback'
import { SearchPanel } from './components/SearchPanel'
import type { PaletteAction } from './components/CommandPalette'
import { onPenCommandUnavailable, registerPenCommands, registerPenPaletteProvider } from './lib/penActions'
import { detectConnectedTablet, installPenBindingsRuntime } from './lib/penBindingsRuntime'
import type { DrawingBoardHandle, DrawingSavePayload, InkActivity, InkStroke } from './components/DrawingBoard'
import { ConfirmDialog } from './components/ConfirmDialog'
import { MoveToDialog } from './components/MoveToDialog'
import { QuickCaptureDialog } from './components/QuickCaptureDialog'
import { appendCapture, formatCaptureEntry, moveTargets } from './lib/organise'
import { insertNoteText, type InsertedNoteText } from './lib/insertedText'
import { ExternalChangeBanner } from './components/ExternalChangeBanner'
import { SharePausedBanner } from './components/SharePausedBanner'
import { FolderPathDialog } from './components/FolderPathDialog'
import { FANOTES_DRAG_TYPE, FileTree, type FileTreeProps } from './components/FileTree'
import { EditorExportControls } from './components/EditorExportControls'
import { ToolbarActionButton, ToolbarActionRow, type ToolbarAction } from './components/ToolbarAction'
import type { ToolbarSurfaceId } from './lib/toolbar/registry'
import { ToolbarLayoutProvider, type ToolbarLayoutValue } from './lib/toolbar/layout'
import { useFolderPins } from './lib/useFolderPins'
import { toolbarProfilesAvailable, useToolbarProfiles } from './lib/toolbar/store'
import { FormattingToolbar } from './components/FormattingToolbar'
import { NoteLinkLayer } from './components/NoteLinkLayer'
import { NoteTextFieldLayer, NoteTextFieldToolbar } from './components/NoteTextFieldLayer'
import { flushNoteTextFieldEditors, focusedNoteTextFieldEditor } from './lib/noteTextFieldEditors'
import { pointBesideTextBox, textBoxOfEvent } from './lib/pictureBesideBox'
import { StudyAnnotationLayer } from './components/StudyAnnotationLayer'
import type { GlyphenWerkView } from './components/GlyphenWerkWorkspace'
import type { MarkdownEditorHandle, MarkdownFormatAction } from './components/MarkdownEditor'
import type { WorksheetLayerHandle } from './components/WorksheetLayer'
import type { InsertPdfChoice } from './components/InsertPdfDialog'
import { ENCRYPTED_INSERT_MESSAGE, formatPageRange, isAllPages, isPdfFileLike, placeWorksheetMarker, sha256Hex } from './lib/pdfInsertCore'
import { activeAiConnection, hasConnectedAiProvider } from './lib/aiProviderConnection'
import { setAiAskAvailable } from './lib/aiAskInk'
import { AiActions, SELECT_AREA_ACTION, type AiActionsRequest } from './components/AiActions'
import { aiAskNoteText } from './lib/aiAskContext'
import { AI_ACTIONS } from './lib/aiActions/actions'
import { answerTextField } from './lib/aiActions/answerBox'
import { aiRunSupported } from './lib/aiActions/run'
import { isModalOpen, isTextEntryTarget } from './lib/keyboardContext'
import { watchDevicePixelRatio } from './lib/devicePixelRatio'
import { isPlainTextField, shortcutLetter } from './lib/shortcutGuards'
import { clipboardImageFile, clipboardPdfFile } from './lib/clipboardImage'
import { retitleGeneratedHeading } from './lib/autoHeading'
import { describeStartupFailure, errorLocation, friendlyFileError, friendlyVaultError, readableError, sanitizeToastMessage } from './lib/fileErrors'
import { isForeignFilePath, isImageDocumentPath, officeKindOfPath } from './lib/officeFiles'
import { OfficeSourceNotice } from './components/OfficeSourceNotice'
import { htmlFileToMarkdown, isHtmlFilePath, type HtmlRemoteResult } from './lib/htmlFile'
import { SidebarQuickAccess } from './components/SidebarQuickAccess'
import { appendQuestionCard, cardsFromMarkdown, clozeFromSelection, dueCards, hasStudyCards, splitTermDefinition } from './lib/flashcards'
import { decideUntypedSave, isStatisticsOnlySave, noteTextFingerprint, sameNoteText, savableVersions, type TabDiskState } from './lib/externalTabs.mjs'
import { isStaleNoteError, saveAfterStale } from './lib/tabSaveFlow'
import { againWhenReplaced, NoteInUseError, rewriteNoteText } from './lib/lateNoteWrite'
import { companionNotePath, emptyFamdPayload, famdEncodingForSave, inkHasMarks, isNoteFileName, isPdfNotePath, parseFamd, readPageStatsFromNote, serializeFamd, stripFamdPayload, writePageStatsIntoNote } from './lib/famd'
import { inkJsonForRewrite } from './lib/packedInk'
import { createAppAddonBridge, safeSettingsView, type AppAddonDeps } from './lib/addons/appBridge'
import { sanitizeCustomCss } from './lib/customCss'
import { addonIndexCache } from './lib/addons/indexCache'
import { parseAddonSource } from './lib/addons/registry'
import { addonRuntime, AddonUpdateHeldError } from './lib/addons/runtime'
import { syncEngine, type ConflictBusyReason } from './lib/sync/engine'
import type { ConflictKeep } from './lib/sync/conflicts'
import { exportNoteLegacy, fanoteMigration } from './lib/fanote/migrationClient'
import { oldNotesImporter, type OldNotesImport } from './lib/fanote/importClient'
import { importNotice } from './lib/fanote/importNotice'
import { logicalPathOfArchive, syncPathOfEntry } from './lib/sync/archivePaths'
import { userShares } from './lib/sync/userShares'
import type { ShareSource } from './lib/sync/shareSource'
import { SHARED_INBOX_FOLDER } from './lib/sync/sharedInbox'
import { SharedWithMePanel } from './components/SharedWithMePanel'
import { DialogFrame } from './components/DialogFrame'
import { ShareWithUserDialog, type ShareWithUserTarget } from './components/ShareWithUserDialog'
import { AsideCopies } from './lib/asideCopies'
import { LivePeople } from './components/LivePeople'
import { useLiveNote } from './components/useLiveNote'
import { useLiveTextFields } from './components/useLiveTextFields'
import { readSharedNotePage, writeSharedNotePage } from './lib/collab/sharedNotePage'
import { downloadShareFile, enableShareFiles } from './lib/sync/shareFiles'
import { externalArrivals, loadArrivals, saveArrivals } from './lib/newArrivals.mjs'
import { takeReplacedNote, type ReplacedNoteProgress, type TakenNote } from './lib/replacedNote'
import { forgetHistoryState } from './lib/editorHistoryCache'
import { chosenNoteMoved, forgetTyping, holdTypingForNewNote, newNoteIs, newNoteWaits, noNewNote, noSwitchTo, takeNewNoteTyping, noteChosen, noteNotOpened, onTypingLost, openedWithoutEditor } from './lib/editorHandoff'
import { openNoteChosen } from './lib/penKeysFromList'
import { isMissingFileError, useExternalTabChanges, useTabHolds, type TabHold } from './lib/useExternalTabChanges'
import { externalNoteTooltip, isExternalNotePath, loadExternalNoteInfo } from './lib/externalNote'
import { useExternalFilePolling } from './lib/useExternalFilePolling'
import { WorkRequestsClient } from './lib/workRequests'
import { failedLabel, syncStatusLabel } from './lib/sync/status'
import { SharePresence, type SharePeople } from './components/SharePresence'
import type { SettingsSection } from './components/SettingsModal'
import { useDesktopTheme } from './lib/desktopTheme'
import { appCssVars, effectiveTheme, useSystemDark } from './lib/appTheme'
import { useSameContent, useStableHandlers } from './lib/stableProps'
import { ProfileOverviewPublisher } from './components/ProfileOverviewPublisher'
import { createAddonFetchText, createAddonStoragePort } from './lib/addons/storagePort'
import type { AddonPromptRequest } from './components/addons/AddonPromptDialog'
import { convertNoteSourceToCurrentStandard, noteEditedSinceRead, shouldKeepAutosaveAfterRewrite } from './lib/noteStandard'
import { applySimpleLatexButton, noteExportBaseName, type SimpleLatexButton, type SimpleLatexOperands } from './lib/simpleLatex'
import type { NoteExportKind } from './components/NoteExportDialog'
import type { NoteExportOptions } from './lib/noteExport/types'
import { deleteConfirmHost } from './lib/confirmUx'
import {
  closePageStats,
  idlePageStatsSession,
  markPageStatsPersisted,
  openPageStats,
  pageStatsNeedPersist,
  parsePageStats,
  recordDocumentSaved,
  recordEditActivity,
  recordInkErased,
  recordInkSnapshot,
  recordInkStroke,
  snapshotPageStats,
  IDLE_AFTER_MS,
  tickPageStats,
  touchPageModified,
  type EditActivity,
  type InkStrokeActivity,
  type InkSummary,
  type PageStatsSession,
} from './lib/pageStats'
import { pageStatsActivity } from './lib/accountStats'
import { createAccountStatsStore, setAccountStatsStore } from './lib/accountStatsStore'
import { runCloseSavers, unsavedInkPages, unsavedStoryFiles } from './lib/closeSavers'
import { AnotherNoteError, apartWhy, isAnotherNote, isUnreadNote, isUnsureNote, UnsavedInk, wasSetAside } from './lib/unsavedInk'
import { inkBaseOf, judgeInkNote, noteHasInk, noteTextShown, noteWithoutInk } from './lib/inkNote'
import { boardNoteNow, keepInRecovery, saveBoardInk, unsavedInkWords, unsentInk, waitingPage, type ApartWhy, type BookInk, type InkWindow, type KeepsInk, type UnsentInk } from './lib/inkStore'
import { useCloseGuard, type CloseFailure } from './lib/useCloseGuard'
import { taughtLineStored } from './lib/teachingInProgress'
import { useUnsavedRecovery } from './lib/useUnsavedRecovery'
import { UnsavedAtCloseDialog, UnsavedRecoveryDialog } from './components/UnsavedWorkDialogs'
import { clearNoteTextFieldRescue, foldNoteTextFieldRescue, writeNoteTextFieldRescue } from './lib/noteTextFieldRescue'
import { chooseRestoredNote, collectNotePaths, localNotePath, isOpenableNotePath, isTextNotePath } from './lib/lastOpenNote'
import { headingFoldKey, headingFoldScope, pruneHeadingFolds, remapHeadingFolds } from './lib/headingFolds'
import { chooseStartSurface } from './lib/dashboardLayout'
import {
  clonedWorksheetDocument,
  drawingTitleFromJson,
  duplicatePreferredStem,
  formatNoteStamp,
  recentNotePaths,
  retargetWorksheetMarkers,
  stampToInsert,
  wikiLinkForNote,
  withInkMarker,
  withoutInkMarker,
  withoutWorksheetMarker,
  worksheetIdsIn,
} from './lib/noteQoL'
import {
  canGoBack,
  canGoForward,
  clampSplitRatio,
  editorPaneForCommand,
  DEFAULT_SPLIT_LAYOUT,
  EMPTY_NOTE_HISTORY,
  forgetNoteHistory,
  loadSplitLayout,
  loadWorkspaceMemory,
  nudgeSplitRatio,
  pruneWorkspaceMemory,
  rankSwitcherNotes,
  remapNoteHistory,
  remapPath,
  remapPathKeys,
  dropPathKeys,
  pinsAfterExternalRemoval,
  CLOSED_TABS_LIMIT,
  closeTabSuccessor,
  preferredVaultNote,
  rememberClosedTab,
  reorderTabs,
  saveSplitLayout,
  saveWorkspaceMemory,
  snapToDevicePixels,
  splitDropZone,
  splitFitZoom,
  splitPlacementForZone,
  type SplitDropZone,
  splitFirstPaneSize,
  splitRatioFromPointer,
  stepNoteHistory,
  tabIndexForDigit,
  addTab,
  keepTab,
  tabsToClose,
  togglePinnedTab,
  visitNote,
  type NoteHistory,
  type SplitLayout,
} from './lib/workspaceNav'
import { InkPreviewLayer } from './components/InkPreviewLayer'
import { SplitInkEditor, type SplitInkFlush } from './components/SplitInkEditor'
import {
  activateNoteLink,
  linkedNoteParent,
  linkedNotePreferredName,
  newNoteLinkId,
  noteLinksAfterOriginGrow,
  noteLinksLoadedFor,
  NOTE_LINK_STYLES,
  placeNewNoteLink,
  removeNoteLink,
  restyleNoteLink,
  type NoteLinkRecord,
  type NoteLinkStyleId,
} from './lib/noteLink'
import { headingLineForAnchor, pageFromAnchor, parseHyperlink, pdfPageLinkMarkdown, resolveNoteLinkPath } from './lib/hyperlinks'
import {
  createSerialJobQueue,
  newNoteTextFieldId,
  parseNoteTextFields,
  patchNoteTextField,
  placeNoteTextField,
  noteTextFieldsAfterOriginGrow,
  noteTextFieldsWithBasis,
  takeNoteTextFieldPlaces,
  grownPlaces,
  rememberGrownPlaces,
  samePlace,
  type GrownMarks,
  type HeldPlaces,
  type NoteTextField,
} from './lib/noteTextField'
import { formFieldTextBox, textBoxOfFormField } from './lib/pdfForm/fit'
import { pdfFormFieldAt, pdfFormStep, type PdfFormHit } from './lib/pdfForm/session'
import {
  diffNoteTextFields,
  mergeNoteTextFields,
  noteTextFieldsKnown,
  noteTextFieldsEqual,
  persistableNoteTextFields,
} from '../electron/noteTextFieldMerge.mjs'
import {
  createNoteBackup,
  checkNoteBackupRestore,
  deleteNoteBackup,
  NOTE_BACKUP_BEFORE_RESTORE_LABEL,
  capNoteBackups,
  listNoteBackups,
  noteBackupControlPolicy,
  type NoteBackupSnapshot,
} from './lib/noteBackup'
import {
  applySubjectBookPlacement,
  attachSubjectBook,
  detachSubjectBook,
  mergeSubjectBooksPreferDisk,
  parseSubjectBooks,
  patchSubjectBookPage,
  SUBJECT_BOOK_PLACEMENT_OPTIONS,
  subjectBookForNote,
  subjectBookMountRecord,
  subjectBookViewPolicy,
  toggleSubjectBookView,
  type SubjectBookPlacement,
  type SubjectBookRecord,
} from './lib/subjectBook'
import {
  isUnreadableInkRecord,
  noteInkDocument,
  unreadableInkDocument,
  overlaySessionAfterInkReady,
  overlaySessionAfterNoteSwitch,
  overlaySessionForNote,
  inkSaveNote,
  savedPageGoesTo,
  type NoteOverlaySession,
} from './lib/overlayInteract'
import { readDocInputMode, remapDocInputModes, writeDocInputMode } from './lib/docInputMode'
import { CLOSE_WRITING_EVENT } from './lib/closeWriting'
import { movedItemNow, movedItemsListed, newerMoveOf, notBackMessage, oldFolderNow, renamedBackMessage, type MovedItem, type MoveUndo, type NotBack } from './lib/moveUndo'
import { carryNoteNames, noteAfterMove, noteMoveShown, noteMoveTurn, noteName, notePathNow, pathOfNote, recordNoteMove, recordVaultLeft, whileNoteMoves, writeNoteInk, writingNote } from './lib/noteMoves'
import { rememberNoteCaret, remapSavedNoteCarets } from './lib/noteCaretMemory'
import { ownPathForNewNote } from './lib/autoHeading'
import { expectTextEditor, traceHandoff } from './lib/editorHandoff'
import { createListWriter, type ListWriter } from './lib/listWrites'
import { forgetTabSnapshot, hideTabSnapshot, noteActivated, pruneTabSnapshots, showTabSnapshot, tabSnapshotShown, startTabSnapshots } from './lib/tabSnapshot'
import { INK_CLIP_TYPE } from './lib/inkClipboard'
import { drawingSessionFromLoad, INK_OVERLAY_CRASH_TITLE, INK_TOOLBAR_SLOT_ID, overlayAfterNoteSwitch, PDF_TOOLBAR_SLOT_ID, penModeToolbarSlot, SPLIT_PDF_TOOLBAR_SLOT_ID } from './lib/pdfInkHit'
import { APP_VERSION } from './lib/appVersion'
import { useWhatsNew } from './lib/useWhatsNew'
import { defaultSettingsForPlatform, migrateSavedSettings } from './defaults'
import { settingsAfterFullReset } from './lib/settingsReset'
import { applyShareSources, assignShareVault, chooseShareSource, combineLoadedShares, linkedFolders, liveShareLoader, loseShareSources, moveShareSources, registerShareFiles, restoreShareSources, settleShareSources, type ShareSourceChange, collectShareNotes, createFetchSharePort, currentShareVaultId, INCOMPLETE_NOTES_MESSAGE, loadNewShare, matchShareToVault, parseShareDirectory, publicShareInk, publicShareTextFields, publishShare, queueLiveShareRefresh, readShare, resolveShareOrigin, serializeShareDirectory, shareViewUrl, withShareOwnerKeys, type ShareTextField } from './lib/sync/share'
import { applyRemoteTextFields, beginDesktopShareOpen, chooseShareFolder, drawingJsonWithRemoteInk, joinedShareNotePath, openShareEditor, parseShareProtocol, remoteTextForEditor, shareTickDecision, type ShareEditClient, type ShareOpenIdentity, type ShareOpenState } from './lib/sync/shareEdit'
import { legacyShareIdentity, shareIdentityFor, deviceUsernameOf, deviceUsernameProblem } from './lib/username'
import { startShareLooks } from './lib/sync/shareLooks'
import { filesInFolder, pickShare, type FoldersThere } from './lib/sync/shareSource'
import { beginEntryChange, type EntryChange } from './lib/entryChange'
import { applyShareMoves, forgetShareMoves, queueShareMove, unqueueShareMove } from './lib/sync/shareMoves'
import { publicShareLive, ShareNameTakenError, type PublicShareBinding, type PublicShareIdentity } from './lib/collab/publicShareLive'
import { ShareUsernameDialog } from './components/ShareUsernameDialog'
import { ShareLinkDialog, type ShareLinkDialogState } from './components/ShareLinkDialog'
import { findRunningShare } from './lib/sync/shareUx'
import { PaperStylePicker } from './components/PaperStylePicker'
import { PaperView } from './components/PaperView'
import { normalizePaperStyle } from './lib/paperStyles'
import { clampPaperSquareMm, paperSquarePx } from './lib/paperSquare'
import { clampSheetPlacement, measurePaperFrame, placementAround, markFreshSheetImage } from './lib/sheetImage'
import { isPagePlacement, newPdfImagePlacement, pdfPageRects } from './lib/pdfSheetImage'
import { preparePicture } from './lib/pictureImport'
import type { PdfNotePicture } from './lib/noteExport/pdfNote'
import { PdfPictureMenu } from './components/PdfPictureMenu'
import { clampViewZoom, createPaperViewStore, resolvePaperZoomScroller, sharedPaperViewStore, writeSharedZoomMaxPercent, writeSharedZoomSpeed, type PaperViewStore } from './lib/paperView'
import { remapSavedPdfTurns } from './lib/pdfTurnMemory'
import { announcePaperCameraMoved, flushPaperViewMemory, loadPaperViewMemory, remapSavedPaperViewMemory, paperViewMemoryKey, recallPaperView, recallPaperViewForWidth, settlePaperViewMemory } from './lib/paperViewMemory'
import { diagnosticLog } from './lib/bugReport'
import { configureDiagnostics, recordFeature, recordShownError, setDiagnosticsVault } from './lib/diagnosticsClient'
import { startStallMonitor, trackActivity } from './lib/stallMonitor'
import { createSyncDiagnostics } from './lib/syncDiagnostics'
import { SendDataNotice } from './components/SendDataNotice'
import {
  collectSendDataNutzerdaten,
  linuxHyprlandRuntimeContext,
  planSendDataTick,
  sendDataBodyHash,
  sendDataPolicy,
  sendDataSubmitTarget,
  SEND_DATA_MIN_INTERVAL_MS,
} from './lib/sendData'
import { HOMEWORK_CHANNEL_ID_PATTERN, homeworkApiOriginFromLocation, homeworkApiSecretReady, publishHomeworkList, queryHomeworkList } from './lib/homeworkApi'
import {
  buildRemoteSupportPollRequest,
  buildRemoteSupportRegisterRequest,
  buildRemoteSupportResultRequest,
  buildRemoteSupportStopRequest,
  applyRemoteSupportBoardDrive,
  collectVaultTreeNames,
  createRemoteSupportLiveState,
  dispatchRemoteSupportCommand,
  flushRemoteSupportBoardDrive,
  injectRemoteSupportKey,
  injectRemoteSupportPointer,
  noteTitleFromPath,
  startRemoteSupportSession,
  type RemoteSupportBoardQueue,
  type RemoteSupportCommand,
  type RemoteSupportSession,
} from './lib/remoteSupport'
import { notesInTheWay } from './lib/managedNames'
import { rewriteManagedNote, setManagedNameClearer } from './lib/managedNoteStore'
import { HOMEWORK_NOTE_PATH, HOMEWORK_NOTE_TITLE, loadHomeworkMarkdown, mergeHomeworkFromRemote, rememberPublishedHomeworkIds, serializeHomeworkMarkdown, type HomeworkDocument } from './lib/homeworkStore'
import { scrollTopForNormalizedY } from './lib/searchInkAnchor'
import { headingLineForSection } from './lib/inkSectionMarkdown'
import { keepStrokes, lastPenStroke, withCarriedInk, type CarriedInk } from './lib/carriedInk'
import { pageWithStrokes, watchLeavingSheet, type LateSave, type Leaving, type LeavingSheet } from './lib/leavingInk'
import { externalInkRetryDelay } from './lib/inkExternalReload'
import { handOnSheet, watchSheetHands } from './lib/sheetHands'
import { syncPrefixesFromSetting, toggleSyncPrefix, RECOGNITION_MODEL_SYNC_PATH } from './lib/sync/folderSync'
import { parseRecognitionBundle, serializeRecognitionBundle, emptyRecognitionBundle } from './lib/sync/recognitionModelBundle'
import { polishRecognizedText } from './lib/recognitionPolish'
import { sanitizeAddonStrokes, inkDocumentWithStrokes } from './lib/addonInk'
import { autoEntryFor, parseSubjectsDoc, resolveSubjectFolder } from './lib/schulnetz/subjects'
import { earlierLessonNotes, examNoteMarkdown, examNoteTitle, lessonNoteMarkdown, lessonNoteTitle } from './lib/schulnetz/schoolNotes'
import { useSchoolSync } from './lib/schulnetz/useSchoolSync'
import { schoolStore } from './lib/schulnetz/schoolStore'
import type { KantiFocus, KantiSection } from './components/KantiView'
import { sanitizeCalendarDocument, serializeCalendarMarkdown, emptyCalendarDocument, isMissingNoteError, loadCalendarMarkdown, CALENDAR_NOTE_PATH, CALENDAR_NOTE_TITLE } from './lib/calendarModel'
import { templatesToSeed, localizeTemplate, startNoteAfterOnboarding, templatesFolderName, NOTE_TEMPLATES, type NoteProfileId } from './lib/noteTemplates'
import { backlinksFor } from './lib/backlinks'
import { highlightPdfImportantMarks } from './lib/pdfImportantMarks'
import { readPdfMarks } from './lib/pdfTextMarks'
import { noteMade, pdfMarkHistory } from './lib/pdfMarkHistory'
import { createBoxHistory, type BoxStepFrom } from './lib/boxHistory'
import { canPopOut, tabsAfterClose, visibleTabs } from './lib/notePopout'
import { useNotePopouts } from './lib/useNotePopouts'
import { useBackgroundReading } from './lib/useBackgroundReading'
import { noteOcrDemand } from './lib/docSearch/ocrShared'
import { useFanotePreviewRenderer } from './lib/useFanotePreviewRenderer'
import { createPdfMarkEraseHost } from './lib/pdfMarkEraseHost'
import { famdPageOpened, inkRefused, onFamdRefusal, onFamdSettled, refreshFamdOwner } from './lib/famdOwnerGate'
import { getHandwritingSamples, getMathLayoutExamples, getImportedLabels, putHandwritingSamples, putMathLayoutExamples, putHandwritingLabels } from './lib/handwritingDb'
import { SafeBoundary } from './components/SafeBoundary'
import { isBackupNotePath, type TimelineFilter } from './lib/backupBrowser'
import { createTreeSync, type TreeSync } from './lib/treeSync.mjs'
import { pruneTreePath, treeHasPath } from './lib/treePrune'
import { certainlyGone, filesGoneWith, trashLeftover } from './lib/goneEntry'
import { touchTreeEntry } from './lib/treeRecency.mjs'
import { useSettledValue, LARGE_NOTE_CHARS, LARGE_NOTE_SETTLE_MS } from './lib/useSettledValue'
import { applyNoteTags, filterTreeByTag, isSystemNote, parseNoteTags, tagFromSearchQuery } from './lib/noteTags'
import { readNoteTags, TAG_SCAN_BATCH } from './lib/noteTagScan'
import { applyRendererResourceLimits } from './lib/resourceLimits'
import { useModalFocus } from './lib/useModalFocus'
import { setTypedTextScope } from './lib/typedText'
import { useMenuKeyboard } from './lib/useMenuKeyboard'
import { useArchiveReadOnly } from './lib/useArchiveReadOnly'
import { windowTitleFor } from './lib/windowTitle'
import { getUiContentLanguage, getUiLanguage, getUiLocale, setUiLanguage, translateUiText, uiText, uiFormat } from './i18n'
import { snowLayerActive } from './lib/snowTheme'
import { SnowLayer } from './components/SnowLayer'
import { isPrimaryModifier } from './lib/shortcutModifiers'
import type { AppSettings, BootstrapData, CloseRequest, DesktopThemeState, CreateResult, DrawingLibraryDocument, NoteTab, OfficeImportResult, OneNoteImportResult, PaperStyle, SearchHit, UpdateState, VaultEntry, WorksheetDocument } from './types'

/** Set once the ink board module is loaded (see InkBoardComponent). */
let loadedDrawingBoard: typeof import('./components/DrawingBoard').DrawingBoard | null = null
/** The first write of boxes or links placed on a page grown on screen only: the board saves that page with them. */
const savePageOfHeldPlaces = (ref: { current: HeldPlaces | null }) => {
  const held = ref.current
  ref.current = null
  held?.savePage()
}

/** Same marks (text boxes or note links), by id and order: a remap of these, not of another note's. */
const sameMarkIds = (left: readonly { id: string }[], right: readonly { id: string }[]) => (
  left.length === right.length && left.every((mark, index) => mark.id === right[index].id)
)

const loadDrawingBoardModule = () => import('./components/DrawingBoard').then((module) => {
  loadedDrawingBoard = module.DrawingBoard
  return module
})
const DrawingBoard = lazy(() => loadDrawingBoardModule().then((module) => ({ default: module.DrawingBoard })))
const BackupBrowser = lazy(() => import('./components/BackupBrowser').then((module) => ({ default: module.BackupBrowser })))
const ToolbarCustomizeDialog = lazy(() => import('./components/ToolbarCustomizeDialog').then((module) => ({ default: module.ToolbarCustomizeDialog })))
const ToolbarFolderDialog = lazy(() => import('./components/ToolbarCustomizeDialog').then((module) => ({ default: module.ToolbarFolderDialog })))
const NoteExportDialog = lazy(() => import('./components/NoteExportDialog').then((module) => ({ default: module.NoteExportDialog })))
const FirstRunOnboarding = lazy(() => import('./components/FirstRunOnboarding').then((module) => ({ default: module.FirstRunOnboarding })))
const GlyphenWerkWorkspace = lazy(() => import('./components/GlyphenWerkWorkspace').then((module) => ({ default: module.GlyphenWerkWorkspace })))
const WritingMode = lazy(() => import('./writing/ui/WritingMode').then((module) => ({ default: module.WritingMode })))
const StoryImportDialog = lazy(() => import('./writing/import/ImportDialog').then((module) => ({ default: module.ImportDialog })))
const OneNoteImportDialog = lazy(() => import('./components/OneNoteImportDialog').then((module) => ({ default: module.OneNoteImportDialog })))
const WhatsNewCard = lazy(() => import('./components/WhatsNewCard').then((module) => ({ default: module.WhatsNewCard })))
const CommandPalette = lazy(() => import('./components/CommandPalette').then((module) => ({ default: module.CommandPalette })))
const StudyOverview = lazy(() => import('./components/StudyOverview').then((module) => ({ default: module.StudyOverview })))
const FlashcardReview = lazy(() => import('./components/FlashcardReview').then((module) => ({ default: module.FlashcardReview })))
const AiPanel = lazy(() => import('./components/AiPanel').then((module) => ({ default: module.AiPanel })))
type MarkdownEditorComponent = typeof import('./components/MarkdownEditor')['MarkdownEditor']
type MarkdownEditorModule = { default: MarkdownEditorComponent }
let resolvedMarkdownEditor: MarkdownEditorComponent | null = null
let markdownEditorModulePromise: Promise<MarkdownEditorModule> | null = null
const loadMarkdownEditor = () => {
  markdownEditorModulePromise ??= import('./components/MarkdownEditor')
    .then((module) => {
      resolvedMarkdownEditor = module.MarkdownEditor
      return { default: module.MarkdownEditor }
    })
  return markdownEditorModulePromise
}
function MarkdownEditor(props: ComponentProps<MarkdownEditorComponent>) {
  if (!resolvedMarkdownEditor) throw loadMarkdownEditor()
  const Impl = resolvedMarkdownEditor
  return <Impl {...props} />
}
const RightInspector = lazy(() => import('./components/RightInspector').then((module) => ({ default: module.RightInspector })))
const AddonStoreModal = lazy(() => import('./components/addons/AddonStoreModal').then((module) => ({ default: module.AddonStoreModal })))
const AddonPanelDock = lazy(() => import('./components/addons/AddonPanelDock').then((module) => ({ default: module.AddonPanelDock })))
const AddonPromptDialog = lazy(() => import('./components/addons/AddonPromptDialog').then((module) => ({ default: module.AddonPromptDialog })))
const PenBindingsDialog = lazy(() => import('./components/PenBindingsDialog').then((module) => ({ default: module.PenBindingsDialog })))
const SettingsModal = lazy(() => import('./components/SettingsModal').then((module) => ({ default: module.SettingsModal })))
const WorkRequestsPanel = lazy(() => import('./components/WorkRequestsPanel').then((module) => ({ default: module.WorkRequestsPanel })))
const BugReportModal = lazy(() => import('./components/BugReportModal').then((module) => ({ default: module.BugReportModal })))
const SubjectBookPane = lazy(() => import('./components/SubjectBookPane').then((module) => ({ default: module.SubjectBookPane })))
const VaultOverview = lazy(() => import('./components/VaultOverview').then((module) => ({ default: module.VaultOverview })))
const HomeworkBoard = lazy(() => import('./components/HomeworkBoard').then((module) => ({ default: module.HomeworkBoard })))
const KantiView = lazy(() => import('./components/KantiView').then((module) => ({ default: module.KantiView })))
const CalendarView = lazy(() => import('./components/CalendarView').then((module) => ({ default: module.CalendarView })))
const InsertPdfDialog = lazy(() => import('./components/InsertPdfDialog').then((module) => ({ default: module.InsertPdfDialog })))
const WorksheetLayer = lazy(() => import('./components/WorksheetLayer').then((module) => ({ default: module.WorksheetLayer })))
import { usePdfSidePages } from './components/usePdfSidePages'
import { useNoteInsert } from './components/useNoteInsert'
import { holdLooks, waitNoLonger } from './lib/noteInsert/stepGate'
import { briefHintMs, isBriefHint } from './lib/briefHint'
import { markNoteOpenOrigin } from './lib/sidebarCalm'
import { windowTop } from './lib/windowTop'
const HtmlFileView = lazy(() => import('./components/HtmlFileView').then((module) => ({ default: module.HtmlFileView })))
const loadPdfNoteViewModule = () => import('./components/PdfNoteView')
const PdfNoteView = lazy(() => loadPdfNoteViewModule().then((module) => ({ default: module.PdfNoteView })))
const StableWorksheetLayer = memo(WorksheetLayer)
const STARTUP_TREE_REFRESH_DELAY_MS = 18_000
/** Longest wait for a frame after the conflict lock is set; hidden windows never get one. */
const CONFLICT_FRAME_WAIT_MS = 250
/** How long Strg+Z waits for the file of a note before the text gets the key, and when the file is asked for again. */
const BOX_READ_WAIT_MS = 1000
const BOX_READ_AGAIN_MS = 3000
/** Longest wait for a running conflict resolution to release its tabs before the app quits or the vault closes. */
const CONFLICT_QUIT_WAIT_MS = 10_000
const STARTUP_DOCUMENT_LAYER_DELAY_MS = 160
/** A pen that is down this long without a lift: the note stays open and the switch does not happen. */
const LEAVING_PEN_LIMIT_MS = 60_000
/** A stroke on the note that was just left is written at the latest after this, and opening that note again waits for it no longer. */
const LATE_INK_WAIT_MS = 2000
/** Test-only: a check takes the waiting for the leaving note out, so that its board still has the pen and unsaved strokes when it goes. */
const switchWaitsForInk = () => !(window as unknown as { __inkSwitchWithoutWait?: boolean }).__inkSwitchWithoutWait
/** Saves of the leaving note without a new stroke in between after which it still is not saved: it stays open. */
const LEAVING_SAVE_TRIES = 5
/** So long another note waits for the board of the one it replaces although nothing was drawn for that board. */
const KEPT_STROKES_WAIT_MS = 10_000
/** So long a save waits for strokes whose board is not there yet. */
const KEPT_STROKES_FLUSH_MS = 8_000
/** Shorter than this, a pen in the air is between two strokes. */
const PEN_PAUSE_MS = 600
/**
 * Opening a document keeps the previous one on screen while the next one's
 * PDF and handwriting load, at most this long. Then the switch is one commit:
 * no loading box, no text that gets its ink a moment later.
 */
const DOCUMENT_OPEN_PREPARE_MS = 450
/** Handwriting read for an open that never committed is not used after this. */
const PREPARED_INK_TTL_MS = 3_000
type PreparedNoteInk = { path: string; content: string; at: number; document: DrawingLibraryDocument | null }
/** How long a renamed/moved path still redirects late editor flushes to the new name. */
const MOVED_PATH_ALIAS_MS = 30_000
/** Statistics of the open note reach the disk at least this often (in one-second ticks). */
/** Width of the split divider track; mirrors `--split-divider` in styles.css. */
const SPLIT_DIVIDER_PX = 7
const PAGE_STATS_PERSIST_TICKS = 90
/** Runs one after the other; one that fails is told and stops none of the rest. Returns the first failure. */
const eachStep = (steps: Array<() => unknown>): Error | null => {
  let failure: Error | null = null
  for (const step of steps) {
    try { step() } catch (error) {
      console.error('FaNotes:', error)
      failure ??= error instanceof Error ? error : new Error(String(error))
    }
  }
  return failure
}
/** How long whoever asked for a save hears nothing while the note is being renamed: the window and the folder can be left even when that hangs. */
const SAVE_MOVE_WAIT_MS = 5_000
const NO_PALETTE_ACTIONS: PaletteAction[] = []
/** Leaving a note after a shorter stay does not rewrite its file just for the dwell. */
const PAGE_STATS_MIN_DWELL_DELTA_MS = 3_000
type AppProps = { startupBootstrap?: Promise<BootstrapData> }

type SaveState = 'saved' | 'saving' | 'error'
/** How long a toast with an undo button stays; the removed file is deleted after the same time. */
/** A PDF waiting for the "PDF einfügen" dialog: where it goes and what the dialog may offer. */
type InsertPdfRequest = {
  name: string
  bytes: Uint8Array
  pageCount: number
  notePath: string
  target: 'note' | 'pdf-note'
  /** Screen point of a drop; the pages go to the text position under it. */
  at: { x: number; y: number } | null
}

const UNDO_TOAST_MS = 9000
/** Here the sidebar covers most of the page. */
const NARROW_WINDOW = '(max-width: 720px)'
/** A bit longer than a double click may take (500 ms on most systems). */
const DOUBLE_CLICK_OVER_MS = 600
const LIGHT_THEMES: string[] = ['light', 'sepia', 'snow']
/** Shortcuts that are handled outside the command list (tabs, zoom, dialogs), so the overview is complete. */
const EXTRA_SHORTCUTS: Array<{ label: string; shortcut: string; group: string; keywords?: string }> = [
  { label: 'Befehlspalette', shortcut: 'Strg+P', group: 'Navigation', keywords: 'command palette befehle' },
  { label: 'Tastenkürzel anzeigen', shortcut: 'Strg+/', group: 'FaNotes', keywords: 'hilfe shortcuts keyboard übersicht' },
  { label: 'Nächster Tab', shortcut: 'Strg+Tab', group: 'Navigation', keywords: 'tab wechseln' },
  { label: 'Vorheriger Tab', shortcut: 'Strg+Umschalt+Tab', group: 'Navigation', keywords: 'tab wechseln' },
  { label: 'Tab 1 bis 8 öffnen', shortcut: 'Strg+1 … 8', group: 'Navigation', keywords: 'tab nummer' },
  { label: 'Letzten Tab öffnen', shortcut: 'Strg+9', group: 'Navigation', keywords: 'tab letzter' },
  { label: 'Tab schließen', shortcut: 'Strg+W', group: 'Navigation', keywords: 'tab zumachen' },
  { label: 'Blatt vergrößern / verkleinern', shortcut: 'Strg++ / Strg+−', group: 'Ansicht', keywords: 'zoom blatt seite' },
  { label: 'Fett', shortcut: 'Strg+B', group: 'Text', keywords: 'bold formatieren' },
  { label: 'Kursiv', shortcut: 'Strg+I', group: 'Text', keywords: 'italic formatieren' },
  { label: 'Unterstrichen', shortcut: 'Strg+U', group: 'Text', keywords: 'underline formatieren' },
  { label: 'Text hochgestellt', shortcut: 'Strg+Umschalt++', group: 'Text', keywords: 'superscript hochstellen exponent' },
  { label: 'Text tiefgestellt', shortcut: 'Strg+#', group: 'Text', keywords: 'subscript tiefstellen index' },
  { label: 'Link einfügen', shortcut: 'Strg+K', group: 'Text', keywords: 'link verlinken url' },
  { label: 'Formatierungszeichen anzeigen', shortcut: 'Strg+Umschalt+8', group: 'Text', keywords: 'markdown zeichen absatzmarke pilcrow' },
  { label: 'Blatt auf 100 % zurücksetzen', shortcut: 'Strg+0', group: 'Ansicht', keywords: 'zoom blatt seite' },
  { label: 'Einstellungen durchsuchen', shortcut: 'Strg+F', group: 'Einstellungen', keywords: 'einstellungen suche optionen' },
  { label: 'Dialog oder Werkzeug schließen', shortcut: 'Esc', group: 'FaNotes', keywords: 'abbrechen schließen escape' },
]
/** A trashed entry for Undo: its pins and its link share bindings come back with it (in the same vault session). */
/** The live links and the shares with people whose note went to the trash (undo gives them back). */
/** `waiting`: the deletion as the shares that are not loaded yet will hear of it (shareMoves.ts). */
type LostShareSources = { links: string[]; people: string[]; waiting?: string }
type TrashedItem = { token: string; copyFailed?: boolean; pins: string[]; folderPins: string[]; shareBindings: PublicShareBinding[]; shareSources: LostShareSources; session: number }
/** `notice`: a wide box for a sentence or two with a button; `stay`: until it is closed. */
/** `why`: why something did not happen, with the way out under it; the next one takes its place. */
type ToastNotice = 'notice' | 'stay' | 'why'
const WHY: ToastNotice = 'why'
type Toast = { id: number; kind: 'success' | 'error' | 'info'; message: string; brief?: boolean; notice?: ToastNotice; action?: { label: string; run: () => void } }
/** `pending`: the session was opened for a note switch and its saved page has not been read yet (the board takes no stroke into an empty page meanwhile). */
type DrawingSession = NoteOverlaySession<DrawingLibraryDocument> & { pending?: boolean }
const EMPTY_DRAWING_SESSION: DrawingSession = { key: 0, document: null, path: null }
type WorksheetSession = { key: number; documents: WorksheetDocument[] }
type NoteTabButtonProps = {
  active: boolean
  inSplit: boolean
  dirty: boolean
  pinned: boolean
  preview: boolean
  /** Paused because the file was deleted or edited outside FaNotes. */
  hold?: 'deleted' | 'conflict'
  path: string
  title: string
  index: number
  dropSide: 'before' | 'after' | null
  onOpen: (path: string) => unknown
  onKeep: (path: string) => void
  onSplit: (path: string) => unknown
  onClose: (path: string) => void | Promise<void>
  onContextMenu: (path: string, x: number, y: number) => void
  onDragStart: (path: string) => void
  onDragOver: (path: string, side: 'before' | 'after') => void
  onDrop: (path: string, side: 'before' | 'after') => void
  onDragEnd: (path: string) => void
}

const NOTE_TAB_DRAG_TYPE = 'application/x-fanotes-tab'

const NoteTabButton = memo(function NoteTabButton({
  active, inSplit, dirty, pinned, preview, hold, path, title, index, dropSide,
  onOpen, onKeep, onSplit, onClose, onContextMenu, onDragStart, onDragOver, onDrop, onDragEnd,
}: NoteTabButtonProps) {
  const tabRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) tabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])

  const sideFor = (event: React.DragEvent<HTMLElement>): 'before' | 'after' => {
    const rect = event.currentTarget.getBoundingClientRect()
    return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  }
  // Ctrl+1…8 pick a tab by position, Ctrl+9 the last one.
  const shortcut = index < 8 ? `Control+${index + 1}` : null

  return (
    <div
      ref={tabRef}
      className={`note-tab ${active ? 'active' : ''} ${inSplit ? 'in-split' : ''} ${pinned ? 'is-pinned' : ''} ${preview ? 'is-preview' : ''} ${hold ? `is-${hold}` : ''} ${dropSide ? `drop-${dropSide}` : ''} ${isExternalNotePath(path) ? 'is-outside' : ''}`}
      title={isExternalNotePath(path) ? (externalNoteTooltip(path) || title) : originalPath(path)}
      role="presentation"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(NOTE_TAB_DRAG_TYPE, path)
        event.dataTransfer.effectAllowed = 'move'
        onDragStart(path)
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(NOTE_TAB_DRAG_TYPE)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        onDragOver(path, sideFor(event))
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(NOTE_TAB_DRAG_TYPE)) return
        event.preventDefault()
        onDrop(path, sideFor(event))
      }}
      onDragEnd={() => onDragEnd(path)}
      onContextMenu={(event) => {
        event.preventDefault()
        onContextMenu(path, event.clientX, event.clientY)
      }}
    >
      <button
        type="button"
        className="note-tab-main"
        aria-current={active ? 'true' : undefined}
        aria-keyshortcuts={shortcut ?? undefined}
        aria-label={`${title}${pinned ? uiText(', angeheftet', ', pinned') : ''}${preview ? uiText(', Vorschau', ', preview') : ''}${inSplit ? uiText(', in der zweiten Spalte', ', in the second pane') : ''}${dirty ? uiText(', nicht gespeicherte Änderungen', ', unsaved changes') : ''}${hold === 'deleted' ? uiText(', Datei wurde ausserhalb von FaNotes gelöscht', ', file was deleted outside FaNotes') : hold === 'conflict' ? uiText(', Datei wurde ausserhalb von FaNotes geändert', ', file was changed outside FaNotes') : ''}`}
        onClick={(event) => { if (event.shiftKey) void onSplit(path); else { markNoteOpenOrigin('tab', path); void onOpen(path) } }}
        onDoubleClick={() => onKeep(path)}
        onAuxClick={(event) => { if (event.button === 1 && !pinned) void onClose(path) }}
      >
        {pinned ? <Pin aria-hidden="true" size={12} /> : isPdfNotePath(path) ? <File aria-hidden="true" size={13} /> : isExternalNotePath(path) ? <HardDrive aria-hidden="true" size={13} className="tab-outside-mark" /> : <Files aria-hidden="true" size={13} />}
        <span>{title}</span>
        {inSplit && <Columns2 aria-hidden="true" size={11} className="tab-split-mark" />}
        {hold && <span className="tab-hold-mark" title={hold === 'deleted' ? uiText('Datei wurde ausserhalb von FaNotes gelöscht', 'File was deleted outside FaNotes') : uiText('Datei wurde ausserhalb von FaNotes geändert', 'File was changed outside FaNotes')}><CircleAlert aria-hidden="true" size={12} /></span>}
        {dirty && <i className="dirty-dot" title={uiText('Noch nicht gespeichert', 'Not saved yet')} />}
      </button>
      {!pinned && <button className="tab-close" type="button" aria-label={`${title} ${uiText('schließen', 'close')}`} title={uiText('Tab schließen (Strg+W)', 'Close tab (Ctrl+W)')} onClick={() => { void onClose(path) }}><X aria-hidden="true" size={12} /></button>}
    </div>
  )
})

type TabMenuState = { path: string; x: number; y: number }

type TabContextMenuProps = {
  menu: TabMenuState
  title: string
  pinned: boolean
  inSplit: boolean
  isWeb: boolean
  canCloseOthers: boolean
  canCloseRight: boolean
  canCloseAll: boolean
  onClose: () => void
  onOpenInSplit: () => void
  /** Desktop only. */
  onPopOut?: () => void
  onTogglePin: () => void
  onCloseTab: () => void
  onCloseOthers: () => void
  onCloseRight: () => void
  onCloseAll: () => void
  onCopyPath: () => void
  onCopyWikiLink: () => void
  onDuplicate: () => void
  onMoveTo: () => void
  onReveal: () => void
  onRevealInTree: () => void
  /** A Markdown file outside the vault: no vault actions, but taking it into FaNotes. */
  external?: boolean
  onAdopt?: () => void
}

function TabContextMenu({ menu, title, pinned, inSplit, isWeb, canCloseOthers, canCloseRight, canCloseAll, onClose, onOpenInSplit, onPopOut, onTogglePin, onCloseTab, onCloseOthers, onCloseRight, onCloseAll, onCopyPath, onCopyWikiLink, onDuplicate, onMoveTo, onReveal, onRevealInTree, external = false, onAdopt }: TabContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const onMenuKeyDown = useMenuKeyboard(menuRef, true, onClose)
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', onClose)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', onClose)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [onClose])
  const run = (action: () => void) => () => { onClose(); action() }
  return (
    <div
      ref={menuRef}
      className="file-tree__context-menu tab-context-menu"
      role="menu"
      onKeyDown={onMenuKeyDown}
      aria-label={`${uiText('Aktionen für', 'Actions for')} ${title}`}
      onPointerDown={(event) => event.stopPropagation()}
      style={{ left: Math.min(Math.max(8, menu.x), window.innerWidth - 240), top: Math.max(8 + windowTop(), Math.min(menu.y, window.innerHeight - 420)) }}
    >
      <div className="file-tree__menu-head"><span>{isPdfNotePath(menu.path) ? <File size={16} /> : <FileText size={16} />}</span><div><small>Tab</small><strong>{title}</strong></div></div>
      <button type="button" role="menuitem" disabled={inSplit} onClick={run(onOpenInSplit)}><Columns2 aria-hidden="true" size={15} /> Rechts öffnen</button>
      {onPopOut && <button type="button" role="menuitem" onClick={run(onPopOut)}><SquareArrowOutUpRight aria-hidden="true" size={15} /> In eigenem Fenster öffnen</button>}
      <button type="button" role="menuitem" onClick={run(onTogglePin)}>{pinned ? <PinOff aria-hidden="true" size={15} /> : <Pin aria-hidden="true" size={15} />} {pinned ? 'Lösen' : 'Anheften'}</button>
      <span className="file-tree__menu-separator" role="separator" />
      {external && onAdopt && <button type="button" role="menuitem" onClick={run(onAdopt)}><FolderInput aria-hidden="true" size={15} /> In FaNotes übernehmen</button>}
      {!external && <button type="button" role="menuitem" onClick={run(onDuplicate)}><Files aria-hidden="true" size={15} /> Notiz duplizieren</button>}
      {!external && <button type="button" role="menuitem" onClick={run(onMoveTo)}><FolderInput aria-hidden="true" size={15} /> Verschieben nach …</button>}
      {!external && <button type="button" role="menuitem" onClick={run(onCopyWikiLink)}><Link2 aria-hidden="true" size={15} /> Wiki-Link kopieren</button>}
      <button type="button" role="menuitem" onClick={run(onCopyPath)}><Copy aria-hidden="true" size={15} /> Pfad kopieren</button>
      {!external && <button type="button" role="menuitem" onClick={run(onRevealInTree)}><FolderTree aria-hidden="true" size={15} /> Im Dateibaum zeigen</button>}
      <button type="button" role="menuitem" onClick={run(onReveal)}>{isWeb ? <Download aria-hidden="true" size={15} /> : <FolderOpen aria-hidden="true" size={15} />} {isWeb ? 'Herunterladen' : 'Im Dateimanager zeigen'}</button>
      <span className="file-tree__menu-separator" role="separator" />
      <button type="button" role="menuitem" disabled={pinned} onClick={run(onCloseTab)}><X aria-hidden="true" size={15} /> Schließen</button>
      <button type="button" role="menuitem" disabled={!canCloseOthers} onClick={run(onCloseOthers)}><X aria-hidden="true" size={15} /> Andere schließen</button>
      <button type="button" role="menuitem" disabled={!canCloseRight} onClick={run(onCloseRight)}><ArrowRight aria-hidden="true" size={15} /> Rechts davon schließen</button>
      <button type="button" role="menuitem" disabled={!canCloseAll} onClick={run(onCloseAll)}><ListX aria-hidden="true" size={15} /> Alle schließen</button>
    </div>
  )
}

const INITIAL_UPDATE_STATE: UpdateState = {
  status: 'idle',
  supported: false,
  currentVersion: APP_VERSION,
  latestVersion: null,
  publishedAt: null,
  releaseNotes: [],
  downloadedBytes: 0,
  totalBytes: 0,
  progress: 0,
  error: null,
  block: null,
  checkedAt: null,
  installationKind: 'managed-appimage',
  autoCheckUpdates: true,
  autoDownloadUpdates: true,
  installUpdatesOnQuit: true,
  updateChannel: 'stable',
}

const stripExtension = (name: string) => originalName(name).replace(/\.(md|markdown|famd|pdf)$/i, '')
function collectTreePaths(entries: VaultEntry[], files = false, out: string[] = []): string[] {
  for (const entry of entries) {
    if (!files || entry.kind !== 'folder') out.push(entry.relativePath)
    if (entry.children) collectTreePaths(entry.children, files, out)
  }
  return out
}
/** Background indexing waits this long after the file tree first appears. */
const DOC_SEARCH_START_DELAY_MS = 1_500

const fileName = (path: string) => path.split('/').pop() ?? path
const parentPath = (path: string) => path.split('/').slice(0, -1).join('/')
const NOTE_INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const NOTE_WORKSHEET_MARKER = /<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->/gu

const noteInkId = (content: string) => NOTE_INK_MARKER.exec(content)?.[1] ?? null

/** History of a PDF note lives in its .famd companion. */
const historyPathFor = (path: string) => isPdfNotePath(path) ? companionNotePath(path, '.famd') : path

type NoteCompanionFields = {
  ink: DrawingLibraryDocument | null
  pageStats: unknown
  paperStyle: PaperStyle | null
  noteLinks: NoteLinkRecord[]
  noteBackups: NoteBackupSnapshot[]
  textFields: NoteTextField[]
}

/** The page of this very note whose board has closed without getting it into the file (`UnsavedInk`). */
let waitingInkPage: (path: string) => Promise<{ key: string; page: DrawingSavePayload } | null> = async () => null
/** One in-flight companion read per note, shared by open, ink, and the field effect. */
const noteCompanionLoads = new Map<string, Promise<NoteCompanionFields | null>>()

/** Used only when the desktop build has no combined companion read. */
const readCompanionFields = async (path: string): Promise<NoteCompanionFields> => {
  const api = window.fanotes
  const [pageStats, paperStyle, noteLinks, noteBackups, ink] = await Promise.all([
    api.readNotePageStats?.(path) ?? null,
    api.readNotePaperStyle?.(path) ?? null,
    api.readNoteLinks?.(path) ?? [],
    api.readNoteBackups?.(path) ?? [],
    typeof api.readFamdInk === 'function' ? api.readFamdInk(path).catch(() => null) : null,
  ])
  return {
    ink: ink ?? null,
    pageStats: pageStats ?? null,
    paperStyle: paperStyle ?? null,
    noteLinks: Array.isArray(noteLinks) ? noteLinks : [],
    noteBackups: Array.isArray(noteBackups) ? noteBackups : [],
    textFields: [],
  }
}

/**
 * The note is locked, but the lock can end by itself or by the user's choice: the editor keeps the focus and holds what is
 * typed until then (lib/heldTyping.ts). An archive note of the web app stays read-only.
 */
const noteLockHoldsKeys = (mutating: boolean, hold: TabHold | undefined) => mutating || (hold !== undefined && hold.kind !== 'archive')

/** `path` at `turn`: the note's name when the first of these strokes was made. `kept`: how the rest of the app sees them (`keptStrokesRef`). */
type WaitingInk = { path: string; turn: number; page: DrawingSavePayload; ink: CarriedInk<InkStroke>; kept: { path: string }; end: () => void; handOn: KeepsInk; judged?: { version: string; same: boolean; at: number }; asking?: boolean }

const attachNoteInk = (content: string, id: string) => {
  if (noteInkId(content)) return content
  // The marker line is hidden in the editor; a blank line before it is not.
  // That blank line grew the text on the first ink save and pushed a
  // worksheet below it away from the ink just written on it.
  const separator = content && !content.endsWith('\n') ? '\n' : ''
  return `${content}${separator}<!-- fanotes-ink:${id} -->\n`
}

const OFFICE_NOTES_ACCEPTED = 'fanotes.office-notes-accepted.v1'
const officeNotesAccepted = () => { try { return localStorage.getItem(OFFICE_NOTES_ACCEPTED) === '1' } catch { return false } }
const acceptOfficeNotes = () => { try { localStorage.setItem(OFFICE_NOTES_ACCEPTED, '1') } catch { /* asked again next time */ } }

/**
 * The note's saved handwriting: the `.famd` companion first (it is rewritten
 * on every ink save), then the drawing-library record the note's ink marker
 * points at. Every path that opens ink for a note goes through this, so the
 * pen never resumes from an older copy of the page.
 */
/**
 * `fresh`: the file was just written, so a read that began before does not count. `sure`: for a board, a read that failed is
 * thrown and never taken for a page without ink (the web app has its notes in memory: asking again would answer the same).
 * `unsaved`: also with `fresh`, a page that could not be saved yet comes before the file (for a board; showWrittenInk wants the file).
 */
const readNoteInk = async (path: string, content: string, { fresh = false, sure = false, unsaved = !fresh }: { fresh?: boolean; sure?: boolean; unsaved?: boolean } = {}): Promise<DrawingLibraryDocument | null> => {
  // A file outside the vault has no ink, whatever its text says.
  if (isExternalNotePath(path)) return null
  const markerId = noteInkId(content)
  const waiting = unsaved ? await waitingInkPage(path) : null
  if (waiting) {
    const { key, page } = waiting
    // The next board knows of which note this page is, also when that had no handwriting (an empty `inkBase` says nothing).
    const inkBase = await inkBaseOf(page)
    return { id: page.id ?? markerId ?? '', title: page.title, updatedAt: '', imageRelativePath: '', dataRelativePath: '', drawingJson: page.drawingJson, pageKey: key, ...(inkBase === undefined ? {} : { inkVersion: inkBase }) }
  }
  const pending = fresh ? undefined : noteCompanionLoads.get(path)
  if (pending) {
    try {
      const loaded = await pending
      if (loaded?.ink) {
        noteHasInk(path)
        return noteInkDocument(loaded.ink, markerId)
      }
    } catch {
      // The shared read failed; the file read below is the fallback.
    }
  }
  if (typeof window.fanotes.readFamdInk === 'function') {
    try {
      const embedded = await window.fanotes.readFamdInk(path)
      if (embedded) {
        noteHasInk(path)
        return noteInkDocument(embedded, markerId)
      }
      noteWithoutInk(path)
    } catch (error) {
      // Strokes are there that nobody could read: a board given this shows that and stays read-only, instead of an empty page to write on.
      if (isUnreadableInkRecord(error)) return unreadableInkDocument(markerId)
      if (sure && window.fanotes.platform !== 'web' && window.fanotes.platform !== 'browser-preview') throw error
      // Fall through to the drawing library.
    }
  }
  if (!markerId) return null
  try {
    return await window.fanotes.readDrawing(markerId)
  } catch {
    return null
  }
}

const noteWorksheetIds = (content: string) => content.includes('fanotes-worksheet') ? [...content.matchAll(NOTE_WORKSHEET_MARKER)].map((match) => match[1]) : []

const attachWorksheet = (content: string, id: string) => {
  if (noteWorksheetIds(content).includes(id)) return content
  const separator = content && !content.endsWith('\n') ? '\n\n' : content ? '\n' : ''
  return `${content}${separator}<!-- fanotes-worksheet:${id} -->\n`
}

const stripNoteMetadata = (content: string) => content
  .replace(NOTE_INK_MARKER, '')
  .replace(NOTE_WORKSHEET_MARKER, '')
  .replace(/(?:^|\n)<!--\s*fanotes-famd:v1[\s\S]*$/u, '')
const visibleNoteContent = (content: string) => stripNoteMetadata(content).trim()

const normalizePath = (value: string) => {
  const parts: string[] = []
  value.replace(/\\/g, '/').split('/').forEach((part) => {
    if (!part || part === '.') return
    if (part === '..') parts.pop()
    else parts.push(part)
  })
  return parts.join('/')
}

const relativeVaultPath = (fromFile: string, target: string) => {
  const from = parentPath(fromFile).split('/').filter(Boolean)
  const to = normalizePath(target).split('/').filter(Boolean)
  let shared = 0
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared += 1
  return [...from.slice(shared).map(() => '..'), ...to.slice(shared)].join('/') || fileName(target)
}

const countEntries = (entries: VaultEntry[]): { files: number; folders: number } => entries.reduce((total, entry) => {
  // Only notes count; PDFs, images and other attachments do not.
  if (entry.kind === 'file') total.files += /\.(?:md|markdown|famd)$/iu.test(entry.name) ? 1 : 0
  else {
    total.folders += 1
    const children = countEntries(entry.children ?? [])
    total.files += children.files
    total.folders += children.folders
  }
  return total
}, { files: 0, folders: 0 })

const isMarkdownTreeFile = (entry: VaultEntry) => (
  entry.kind === 'file' && ['md', '.md', 'famd', '.famd', 'markdown'].includes(entry.extension || '')
)

const firstMarkdown = (entries: VaultEntry[]): string | undefined => {
  const welcome = entries.find((entry) => entry.kind === 'file' && entry.name.toLocaleLowerCase('de') === 'willkommen.md')
  if (welcome) return welcome.relativePath
  for (const entry of entries) {
    if (isMarkdownTreeFile(entry)) return entry.relativePath
    if (entry.kind === 'folder') {
      const nested = firstMarkdown(entry.children ?? [])
      if (nested) return nested
    }
  }
  return undefined
}

const firstPdfNote = (entries: VaultEntry[]): string | undefined => {
  for (const entry of entries) {
    if (entry.kind === 'file' && isPdfNotePath(entry.relativePath)) return entry.relativePath
    if (entry.kind === 'folder') {
      const nested = firstPdfNote(entry.children ?? [])
      if (nested) return nested
    }
  }
  return undefined
}

const firstNote = (entries: VaultEntry[]): string | undefined => firstMarkdown(entries) ?? firstPdfNote(entries)

const folderPaths = (entries: VaultEntry[]): Set<string> => {
  const paths = new Set<string>()
  const visit = (items: VaultEntry[]) => items.forEach((entry) => {
    if (entry.kind === 'folder') {
      paths.add(entry.relativePath)
      visit(entry.children ?? [])
    }
  })
  visit(entries)
  return paths
}

const filePaths = (entries: VaultEntry[]): Set<string> => {
  const paths = new Set<string>()
  const visit = (items: VaultEntry[]) => items.forEach((entry) => {
    if (entry.kind === 'file') paths.add(entry.relativePath)
    else visit(entry.children ?? [])
  })
  visit(entries)
  return paths
}

const formatDate = (pattern: string, date = new Date()) => formatNoteStamp(pattern, date)

const isLightTheme = (theme: string, desktop?: DesktopThemeState | null) =>
  theme === 'hyprland' ? Boolean(desktop && !desktop.dark) : LIGHT_THEMES.includes(theme)

const saveExportFile = (filename: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/** Keystrokes closer together than this share one vault search request. */
const SEARCH_COALESCE_MS = 35

/** Fatal startup screen: the technical text stays behind a collapsed "Details" and never replaces the German summary. */
function FatalDetails({ raw }: { raw: string }) {
  const { summary, details } = describeStartupFailure(raw)
  return (
    <>
      <code>{summary}</code>
      {details && <details className="fatal-details"><summary>Details</summary><pre>{details}</pre></details>}
    </>
  )
}

/** Palette entries that open a specific setting (scrolls to and highlights its card). */
const SETTINGS_DEEP_LINKS: Array<{ label: string; detail: string; section: SettingsSection; target: string; keywords: string; desktopOnly?: boolean }> = [
  { label: 'Farbschema & Themes', detail: 'Darstellung', section: 'appearance', target: 'settings-surface', keywords: 'theme dunkel hell akzent farbe sprache' },
  { label: 'Schriften & Textgrößen', detail: 'Darstellung', section: 'appearance', target: 'settings-typography', keywords: 'schrift font größe zeilenhöhe' },
  { label: 'Rechtschreibprüfung & Autokorrektur', detail: 'Editor', section: 'editor', target: 'settings-editor', keywords: 'rechtschreibung spellcheck autokorrektur zoom zeilennummern wortzahl' },
  { label: 'Papier & Stift', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet', keywords: 'tablet karos linien stiftfarbe stiftbreite druck glättung' },
  { label: 'Stifte- und Tablett-Tasten', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-tablet-buttons', keywords: 'wacom tablett taste barrel radierer expresskey', desktopOnly: true },
  { label: 'Handschrifterkennung', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-recognition', keywords: 'ocr handschrift text mathematik erkennung sprache' },
  { label: 'Vault & Speicherort', detail: 'Dateien & Vault', section: 'files', target: 'settings-vault', keywords: 'ordner wechseln pfad notizen speicherort' },
  { label: 'Automatisches Speichern & Datumsformat', detail: 'Dateien & Vault', section: 'files', target: 'settings-files', keywords: 'autosave datumsformat standardordner' },
  { label: 'Update-Kanal (Stable, Beta, Nightly)', detail: 'Updates', section: 'updates', target: 'settings-update-channel', keywords: 'stable beta nightly kanal channel version' },
  { label: 'RAM- und Leistungslimits', detail: 'Erweitert', section: 'advanced', target: 'settings-resources', keywords: 'ram speicher cpu threads performance ocr', desktopOnly: true },
  { label: 'Eigenes CSS', detail: 'Erweitert', section: 'advanced', target: 'settings-css', keywords: 'custom style design code variablen' },
]

/** Sections of the "Weitere Notizaktionen" menu (the toolbar registry gives every item its section). */
const MAIN_SECTION: Record<string, string> = {
  outline: 'view', insertDate: 'write', insertDateTime: 'write', insertPdf: 'write', insertNote: 'write', toggleTask: 'write',
  duplicate: 'file', wikiLink: 'file', export: 'file', history: 'file', split: 'file', popOut: 'file', reveal: 'file',
  linkPlace: 'tools', textField: 'tools', importSheet: 'tools', ai: 'tools', fullscreen: 'tools',
}
const MAIN_SECTION_LABEL: Record<string, string> = { view: 'Ansicht', write: 'Schreiben', file: 'Datei', tools: 'Werkzeuge' }

const collectFolderPaths = (entries: VaultEntry[], out: string[] = []): string[] => {
  for (const entry of entries) {
    if (entry.kind !== 'folder') continue
    out.push(entry.relativePath)
    if (entry.children) collectFolderPaths(entry.children, out)
  }
  return out
}

/** Shared by a link for editing or with a person: there can be a live document of the note, whoever has it open now. */
const isSharedNote = (path: string) => publicShareLive.isBound(path) || publicShareLive.isPaused(path) || userShares.isShared(path)

export default function App({ startupBootstrap }: AppProps) {
  const isWeb = window.fanotes?.platform === 'web'
  /** The real desktop shell (not the web build or the browser preview): sidebar quick access and multi-select live here. */
  const isDesktopShell = window.fanotes?.platform !== 'web' && window.fanotes?.platform !== 'browser-preview'
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null)
  const [officeBusy, setOfficeBusy] = useState<{ path: string; reconvert: boolean } | null>(null)
  const officeBusyRef = useRef<string | null>(null)
  const officeToastedRef = useRef<Set<string>>(new Set())
  /** Puts a picture into the open note (set once the sheet code below exists). */
  /** The note the last render showed; `updateContent` writes to that one, not to `activePathRef`. */
  const renderedActivePathRef = useRef<string | null>(null)
  const dropImageRef = useRef<((file: File) => Promise<void>) | null>(null)
  const pdfInsertPointRef = useRef<{ x: number; y: number } | null>(null)
  const startInsertPdfRef = useRef<((source?: { name: string; bytes: Uint8Array }, at?: { x: number; y: number }) => Promise<void>) | null>(null)
  /** PDF notes: the spot of the last click on a page (fractions of it); a paste without a point goes there. */
  const pdfPastePointRef = useRef<{ page: number; side: boolean; u: number; v: number } | null>(null)
  /** When the PDF page menu asked for a paste (a paste without a picture then says so). */
  const pictureMenuPasteRef = useRef(0)
  const pictureInputRef = useRef<HTMLInputElement>(null)
  const pdfActiveRef = useRef(false)
  const [pdfPictureMenu, setPdfPictureMenu] = useState<{ x: number; y: number; canCopy: boolean; kind: 'pdf' | 'note' } | null>(null)
  const [tree, setTree] = useState<VaultEntry[]>([])
  const [tabs, setTabs] = useState<NoteTab[]>([])
  /**
   * Gives an open note a text that did not come from its editor, and the editor has it when this returns. Rendered a
   * moment later instead, a key reported in between would be booked over the old text and the save would undo the new one.
   */
  const showTabsNow = useCallback((update: (current: NoteTab[]) => NoteTab[]) => { flushSync(() => setTabs(update)) }, [])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [settings, setSettings] = useState<AppSettings>(() => defaultSettingsForPlatform(window.fanotes?.platform))
  useEffect(() => {
    writeSharedZoomSpeed(settings.viewZoomSpeed)
  }, [settings.viewZoomSpeed])
  // The second split pane drives its own camera: zooming one sheet must never
  // move the other. The main pane stays on the shared store the ink board uses.
  const splitPaperViewStore = useMemo<PaperViewStore>(() => createPaperViewStore(), [])
  useEffect(() => {
    writeSharedZoomMaxPercent(settings.viewZoomMax ?? 800)
    for (const store of [sharedPaperViewStore, splitPaperViewStore]) {
      const view = store.read()
      const zoom = clampViewZoom(view.zoom)
      store.write(zoom === view.zoom ? { ...view } : { ...view, zoom })
    }
  }, [settings.viewZoomMax, splitPaperViewStore])
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [sidebarVisible, setSidebarVisible] = useState(() => !window.matchMedia(NARROW_WINDOW).matches)
  // A window made narrow folds the sidebar away, a wide one shows it again unless it was folded by hand before.
  const foldedByWidthRef = useRef(!sidebarVisible)
  const sidebarVisibleRef = useRef(sidebarVisible)
  sidebarVisibleRef.current = sidebarVisible
  useEffect(() => {
    let narrow = window.matchMedia(NARROW_WINDOW).matches
    const follow = () => {
      const now = window.matchMedia(NARROW_WINDOW).matches
      if (now === narrow) return
      narrow = now
      if (now) foldedByWidthRef.current = sidebarVisibleRef.current
      // Drawn before the open page looks at the new width (capture, flushSync): otherwise it takes the width of the
      // whole window without a sidebar and keeps it.
      if (now || foldedByWidthRef.current) flushSync(() => setSidebarVisible(!now))
    }
    window.addEventListener('resize', follow, true)
    return () => window.removeEventListener('resize', follow, true)
  }, [])
  const [inspectorVisible, setInspectorVisible] = useState(false)
  // Window fullscreen where only the toolbar and the document stay. Pure CSS hides the rest, so leaving restores the layout as it was.
  const [toolbarFullscreen, setToolbarFullscreen] = useState(false)
  const [drawingOpen, setDrawingOpen] = useState(false)
  const [drawingSession, setDrawingSession] = useState<DrawingSession>(EMPTY_DRAWING_SESSION)
  const [worksheetSession, setWorksheetSession] = useState<WorksheetSession>({ key: 0, documents: [] })
  const [worksheetImportOpen, setWorksheetImportOpen] = useState(false)
  const [worksheetImportBusy, setWorksheetImportBusy] = useState(false)
  const [insertPdf, setInsertPdf] = useState<InsertPdfRequest | null>(null)
  const [insertPdfBusy, setInsertPdfBusy] = useState(false)
  const [insertPdfProgress, setInsertPdfProgress] = useState<number | null>(null)
  const [insertPdfError, setInsertPdfError] = useState<string | null>(null)
  const [oneNoteDialogOpen, setOneNoteDialogOpen] = useState(false)
  const [mutatingEntryPaths, setMutatingEntryPaths] = useState<string[]>([])
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [homeworkOpen, setHomeworkOpen] = useState(false)
  const [homeworkReloadToken, setHomeworkReloadToken] = useState(0)
  const [calendarReloadToken, setCalendarReloadToken] = useState(0)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [kantiOpen, setKantiOpen] = useState(false)
  /** A grade notification asked the Kanti+ tab for this section; `seq` makes the same section count again. */
  const [kantiFocus, setKantiFocus] = useState<KantiFocus>(null)
  const schoolState = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  /** A Kanti+ notification asked the calendar to show this day (`YYYY-MM-DD`); `seq` makes the same day count again. */
  const [calendarFocus, setCalendarFocus] = useState<{ day: string, seq: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [editorMenuOpen, setEditorMenuOpen] = useState(false)
  const [sidebarToolsOpen, setSidebarToolsOpen] = useState(false)
  // Search-row slot that receives the folder tree's collapse/expand-all button.
  // Heading-fold memory is scoped per vault (hash of the vault path).
  const headingFoldScopeRef = useRef('')
  headingFoldScopeRef.current = headingFoldScope(bootstrap?.vaultPath)
  setTypedTextScope(bootstrap?.vaultPath ?? '')
  const [foldSlot, setFoldSlot] = useState<HTMLElement | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [lmStudioOpen, setLmStudioOpen] = useState(false)
  const [aiActionsRequest, setAiActionsRequest] = useState<AiActionsRequest>(null)
  const aiActionsAvailable = useMemo(() => aiRunSupported(), [])
  // "Mit AI beantworten" on selections: only when a provider and model are connected.
  const aiAskConnected = activeAiConnection(settings) !== null
  /** "Answer with AI" context: the whole open note (text and text boxes) or the PDF's text. */
  const aiAskDocumentContext = useCallback(async (source: 'pdf' | 'note' | 'ink'): Promise<string> => {
    const tab = tabsRef.current.find((candidate) => candidate.path === activePathRef.current)
    if (!tab) return ''
    if (source === 'pdf' && (tab.kind === 'pdf' || isPdfNotePath(tab.path))) {
      const { readPdfPageTexts } = await import('./lib/pdfPageText')
      const { pages, truncated } = await readPdfPageTexts(tab.path)
      return pages.map((page) => `[Seite ${page.page}]\n${page.text}`).join('\n\n') + (truncated ? '\n[…]' : '')
    }
    return aiAskNoteText(tab.content, noteTextFieldsRef.current.map((field) => field.text))
  }, [])
  useEffect(() => { setAiAskAvailable(aiAskConnected) }, [aiAskConnected])
  const [glyphenWerkOpen, setGlyphenWerkOpen] = useState(false)
  /** The `.story` project open in the writing mode (full screen). */
  const [writingPath, setWritingPath] = useState<string | null>(null)
  const writingPathRef = useRef<string | null>(null)
  writingPathRef.current = writingPath
  const [glyphenWerkView, setGlyphenWerkView] = useState<GlyphenWerkView>('teach')
  const [glyphenWerkSampleCount, setGlyphenWerkSampleCount] = useState<number | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const searchQueryRef = useRef('')
  searchQueryRef.current = searchQuery
  /** The words the last hit was opened from: they stand in the field, selected, when the search is opened the next time. */
  const lastSearchRef = useRef('')
  /** Those words, as long as the search shows them and nobody typed: closed like that, the sidebar field is empty again. */
  const recalledSearchRef = useRef('')
  const [searchFocus, setSearchFocus] = useState({ token: 0, words: '' })
  /** Where the cursor was when the search was opened: closed without a hit, it goes back there. */
  const searchOpenerRef = useRef<HTMLElement | null>(null)
  const openSearch = useCallback((from: Element | null = document.activeElement) => {
    // Not a control of the sidebar or of the search itself: its field would open the search again.
    if (!from?.closest('.search-panel')) searchOpenerRef.current = from instanceof HTMLElement && from !== document.body && !from.closest('.sidebar') ? from : null
    const words = searchQueryRef.current || lastSearchRef.current
    if (words && !searchQueryRef.current) {
      recalledSearchRef.current = words
      setSearchQuery(words)
    }
    setSearchFocus((current) => ({ token: current.token + 1, words }))
    setSearchOpen(true)
  }, [])
  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    const opener = searchOpenerRef.current
    searchOpenerRef.current = null
    if (opener?.isConnected) opener.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (searchOpen) return
    if (recalledSearchRef.current && searchQueryRef.current === recalledSearchRef.current) setSearchQuery('')
    recalledSearchRef.current = ''
  }, [searchOpen])
  const [searchHits, setSearchHits] = useState<SearchHit[]>([])
  const [searchFailed, setSearchFailed] = useState(false)
  const [inkReveal, setInkReveal] = useState<{ path: string; y: number; token: number } | null>(null)
  const [boxReveal, setBoxReveal] = useState<{ path: string; id: string } | null>(null)
  const [studyOpen, setStudyOpen] = useState(false)
  /** Web pages open read-only in their own tabs beside the note tabs (desktop only, src/components/HtmlFileView.tsx). */
  const [htmlTabs, setHtmlTabs] = useState<Array<{ path: string; title: string }>>([])
  const [htmlActivePath, setHtmlActivePath] = useState<string | null>(null)
  /** Closes every view that replaces the note area. Every opener (a note, Notizen, the overview, the calendar, ...) goes
   * through here, so a view added later can't stay on screen over the note; the search panel is the caller's choice. */
  const closeMainViews = useCallback(() => {
    setOverviewOpen(false)
    setHomeworkOpen(false)
    setCalendarOpen(false)
    setKantiOpen(false)
    setGlyphenWerkOpen(false)
    setStudyOpen(false)
    setHtmlActivePath(null)
  }, [])
  const mainViewOpenRef = useRef(false)
  mainViewOpenRef.current = overviewOpen || homeworkOpen || calendarOpen || kantiOpen || glyphenWerkOpen || studyOpen || htmlActivePath !== null
  const [cardsOpen, setCardsOpen] = useState(false)
  const [searchLoading, setSearchLoading] = useState(false)
  const [focusToken, setFocusToken] = useState(0)
  const noteOpenChainRef = useRef<Promise<void>>(Promise.resolve())
  /** Asks the file tree to start inline renaming of a freshly created note or folder. */
  const [renameRequest, setRenameRequest] = useState<{ path: string; token: number } | null>(null)
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [updateState, setUpdateState] = useState<UpdateState>(INITIAL_UPDATE_STATE)
  const [bugReportOpen, setBugReportOpen] = useState(false)
  const [workRequestsOpen, setWorkRequestsOpen] = useState(false)
  const [workRequestsAllowed, setWorkRequestsAllowed] = useState(false)
  const workRequestsClient = useMemo(() => new WorkRequestsClient({ getSession: () => syncEngine.getSession() }), [])
  const [addonStoreOpen, setAddonStoreOpen] = useState(false)
  const [addonPrompt, setAddonPrompt] = useState<AddonPromptRequest | null>(null)
  const addonState = useSyncExternalStore(addonRuntime.subscribe, addonRuntime.getState, addonRuntime.getState)
  const syncState = useSyncExternalStore(syncEngine.subscribe, syncEngine.getState, syncEngine.getState)
  const syncAccountId = syncState.account?.accountId ?? null
  // Account statistics (src/lib/accountStats.ts): this device's file in `.fanotes/stats/`, synced with the vault.
  // Nobody waits for them. At the pace of ink saves they do not send a big note again while someone writes in it.
  const accountStats = useMemo(() => {
    if (typeof window.fanotes?.writeAccountStats !== 'function') return null
    const store = createAccountStatsStore({ host: () => window.fanotes, onWritten: () => syncEngine.notifyInkSaved() })
    setAccountStatsStore(store)
    return store
  }, [])
  const accountStatsRef = useRef(accountStats)
  accountStatsRef.current = accountStats
  const accountStatsCycleRef = useRef<{ vault: string | null; lastSyncAt: string | null }>({ vault: null, lastSyncAt: null })
  useEffect(() => {
    if (!accountStats) return
    const vault = bootstrap && !bootstrap.onboardingRequired ? bootstrap.vaultPath || null : null
    accountStats.setVault(vault)
    if (accountStatsCycleRef.current.vault !== vault) accountStatsCycleRef.current = { vault, lastSyncAt: syncState.lastSyncAt }
    // Signed in with cloud sync: the first finished cycle may bring this device's file back; only then may it be created.
    const local = syncState.status === 'unavailable' || syncState.status === 'signed-out' || !syncState.account || !syncState.vaultSync || Boolean(syncState.foreignVault)
    const cycled = Boolean(syncState.lastSyncAt) && syncState.lastSyncAt !== accountStatsCycleRef.current.lastSyncAt
    accountStats.setCanCreate(Boolean(vault) && (local || cycled))
  }, [accountStats, bootstrap, syncState.status, syncState.account, syncState.vaultSync, syncState.foreignVault, syncState.lastSyncAt])
  useEffect(() => {
    if (!accountStats) return undefined
    const onHide = () => { if (document.hidden) void accountStats.flush() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('beforeunload', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('beforeunload', onHide)
    }
  }, [accountStats])
  const syncApi = window.fanotes?.sync ?? null
  // .fanote conversion (docs/FANOTE_FORMAT.md 11): starts when the flag is on, after sign-in changes and sync settles.
  const fanoteFormatOn = settings.experimentalFanoteFormat === true || window.fanotes?.fanoteFormatForced === true
  // The saved settings are in once the bootstrap arrived; before, `settings` are the defaults (review 2, H3).
  const settingsLoaded = bootstrap !== null
  const showOldNotesImportRef = useRef<((result: OldNotesImport) => Promise<void>) | null>(null)
  useEffect(() => {
    if (!settingsLoaded) return
    // Shared notes stay in the legacy format (docs/FANOTE_FORMAT.md 9): the conversion skips every shared root.
    oldNotesImporter.attach(window.fanotes?.fanoteImport, syncEngine, {
      sharedRoots: () => userShares.sharedRoots(),
      onImported: (result) => { void showOldNotesImportRef.current?.(result) },
      onLooseInk: () => { void refreshTree().catch(() => undefined) },
    })
    fanoteMigration.attach(window.fanotes?.fanoteConvert, syncEngine, fanoteFormatOn, {
      importer: oldNotesImporter,
      sharedRoots: () => userShares.sharedRoots(),
      openNotes: () => [...tabsRef.current.map((tab) => tab.path), ...[activePathRef.current, splitPathRef.current].filter((path) => path !== null)],
      // Only when a pass really converted something new, and naming the device the old-format files came from.
      onStragglers: ({ converted, from }) => {
        const device = from.length ? from.join(', ') : ''
        const de = device
          ? `${converted === 1 ? '1 Notiz' : `${converted} Notizen`} von „${device}“ ${converted === 1 ? 'wurde' : 'wurden'} ins neue Format umgewandelt.`
          : `${converted === 1 ? '1 Notiz' : `${converted} Notizen`} im alten Format ${converted === 1 ? 'wurde' : 'wurden'} ins neue Format umgewandelt.`
        const en = device
          ? `${converted === 1 ? '1 note' : `${converted} notes`} from “${device}” converted to the new format.`
          : `${converted === 1 ? '1 note' : `${converted} notes`} in the old format converted to the new format.`
        syncDepsRef.current.toast(uiText(de, en), 'info')
      },
    })
    void fanoteMigration.maybeStart()
  }, [settingsLoaded, fanoteFormatOn, syncAccountId, syncState.vaultId, bootstrap?.vaultPath, syncState.vaultSync, syncState.status === 'signed-out', syncState.status === 'unavailable'])
  // Whether new notes may be archives follows the account's state (another device converts or converts back): asked
  // again after sync cycles, at most once a minute.
  useEffect(() => { void fanoteMigration.updateNotePolicy() }, [syncState.lastSyncAt])
  useEffect(() => {
    let cancelled = false
    setWorkRequestsAllowed(false)
    if (syncAccountId) void workRequestsClient.capabilities().then((allowed) => { if (!cancelled) setWorkRequestsAllowed(allowed) })
    return () => { cancelled = true }
  }, [syncAccountId, workRequestsClient])
  const openWorkRequestsOrBugReport = useCallback(() => { if (workRequestsAllowed) setWorkRequestsOpen(true); else setBugReportOpen(true) }, [workRequestsAllowed])
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined)
  const [settingsTarget, setSettingsTarget] = useState<string | undefined>(undefined)
  const [shareWithUser, setShareWithUser] = useState<ShareWithUserTarget | null>(null)
  const [shareLinkDialog, setShareLinkDialog] = useState<ShareLinkDialogState | null>(null)
  const shareInFlight = useRef(false)
  const shareEditRef = useRef<ShareEditClient | null>(null)
  // Notes a share join finished (share id, share path, vault path); a retry after a partial failure skips them. Pictures are not bound, so they are listed here.
  const shareJoinDoneRef = useRef<{ shareId: string; sharePath: string; vaultPath: string }[]>([])
  const shareEditApplyingRef = useRef(false)
  const [sharePeople, setSharePeople] = useState<SharePeople | null>(null)
  // Test seam for scripts/check-share-presence.mjs: a live share needs a server, the presence UI only needs this state.
  useEffect(() => {
    const onTestPeople = (event: Event) => setSharePeople((event as CustomEvent<SharePeople | null>).detail ?? null)
    window.addEventListener('fanotes:test-share-people', onTestPeople)
    return () => window.removeEventListener('fanotes:test-share-people', onTestPeople)
  }, [])
  const [shareJoin, setShareJoin] = useState<ShareOpenState | null>(null)
  // Editable link shares: the FaNotes username asked for before sharing or joining, and the joiner's identity.
  const claimOfferedRef = useRef(false)
  const [shareUsernameAsk, setShareUsernameAsk] = useState<{ purpose: 'owner' | 'join'; resolve: (identity: PublicShareIdentity | null) => void } | null>(null)
  const shareJoinIdentityRef = useRef<PublicShareIdentity | null>(null)
  const shareInkSessionRef = useRef('')
  const [shareSessionToken, setShareSessionToken] = useState(0)
  const addonNoteChangedRef = useRef<((path: string, content: string) => void) | null>(null)
  const [confirmRequest, setConfirmRequest] = useState<{
    message: string
    title?: string
    confirmLabel?: string
    /** false: it creates something, nothing is lost. */
    danger?: boolean
    resolve: (value: boolean) => void
  } | null>(null)
  const [remoteSupportSession, setRemoteSupportSession] = useState<RemoteSupportSession | null>(null)
  const [revealPath, setRevealPath] = useState<string | null>(null)
  const [tagIndex, setTagIndexRaw] = useState<Record<string, string[]>>({})
  // A Markdown file outside the vault is no vault note: its tags never reach the tag list.
  const setTagIndex = useCallback((action: SetStateAction<Record<string, string[]>>) => setTagIndexRaw((current) => {
    const next = typeof action === 'function' ? action(current) : action
    return Object.keys(next).some(isExternalNotePath) ? Object.fromEntries(Object.entries(next).filter(([key]) => !isExternalNotePath(key))) : next
  }), [])
  const [notePaperByPath, setNotePaperByPath] = useState<Record<string, PaperStyle>>({})
  const [noteLinks, setNoteLinks] = useState<NoteLinkRecord[]>([])
  const [noteTextFields, setNoteTextFields] = useState<NoteTextField[]>([])
  const [noteLinkPlacing, setNoteLinkPlacing] = useState(false)
  const [textFieldPlacing, setTextFieldPlacing] = useState(false)
  const unifiedPaperRef = useRef<HTMLElement | null>(null)
  const [selectedTextFieldId, setSelectedTextFieldId] = useState<string | null>(null)
  const [textFieldFocusId, setTextFieldFocusId] = useState<string | null>(null)
  const [noteLinkStyle, setNoteLinkStyle] = useState<NoteLinkStyleId>('symbol')
  const [selectedNoteLinkId, setSelectedNoteLinkId] = useState<string | null>(null)
  const [noteHistory, setNoteHistory] = useState<NoteHistory>(EMPTY_NOTE_HISTORY)
  /** Notes pinned to the top of the sidebar, per vault. */
  const pinnedStorageKey = `fanotes.pinnedNotes.v1:${bootstrap?.vaultPath || 'default'}`
  const [pinnedNotes, setPinnedNotes] = useState<string[]>([])
  useEffect(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(pinnedStorageKey) ?? '[]')
      setPinnedNotes(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
    } catch { setPinnedNotes([]) }
  }, [pinnedStorageKey])
  const pinnedNotesRef = useRef<string[]>([])
  pinnedNotesRef.current = pinnedNotes
  const updatePinnedNotes = useCallback((update: (current: string[]) => string[]) => {
    setPinnedNotes((current) => {
      const next = update(current)
      try { window.localStorage.setItem(pinnedStorageKey, JSON.stringify(next)) } catch { /* pins last for this session */ }
      return next
    })
  }, [pinnedStorageKey])
  const togglePinnedNote = useCallback((path: string) => {
    if (isExternalNotePath(path)) return
    updatePinnedNotes((current) => current.includes(path) ? current.filter((item) => item !== path) : [...current, path])
  }, [updatePinnedNotes])
  const [noteBackups, setNoteBackups] = useState<NoteBackupSnapshot[]>([])
  const [backupMenuOpen, setBackupMenuOpen] = useState(false)
  const editorMenuRef = useRef<HTMLDivElement>(null)
  const backupMenuRef = useRef<HTMLDivElement>(null)
  const closeEditorMenu = useCallback(() => setEditorMenuOpen(false), [])
  const closeBackupMenu = useCallback(() => setBackupMenuOpen(false), [])
  const onEditorMenuKeyDown = useMenuKeyboard(editorMenuRef, editorMenuOpen, closeEditorMenu)
  const onBackupMenuKeyDown = useMenuKeyboard(backupMenuRef, backupMenuOpen, closeBackupMenu)
  const [subjectBooks, setSubjectBooks] = useState<SubjectBookRecord[]>([])
  const [subjectBooksDisk, setSubjectBooksDisk] = useState<SubjectBookRecord[]>([])
  const [subjectBooksReady, setSubjectBooksReady] = useState(false)
  const [subjectBooksHydrating, setSubjectBooksHydrating] = useState(false)
  const [bookOpen, setBookOpen] = useState(false)
  const [bookPlacement, setBookPlacement] = useState<SubjectBookPlacement>('rechts')
  const popoutBookPath = typeof window === 'undefined' ? '' : (() => {
    const match = /^#subject-book=(.+)$/u.exec(window.location.hash)
    if (!match) return ''
    try { return decodeURIComponent(match[1]) } catch { return '' }
  })()
  const [tagDraft, setTagDraft] = useState('')
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const tagMenuRef = useRef<HTMLDivElement>(null)
  const tagPopoverRef = useRef<HTMLDivElement>(null)
  const closeTagMenu = useCallback(() => setTagMenuOpen(false), [])
  const onTagMenuKeyDown = useMenuKeyboard(tagPopoverRef, tagMenuOpen, closeTagMenu, { selector: 'button:not(:disabled), input:not(:disabled)', tab: 'edge', initial: 'input' })
  const [splitPath, setSplitPath] = useState<string | null>(null)
  const [splitLayout, setSplitLayout] = useState<SplitLayout>(() => loadSplitLayout())
  const [splitDragging, setSplitDragging] = useState(false)
  const [splitDrop, setSplitDrop] = useState<SplitDropZone | null>(null)
  const [focusedPane, setFocusedPane] = useState<'main' | 'split'>('main')
  const focusedPaneRef = useRef(focusedPane)
  focusedPaneRef.current = focusedPane
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null)
  const [tabDrag, setTabDrag] = useState<{ path: string; over: string | null; side: 'before' | 'after' } | null>(null)
  const [paletteMode, setPaletteMode] = useState<'commands' | 'notes' | 'shortcuts'>('commands')
  /** The backup browser (manual backups and automatic versions); the note list is taken when it opens. */
  const [backupBrowser, setBackupBrowser] = useState<{ filter: TimelineFilter; notePaths: string[] } | null>(null)
  const worksheetDialogRef = useRef<HTMLElement>(null)
  const shareJoinDialogRef = useRef<HTMLElement>(null)
  const shareLinkDialogRef = useRef<HTMLElement>(null)
  useModalFocus(worksheetDialogRef, { active: worksheetImportOpen })
  useModalFocus(shareJoinDialogRef, { active: Boolean(shareJoin), onEscape: () => setShareJoin(null) })
  useModalFocus(shareLinkDialogRef, { active: Boolean(shareLinkDialog) })
  const [folderPathTarget, setFolderPathTarget] = useState<string | null>(null)
  const [moveToPaths, setMoveToPaths] = useState<string[] | null>(null)
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false)
  const [folderPathInitial, setFolderPathInitial] = useState<string[]>([])
  const [folderPathError, setFolderPathError] = useState<string | null>(null)
  const [folderPathBusy, setFolderPathBusy] = useState(false)
  const [folderPathMoved, setFolderPathMoved] = useState<number | null>(null)
  const [folderPathConflicts, setFolderPathConflicts] = useState<string[]>([])
  const tabsRef = useRef(tabs)
  // Tab snapshots (lib/tabSnapshot): the settled picture of the last notes with handwriting, for instant tab switches.
  useEffect(() => startTabSnapshots({
    activePath: () => activePathRef.current,
    contentOf: (path) => tabsRef.current.find((tab) => tab.path === path)?.content ?? null,
    hasInk: () => document.querySelector('.lw-drawing-board.is-inline[data-ink-painted-at]') !== null,
    penMode: () => drawingOpenRef.current,
  }), [])
  useEffect(() => pruneTabSnapshots(tabs.map((tab) => tab.path)), [tabs])
  const activePathRef = useRef(activePath)
  const splitPathRef = useRef<string | null>(null)
  const noteHistoryRef = useRef<NoteHistory>(EMPTY_NOTE_HISTORY)
  const closedTabsRef = useRef<string[]>([])
  /** Tabs of the last "close all", in tab order; Ctrl+Shift+T restores them together while they are still on top of the stack. */
  const closedBatchRef = useRef<string[]>([])
  /** old → new path of renamed/moved entries, so late keystrokes never recreate the old file. */
  const movedPathsRef = useRef<Map<string, { to: string; at: number }>>(new Map())
  /** Paths a note was opened under after the one that had the name moved away: its text is its own, never the moved note's. */
  const reusedPathsRef = useRef(new Set<string>())
  const workspaceRestoredRef = useRef(false)
  // True once the remembered tabs and split are applied; a pagehide flush before that would overwrite them with the startup note alone.
  const workspaceAppliedRef = useRef(false)
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const noteLinksRef = useRef<NoteLinkRecord[]>([])
  /** The note whose stored links `noteLinksRef` holds; null until they are read (or when the read failed). */
  const noteLinksPathRef = useRef<string | null>(null)
  const noteLinkWriterRef = useRef<ListWriter<NoteLinkRecord> | null>(null)
  const noteTextFieldsRef = useRef<NoteTextField[]>([])
  const boxHistoryRef = useRef(createBoxHistory())
  /** Undo and redo keys pressed while a box is on its way back, for the note (as it was opened) they were pressed in. */
  const boxKeysRef = useRef<{ session: number; keys: Array<'undo' | 'redo'> } | null>(null)
  /** The opened note (textFieldSessionRef) whose file did not answer when a box was to come back. */
  const boxFileUnreadRef = useRef<number | null>(null)
  /** When the note was made whose box was taken off last. */
  const boxNoteMadeRef = useRef<Promise<string | null>>(Promise.resolve(null))
  const boxStepRef = useRef<(direction: 'undo' | 'redo', from: BoxStepFrom) => boolean>(() => false)
  /** The boxes as last read from or written to disk, per note: the common ground of the next per-box merge. */
  /** Per note the boxes on disk as this window last saw them. None for a note whose boxes are not read yet, or could not be read. */
  const textFieldBasesRef = useRef(new Map<string, NoteTextField[]>())
  /** Notes whose companion could not be read when they were opened (null from `loadNoteCompanion` alone also means: there is none). */
  const companionUnreadableRef = useRef(new Set<string>())
  /** A remap (page grow, section edit) that came while the note's boxes were still being read; applied once they are. */
  const pendingTextFieldPlacesRef = useRef<{ path: string; fields: readonly NoteTextField[] } | null>(null)
  // The ink board grew the opened page on screen only (HeldPlaces): the places it gave are not written yet.
  const heldFieldPlacesRef = useRef<HeldPlaces | null>(null)
  const heldLinkPlacesRef = useRef<HeldPlaces | null>(null)
  /** The links as the file has them while `heldLinkPlacesRef` is set (the boxes: `textFieldBasesRef`). */
  const linksOfFileRef = useRef<readonly NoteLinkRecord[]>([])
  /**
   * Where the links and boxes were before the ink board grew the page here (id -> places), and that page. A version of another
   * device that still has the page as it was can replace the file between the write of their new places and that of the ink:
   * the ink is put together, the links stood at the old places on the grown page. `check`: the next save of the ink sets them
   * right in the same write (GrownMarks).
   */
  const grownLinksRef = useRef<{ path: string; links: Map<string, { x: number; y: number }[]>; fields: Map<string, { x: number; y: number }[]>; page: { width: number; height: number }; check: boolean } | null>(null)
  const grownMarksOf = (path: string, page: { width: number; height: number }) => {
    const grown = grownLinksRef.current?.path === path ? grownLinksRef.current : { path, links: new Map(), fields: new Map(), page, check: true }
    grownLinksRef.current = Object.assign(grown, { page, check: true })
    return grown
  }
  const keepGrownLinksRef = useRef<(path: string, stored: readonly NoteLinkRecord[]) => boolean>(() => false)
  /** Writes of links under way: a list read meanwhile may be older. */
  const linkWritesRef = useRef(0)
  const applyPendingTextFieldPlacesRef = useRef<(path: string) => void>(() => undefined)
  /** The note whose boxes the app is writing itself: until they are read again, a remap of the boxes from before says nothing. */
  const textFieldsWrittenPathRef = useRef<string | null>(null)
  const textFieldDirtyRef = useRef(false)
  const textFieldSavePathRef = useRef<string | null>(null)
  const textFieldTimerRef = useRef<number | null>(null)
  /** When the box state first became dirty without a flush since: the debounce may slide, but not forever. */
  const textFieldDirtySinceRef = useRef(0)
  /** Every text box read and write runs on this queue, one after the other. The boxes are unsaved while a write is queued. */
  const textFieldQueueRef = useRef(createSerialJobQueue())
  /** Counts note opens. A text box job that began in an earlier open must not touch the boxes of the next one. */
  const textFieldSessionRef = useRef(0)
  const refreshNoteTextFieldsRef = useRef<() => Promise<boolean>>(async () => false)
  const flushNoteTextFieldsRef = useRef<(closing?: boolean) => Promise<boolean>>(async () => true)
  const noteBackupsRef = useRef<NoteBackupSnapshot[]>([])
  // The note whose backup list was really read from disk; a write is refused until then.
  const noteBackupsReadyPathRef = useRef<string | null>(null)
  const subjectBooksRef = useRef<SubjectBookRecord[]>([])
  const subjectBooksDiskRef = useRef<SubjectBookRecord[]>([])
  /** False until a subject-book read succeeds. A failed read must not be saved back as an empty list. */
  const subjectBooksLoadedRef = useRef(false)
  const bookPlacementRef = useRef<SubjectBookPlacement>('rechts')
  const editorRef = useRef<MarkdownEditorHandle>(null)
  /** The second pane keeps its own 90 ms keystroke buffer. Save and quit must flush it too. */
  const splitEditorRef = useRef<MarkdownEditorHandle>(null)
  const commandPane = () => editorPaneForCommand(focusedPaneRef.current, Boolean(splitPathRef.current))
  const commandEditor = () => commandPane() === 'split' ? splitEditorRef.current : editorRef.current
  const commandNotePath = () => commandPane() === 'split' ? splitPathRef.current : activePathRef.current
  const drawingBoardRef = useRef<DrawingBoardHandle>(null)
  const worksheetLayerRefs = useRef(new Map<string, WorksheetLayerHandle>())
  const worksheetLayerRefCallbacks = useRef(new Map<string, (handle: WorksheetLayerHandle | null) => void>())
  const worksheetDirtyCallbacks = useRef(new Map<string, (dirty: boolean) => void>())
  const treeRef = useRef(tree)
  const lastOwnTreeRefreshRef = useRef(0)
  // path -> arrival time. Persisted per vault (localStorage) so the dots survive a restart.
  const [newArrivals, setNewArrivals] = useState<Map<string, number>>(() => new Map())
  const arrivalsVaultRef = useRef<string | null>(null)
  /** Paths the sync engine wrote and when; those are never "new from outside". */
  const syncWrittenRef = useRef(new Map<string, number>())
  const syncEndedAtRef = useRef(0)
  const newMarkedPaths = useMemo(() => {
    const marked = new Set(newArrivals.keys())
    for (const entryPath of newArrivals.keys()) {
      let cut = entryPath.lastIndexOf('/')
      while (cut > 0) { marked.add(entryPath.slice(0, cut)); cut = entryPath.lastIndexOf('/', cut - 1) }
    }
    return marked
  }, [newArrivals])
  const saveTimers = useRef(new Map<string, number>())
  /** Consecutive failed saves per note; drives the retry backoff and keeps the error toast to one. */
  const saveFailuresRef = useRef(new Map<string, number>())
  const saveContentRef = useRef<((path: string, content: string, options?: { quiet?: boolean; untyped?: boolean }) => Promise<boolean>) | null>(null)
  const pendingWrites = useRef(new Map<string, string>())
  // Tabs whose file was deleted or edited outside FaNotes are paused: nothing is saved over either side until the user decides.
  const { holds: tabHolds, holdsRef: tabHoldsRef, ownWritesRef: tabOwnWritesRef, savesRef: tabSavesRef, setHold: setTabHold, noteOwnWrite, noteSaved: noteTabSaved, moveTabState, pruneTabState } = useTabHolds()
  const parkHeldTabRef = useRef<(path: string) => Promise<boolean>>(async () => true)
  const checkTabPathRef = useRef<(path: string) => Promise<void>>(async () => undefined)
  const settleTabPathRef = useRef<(path: string) => Promise<void>>(async () => undefined)
  const settingsTimer = useRef<number | null>(null)
  const pageStatsRef = useRef(new Map<string, PageStatsSession>())
  /** A failed page-stats read. Saving must not invent a fresh session over the companion. */
  const pageStatsUnreadableRef = useRef(new Set<string>())
  const loadNoteCompanionRef = useRef<(path: string) => Promise<NoteCompanionFields | null>>(async () => null)
  /** Ink from a PDF history snapshot. The next save of that note writes it back. */
  const pendingHistoryInkRef = useRef(new Map<string, Record<string, unknown>>())
  const worksheetEffectPathRef = useRef('')
  const previousActivePathRef = useRef<string | null>(null)
  const settingsRef = useRef(settings)
  const openSettingsRef = useRef<((section?: SettingsSection, target?: string) => void) | null>(null)
  const applySettingsRef = useRef<(next: AppSettings) => void>(() => undefined)
  /** The note made last, until it has a name of its own. */
  const freshNoteRef = useRef<{ path: string; stem: string } | null>(null)
  /** The structure revision after the last automatic name. */
  const namedRevisionRef = useRef(0)
  /** Writes under way, by note. */
  const runningSavesRef = useRef(new Map<string, Set<Promise<boolean>>>())
  /** true = pen. A note that was never left in a mode starts with the keyboard; a new one keeps the mode in use. */
  const inputModeOfNote = (path: string) => readDocInputMode(path) ?? (path === modePathRef.current || freshNoteRef.current?.path === path ? drawingOpenRef.current : false)
  const settingsRevisionRef = useRef(0)
  const settingsPersistedRevisionRef = useRef(0)
  const lastHomeworkSecretRef = useRef('')
  const drawingOpenRef = useRef(drawingOpen)
  const modePathRef = useRef<string | null>(null)
  const drawingDirtyRef = useRef(false)
  const drawingSessionRef = useRef(drawingSession)
  /** Counts the ink pages that arrived from a change of the file under the open note: the board takes them in place. */
  const [externalInkSeq, setExternalInkSeq] = useState(0)
  /** The same for the second column. */
  const [splitInkSeq, setSplitInkSeq] = useState(0)
  const drawingSessionKeyRef = useRef(0)
  const drawingLoadRequestRef = useRef(0)
  const worksheetLoadRequestRef = useRef(0)
  const preparedInkRef = useRef<PreparedNoteInk | null>(null)
  /** The companion read during prepareDocumentOpen: text boxes, links and paper are in the note's first frame. */
  const preparedCompanionRef = useRef<{ path: string; fields: NoteCompanionFields | null; at: number } | null>(null)
  const openSequenceRef = useRef(0)
  const initialWorksheetLoadRef = useRef(true)
  const worksheetDirtyIdsRef = useRef(new Set<string>())
  const closeInProgressRef = useRef(false)
  const closeGuardResetRef = useRef(() => { closeInProgressRef.current = false })
  const unsavedNotesRef = useRef<(() => CloseFailure) | null>(null)
  const mutatingEntryPathsRef = useRef(new Set<string>())
  // What the person moved to the trash. A path the tree lists again (undo, a failed trash, a new note) is taken out.
  const trashedPathsRef = useRef(new Set<string>())
  const vaultSessionGenerationRef = useRef(0)
  const vaultStructureRevisionRef = useRef(0)
  /** Brings a save to the live links (set below, where the shares are). */
  const refreshLinksRef = useRef<(note?: string) => void>(() => undefined)
  // Every tree result goes through this: a request issued earlier never overwrites a later one.
  const treeSyncRef = useRef<TreeSync<VaultEntry[]> | null>(null)
  if (!treeSyncRef.current) treeSyncRef.current = createTreeSync<VaultEntry[]>((next) => {
    treeRef.current = next; setTree(next)
    for (const path of trashedPathsRef.current) if (treeHasPath(next, path)) trashedPathsRef.current.delete(path)
    // Folded-heading memory of notes that no longer exist goes away.
    if (next.length) pruneHeadingFolds(headingFoldScopeRef.current, new Set(collectNotePaths(next)))
  }, (tree, touch: { path: string; modifiedAt: string }) => touchTreeEntry(tree, touch.path, touch.modifiedAt))
  const vaultSwitchInProgressRef = useRef(false)
  const searchRequestRef = useRef(0)
  /** Notes being read right now, each with the last click that asked for it. */
  const openingNotesRef = useRef(new Map<string, { sequence: number; done: Promise<boolean> }>())
  const toastCounter = useRef(0)
  const trashUndoCounter = useRef(0)
  /** Messages of moves that can still be taken back, the newest last. */
  const moveUndosRef = useRef<MoveUndo[]>([])
  const updateStatusRef = useRef<UpdateState['status']>('idle')
  const justUpdatedNoteRef = useRef<string | null>(null)
  const rolledBackNoteRef = useRef<string | null>(null)
  const secureSettingsLoadRef = useRef<Promise<void> | null>(null)
  const systemDark = useSystemDark()
  const desktopTheme = useDesktopTheme(settings.theme === 'hyprland')

  useEffect(() => {
    const root = document.documentElement
    const synchronize = () => root.classList.toggle('fanotes-energy-idle', document.hidden || !document.hasFocus())
    synchronize()
    document.addEventListener('visibilitychange', synchronize)
    window.addEventListener('focus', synchronize)
    window.addEventListener('blur', synchronize)
    return () => {
      root.classList.remove('fanotes-energy-idle')
      document.removeEventListener('visibilitychange', synchronize)
      window.removeEventListener('focus', synchronize)
      window.removeEventListener('blur', synchronize)
    }
  }, [])

  useEffect(() => { tabsRef.current = tabs }, [tabs])
  useEffect(() => { const open = new Set(tabs.map((tab) => tab.path)); pruneTabState(open); pdfMarkHistory.keep(open) }, [pruneTabState, tabs])
  // A layout effect, before the one that reads the page of the note that opens: a deleted note leaves its place to the next one
  // by state alone, and that read asks at once whether its note is still the open one.
  useLayoutEffect(() => { activePathRef.current = activePath }, [activePath])
  useEffect(() => { splitPathRef.current = splitPath }, [splitPath])
  useEffect(() => { saveSplitLayout(splitLayout) }, [splitLayout])
  useEffect(() => { if (!splitPath) setFocusedPane('main') }, [splitPath])
  // The first pane's track is a whole number of device pixels, so the second
  // pane's scroller never sits on a half pixel (that composites its text soft).
  const [splitTracks, setSplitTracks] = useState<{ first: number; divider: number; size: number } | null>(null)
  useEffect(() => {
    const container = splitContainerRef.current
    if (!splitPath || !container || typeof ResizeObserver !== 'function') {
      setSplitTracks(null)
      return
    }
    const { ratio, orientation } = splitLayout
    const measure = () => {
      const size = orientation === 'columns' ? container.clientWidth : container.clientHeight
      const dpr = window.devicePixelRatio || 1
      const divider = snapToDevicePixels(SPLIT_DIVIDER_PX, dpr)
      setSplitTracks(size > 0 ? { first: splitFirstPaneSize(size, divider, ratio, dpr), divider, size } : null)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    const stopDpr = watchDevicePixelRatio(measure)
    return () => {
      observer.disconnect()
      stopDpr()
    }
  }, [splitLayout, splitPath])

  // Every activation is a visit; back/forward walk this list. A history jump
  // has already moved the cursor onto the note, so visitNote records nothing.
  useEffect(() => {
    if (!activePath) return
    const next = visitNote(noteHistoryRef.current, activePath)
    if (next !== noteHistoryRef.current) {
      noteHistoryRef.current = next
      setNoteHistory(next)
    }
  }, [activePath])

  /** Notes that had a window of their own when the app was closed, and whose window is not back yet. */
  const popoutsToComeRef = useRef<Set<string>>(new Set())
  // The open tabs, the split and the pins come back with the vault.
  useEffect(() => {
    if (!workspaceRestoredRef.current || !bootstrap) return
    const write = () => {
      saveWorkspaceMemory(bootstrap.vaultPath, {
        tabs: visibleTabs(tabs).map((tab) => tab.path),
        pinned: visibleTabs(tabs).filter((tab) => tab.pinned).map((tab) => tab.path),
        // With those still on their way back after a start: a quit in between would forget them.
        popouts: [...new Set([...tabs.filter((tab) => tab.popout).map((tab) => tab.path), ...popoutsToComeRef.current])],
        active: activePath,
        split: splitPath,
        ...(tabs.some((tab) => tab.preview && !tab.hidden) ? { preview: tabs.find((tab) => tab.preview && !tab.hidden)!.path } : {}),
      })
    }
    const timer = window.setTimeout(write, 250)
    // A reload or quit inside the debounce window must not lose the last change.
    const flush = () => { if (workspaceAppliedRef.current) write() }
    window.addEventListener('pagehide', flush)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pagehide', flush)
    }
  }, [activePath, bootstrap, splitPath, tabs])
  useEffect(() => {
    diagnosticLog.record({
      at: Date.now(),
      kind: 'note',
      noteId: activePath || undefined,
      version: updateState.currentVersion,
      platform: window.fanotes?.platform,
    })
  }, [activePath, updateState.currentVersion])
  useEffect(() => {
    diagnosticLog.record({
      at: Date.now(),
      kind: 'app',
      version: updateState.currentVersion,
      platform: window.fanotes?.platform,
      message: 'session-start',
    })
    const onError = (event: ErrorEvent) => {
      diagnosticLog.record({
        at: Date.now(),
        kind: 'error',
        noteId: activePathRef.current || undefined,
        version: updateState.currentVersion,
        platform: window.fanotes?.platform,
        message: event.message,
        where: errorLocation(event.filename, event.lineno),
      })
    }
    window.addEventListener('error', onError)
    return () => window.removeEventListener('error', onError)
  }, [updateState.currentVersion])
  useEffect(() => { setTagMenuOpen(false); setTagDraft('') }, [activePath])
  useEffect(() => { treeRef.current = tree }, [tree])
  useEffect(() => { settingsRef.current = settings }, [settings])
  useEffect(() => {
    if (!sendDataPolicy(settings.experimentalSendData).ongoing) return
    let lastSentAt: number | null = null
    let lastBodyHash: string | null = null
    let timer: number | null = null
    let stopped = false
    const tick = () => {
      if (stopped) return
      const planned = planSendDataTick({
        enabled: true,
        logs: diagnosticLog.snapshot().map(({ noteId: _noteId, ...rest }) => rest),
        nutzerdaten: collectSendDataNutzerdaten({
          version: updateState.currentVersion,
          platform: window.fanotes?.platform,
          theme: settingsRef.current.theme,
          uiLanguage: settingsRef.current.uiLanguage,
          paperStyle: settingsRef.current.paperStyle,
          penOnly: settingsRef.current.penOnly,
          experimentalHandwritingToText: settingsRef.current.experimentalHandwritingToText,
          experimentalNoteBackup: settingsRef.current.experimentalNoteBackup,
          experimentalRemoteSupport: settingsRef.current.experimentalRemoteSupport,
          hasOpenNote: Boolean(activePathRef.current),
        }),
        linux: bootstrap?.linuxRuntime ?? linuxHyprlandRuntimeContext({ platform: window.fanotes?.platform }),
        now: Date.now(),
        lastSentAt,
        lastBodyHash,
        idle: typeof document !== 'undefined' && document.hidden,
      })
      if (planned.send) {
        lastSentAt = Date.now()
        lastBodyHash = planned.hash ?? null
        const target = sendDataSubmitTarget()
        void fetch(target.url, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: planned.body,
          cache: 'no-store',
          credentials: 'omit',
          keepalive: true,
          referrerPolicy: 'no-referrer',
        }).catch(() => undefined)
      }
      timer = window.setTimeout(tick, SEND_DATA_MIN_INTERVAL_MS)
    }
    tick()
    return () => {
      stopped = true
      if (timer != null) window.clearTimeout(timer)
    }
  }, [bootstrap?.linuxRuntime, settings.experimentalSendData, updateState.currentVersion])
  useEffect(() => {
    applyRendererResourceLimits(settings)
  }, [settings.desktopOcrModel, settings.ocrModelKeepAliveSeconds, settings.ocrThreadLimit])
  useEffect(() => {
    if (bootstrap) void setUiLanguage(settings.uiLanguage)
  }, [bootstrap, settings.uiLanguage])
  useEffect(() => { drawingOpenRef.current = drawingOpen }, [drawingOpen])
  useEffect(() => { if (modePathRef.current) writeDocInputMode(modePathRef.current, drawingOpen) }, [drawingOpen])
  useEffect(() => {
    if (!editorMenuOpen && !backupMenuOpen) return
    const close = () => {
      setEditorMenuOpen(false)
      setBackupMenuOpen(false)
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [backupMenuOpen, editorMenuOpen])
  useEffect(() => {
    if (!tagMenuOpen) return
    const close = (event: PointerEvent) => {
      if (tagMenuRef.current?.contains(event.target as Node)) return
      setTagMenuOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTagMenuOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [tagMenuOpen])
  const activeTab = useMemo(() => tabs.find((tab) => tab.path === activePath) ?? null, [activePath, tabs])
  // The window names the note in view, so two windows can be told apart in the task bar.
  const titleNote = calendarOpen || kantiOpen || homeworkOpen || overviewOpen || glyphenWerkOpen || studyOpen ? null
    : htmlActivePath ? stripExtension(fileName(htmlActivePath)) : activeTab?.title
  useEffect(() => { document.title = windowTitleFor(titleNote) }, [titleNote])
  // Toolbar profiles (.fanotes/toolbar.json): the note in view picks its folder's profile.
  const [toolbarDialog, setToolbarDialog] = useState<{ kind: 'customize'; surface?: ToolbarSurfaceId } | { kind: 'folder'; folder: string } | null>(null)
  const toolbarFolderList = useMemo(() => collectFolderPaths(tree), [tree])
  const folderPathSet = useMemo(() => new Set(toolbarFolderList), [toolbarFolderList])
  const toolbarProfiles = useToolbarProfiles(activePath ?? null, toolbarFolderList.join('\n'), (folder) => folderPathSet.size === 0 || folderPathSet.has(folder), (message) => toast(message, 'error'))
  const openToolbarCustomize = useCallback((surface?: ToolbarSurfaceId) => setToolbarDialog({ kind: 'customize', surface }), [])
  const toolbarLayoutValue = useMemo<ToolbarLayoutValue>(() => ({
    resolve: toolbarProfiles.resolve,
    customize: toolbarProfiles.available ? openToolbarCustomize : undefined,
  }), [openToolbarCustomize, toolbarProfiles.available, toolbarProfiles.resolve])
  const mainLayout = toolbarProfiles.resolve('main')
  // The overlay renders only the session loaded for the active note; the
  // switch effect below replaces a previous note's session one commit later.
  /** The open note, whatever it is called by now: a renamed or moved note stays on the screen as it is (`noteName`). */
  const activeNote = activeTab ? noteName(activeTab.path) : null
  const noteDrawingSession = overlaySessionForNote(drawingSession, activeTab?.path ?? null)
  // Opened for a note switch, its saved page not read yet: the board holds a stroke back until it is.
  const noteDrawingPending = drawingSession.pending === true && drawingSession.path === (activeTab?.path ?? null) && noteDrawingSession.document === null
  // The note whose handwriting read has come back (with or without ink). Until then its sheet has not taken
  // its page, so text boxes and note links wait instead of being laid out (and stamped) on the short sheet.
  const [inkReadPath, setInkReadPath] = useState<string | null>(null)
  // The note whose ink board has put its saved page box on the sheet: before that the sheet is not the note's.
  const [inkPagePath, setInkPagePath] = useState<string | null>(null)
  // Closures below read these instead of `drawingSession` / `noteDrawingSession`: a variable that any closure
  // captures lives in the render's context, and the stale contexts that memoized callbacks keep alive
  // would then hold every earlier session's whole drawing JSON (one copy per note open, for good).
  const noteDrawingKey = noteDrawingSession.key
  const arrivedInkTurnRef = useRef(0)
  /** The open note whose board does not show yet what the file is known to have: set by `bringInk`, over once the board has a page read after that. */
  const inkOwedRef = useRef<string | null>(null)
  /** The open note whose board has refused a page: only a new board shows it. The same page handed to this one again would change nothing. */
  const remakeOwedRef = useRef<string | null>(null)
  /** The `bringInk` that is at work, and the reports it knows of: it reads the file after them. */
  const bringingRef = useRef<{ path: string; turn: number; arrivals: number } | null>(null)
  /** How often handwriting was reported as changed, by its `.famd`: a page read before the last report is an old one. */
  const inkArrivalsRef = useRef(new Map<string, number>())
  const inkArrivals = useCallback((path: string) => inkArrivalsRef.current.get(companionNotePath(path, '.famd')) ?? 0, [])
  /** As it was when the note that opens next began to be read. */
  const openingArrivalsRef = useRef<{ path: string; arrivals: number } | null>(null)
  const bringInkRef = useRef<(path: string, options?: { savedJson?: string; remake?: boolean }) => void>(() => undefined)
  /** Side pages shown beside a PDF: that board is made from the file and the side pages, a page handed to it changes nothing. */
  const pdfSideShownRef = useRef(false)
  const pdfSideRef = useRef<Pick<ReturnType<typeof usePdfSidePages>, 'follow' | 'unsaved' | 'waitingSide' | 'board' | 'replace'> | null>(null)
  useEffect(() => watchSheetHands(), [])
  /** Something on the board is not in the file yet, or is just being made. A board made again now would lose it. */
  const carriedInkRef = useRef<{ path: string; ink: CarriedInk<InkStroke> } | null>(null)
  /** The step of an inserted note (undo, redo) that is being written, until the strokes drawn meanwhile are on the new board. */
  const insertStepRef = useRef<() => Promise<void> | null>(() => null)
  const hurryInsertStepRef = useRef<() => void>(() => undefined)
  /**
   * False: that step takes too long. Whoever leaves the note (or the app) then has to say that not everything is saved.
   * A step that is written and only waits for its sheet to stand still is no reason to say so: `hurryMs` before the limit it
   * is told to wait no longer.
   */
  const insertStepDone = useCallback(async (limitMs = 6_000, hurryMs = 1_500) => {
    const begun = performance.now()
    const hurryAfter = Math.max(500, limitMs - hurryMs)
    for (let step = insertStepRef.current(); step; step = insertStepRef.current()) {
      const waited = performance.now() - begun
      if (waited >= limitMs) return false
      if (waited >= hurryAfter) hurryInsertStepRef.current()
      await Promise.race([step, new Promise((resolve) => { window.setTimeout(resolve, (waited < hurryAfter ? hurryAfter : limitMs) - waited) })])
    }
    return true
  }, [])
  const penLifted = useCallback(async (butPen = false) => {
    for (let waited = 0; drawingBoardRef.current?.atWork(butPen) && waited < 10_000; waited += 40) await new Promise((resolve) => { window.setTimeout(resolve, 40) })
  }, [])
  /** The files of the open note were written by the app: its board gives way; what is drawn on it until it goes is kept for the next one. */
  const handOverBoard = useCallback(async (path: string) => {
    await penLifted()
    // Read anew after the wait: a board gives out another handle whenever something on it changed, as by that stroke.
    if (activePathRef.current === path) drawingBoardRef.current?.handOver((ink) => {
      const earlier = carriedInkRef.current
      carriedInkRef.current = { path, ink: earlier?.path === path ? [...earlier.ink, ...ink] : ink }
    })
  }, [penLifted])
  const boardInUse = useCallback(() => drawingDirtyRef.current || handOnSheet() || Boolean(drawingBoardRef.current?.inUse()), [])
  /**
   * The note was just opened and its page is still being read. Nothing may ask for it in place of that read: an answer that
   * comes after a stroke is not taken, and the board then waited for its page for good and never saved. `bringInk` comes after it.
   */
  const pageStillRead = useCallback((path: string) => {
    const { path: shown, pending, document } = drawingSessionRef.current
    return shown === path && Boolean(pending) && !document
  }, [])
  /**
   * The only way the board of the open note is made again for a page that changed. Nothing happens between the look at the
   * board and the new one (`flushSync`), so no stroke can begin on a board that is about to go. In use: once it no longer is,
   * from the file as it is then.
   */
  const remakeBoard = useCallback((path: string, document: Awaited<ReturnType<typeof readNoteInk>>, requestId: number) => {
    if (drawingSessionRef.current.path === path && boardInUse()) {
      bringInkRef.current(path, { remake: true })
      return
    }
    arrivedInkTurnRef.current += 1
    inkOwedRef.current = null
    remakeOwedRef.current = null
    flushSync(() => setDrawingSession({ ...overlaySessionAfterInkReady(drawingOpenRef.current, drawingSessionFromLoad(requestId, document)), path }))
  }, [boardInUse])
  const readOpeningPageRef = useRef<(requestId: number, path: string, content: string) => void>(() => undefined)
  /**
   * The page the app itself wrote into the open note: always a new board, never one that has the page from before.
   * `along`: what changes on the screen together with the board.
   */
  const showWrittenInk = useCallback(async (path: string, content: string, along?: () => void) => {
    const arrivals = inkArrivals(path)
    const document = await readNoteInk(path, content, { fresh: true, sure: true }).catch(() => undefined)
    if (activePathRef.current !== path) return
    await handOverBoard(path)
    if (activePathRef.current !== path) return
    // Another device changed it since: that page follows.
    if (arrivals !== inkArrivals(path)) window.setTimeout(() => { if (activePathRef.current === path) bringInkRef.current(path) }, 0)
    remakeOwedRef.current = null
    arrivedInkTurnRef.current += 1
    const requestId = ++drawingLoadRequestRef.current
    drawingDirtyRef.current = false
    if (document === undefined) {
      flushSync(() => {
        along?.()
        setDrawingSession({ key: requestId, document: null, path, pending: true })
      })
      readOpeningPageRef.current(requestId, path, content)
      return
    }
    flushSync(() => {
      along?.()
      setDrawingSession({ ...overlaySessionAfterInkReady(drawingOpenRef.current, drawingSessionFromLoad(requestId, document)), path })
    })
  }, [handOverBoard, inkArrivals])
  /** The open board could not take a changed page in place: it is made again. */
  const reloadOpenBoardInk = useCallback(() => {
    const { path, document } = drawingSessionRef.current
    if (!path || !document) return
    remakeOwedRef.current = path
    bringInkRef.current(path, { remake: true })
  }, [])
  /**
   * The page another device (or another program) changed, for the note that is open: the same page with more strokes goes
   * to the open board, which keeps its picture and takes them (it hands the page back if it cannot). Anything else, a board
   * that is not open yet, a different page: the board is made again.
   */
  const showArrivedInk = useCallback((path: string, document: Awaited<ReturnType<typeof readNoteInk>>, requestId: number) => {
    const shown = drawingSessionRef.current
    const inPlace = Boolean(document && shown.path === path && shown.key > 0 && shown.document?.id === document.id && !pdfSideShownRef.current && remakeOwedRef.current !== path)
    const log = (window as unknown as { __inkExternalTrace?: unknown }).__inkExternalTrace // test-only
    if (Array.isArray(log)) log.push(inPlace ? 'arrived: the open board' : `arrived: a new board (${shown.path === path}, ${shown.key}, ${shown.document?.id}, ${document?.id})`)
    if (inPlace && document) {
      arrivedInkTurnRef.current += 1
      inkOwedRef.current = null
      const nextSession = { ...shown, document, path }
      drawingSessionRef.current = nextSession
      setExternalInkSeq((current) => current + 1)
      setDrawingSession(nextSession)
      return
    }
    remakeBoard(path, document, requestId)
  }, [remakeBoard])
  /**
   * Brings the page to the open board as soon as nobody is at work on it, from the file as it is then: what was drawn
   * meanwhile is saved first, and that save has put both together. It waits as long as it takes; a save of the board takes its
   * place (it starts this again when it is over), and so does a newer page. Every change that was reported and could not be
   * shown at once comes here: it is over only when the board shows the page, or the note is no longer open.
   * `savedJson`: the board has to know its own save first. `remake`: it has already refused the page.
   */
  const bringInk = useCallback(async (path: string, { savedJson, remake = false }: { savedJson?: string; remake?: boolean } = {}) => {
    const turn = ++arrivedInkTurnRef.current
    bringingRef.current = { path, turn, arrivals: inkArrivals(path) }
    const over = () => turn !== arrivedInkTurnRef.current || activePathRef.current !== path
    inkOwedRef.current = path
    let missing = 0
    for (let attempt = 0; ; attempt += 1) {
      // The note is gone: what was drawn stays on the screen. When the file is back, the effect on the tab holds goes on.
      if (tabHoldsRef.current[path]?.kind === 'deleted') return
      await new Promise((resolve) => { window.setTimeout(resolve, remake && !attempt ? 0 : externalInkRetryDelay(attempt)) })
      if (over()) return
      const shown = drawingSessionRef.current
      if (boardInUse() || shown.path !== path || pageStillRead(path) || (savedJson !== undefined && shown.document?.drawingJson !== savedJson)) continue
      const requestId = ++drawingLoadRequestRef.current
      const tab = tabsRef.current.find((candidate) => candidate.path === path)
      const document = await readNoteInk(path, pendingWrites.current.get(path) ?? tab?.content ?? '', { fresh: true, unsaved: true, sure: true }).catch(() => undefined)
      if (document === undefined) continue
      // No ink any more: only when the file says so twice (it can just be being replaced).
      if (!document) {
        missing += 1
        if (missing === 1) continue
        // A note that is gone has no empty page. Its tab is closed or paused soon; without either nobody asks for ever.
        if (await window.fanotes.entryMissing(path).catch(() => true)) { if (missing > 20) return; continue }
      }
      if (over()) return
      // The reads take time: a stroke can have begun since.
      if (requestId !== drawingLoadRequestRef.current || boardInUse()) continue
      if (remake) remakeBoard(path, document, requestId)
      else showArrivedInk(path, document, requestId)
      return
    }
  }, [boardInUse, inkArrivals, pageStillRead, remakeBoard, showArrivedInk, tabHoldsRef])
  /** For a change that was reported. One `bringInk` that began after the report is enough: another would throw away what it has read so far. */
  const bringArrived = useCallback((path: string) => {
    const running = bringingRef.current
    if (running?.path !== path || running.turn !== arrivedInkTurnRef.current || running.arrivals !== inkArrivals(path)) bringInkRef.current(path)
  }, [inkArrivals])
  bringInkRef.current = (path, options) => { void bringInk(path, options) }
  useEffect(() => {
    if (activePath && !tabHolds[activePath] && inkOwedRef.current === activePath) bringInkRef.current(activePath)
  }, [activePath, tabHolds])
  // Test-only, like `__injectRemoteChange`: the page of the open note as the file has it now reaches the board at once,
  // as when a change is applied just as the pen touches down (the sync layer holds a change back while a stroke is drawn).
  useEffect(() => {
    const hooks = window as unknown as { __beautifyTest?: unknown; __injectRemoteInk?: () => Promise<void>; __injectOtherLoad?: () => void }
    // Another load of the page begins, and ends without showing anything.
    hooks.__injectOtherLoad = () => { if (hooks.__beautifyTest) drawingLoadRequestRef.current += 1 }
    hooks.__injectRemoteInk = async () => {
      const path = activePathRef.current
      if (!hooks.__beautifyTest || !path) return
      const tab = tabsRef.current.find((candidate) => candidate.path === path)
      showArrivedInk(path, await readNoteInk(path, pendingWrites.current.get(path) ?? tab?.content ?? ''), ++drawingLoadRequestRef.current)
    }
    return () => { delete hooks.__injectRemoteInk; delete hooks.__injectOtherLoad }
  }, [showArrivedInk])
  drawingSessionRef.current = drawingSession
  // The dirty flag belongs to the mounted board. A board that just unmounted
  // still reports (its unmount save, a resize during teardown); those reports
  // must not describe the next note's page.
  if (drawingSessionKeyRef.current !== noteDrawingSession.key) {
    drawingSessionKeyRef.current = noteDrawingSession.key
    drawingDirtyRef.current = false
  }
  const backupPolicy = useMemo(
    () => noteBackupControlPolicy(settings.experimentalNoteBackup, noteBackups.length),
    [noteBackups.length, settings.experimentalNoteBackup],
  )
  const attachedBook = useMemo(
    () => subjectBookForNote(mergeSubjectBooksPreferDisk(subjectBooks, subjectBooksDisk), activePath),
    [activePath, subjectBooks, subjectBooksDisk],
  )
  const currentBook = useMemo(
    () => subjectBookMountRecord({
      memory: subjectBooks,
      disk: subjectBooksDisk,
      ready: subjectBooksReady,
      hydrating: subjectBooksHydrating,
      notePath: popoutBookPath ? undefined : activePath,
      bookPath: popoutBookPath || undefined,
    }),
    [activePath, popoutBookPath, subjectBooks, subjectBooksDisk, subjectBooksHydrating, subjectBooksReady],
  )
  const bookPolicy = useMemo(
    () => subjectBookViewPolicy({
      hasBook: Boolean(attachedBook) && !popoutBookPath,
      open: bookOpen,
      placement: bookPlacement,
    }),
    [attachedBook, bookOpen, bookPlacement, popoutBookPath],
  )
  useEffect(() => {
    subjectBooksRef.current = subjectBooks
  }, [subjectBooks])
  useEffect(() => {
    subjectBooksDiskRef.current = subjectBooksDisk
  }, [subjectBooksDisk])
  useEffect(() => {
    if (popoutBookPath) return
    if (bookOpen && bookPlacement === 'popout' && currentBook) {
      void window.fanotes.openSubjectBookPopout?.(currentBook.bookPath)
      return
    }
    if (bookPlacement !== 'popout') void window.fanotes.closeSubjectBookPopout?.()
  }, [bookOpen, bookPlacement, currentBook, popoutBookPath])
  useEffect(() => {
    bookPlacementRef.current = bookPlacement
  }, [bookPlacement])
  useEffect(() => {
    if (popoutBookPath || !window.fanotes.onSubjectBookPopoutClosed) return
    return window.fanotes.onSubjectBookPopoutClosed(() => {
      setBookOpen((open) => bookPlacementRef.current === 'popout' ? false : open)
      setSubjectBooksHydrating(true)
      void (async () => {
        try {
          const disk = window.fanotes.readSubjectBooks ? await window.fanotes.readSubjectBooks() : []
          const parsed = parseSubjectBooks(disk)
          subjectBooksLoadedRef.current = true
          subjectBooksDiskRef.current = parsed
          setSubjectBooksDisk(parsed)
          setSubjectBooks((memory) => mergeSubjectBooksPreferDisk(memory, parsed))
        } catch {
          // A failed re-read is not an empty book list.
        } finally {
          setSubjectBooksHydrating(false)
        }
      })()
    })
  }, [popoutBookPath])
  const isPdfActive = Boolean(activeTab && (activeTab.kind === 'pdf' || isPdfNotePath(activeTab.path)))
  pdfActiveRef.current = isPdfActive
  const activePaper = useMemo(
    () => normalizePaperStyle(activePath ? notePaperByPath[activePath] : undefined, settings.paperStyle),
    [activePath, notePaperByPath, settings.paperStyle],
  )
  const activeEntryMutating = useMemo(() => Boolean(activePath && mutatingEntryPaths.some(
    (path) => activePath === path || activePath.startsWith(`${path}/`),
  )), [activePath, mutatingEntryPaths])
  /** The open note's file was deleted or edited outside FaNotes; it is read-only until the user decides. */
  const activeHeld = Boolean(activePath && tabHolds[activePath])
  /** The sync chip only shouts on errors, offline with unsent changes, conflicts and files that did not upload; otherwise it is a calm icon. */
  const syncNeedsAttention = syncState.status === 'error' || (syncState.status === 'offline' && syncState.pendingLocal > 0) || syncState.openConflicts > 0 || syncState.failed.length > 0
  // A paused tab (file deleted or changed outside) is not saved, whatever the last write said.
  const shownSaveState: SaveState = activeHeld && tabHolds[activePath ?? '']?.kind !== 'archive' && tabHolds[activePath ?? '']?.kind !== 'resolving' ? 'error' : saveState
  const counts = useMemo(() => countEntries(tree), [tree])
  // A sidebar search of exactly `#tag` filters the tree to the notes with that tag (no chip strip in the sidebar).
  // It only acts as a filter when it names a tag the vault knows; a half-typed tag stays a normal search.
  const knownTagSetRef = useRef(new Set<string>())
  knownTagSetRef.current = useMemo(() => new Set(Object.values(tagIndex).flat()), [tagIndex])
  const asTagFilter = (query: string) => { const tag = tagFromSearchQuery(query); return tag && knownTagSetRef.current.has(tag) ? tag : null }
  const tagFilter = asTagFilter(searchQuery)
  const clearTagFilterRef = useRef<() => void>(() => undefined)
  clearTagFilterRef.current = () => setSearchQuery((current) => asTagFilter(current) ? '' : current)
  const clearTagFilter = useCallback(() => clearTagFilterRef.current(), [])
  const visibleTree = useMemo(() => filterTreeByTag(tree, tagFilter, new Map(Object.entries(tagIndex))), [tagFilter, tagIndex, tree])
  // The tag index used to know only notes opened this session, so the sidebar chips and the filter missed most of the
  // vault. Read the other Markdown notes in the background (small batches, desktop only, capped); open notes stay fresher.
  const tagScanKey = useMemo(() => {
    if (!isDesktopShell) return ''
    return [...filePaths(tree)].filter((path) => /\.md$/iu.test(path)).sort().join('\n')
  }, [isDesktopShell, tree])
  const tagIndexRef = useRef(tagIndex)
  tagIndexRef.current = tagIndex
  useEffect(() => {
    if (!tagScanKey) return
    const session = vaultSessionGenerationRef.current
    let cancelled = false
    const todo = tagScanKey.split('\n').filter((path) => !(path in tagIndexRef.current)).slice(0, 3000)
    void (async () => {
      for (let start = 0; start < todo.length && !cancelled; start += TAG_SCAN_BATCH) {
        const found = await readNoteTags(todo.slice(start, start + TAG_SCAN_BATCH))
        if (cancelled || session !== vaultSessionGenerationRef.current) return
        setTagIndex((current) => {
          const next = { ...current }
          for (const [path, tags] of Object.entries(found)) if (!(path in next)) next[path] = tags
          return next
        })
        await new Promise((resolve) => window.setTimeout(resolve, 30))
      }
    })()
    return () => { cancelled = true }
  }, [tagScanKey])
  const liveTagIndex = useMemo(() => {
    const live = filePaths(tree)
    return Object.fromEntries(Object.entries(tagIndex).filter(([path]) => live.has(path)))
  }, [tagIndex, tree])
  // Whole-text tag parsing waits for a typing pause in huge notes (QA-006).
  const activeTagSource = useSettledValue(activeTab?.content ?? '', activeTab?.content.length ?? 0, activeTab?.path ?? '')
  const inspectorNotes = useMemo(() => tabs.map((tab) => ({ path: tab.path, content: tab.content })), [tabs])
  const activeTags = useMemo(() => parseNoteTags(activeTagSource), [activeTagSource])
  const splitTab = splitPath ? tabs.find((tab) => tab.path === splitPath) ?? null : null
  // The outline and backlinks follow the pane that has focus.
  const inspectorTab = focusedPane === 'split' && splitTab ? splitTab : activeTab
  /**
   * The page of the note that opens. Its board waits for it (`pending`) and writes nothing until then, so this read ends only
   * with a page or with another note: one that failed is asked again.
   */
  readOpeningPageRef.current = (requestId, from, content) => {
    const note = noteName(from)
    // Renamed while it is read: the page is asked for under the name of then.
    const wanted = () => requestId === drawingLoadRequestRef.current && activePathRef.current === pathOfNote(note)
    void (async () => {
      for (let attempt = 0; wanted(); attempt += 1) {
        const path = pathOfNote(note)
        const tab = tabsRef.current.find((candidate) => candidate.path === path)
        const document = await readNoteInk(path, attempt ? pendingWrites.current.get(path) ?? tab?.content ?? '' : content, { sure: true }).catch(() => undefined)
        if (!wanted()) return
        if (pathOfNote(note) !== path) continue
        // Also after a failed read: text boxes and links do not wait for ink that may never come.
        setInkReadPath(path)
        if (document !== undefined) {
          // A board with strokes that waited for this page stays, also when the pen was put away meanwhile.
          setDrawingSession({ ...overlaySessionAfterInkReady(drawingOpenRef.current || drawingDirtyRef.current, drawingSessionFromLoad(requestId, document)), path })
          return
        }
        await new Promise((resolve) => { window.setTimeout(resolve, Math.min(5_000, 250 * 2 ** attempt)) })
      }
    })()
  }
  // A layout effect: handwriting read before the switch (prepareDocumentOpen)
  // mounts in the same commit as the note's text, not one paint later.
  useLayoutEffect(() => {
    const requestId = ++drawingLoadRequestRef.current
    drawingDirtyRef.current = false
    const path = activeTab?.path
    const content = activeTab?.content ?? ''
    if (!path) {
      if (modePathRef.current) writeDocInputMode(modePathRef.current, drawingOpenRef.current)
      modePathRef.current = null
      drawingOpenRef.current = false
      setDrawingOpen(false)
      setDrawingSession(EMPTY_DRAWING_SESSION)
      setInkReadPath(null)
      return
    }
    // Each document returns to the input mode it was last left in. One without a record opens for the keyboard:
    // the pen chosen in another note is not its mode (FN-53). Only a note made just now goes on with the mode in use.
    const previousModePath = modePathRef.current
    if (previousModePath && previousModePath !== path) writeDocInputMode(previousModePath, drawingOpenRef.current)
    // Read before the note counts as the open one: that one has the mode in use.
    const notePen = inputModeOfNote(path)
    modePathRef.current = path
    const switched = overlayAfterNoteSwitch({
      session: { key: 0, document: null },
      drawingOpen: notePen,
      host: null,
    }, requestId)
    drawingOpenRef.current = switched.drawingOpen
    setDrawingOpen(switched.drawingOpen)
    const prepared = preparedInkRef.current
    preparedInkRef.current = null
    // Another device changed the page while it was read for this: what was read then is shown at first, and the new one follows.
    const opening = openingArrivalsRef.current
    openingArrivalsRef.current = null
    inkOwedRef.current = null
    remakeOwedRef.current = null
    if (opening?.path === path && opening.arrivals !== inkArrivals(path)) window.setTimeout(() => { if (activePathRef.current === path) bringInkRef.current(path) }, 0)
    // The note open at start takes its prepared ink as well: deferred, it
    // came a quarter of a second after the note's text.
    if (
      prepared && prepared.path === path && prepared.content === content
      && Date.now() - prepared.at <= PREPARED_INK_TTL_MS
    ) {
      setDrawingSession({
        ...overlaySessionAfterInkReady(switched.drawingOpen, drawingSessionFromLoad(requestId, prepared.document)),
        path,
      })
      setInkReadPath(path)
      setInkPagePath(null)
      return
    }
    setDrawingSession({ ...overlaySessionAfterNoteSwitch(switched), path, pending: true })
    setInkReadPath(null)
    setInkPagePath(null)

    // Saved handwriting loads in both input modes; keyboard mode mounts it
    // inert and only when the note has ink (overlaySessionAfterInkReady).
    // Not prepared in time (a slow read): the ink is read now, not when the
    // window is next idle, so it follows the text as closely as it can.
    readOpeningPageRef.current(requestId, path, content)
  }, [activeNote])

  // A layout effect: with the companion read before the switch, the text
  // boxes, note links and paper are in the note's first frame instead of
  // appearing (laid out on a sheet without its page) a read later.
  useLayoutEffect(() => {
    const path = activePath
    const previousFieldPath = textFieldSavePathRef.current
    if (previousFieldPath && previousFieldPath !== path) void flushNoteTextFieldsRef.current()
    setNoteLinkPlacing(false)
    setTextFieldPlacing(false)
    setTextFieldFocusId(null)
    setSelectedNoteLinkId(null)
    setBackupMenuOpen(false)
    textFieldSessionRef.current += 1
    // A remap queued for the last note (or an earlier load of this one) never applies to this load.
    pendingTextFieldPlacesRef.current = null
    boxHistoryRef.current.clear()
    heldFieldPlacesRef.current = null
    heldLinkPlacesRef.current = null
    grownLinksRef.current = null
    noteTextFieldsRef.current = []
    setNoteTextFields([])
    textFieldDirtyRef.current = false
    textFieldSavePathRef.current = path
    if (path) textFieldBasesRef.current.delete(path)
    // The links shown and remapped are the open note's only: the last note's links must not be laid out
    // on this sheet (nor remapped with it and written into this note) while its own are still being read.
    noteLinksRef.current = []
    noteLinksPathRef.current = null
    // A change of the links that could not be written (of the note that is left, too) is tried once more.
    noteLinkWriterRef.current?.retry(path)
    setNoteLinks([])
    if (!path) {
      textFieldSavePathRef.current = null
      noteBackupsRef.current = []
      noteBackupsReadyPathRef.current = null
      setNoteBackups([])
      return
    }
    let alive = true
    let retry = 0
    let readLinks: readonly NoteLinkRecord[] | null = null
    const note = noteName(path)
    const applyCompanion = (fields: NoteCompanionFields | null) => {
      if (!alive) return
      const path = pathOfNote(note)
      const style = fields?.paperStyle
      if (style) setNotePaperByPath((current) => current[path] === style ? current : { ...current, [path]: style })
      const storedLinks = Array.isArray(fields?.noteLinks) ? fields.noteLinks : []
      // The board may have grown the page on screen before this read came back.
      if (heldLinkPlacesRef.current) linksOfFileRef.current = storedLinks
      const links = heldLinkPlacesRef.current ? [...heldLinkPlacesRef.current.placeLinks(storedLinks)] : storedLinks
      // Moved or changed here since the first of the two reads: this one may be older.
      if (!readLinks || heldLinkPlacesRef.current || noteLinksRef.current === readLinks) {
        noteLinksRef.current = links
        // A failed read says nothing about the stored links: nothing may overwrite them from an empty list. A note without a
        // companion has none, and they are known.
        noteLinksPathRef.current = fields || !companionUnreadableRef.current.has(path) ? path : null
        setNoteLinks(links)
        readLinks = links
      }
      // A write that already finished holds a newer copy of the disk than this read.
      // A failed one says nothing about the stored boxes: they come with the next read or write (refreshNoteTextFields).
      if (!textFieldBasesRef.current.has(path) && (fields || !companionUnreadableRef.current.has(path))) {
        const loadedFields = parseNoteTextFields(fields?.textFields)
        textFieldBasesRef.current.set(path, loadedFields)
        // Boxes a closing browser tab could not save any more come back first.
        const rescue = foldNoteTextFieldRescue(path, loadedFields)
        if (rescue) textFieldBasesRef.current.set(path, rescue.known)
        const rescued = rescue ? rescue.fields : loadedFields
        const local = noteTextFieldsRef.current
        if (local.length || rescue) {
          // The user placed or typed a box before the read came back: keep it next to the stored ones.
          const placed = heldFieldPlacesRef.current ? [...heldFieldPlacesRef.current.placeFields(rescued)] : rescued
          const merged = local.length ? parseNoteTextFields(mergeNoteTextFields([], local, placed)) : placed
          noteTextFieldsRef.current = merged
          setNoteTextFields(merged)
          textFieldDirtyRef.current = true
          textFieldSavePathRef.current = path
          void flushNoteTextFieldsRef.current()
        } else {
          noteTextFieldsRef.current = heldFieldPlacesRef.current ? [...heldFieldPlacesRef.current.placeFields(loadedFields)] : loadedFields
          setNoteTextFields(noteTextFieldsRef.current)
        }
        applyPendingTextFieldPlacesRef.current(path)
      }
      // The file may only have been busy: the boxes are asked for once more soon, then whenever the window gets the focus.
      if (!fields && !retry && companionUnreadableRef.current.has(path)) retry = window.setTimeout(() => refreshNoteTextFieldsRef.current(), 2000)
      // A failed read (null) says nothing about the stored backups: never treat it as an empty list.
      if (!fields) {
        noteBackupsReadyPathRef.current = null
        return
      }
      const backups = listNoteBackups(fields.noteBackups ?? [], path)
      noteBackupsRef.current = backups
      noteBackupsReadyPathRef.current = path
      setNoteBackups(backups)
    }
    const prepared = preparedCompanionRef.current
    preparedCompanionRef.current = null
    if (prepared && prepared.path === path && Date.now() - prepared.at <= PREPARED_INK_TTL_MS) applyCompanion(prepared.fields)
    const pending = noteCompanionLoads.get(path) ?? loadNoteCompanionRef.current(path)
    // Renamed while it was read: what that read says is of a name the note no longer has.
    void pending.then((fields) => (pathOfNote(note) === path ? fields : loadNoteCompanionRef.current(pathOfNote(note)))).then(applyCompanion).catch(() => {
      if (!alive) return
      noteLinksRef.current = []
      setNoteLinks([])
      noteBackupsRef.current = []
      noteBackupsReadyPathRef.current = null
      setNoteBackups([])
    })
    return () => { alive = false; window.clearTimeout(retry) }
  }, [activePath && noteName(activePath)])

  useEffect(() => {
    if (!window.fanotes.readSubjectBooks) {
      subjectBooksLoadedRef.current = true
      setSubjectBooksReady(true)
      return
    }
    // Nothing to read before the vault exists and first-run onboarding is done.
    if (!bootstrap || bootstrap.onboardingRequired) return
    let alive = true
    subjectBooksLoadedRef.current = false
    setSubjectBooksReady(false)
    void window.fanotes.readSubjectBooks()
      .then((list) => {
        if (!alive) return
        const parsed = parseSubjectBooks(list)
        subjectBooksLoadedRef.current = true
        subjectBooksDiskRef.current = parsed
        setSubjectBooksDisk(parsed)
        setSubjectBooks(parsed)
      })
      .catch(() => {
        if (!alive) return
        subjectBooksLoadedRef.current = false
      })
      .finally(() => {
        if (alive) setSubjectBooksReady(true)
      })
    return () => { alive = false }
  }, [bootstrap?.vaultPath, bootstrap?.onboardingRequired])

  /** Counts up when worksheet files of the open note changed on disk by a recovery. */
  const [worksheetReloadToken, setWorksheetReloadToken] = useState(0)
  /** The last request (`worksheetLoadRequestRef`) whose worksheets are in the session; they are read when the app is idle. */
  const worksheetsReadRef = useRef(0)
  const activeWorksheetMarkerKey = activeTab ? noteWorksheetIds(activeTagSource).join('\0') : ''
  useEffect(() => {
    const requestId = ++worksheetLoadRequestRef.current
    const path = activeTab?.path
    const ids = activeWorksheetMarkerKey ? activeWorksheetMarkerKey.split('\0') : []
    const note = path ? noteName(path) : ''
    const pathChanged = worksheetEffectPathRef.current !== note
    worksheetEffectPathRef.current = note
    if (pathChanged) {
      worksheetDirtyIdsRef.current.clear()
      setWorksheetSession({ key: requestId, documents: [] })
    } else {
      for (const id of [...worksheetDirtyIdsRef.current]) {
        if (!ids.includes(id)) worksheetDirtyIdsRef.current.delete(id)
      }
    }
    const initialNoteLoad = Boolean(path && pathChanged && initialWorksheetLoadRef.current)
    if (path && pathChanged) initialWorksheetLoadRef.current = false
    if (!path || !ids.length) {
      if (!pathChanged) setWorksheetSession({ key: requestId, documents: [] })
      worksheetsReadRef.current = requestId
      return
    }
    let idleId: number | null = null
    let startTimer: number | null = null
    const load = () => {
      void Promise.allSettled(ids.map((id) => window.fanotes.readWorksheet(id))).then((results) => {
        if (requestId !== worksheetLoadRequestRef.current || activePathRef.current !== pathOfNote(note)) return
        const loaded = new Map(results.flatMap((result) => result.status === 'fulfilled' ? [[result.value.id, result.value] as const] : []))
        setWorksheetSession((current) => {
          const documents = ids.flatMap((id) => {
            if (worksheetDirtyIdsRef.current.has(id)) {
              const kept = current.documents.find((document) => document.id === id)
              if (kept) return [kept]
            }
            const document = loaded.get(id)
            return document ? [document] : []
          })
          return { key: requestId, documents }
        })
        worksheetsReadRef.current = requestId
      })
    }
    const schedule = () => {
      startTimer = null
      idleId = window.requestIdleCallback(load, { timeout: 1_500 })
    }
    if (initialNoteLoad) startTimer = window.setTimeout(schedule, STARTUP_DOCUMENT_LAYER_DELAY_MS)
    else schedule()
    return () => {
      if (startTimer !== null) window.clearTimeout(startTimer)
      if (idleId !== null) window.cancelIdleCallback(idleId)
    }
  }, [activeNote, activeWorksheetMarkerKey, worksheetReloadToken])

  useEffect(() => {
    const activeIds = new Set(worksheetSession.documents.map((document) => document.id))
    for (const id of worksheetLayerRefCallbacks.current.keys()) {
      if (!activeIds.has(id)) worksheetLayerRefCallbacks.current.delete(id)
    }
    for (const id of worksheetDirtyCallbacks.current.keys()) {
      if (!activeIds.has(id)) worksheetDirtyCallbacks.current.delete(id)
    }
  }, [worksheetSession.documents])

  const toast = useCallback((rawMessage: string, kind: Toast['kind'] = 'info', action?: Toast['action'], notice?: ToastNotice) => {
    const message = kind === 'error' ? sanitizeToastMessage(rawMessage) : rawMessage
    // Error toasts feed the opt-in diagnostics: a hash and a count, never the text itself.
    if (kind === 'error') diagnosticLog.record({ at: Date.now(), kind: 'error', message: `toast-error-${sendDataBodyHash(message)}` })
    if (kind === 'error') void recordShownError(rawMessage, new Error())
    const id = ++toastCounter.current
    // The same message again (a retry, a repeated save error) replaces the old toast instead of stacking a copy.
    // A trivial hint ("open a note first") lasts about a second and never stacks: the next one replaces it.
    const brief = kind === 'info' && !action && isBriefHint(message)
    setToasts((current) => {
      const kept = current.filter((item) => !(!action && !item.action && item.message === message && item.kind === kind) && !(notice === 'why' && item.notice === 'why') && !(brief && item.brief))
      // The oldest make room, but not one that waits to be closed.
      const passing = kept.filter((item) => item.notice !== 'stay').slice(-3)
      return [...kept.filter((item) => item.notice === 'stay' || passing.includes(item)), { id, kind, message, ...(action ? { action } : {}), ...(brief ? { brief: true } : {}), ...(notice ? { notice } : {}) }]
    })
    if (notice === 'stay') return
    window.setTimeout(() => setToasts((current) => current.filter((item) => item.id !== id)), action || notice === 'why' ? UNDO_TOAST_MS : brief ? briefHintMs(message) : kind === 'error' ? 6500 : 4000)
  }, [])

  const { paths: folderPins, store: pinStore } = useFolderPins(bootstrap?.vaultPath, toast)
  useEffect(() => pinStore.aliases(tree), [tree, folderPins, pinStore])

  // The opened note is drawn now. Without its editor (the calendar or another page was opened in front of it meanwhile) nothing
  // would take what waits, and the keys of that page would wait with it. A PDF never has one.
  useEffect(() => {
    const path = activePathRef.current
    if (path && (isPdfNotePath(path) || (resolvedMarkdownEditor && !editorRef.current))) noteNotOpened(path)
  }, [focusToken])

  // Typed for a note that did not open, or that does not take text.
  useEffect(() => onTypingLost((text) => toast(uiFormat('Nicht übernommen: „{p1}“', 'Not added: “{p1}”', { p1: text }), 'info')), [toast])

  // Shared notes (desktop): live co-editing with the other person. Unshared notes cost nothing.
  const liveEnabled = window.fanotes.platform !== 'web' && window.fanotes.platform !== 'browser-preview'
  const live = useLiveNote(liveEnabled && activeTab ? activeTab.path : null, (copy) => toast(`Deine Änderungen aus der Zeit ohne Verbindung konnten nicht zusammengeführt werden. Sie liegen als Kopie unter „${fileName(copy)}“.`, 'info'), { text: !isPdfActive, read: (joinPath) => {
    // The text of exactly the note being joined. The editor is flushed only while it shows that note; an unknown text is null, never ''.
    if (activePathRef.current === joinPath) editorRef.current?.flushChanges()
    return latestNoteContent(joinPath)
  } })
  /** How the open note is open together with others, for steps that wait for it. */
  const liveStateRef = useRef(live)
  liveStateRef.current = live
  const textFieldsReadOnly = live.canWrite === false
  const textFieldsReadOnlyRef = useRef(false)
  /** The note one was last known to have the right to edit. */
  const sharedWritablePathRef = useRef<string | null>(null)
  const textFieldsPathRef = useRef<string | null>(null)
  /** The note whose boxes were changed here since it was opened. */
  const textFieldsChangedPathRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    const path = activeTab?.path ?? null
    // Read-only from now on, with the note open (the right was taken away, or the shares were only read now): the last
    // keys of an open box are saved first.
    const turned = textFieldsReadOnly && !textFieldsReadOnlyRef.current && textFieldsPathRef.current === path
    if (textFieldsPathRef.current !== path) textFieldsChangedPathRef.current = null
    textFieldsPathRef.current = path
    if (turned) flushNoteTextFieldEditors()
    if (turned && (sharedWritablePathRef.current === path || textFieldsChangedPathRef.current === path)) {
      toast('Diese geteilte Notiz kannst du jetzt nur noch lesen. Was die anderen noch nicht haben, bleibt auf diesem Gerät.', 'info')
    }
    textFieldsReadOnlyRef.current = textFieldsReadOnly
    if (live.canWrite !== null || sharedWritablePathRef.current !== path) sharedWritablePathRef.current = live.canWrite ? path : null
  }, [activeTab?.path, live.canWrite, textFieldsReadOnly, toast])
  // Text boxes of a note shared live through a link share whose server keeps them in the live document.
  useLiveTextFields(
    live.kind === 'link' ? live.note : null,
    Boolean(activeTab && textFieldBasesRef.current.has(activeTab.path)),
    noteTextFields,
    noteTextFieldsRef,
    (next) => {
      if (!activeTab) return
      noteTextFieldsRef.current = next
      setNoteTextFields(next)
      textFieldDirtyRef.current = true
      textFieldSavePathRef.current = activeTab.path
      void flushNoteTextFieldsRef.current()
    },
  )

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id))
  }, [])

  // Through a ref: opening a note can ask with this, and the start of the app runs again whenever that function changes. It began
  // anew with its first answer then: after the first-run page that page was back, after another folder the one before.
  const linuxRuntimeRef = useRef(bootstrap?.linuxRuntime)
  linuxRuntimeRef.current = bootstrap?.linuxRuntime
  const requestConfirm = useCallback((message: string, options?: { title?: string; confirmLabel?: string; danger?: boolean }) => {
    const host = deleteConfirmHost({
      sendDataEnabled: settingsRef.current.experimentalSendData,
      linux: linuxRuntimeRef.current ?? linuxHyprlandRuntimeContext({ platform: window.fanotes?.platform }),
    })
    if (host !== 'fanotes') return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      setConfirmRequest({
        message,
        title: options?.title,
        confirmLabel: options?.confirmLabel,
        danger: options?.danger,
        resolve,
      })
    })
  }, [])

  // Page statistics are recorded quietly into the .famd payload; nothing here
  // touches React state, so the one-second tick never re-renders the app.
  const flushPageStats = useCallback((path: string, now = Date.now(), keepActive = true) => {
    const session = pageStatsRef.current.get(path)
    if (!session) return null
    const visible = typeof document === 'undefined' ? true : !document.hidden
    const focused = typeof document === 'undefined' || typeof document.hasFocus !== 'function' ? true : document.hasFocus()
    const next = tickPageStats(session, now, keepActive && visible && activePathRef.current === path, focused)
    pageStatsRef.current.set(path, next)
    accountStatsRef.current?.record({ path, ...pageStatsActivity(session, next) })
    return snapshotPageStats(next)
  }, [])

  /**
   * The editor only holds stripped markdown, so page stats have to be read
   * from the `.famd` companion. A failed read is remembered: the next save
   * must not replace the companion's statistics with a new session.
   */
  const preparePageStats = useCallback(async (path: string) => {
    if (pageStatsRef.current.has(path) || pageStatsUnreadableRef.current.has(path)) return
    const read = window.fanotes.readNotePageStats
    if (typeof read !== 'function') return
    try {
      const raw = await read(path)
      if (pageStatsRef.current.has(path)) return
      pageStatsUnreadableRef.current.delete(path)
      if (raw && typeof raw === 'object') {
        pageStatsRef.current.set(path, idlePageStatsSession(parsePageStats(raw)))
      }
    } catch {
      pageStatsUnreadableRef.current.add(path)
    }
  }, [])

  /** Session for a note that has a tab, created from the note's payload on first use. */
  const ensurePageStatsSession = useCallback((path: string) => {
    const existing = pageStatsRef.current.get(path)
    if (existing) return existing
    if (pageStatsUnreadableRef.current.has(path)) return null
    if (noteCompanionLoads.has(path)) return null
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab) return null
    const session = idlePageStatsSession(readPageStatsFromNote(pendingWrites.current.get(path) ?? tab.content))
    pageStatsRef.current.set(path, session)
    return session
  }, [])

  const updatePageStats = useCallback((path: string, update: (session: PageStatsSession) => PageStatsSession) => {
    const session = ensurePageStatsSession(path)
    if (!session) return
    const next = update(session)
    pageStatsRef.current.set(path, next)
    accountStatsRef.current?.record({ path, ...pageStatsActivity(session, next) })
  }, [ensurePageStatsSession])

  const recordEditActivityFor = useCallback((path: string, activity: EditActivity) => {
    updatePageStats(path, (session) => recordEditActivity(session, activity, Date.now()))
  }, [updatePageStats])

  const recordInkStrokeFor = useCallback((path: string, stroke: InkStrokeActivity) => {
    updatePageStats(path, (session) => recordInkStroke(session, stroke, Date.now()))
    addonRuntime.emit('ink:stroke', { path, ...stroke })
  }, [updatePageStats])

  const recordInkErasedFor = useCallback((path: string, removed: number) => {
    updatePageStats(path, (session) => recordInkErased(session, removed, Date.now()))
  }, [updatePageStats])

  const recordInkSnapshotFor = useCallback((path: string, summary: InkSummary) => {
    updatePageStats(path, (session) => recordInkSnapshot(session, summary, Date.now()))
  }, [updatePageStats])

  /** Open notes whose statistics moved on since the last save but whose text did not: the autosave does not come without typing. */
  const tabsWithNewStats = useCallback(() => tabsRef.current.filter(({ path }) => {
    const session = pageStatsRef.current.get(path)
    return Boolean(session && pageStatsNeedPersist(session, PAGE_STATS_MIN_DWELL_DELTA_MS)) && !pendingWrites.current.has(path) && !tabHoldsRef.current[path]
  }), [tabHoldsRef])

  const activatePageStats = useCallback((path: string, content: string, now = Date.now()) => {
    const previousPath = activePathRef.current
    if (previousPath && previousPath !== path) flushPageStats(previousPath, now, false)
    if (pageStatsUnreadableRef.current.has(path)) return null
    const existing = pageStatsRef.current.get(path)
    const opened = openPageStats(existing ?? readPageStatsFromNote(content, now), now)
    pageStatsRef.current.set(path, opened)
    accountStatsRef.current?.record({ path, opened: true })
    return opened
  }, [flushPageStats])

  const installUpdateOnQuit = useCallback(async (requested: boolean) => {
    try {
      setUpdateState(await (window.fanotes.installUpdateOnQuit?.(requested) ?? window.fanotes.getUpdateState()))
      if (requested) toast('Das Update wird installiert, sobald du FaNotes beendest.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Update konnte nicht vorgemerkt werden.', 'error')
    }
  }, [toast])

  useEffect(() => {
    let alive = true
    let idleId: number | null = null
    const applyUpdateState = (next: UpdateState) => {
      if (!alive) return
      const previous = updateStatusRef.current
      updateStatusRef.current = next.status
      setUpdateState(next)
      if (next.status === 'downloaded' && previous !== 'downloaded') {
        // One short line of release notes, so the toast says what is new without another click.
        const firstNote = next.releaseNotes[0]?.replaceAll('**', '').replaceAll('`', '').trim()
        const note = firstNote ? ` Neu: ${firstNote.length > 90 ? `${firstNote.slice(0, 89)}…` : firstNote}` : ''
        toast(next.installUpdatesOnQuit || next.installOnQuitRequested
          ? `FaNotes ${next.latestVersion} ist geprüft und wird beim Beenden installiert.${note}`
          : `FaNotes ${next.latestVersion} ist geprüft und bereit. Installiere es unter „Update bereit“, wann es dir passt.${note}`, 'success')
      }
      if (next.status === 'error' && previous !== 'error' && next.failedPhase === 'download') {
        toast('Der Update-Download ist fehlgeschlagen. FaNotes versucht es automatisch erneut; Details stehen in den Einstellungen unter Updates.', 'error')
      }
      // A restart into the update that could not start: the app stays open, so a later close must work again.
      if (next.status === 'downloaded' && next.error && closeInProgressRef.current) {
        closeGuardResetRef.current()
        toast(`Das Update konnte nicht gestartet werden: ${next.error}`, 'error')
      }
      if (next.installNotCompleted && rolledBackNoteRef.current !== next.installNotCompleted.version) {
        rolledBackNoteRef.current = next.installNotCompleted.version
        toast(`FaNotes ${next.installNotCompleted.version} wurde nicht installiert. ${next.installNotCompleted.message} Das Update wird nicht erneut automatisch versucht; du kannst es unter Einstellungen › Updates manuell installieren.`, 'error')
      }
      if (next.installedFault && rolledBackNoteRef.current !== next.installedFault.version) {
        rolledBackNoteRef.current = next.installedFault.version
        toast(`FaNotes ${next.installedFault.version} wurde installiert, hat den Start-Test aber nicht bestanden. Es gab keine Wiederherstellung der bisherigen Version. Installiere FaNotes bei Problemen neu von der Download-Seite.`, 'error')
      }
      if (next.rolledBack && rolledBackNoteRef.current !== next.rolledBack.version) {
        rolledBackNoteRef.current = next.rolledBack.version
        toast(`FaNotes ${next.rolledBack.version} ließ sich nicht starten. Die bisherige Version ${next.currentVersion} wurde wiederhergestellt. ${next.rolledBack.message}`, 'error')
      }
      // A short, silent note once after an update (quit, launch or background); never a dialog.
      if (next.justUpdated && justUpdatedNoteRef.current !== next.justUpdated.to) {
        justUpdatedNoteRef.current = next.justUpdated.to
        toast(`Auf Version ${next.justUpdated.to} aktualisiert`, 'success')
      }
    }
    const unsubscribe = window.fanotes?.onUpdateState(applyUpdateState) ?? (() => undefined)
    const loadInitialState = () => {
      idleId = null
      void window.fanotes?.getUpdateState().then(applyUpdateState).catch(() => {})
    }
    idleId = window.requestIdleCallback(loadInitialState, { timeout: 5_000 })
    return () => {
      alive = false
      unsubscribe()
      if (idleId !== null) window.cancelIdleCallback(idleId)
    }
  }, [toast])

  /** Strokes kept for the board of a note (`keepStrokesFor`). `waits`: another note may not take its place yet; `off`: they are on no board yet. */
  const keptStrokesRef = useRef(new Set<{ path: string; waits: () => boolean; off: () => boolean; end: () => void }>())
  /** `withPen`: the page goes now, so the stroke under the pen is unsaved ink as well; else it is finished first and saved then. */
  const flushDrawing = useCallback(async (withPen = false) => {
    if (withPen && drawingBoardRef.current?.penDown()) drawingDirtyRef.current = true
    // Strokes of the open note that still wait for its board are unsaved ink: whoever leaves it or closes the app waits for them.
    // Not while the note is open without its pen layer: no board takes them then, and closing the app tells of them (`flushForClose`).
    const waiting = () => drawingOpenRef.current && [...keptStrokesRef.current].some((kept) => kept.path === activePathRef.current && kept.off())
    for (const until = performance.now() + KEPT_STROKES_FLUSH_MS; waiting();) {
      if (performance.now() > until) {
        toast('Handschrift konnte nicht gespeichert werden.', 'error')
        return false
      }
      await new Promise((resolve) => { window.setTimeout(resolve, 50) })
    }
    if (!drawingDirtyRef.current) return true
    try {
      // A board that gives way to a page the app wrote meanwhile leaves what is unsaved to the next one.
      for (let board = drawingBoardRef.current, round = 0; board && round < 4; round += 1) {
        const path = activePathRef.current
        await board.flush().catch(async (error: unknown) => {
          if (!isAnotherNote(error) || !path) throw error
          if (!wasSetAside(board?.pageKey)) await openOtherNoteRef.current(path)
          if (drawingDirtyRef.current && drawingBoardRef.current === board) throw error
        })
        if (drawingBoardRef.current === board) break
        board = drawingBoardRef.current
        if (!drawingDirtyRef.current) break
      }
      drawingDirtyRef.current = false
      return true
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Handschrift konnte nicht gespeichert werden.', 'error')
      return false
    }
  }, [toast])

  const flushWorksheets = useCallback(async () => {
    if (!worksheetDirtyIdsRef.current.size) return true
    try {
      const dirtyIds = [...worksheetDirtyIdsRef.current]
      await Promise.all(dirtyIds.map((id) => {
        const layer = worksheetLayerRefs.current.get(id)
        if (!layer) throw new Error('Ein bearbeitetes Arbeitsblatt ist noch nicht vollständig geladen.')
        return layer.flush()
      }))
      dirtyIds.forEach((id) => worksheetDirtyIdsRef.current.delete(id))
      return true
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Arbeitsblatt-Antworten konnten nicht gespeichert werden.', 'error')
      return false
    }
  }, [toast])

  const flushLayersNow = useCallback(async () => {
    const [drawingSaved, worksheetsSaved, textFieldsSaved] = await Promise.all([
      flushDrawing(),
      flushWorksheets(),
      flushNoteTextFieldsRef.current(),
    ])
    return drawingSaved && worksheetsSaved && textFieldsSaved
  }, [flushDrawing, flushWorksheets])

  /** The same once a step of an inserted note is through; the step itself uses `flushLayersNow`. */
  const flushDocumentLayers = useCallback(async () => {
    if (await insertStepDone()) return flushLayersNow()
    toast('Handschrift konnte nicht gespeichert werden.', 'error')
    return false
  }, [flushLayersNow, insertStepDone, toast])

  const refreshTree = useCallback(async () => {
    const session = vaultSessionGenerationRef.current
    const sync = treeSyncRef.current!
    const ticket = sync.begin()
    const turn = noteMoveTurn()
    const nextTree = await window.fanotes.getTree({ shown: true })
    if (session !== vaultSessionGenerationRef.current) return treeRef.current
    // A request issued after this one may already have been applied: keep that one.
    const applied = sync.accept(ticket, nextTree)
    if (applied && noteMoveTurn() === turn) movedItemsListed(moveUndosRef.current, (path) => treeHasPath(nextTree, path))
    syncEngine.notifyLocalChange()
    lastOwnTreeRefreshRef.current = Date.now()
    return applied ? nextTree : treeRef.current
  }, [])

  // Files that arrived from outside FaNotes; the mark goes away when the note is opened.
  useEffect(() => {
    if (!window.fanotes?.onVaultChanged) return undefined
    return window.fanotes.onVaultChanged((change) => {
      publicShareLive.filesChanged(change.changed)
      // The boolean hint covers physical additions hidden by the UI tree without naming internal paths.
      // Existing-file changes and ordinary autosaves never set it; a first creation can set it once.
      fanoteMigration.noteApplied({ written: change.added, importHint: change.importHint })
      // Sync, an add-on or another program rewrote the calendar: the open view re-reads it (own saves are recognised there).
      const rewritten = (path: string) => change.truncated || [...change.added, ...change.changed].includes(path)
      if (rewritten(CALENDAR_NOTE_PATH)) setCalendarReloadToken((value) => value + 1)
      if (rewritten(HOMEWORK_NOTE_PATH)) setHomeworkReloadToken((value) => value + 1)
      const session = vaultSessionGenerationRef.current
      const known = new Set(collectTreePaths(treeRef.current))
      const ownRecently = Date.now() - lastOwnTreeRefreshRef.current < 4000
      const active = activePathRef.current
      const onlyActiveChanged = !change.truncated && !change.added.length && !change.removed.length &&
        change.changed.every((entryPath) => entryPath === active)
      // The open note's own autosave also shows up as a change: nothing to do then.
      if (onlyActiveChanged) return
      const sync = treeSyncRef.current!
      const ticket = sync.begin()
      const turn = noteMoveTurn()
      void window.fanotes.getTree({ fromWatcher: true }).then((fetchedTree) => {
        // Only the tree is swapped. Open tabs, unsaved edits, selection, expanded
        // folders and scroll position live elsewhere and stay untouched.
        if (session !== vaultSessionGenerationRef.current) return
        // This walk may be older than our own refresh (for example a folder created
        // meanwhile): then the newer tree stays and only the arrival handling runs.
        const nextTree = sync.accept(ticket, fetchedTree) ? fetchedTree : treeRef.current
        syncEngine.notifyLocalChange()
        const present = new Set(collectTreePaths(nextTree))
        if (noteMoveTurn() === turn) movedItemsListed(moveUndosRef.current, (entryPath) => present.has(entryPath))
        // Files that went away outside the app: their pins and tags go too, or a new note at the same path would inherit them.
        const openPaths = new Set(tabsRef.current.map((tab) => tab.path))
        const gone = (entryPath: string) => !present.has(entryPath) && !openPaths.has(entryPath) &&
          (change.truncated || change.removed.some((removedPath) => entryPath === removedPath || entryPath.startsWith(`${removedPath}/`)))
        if (!change.added.length && !change.truncated) void pinStore.removed(change.removed, present, openPaths)
        if (pinnedNotesRef.current.some(gone)) {
          updatePinnedNotes((current) => pinsAfterExternalRemoval(current, change.removed, present, openPaths, change.truncated))
        }
        if (Object.keys(tagIndexRef.current).some(gone)) {
          setTagIndex((current) => {
            const keep = Object.entries(current).filter(([entryPath]) => !gone(entryPath))
            return keep.length === Object.keys(current).length ? current : Object.fromEntries(keep)
          })
        }
        // Indexed notes that changed on disk (sync, another window): read them again; open tabs index their own text.
        if (!change.truncated) {
          const stale = change.changed.filter((entryPath) => entryPath in tagIndexRef.current && !openPaths.has(entryPath) && present.has(entryPath)).slice(0, 40)
          if (stale.length) {
            void readNoteTags(stale).then((found) => {
              if (session !== vaultSessionGenerationRef.current) return
              const fresh = Object.entries(found)
              if (!fresh.length) return
              setTagIndex((current) => {
                const next = { ...current }
                for (const [entryPath, tags] of fresh) if (entryPath in next && !tabsRef.current.some((tab) => tab.path === entryPath)) next[entryPath] = tags
                return next
              })
            })
          }
        }
        // A truncated change list must not silently drop entries: derive arrivals from the full tree.
        for (const entryPath of change.imported ?? []) syncWrittenRef.current.set(entryPath, Date.now())
        const addedPaths = change.truncated ? [...present] : change.added
        const arrived = addedPaths.filter((entryPath) => !known.has(entryPath) && present.has(entryPath) && !tabsRef.current.some((tab) => tab.path === entryPath))
        const fileSet = new Set(collectTreePaths(nextTree, true))
        const now = Date.now()
        // Sync-pulled files and our own writes are not "from outside": only the rest gets a dot and a toast.
        const files = externalArrivals({
          files: arrived.filter((entryPath) => fileSet.has(entryPath)),
          now,
          syncBusy: syncEngine.getState().status === 'syncing',
          syncEndedAt: syncEndedAtRef.current,
          syncWritten: syncWrittenRef.current,
          ownRecently,
        })
        setNewArrivals((current) => {
          const next = new Map([...current].filter(([entryPath]) => present.has(entryPath)))
          for (const entryPath of files) next.set(entryPath, now)
          return next.size === current.size && [...next.keys()].every((entryPath) => current.has(entryPath)) ? current : next
        })
        if (files.length) {
          const folder = files[0].includes('/') ? files[0].slice(0, files[0].lastIndexOf('/')).split('/').pop() : ''
          const sameFolder = files.every((entryPath) => entryPath.slice(0, Math.max(0, entryPath.lastIndexOf('/'))) === files[0].slice(0, Math.max(0, files[0].lastIndexOf('/'))))
          const where = sameFolder && folder ? ` in ${folder}` : ''
          toast(files.length === 1
            ? `1 neue Datei${where}`
            : `${files.length} neue Dateien${where}`, 'info')
        }
      }).catch(() => undefined)
    })
  }, [pinStore, toast, updatePinnedNotes])

  // Opening a note in either pane clears its mark.
  useEffect(() => {
    const opened = [activePath, splitPath].filter((entryPath): entryPath is string => Boolean(entryPath))
    if (!opened.length) return
    setNewArrivals((current) => {
      if (!opened.some((entryPath) => current.has(entryPath))) return current
      const next = new Map(current)
      for (const entryPath of opened) next.delete(entryPath)
      return next
    })
  }, [activePath, splitPath])

  // Load the stored marks for the vault, and save every change back.
  const arrivalsVaultPath = bootstrap?.vaultPath ?? null
  useEffect(() => {
    if (!arrivalsVaultPath || arrivalsVaultRef.current === arrivalsVaultPath) return
    arrivalsVaultRef.current = arrivalsVaultPath
    syncWrittenRef.current = new Map()
    const stored = loadArrivals(typeof localStorage === 'undefined' ? null : localStorage, arrivalsVaultPath)
    if (treeRef.current.length) {
      const present = new Set(collectTreePaths(treeRef.current))
      for (const entryPath of [...stored.keys()]) if (!present.has(entryPath)) stored.delete(entryPath)
    }
    setNewArrivals(stored)
  }, [arrivalsVaultPath])
  useEffect(() => {
    if (!arrivalsVaultPath || arrivalsVaultRef.current !== arrivalsVaultPath) return
    saveArrivals(typeof localStorage === 'undefined' ? null : localStorage, arrivalsVaultPath, newArrivals)
  }, [arrivalsVaultPath, newArrivals])
  // Marks for files that vanished while the app was closed go away once the tree is known.
  useEffect(() => {
    if (!tree.length) return
    const present = new Set(collectTreePaths(tree))
    setNewArrivals((current) => {
      const next = new Map([...current].filter(([entryPath]) => present.has(entryPath)))
      return next.size === current.size ? current : next
    })
  }, [tree])

  // Remember when a sync run ends: its last file writes can surface in a watcher event a moment later.
  const syncBusyNow = syncState.status === 'syncing'
  const syncWasBusyRef = useRef(false)
  useEffect(() => {
    if (!syncBusyNow && syncWasBusyRef.current) syncEndedAtRef.current = Date.now()
    syncWasBusyRef.current = syncBusyNow
  }, [syncBusyNow])

  const rememberLastOpenNote = useCallback((path: string) => {
    // A file outside the vault is not restored at the next start: the last vault note stays remembered.
    if (!path || isExternalNotePath(path) || settingsRef.current.lastOpenNotePath === path) return
    const nextSettings = { ...settingsRef.current, lastOpenNotePath: path }
    settingsRef.current = nextSettings
    // The state copy too: the settings dialog saves the copy it was opened with, which would put the older note back.
    setSettings(nextSettings)
    void window.fanotes.saveSettings(nextSettings).catch(() => undefined)
  }, [])

  /** Read a note into a tab record without activating it. */
  /** `again`: the note is open already. A text that could not be read is then an error, never an empty one. */
  const readNoteTab = useCallback(async (path: string, again = false): Promise<NoteTab> => {
    // Never ask the main process to read a picture, an Office file or a search file as a note.
    if (!isOpenableNotePath(path)) throw new Error('Diese Datei lässt sich nicht als Notiz öffnen.')
    const pdfNote = isPdfNotePath(path)
    let content = ''
    if (isExternalNotePath(path)) {
      // Somebody else's file: the text exactly as it is (no payload stripping, no trimming), and where it lies.
      content = await window.fanotes.readFile(path)
      await loadExternalNoteInfo(path)
      return { path, title: stripExtension(fileName(path)), content, savedContent: content, kind: 'markdown' }
    }
    if (pdfNote) {
      try {
        content = stripFamdPayload(await window.fanotes.readFile(companionNotePath(path, '.famd')))
      } catch (error) {
        if (again && !isMissingFileError(error)) throw error
        // Listed, but the PDF itself is gone: not a note without handwriting. What is written here would make an empty note.
        if (await window.fanotes.entryMissing(path).catch(() => false)) throw error
        content = ''
      }
    } else {
      content = stripFamdPayload(await window.fanotes.readFile(path))
    }
    // Another note may have this path now: it leaves the shares before its text gets into an editor that is live.
    await Promise.all([publicShareLive.recheck([path]), userShares.recheck(path)]).catch(() => undefined)
    return {
      path,
      title: stripExtension(fileName(path)),
      content,
      savedContent: content,
      kind: pdfNote ? 'pdf' : 'markdown',
    }
  }, [])

  /**
   * File stats become the open session only after the companion returns, so a
   * blank session cannot swallow them or count the open twice. A failed read
   * is latched and any session created during the wait is dropped: the next
   * save must not replace the statistics still on disk.
   */
  const installCompanionPageStats = useCallback((path: string, fields: NoteCompanionFields | null, hadSession: boolean) => {
    if (hadSession || pageStatsRef.current.has(path)) return
    pageStatsUnreadableRef.current.delete(path)
    const raw = fields?.pageStats
    if (raw && typeof raw === 'object') {
      const idle = idlePageStatsSession(parsePageStats(raw))
      pageStatsRef.current.set(path, idle)
      if (activePathRef.current === path) activatePageStats(path, '')
      return
    }
    if (activePathRef.current === path) {
      const tab = tabsRef.current.find((candidate) => candidate.path === path)
      if (tab) activatePageStats(path, tab.content)
    }
  }, [activatePageStats])

  const loadNoteCompanion = useCallback((path: string) => {
    // No companion (ink, text fields, statistics) for a file outside the vault; the statistics stay off so that nothing is written into it.
    if (isExternalNotePath(path)) {
      pageStatsUnreadableRef.current.add(path)
      return Promise.resolve<NoteCompanionFields | null>(null)
    }
    const existing = noteCompanionLoads.get(path)
    if (existing) return existing
    const task = (async (): Promise<NoteCompanionFields | null> => {
      const hadSession = pageStatsRef.current.has(path)
      try {
        const loaded = typeof window.fanotes.readNoteCompanion === 'function'
          ? await window.fanotes.readNoteCompanion(path)
          : await readCompanionFields(path)
        const fields = loaded
          ? { ...loaded, textFields: parseNoteTextFields(loaded.textFields) }
          : null
        installCompanionPageStats(path, fields, hadSession)
        companionUnreadableRef.current.delete(path)
        return fields
      } catch {
        companionUnreadableRef.current.add(path)
        if (!hadSession) {
          pageStatsRef.current.delete(path)
          pageStatsUnreadableRef.current.add(path)
        }
        return null
      }
    })()
    noteCompanionLoads.set(path, task)
    void task.finally(() => {
      if (noteCompanionLoads.get(path) === task) noteCompanionLoads.delete(path)
    })
    return task
  }, [installCompanionPageStats])
  loadNoteCompanionRef.current = loadNoteCompanion

  /**
   * Strokes made on a note that was still on the screen when another one had taken its place (`leaveSheet`). No board has them:
   * they join the next board of their note, wherever it opens, and are saved there. `page`: that note's page without them.
   */
  const waitingInkRef = useRef(new Set<WaitingInk>())
  /** What the recovery of unsaved work gets for them: the page of their note with them on it. Made by `readWaitingPages`. */
  const waitingPagesRef = useRef(new Map<WaitingInk, UnsentInk>())
  const readWaitingPages = useCallback(async () => {
    const pages = new Map<WaitingInk, UnsentInk>()
    for (const waiting of waitingInkRef.current) {
      const path = waiting.kept.path
      const page = { ...waiting.page, inkBase: await inkBaseOf(waiting.page) }
      const own = { ...unsentInk(page, path), pageKey: `${page.pageKey}+` }
      const joined = (json: string) => pageWithStrokes(json, waiting.ink, withCarriedInk, { now: new Date().toISOString() })
      // On the page of another note they have no place, nor on one that nobody can read: then they are a copy of their own.
      const verdict = await judgeInkNote(path, page)
      const same = verdict === 'same'
      const open = same && activePathRef.current === path && drawingDirtyRef.current ? drawingBoardRef.current?.unsavedInk(true) ?? null : null
      const stored = !same ? undefined : open ? null : await readNoteInk(path, tabsRef.current.find((tab) => tab.path === path)?.content ?? '', { fresh: true, sure: true, unsaved: true }).catch(() => undefined)
      try {
        if (open) pages.set(waiting, { ...unsentInk(open, path), pageKey: own.pageKey, pageHolds: [...open.pageKey ? [open.pageKey] : [], ...open.pageHolds ?? []], drawingJson: joined(open.drawingJson) })
        else if (stored) pages.set(waiting, { ...own, id: stored.id || own.id, title: stored.title || page.title, inkBase: stored.inkVersion, ...(stored.pageKey ? { pageHolds: [stored.pageKey] } : {}), drawingJson: joined(inkJsonForRewrite(stored)) })
        else pages.set(waiting, { ...own, ...(stored === undefined ? { apart: true, why: verdict === 'other' ? 'replaced' : same ? 'unread' : 'unclear' } : {}), drawingJson: joined(page.drawingJson) })
      } catch { /* It is said that something is not saved. */ }
    }
    waitingPagesRef.current = pages
  }, [])
  /** Pages whose save has met another note under the name, and how sure that is: they never go there. */
  const otherNotePagesRef = useRef(new Map<string, ApartWhy>())
  const openOtherNoteRef = useRef<(path: string) => Promise<void>>(async () => undefined)
  const keepUnsavedInkRef = useRef<KeepsInk>(() => undefined)
  /**
   * Strokes that belong to none of the notes there are: for the recovery of unsaved work, which makes one copy with all of a page.
   * `ink`: every stroke of that page so far. `whole`: `page` is set apart itself, and they are on it. 'beside': its note is there,
   * but the page cannot grow to where they are.
   */
  const keepApart = useCallback((page: DrawingSavePayload, ink: CarriedInk<InkStroke>, handOn: KeepsInk, why: ApartWhy, whole = false) => {
    const drawingJson = pageWithStrokes(page.drawingJson, ink, withCarriedInk, { now: new Date().toISOString() })
    handOn({ ...page, why, ...(whole ? {} : { pageKey: `${page.pageKey}${why === 'beside' ? '*' : '+'}`, pageHolds: undefined }), drawingJson }, 'unread')
  }, [])
  const waitingToldRef = useRef(new Set<string>())
  const sayInkLost = useCallback((path: string) => toast(uiFormat('Was du gerade geschrieben hast, konnte nicht in die Notiz „{p1}“ übernommen werden.', 'What you just wrote could not be put into the note “{p1}”.', { p1: stripExtension(fileName(path)) }), 'error'), [toast])
  /** Looks after waiting strokes until a board has them: their note can be renamed, deleted, or on the screen already. */
  const tendTimerRef = useRef(0)
  const tendRef = useRef<() => void>(() => undefined)
  const tendWaitingInk = useCallback(() => {
    window.clearTimeout(tendTimerRef.current)
    for (const waiting of [...waitingInkRef.current]) {
      const now = notePathNow(waiting.path, waiting.turn)
      if (now === null) {
        keepApart(waiting.page, waiting.ink, waiting.handOn, 'gone')
        waiting.end()
        continue
      }
      if (waiting.kept.path !== now) waitingPagesRef.current.delete(waiting)
      waiting.kept.path = now
      const board = activePathRef.current === now && renderedActivePathRef.current === now && drawingSessionRef.current.path === now ? drawingBoardRef.current
        : splitPathRef.current === now ? splitInkFlushRef.current?.board() : null
      if (board && !board.penDown()) board.joinCarried()
      if (waitingInkRef.current.has(waiting) && now !== activePathRef.current && !waitingToldRef.current.has(now)) {
        waitingToldRef.current.add(now)
        toast(uiFormat('Was du gerade geschrieben hast, ist noch nicht gespeichert. Es kommt auf die Seite, sobald du „{p1}“ öffnest.', 'What you just wrote is not saved yet. It is put on the page as soon as you open “{p1}”.', { p1: stripExtension(fileName(now)) }), 'error')
      }
    }
    if (waitingInkRef.current.size) tendTimerRef.current = window.setTimeout(() => tendRef.current(), 300)
    else waitingToldRef.current.clear()
  }, [keepApart, toast])
  tendRef.current = tendWaitingInk
  /** False: strokes wait for a note that is not open, and leaving everything behind now would lose them. It is said again where they belong. */
  const noInkWaits = useCallback(() => {
    waitingToldRef.current.clear()
    tendWaitingInk()
    return waitingInkRef.current.size === 0
  }, [tendWaitingInk])
  const addWaitingInk = useCallback((path: string, turn: number, page: DrawingSavePayload, item: CarriedInk<InkStroke>[number], handOn: KeepsInk) => {
    const now = notePathNow(path, turn)
    let waiting = [...waitingInkRef.current].find((entry) => entry.kept.path === now && entry.page.pageKey === page.pageKey)
    if (!waiting) {
      const kept = { path: now ?? path, waits: () => true, off: () => true, end: () => { waitingInkRef.current.delete(added); keptStrokesRef.current.delete(kept); waitingPagesRef.current.delete(added) } }
      const added: WaitingInk = { path, turn, page, ink: [], kept, end: kept.end, handOn }
      waiting = added
      waitingInkRef.current.add(added)
      keptStrokesRef.current.add(kept)
    }
    waiting.ink.push(item)
    tendWaitingInk()
    // A copy in the main process, in case this window hangs before the note is opened again. Not while the next note opens.
    window.setTimeout(() => {
      if (!waitingInkRef.current.size || !window.fanotes?.unsaved || closeInProgressRef.current) return
      void readWaitingPages().then(() => window.fanotes.unsaved?.report({ ...unsavedNotesRef.current!(), stage: 'saving' })).catch(() => undefined)
    }, 1_500)
  }, [readWaitingPages, tendWaitingInk])
  /**
   * The strokes that wait for the page of `path`: a board takes them once, and only when the note is still the one they were made
   * on. That is asked first; the board is told when the answer is there. `document`: the page it has.
   */
  const takeWaitingInk = useCallback((path: string, document: DrawingLibraryDocument | null | undefined): CarriedInk<InkStroke> | null => {
    const version = document?.inkVersion ?? ''
    const taken: CarriedInk<InkStroke> = []
    for (const waiting of [...waitingInkRef.current]) {
      if (notePathNow(waiting.path, waiting.turn) !== path) continue
      if (waiting.judged?.version === version && waiting.judged.same) {
        waiting.end()
        taken.push(...waiting.ink)
        continue
      }
      if (waiting.asking || (waiting.judged?.version === version && performance.now() - waiting.judged.at < 1_000)) continue
      waiting.asking = true
      void judgeInkNote(path, waiting.page).then((verdict) => {
        waiting.asking = false
        if (!waitingInkRef.current.has(waiting)) return
        if (verdict === 'other') {
          keepApart(waiting.page, waiting.ink, waiting.handOn, 'replaced')
          waiting.end()
          return
        }
        const known = waiting.judged
        waiting.judged = { version, same: verdict === 'same', at: performance.now() }
        if (verdict === 'same' && !known?.same) tendRef.current()
      })
    }
    return taken.length ? taken : null
  }, [keepApart])
  /** Strokes that are on the page of a board that is gone, and not in the file yet (`LeavingSheet.join`). */
  const lateInkRef = useRef(new Set<{ path: string; turn: number; run: () => Promise<void>; handOn: LateSave['handOn'] }>())
  /** Writes them now: whoever opens the note, or leaves everything behind, waits for it. What fails waits in `unsavedInk` from then on. */
  const saveLateInk = useCallback(async (path?: string) => {
    await Promise.all([...lateInkRef.current].filter((late) => path === undefined || notePathNow(late.path, late.turn) === path).map((late) => late.run()))
  }, [])
  /** A stroke on this note, which was left, is under the pen or not in its file yet. */
  const lateInkFor = useCallback((path: string) => leavingRef.current.some((left) => left.watch.penDown() && notePathNow(left.path, left.turn) === path)
    || [...lateInkRef.current].some((late) => notePathNow(late.path, late.turn) === path), [])
  /** Before the note is read again. A disk that hangs does not hold it up for ever: the page is brought to its board then (`addLateInk`). */
  const lateInkSaved = useCallback(async (path: string) => {
    if (!lateInkFor(path)) return false
    await Promise.race([saveLateInk(path), new Promise((resolve) => { window.setTimeout(resolve, LATE_INK_WAIT_MS) })])
    return true
  }, [lateInkFor, saveLateInk])
  const addLateInk = useCallback((path: string, turn: number, { save, handOn, gone }: LateSave, watch: () => Leaving) => {
    let running: Promise<void> | null = null
    const run = () => {
      running ??= (async () => {
        // Whether the note is still the one is looked at with the write (`saveDrawingToNote`). One that is gone: a copy.
        if (notePathNow(path, turn) === null) handOn()
        else await save()
      })().catch((error: unknown) => console.error('FaNotes: a stroke on the note that was left could not be saved:', error)).finally(() => {
        lateInkRef.current.delete(late)
        const now = notePathNow(path, turn)
        if (now === null || !gone()) return
        forgetTabSnapshot(now)
        // Opened again before this was over: that board, or the one that is being made, has read the page without the stroke.
        lateArrivedRef.current(now)
      })
      return running
    }
    const late = { path, turn, run, handOn }
    lateInkRef.current.add(late)
    // Not while the next note opens or the pen is down: a large page takes a moment to put together.
    const until = performance.now() + LATE_INK_WAIT_MS
    const look = () => {
      if (running) return
      if (performance.now() < until && (!watch().seen() || watch().penDown() || drawingBoardRef.current?.penDown())) window.setTimeout(look, 100)
      else void run()
    }
    window.setTimeout(look, 250)
  }, [])
  /** Where the boxes and links of the page stand that such a board writes. */
  const lateMarksRef = useRef(new Map<number, GrownMarks>())
  const lateArrivedRef = useRef<(path: string) => void>(() => undefined)
  /** Notes that were left and may still be the ones on the screen. */
  const leavingRef = useRef<Array<{ path: string; turn: number; to: string | null; sheet: LeavingSheet<CarriedInk<InkStroke>[number], DrawingSavePayload> | null; watch: Leaving }>>([])
  /**
   * Called before another note (`to`) takes the place of `path`: until that one is painted a stroke belongs to the note that is
   * seen, whichever board is there. `split`: in the second pane. `gone`: `path` is another note's name now, or its
   * files were deleted. A stroke on it goes to the recovery of unsaved work, which makes a copy, and never into that file.
   * `setApart`: the same, and what the board has goes there with it. It saves nothing any more.
   */
  const leaveSheet = useCallback((path: string | null, to: string | null, { split = false, gone: goes = false, setApart = false }: { split?: boolean; gone?: boolean; setApart?: boolean } = {}) => {
    const gone = goes || setApart
    if (!path || (path === to && !setApart)) return null
    const pen = drawingOpenRef.current
    // With the keyboard on both sides the pen writes nowhere.
    if (!pen && !(to && inputModeOfNote(to))) return null
    const own = split || (renderedActivePathRef.current === path && drawingSessionRef.current.path === path)
    const board = split ? splitInkFlushRef.current?.board() : own ? drawingBoardRef.current : null
    if (split && !board) return null
    const sheet = pen ? board?.leave() ?? null : null
    const view = split ? null : unifiedPaperRef.current?.closest('.unified-note-view')
    const handOn: KeepsInk = (split ? null : pdfSideRef.current?.board?.onUnsavedInk) ?? keepUnsavedInkRef.current
    const aside = setApart ? board?.setAside() ?? null : null
    const why = setApart ? otherNotePagesRef.current.get(aside?.pageKey ?? '') ?? 'replaced' : 'gone'
    const apart = aside && { ...aside, why }
    if (apart) handOn(apart, 'unread')
    if (!sheet && !view) return null
    const turn = noteMoveTurn()
    const goneInk: CarriedInk<InkStroke> = []
    const besideInk: CarriedInk<InkStroke> = []
    // The page can have grown on the screen since it was opened, and its boxes and links with it: a save of it takes them along
    // (`grownMarks`). Asked now: the next note brings its own.
    const boardKey = drawingSessionRef.current.key
    const marksFollow = split || isPdfNotePath(path) || (noteLinksPathRef.current === path && textFieldBasesRef.current.has(path))
    const grown = { links: new Map<string, { x: number; y: number }[]>(), fields: new Map<string, { x: number; y: number }[]>() }
    if (!split && marksFollow && heldLinkPlacesRef.current) rememberGrownPlaces(grown.links, linksOfFileRef.current, noteLinksRef.current)
    if (!split && marksFollow && heldFieldPlacesRef.current) rememberGrownPlaces(grown.fields, textFieldBasesRef.current.get(path) ?? [], noteTextFieldsRef.current)
    let [links, fields] = [noteLinksRef.current as readonly NoteLinkRecord[], noteTextFieldsRef.current as readonly NoteTextField[]]
    const marksNow = () => ({ links: grownPlaces(grown.links, links), fields: grownPlaces(grown.fields, fields) })
    const moves = grown.links.size + grown.fields.size > 0
    const mayGrow = split || (marksFollow && !(isWeb && links.length + fields.length > 0))
    const watch: Leaving = watchLeavingSheet({
      sheet,
      // No further switch may come. Pending saves and recovery own their pages independently.
      onStopped: () => { leavingRef.current = leavingRef.current.filter((entry) => entry.watch !== watch) },
      view: () => view?.getBoundingClientRect() ?? null,
      onStroke: (stroke) => {
        if (!stroke || !sheet) return
        if (gone) {
          goneInk.push(stroke)
          keepApart(apart ?? sheet.page(), goneInk, handOn, why, apart !== null)
          return
        }
        if (stroke.beside) {
          besideInk.push(stroke)
          keepApart(sheet.page(), besideInk, handOn, 'beside')
          return
        }
        // The web app cannot write them together: there the stroke waits for its note.
        const late = sheet.join(stroke, marksFollow && !(moves && isWeb), mayGrow)
        if (late?.grown && !split) {
          // Its page grew for this stroke: the boxes and links stay where they are on it.
          const { from, to } = late.grown
          const [linksNext, fieldsNext] = [noteLinksAfterOriginGrow(links, from, to), noteTextFieldsAfterOriginGrow(fields, from, to)]
          rememberGrownPlaces(grown.links, links, linksNext)
          rememberGrownPlaces(grown.fields, fields, fieldsNext)
          ;[links, fields] = [linksNext, fieldsNext]
        }
        if (late && !split && grown.links.size + grown.fields.size > 0) lateMarksRef.current.set(boardKey, marksNow())
        if (late) addLateInk(path, turn, late, () => watch)
        else addWaitingInk(path, turn, sheet.page(), stroke, handOn)
      },
      onRefused: (event) => {
        if (event.pointerType !== 'pen' && (event.button !== 0 || settingsRef.current.penOnly)) return false
        if (pen) sayInkLost(path)
        return true
      },
    })
    leavingRef.current.push({ path, turn, to, sheet, watch })
    return watch
  }, [addLateInk, addWaitingInk, keepApart, sayInkLost])
  useLayoutEffect(() => { for (const { watch } of leavingRef.current) watch.changed() }, [activePath, splitPath])
  /** The files of these notes are gone, and their tabs go: a stroke on the one still seen is kept as a copy, not put on the next. */
  const leaveGoneNotes = useCallback((gone: (path: string) => boolean, next: string | null) => {
    if (activePathRef.current && gone(activePathRef.current)) leaveSheet(activePathRef.current, next, { gone: true })
    if (splitPathRef.current && gone(splitPathRef.current)) leaveSheet(splitPathRef.current, null, { split: true, gone: true })
  }, [leaveSheet])

  const revealOpenedNote = useCallback((path: string, content: string, splitSwap: string | null) => {
    const previousPath = activePathRef.current
    if (previousPath && previousPath !== path) settlePaperViewMemory()
    if (previousPath && previousPath !== path) flushPageStats(previousPath, Date.now(), false)
    if (pageStatsRef.current.has(path)) activatePageStats(path, content)
    // Behind the picture of the next note (`showTabSnapshot`) it was left when that came.
    if (!tabSnapshotShown() || leavingRef.current.at(-1)?.to !== path) leaveSheet(previousPath, path)
    if (splitSwap) leaveSheet(splitPathRef.current, splitSwap, { split: true })
    activePathRef.current = path
    // The editor of the previous note goes away with this render: tell it whether a text editor follows (not for a PDF).
    // Chosen again while it is on the screen, it keeps its editor: none follows that could take what waits.
    if (path !== previousPath || !editorRef.current) expectTextEditor(path, !isPdfNotePath(path), !drawingOpenRef.current)
    traceHandoff(`switch to ${path} active=${document.activeElement?.tagName}`)
    setActivePath(path)
    if (splitSwap) {
      setSplitPath(splitSwap)
      // The opened note now fills the main pane; a focus left on the split pane would show the other note's outline.
      setFocusedPane('main')
    }
    setFocusToken((value) => value + 1)
    rememberLastOpenNote(path)
    void loadNoteCompanion(path)
  }, [activatePageStats, flushPageStats, leaveSheet, loadNoteCompanion, rememberLastOpenNote])

  /**
   * Load what the next document shows in its first frame while the current
   * one stays on screen: a PDF's parsed document (handed to PdfNoteView) and
   * the note's handwriting (picked up by the drawing session effect). Capped
   * at DOCUMENT_OPEN_PREPARE_MS; a slower load finishes after the switch.
   */
  const prepareDocumentOpen = useCallback(async (path: string, content: string) => {
    openingArrivalsRef.current = { path, arrivals: inkArrivals(path) }
    const work: Promise<unknown>[] = []
    // Started first: the ink read below shares this one file read.
    preparedCompanionRef.current = null
    if (!isPdfNotePath(path)) {
      work.push(loadNoteCompanionRef.current(path).then((fields) => {
        preparedCompanionRef.current = { path, fields, at: Date.now() }
      }))
    }
    if (isPdfNotePath(path)) {
      work.push(Promise.all([loadPdfNoteViewModule(), import('./lib/pdfPrepare')])
        .then(([, prepare]) => prepare.preparePdfDocument(path)))
    } else if (content.includes('![')) {
      // Pictures with their size in the first frame: the sheet and its ink stay put.
      work.push(import('./components/MarkdownEditor').then((editor) => editor.prepareNoteImages(path, content)))
    }
    work.push(readNoteInk(path, content, { sure: true }).then((document) => {
      preparedInkRef.current = { path, content, at: Date.now(), document }
      if (document || drawingOpenRef.current) return loadDrawingBoardModule()
      return undefined
    }))
    let timer = 0
    await Promise.race([
      Promise.all(work).catch(() => undefined),
      new Promise<void>((resolve) => { timer = window.setTimeout(resolve, DOCUMENT_OPEN_PREPARE_MS) }),
    ])
    window.clearTimeout(timer)
  }, [])

  /** The note could not be left with everything on it saved. Without this a click on another note seemed to do nothing. */
  const sayNoteStays = useCallback(() => toast('Die Notiz bleibt offen: Ihre Handschrift ist noch nicht fertig gespeichert.', 'error'), [toast])
  /** On the open note, behind the picture of the next one that was not painted yet: its board is still there and gets the stroke at once. */
  const leavingPenDown = useCallback(() => leavingRef.current.some(({ path, watch }) => path === activePathRef.current && watch.penDown()), [])
  /** Waits for the end of the stroke under the pen, however long it is. False: `wanted` ended, or the pen never lifted (said to the user). */
  const penUp = useCallback(async (wanted: () => boolean) => {
    const until = performance.now() + LEAVING_PEN_LIMIT_MS
    while (switchWaitsForInk() && (drawingBoardRef.current?.penDown() || leavingPenDown())) {
      if (!wanted()) return false
      if (performance.now() > until) {
        sayNoteStays()
        return false
      }
      await new Promise((resolve) => { window.setTimeout(resolve, 40) })
    }
    return wanted()
  }, [leavingPenDown, sayNoteStays])
  /**
   * The note that leaves stays on the screen, and its board under the pen, while the next one is read: what was written on it
   * since the save at the start is saved as well. True only when the pen is up and nothing is unsaved; the note may not go
   * before. The caller changes the note in the same turn, so no stroke can begin in between. `wanted`: this switch is still
   * the latest one. A page that stays unsaved although its save reports none of it (a board that may not write) ends this too:
   * the note stays open, with a notice.
   */
  const settleLeavingInk = useCallback(async (path: string, wanted: () => boolean) => {
    if (!activePathRef.current || activePathRef.current === path) return true
    if (!switchWaitsForInk()) return true
    let stroke = lastPenStroke.at
    // Only such a stroke of right now: one that has waited for long can be one its board never takes (a damaged page).
    const waits = () => leavingRef.current.some(({ path: left, watch }) => left === activePathRef.current && !watch.over()) && [...waitingInkRef.current].some((waiting) => waiting.kept.path === activePathRef.current)
    for (let tries = 0; drawingDirtyRef.current || drawingBoardRef.current?.penDown() || leavingPenDown() || waits(); tries += 1) {
      if (lastPenStroke.at !== stroke) {
        stroke = lastPenStroke.at
        tries = 0
      }
      if (tries >= LEAVING_SAVE_TRIES) {
        sayNoteStays()
        return false
      }
      // The window gets its turn between two tries, whatever the save answered.
      if (tries) await new Promise((resolve) => { window.setTimeout(resolve, 100) })
      if (!await penUp(wanted) || !await flushLayersNow() || !wanted()) return false
    }
    return true
  }, [flushLayersNow, leavingPenDown, penUp, sayNoteStays])
  /**
   * Pen strokes made when the screen shows the next note already (its picture, or its sheet or PDF pages without a board) go onto that note.
   * `away`: the app closes the note itself and opens it again. Until `deliver` every stroke belongs to it, also over the note
   * that shows meanwhile.
   */
  const keepStrokesFor = useCallback((path: string, away = false) => {
    // Locked, because another note takes its place: nothing may be written for it any more.
    if (!away && (!inputModeOfNote(path) || tabHoldsRef.current[path]?.kind === 'resolving')) return null
    const pdf = isPdfNotePath(path)
    const view = () => unifiedPaperRef.current?.closest('.unified-note-view') ?? null
    // Without the pen layer nothing is kept, but the note that shows meanwhile gets nothing either.
    const NO_PLACE = new DOMRect(-1, -1, 0, 0)
    /** Set by `deliver`: the app is through with the note. Until it is true the strokes still belong to it. */
    let left: (() => boolean) | null = null
    const place = (drawingOpenRef.current ? view()?.getBoundingClientRect() : null) ?? NO_PLACE
    const { gestures, stop } = keepStrokes((event) => {
      // A click beside a dialog that is over the note is no stroke.
      if (away) return left?.() ? null : isModalOpen() ? NO_PLACE : place
      // Another note was still on the screen when the pen came down.
      const seen = leavingRef.current.find(({ watch }) => watch.owns(event))
      if (seen) return seen.path === path && !seen.sheet && drawingOpenRef.current ? view()?.getBoundingClientRect() ?? null : null
      if ((activePathRef.current !== path && !tabSnapshotShown()) || (renderedActivePathRef.current === path && !drawingOpenRef.current)) return null
      // A PDF that asks for its password or does not open has no pages to write on.
      return pdf && view()?.querySelector('.pdf-note-password, .pdf-note-error') ? null : view()?.getBoundingClientRect() ?? null
    })
    /**
     * Until these strokes are saved on the page they were drawn for, no other note takes its place (`noteReplaced`): they are
     * part of the old note then and go into its copy. A board that does not come holds nothing up as long as nothing was drawn.
     */
    const since = performance.now()
    let delivered = false
    const turn = noteMoveTurn()
    const kept = { path, waits: () => gestures.length > 0 || performance.now() - since < KEPT_STROKES_WAIT_MS, off: () => gestures.length > 0 && !delivered && (!away || Boolean(left)), end: () => { stop(); keptStrokesRef.current.delete(kept) } }
    keptStrokesRef.current.add(kept)
    /**
     * A board is there before the pen reaches it: it stays hidden while the pages of a PDF get their size, and lets everything
     * through while the note returns to its remembered place. A stroke replayed before that would stand somewhere else.
     */
    const takesPen = () => {
      const sheet = view()?.querySelector('.lw-drawing-board .lw-canvas-surface')
      return Boolean(sheet && getComputedStyle(sheet).visibility === 'visible' && !view()?.hasAttribute('data-camera-restoring'))
    }
    let told = false
    /** The note of these strokes is not on the screen: they wait until it is opened again. Closing FaNotes says that they are not saved. */
    const wait = () => {
      stop()
      kept.path = notePathNow(path, turn) ?? path
      if (gestures.length && !told) toast(uiFormat('Was du gerade geschrieben hast, ist noch nicht gespeichert. Es kommt auf die Seite, sobald du „{p1}“ öffnest.', 'What you just wrote is not saved yet. It is put on the page as soon as you open “{p1}”.', { p1: stripExtension(fileName(kept.path)) }), 'error')
      told = true
      if (gestures.length) window.setTimeout(look, 200)
      else keptStrokesRef.current.delete(kept)
    }
    const look = () => {
      if (!keptStrokesRef.current.has(kept)) return
      // The note was deleted, or another folder of notes is open: a note of the same name there is another one.
      if (notePathNow(path, turn) === null) {
        stop()
        keptStrokesRef.current.delete(kept)
        if (gestures.length) toast(uiFormat('Was du gerade geschrieben hast, konnte nicht in die Notiz „{p1}“ übernommen werden.', 'What you just wrote could not be put into the note “{p1}”.', { p1: stripExtension(fileName(path)) }), 'error')
        return
      }
      const open = kept.path
      const board = drawingOpenRef.current && renderedActivePathRef.current === open && drawingSessionRef.current.path === open ? drawingBoardRef.current : null
      if (board && takesPen()) {
        stop()
        board.replay(gestures)
        delivered = true
        // On the board, but not in the file yet; without one of its own strokes there is nothing to wait for.
        const saved = () => {
          if (gestures.length && drawingBoardRef.current === board && activePathRef.current === open && (drawingDirtyRef.current || board.penDown() || board.penRests())) window.setTimeout(saved, 50)
          else keptStrokesRef.current.delete(kept)
        }
        saved()
      } else if (activePathRef.current !== open) wait()
      // Without its pen layer no board is on its way: that can last as long as the note is open.
      else if (drawingOpenRef.current) soon()
      else window.setTimeout(look, 200)
    }
    // A hidden window gives no frames; the strokes are waited for there, too (`flushDrawing`).
    const soon = () => {
      const timer = window.setTimeout(() => { window.cancelAnimationFrame(frame); look() }, 200)
      const frame = window.requestAnimationFrame(() => { window.clearTimeout(timer); look() })
    }
    return {
      drop: wait,
      // However long the board takes: the strokes wait for it, and only for that of their note.
      deliver: (when: () => boolean = () => true) => {
        left = when
        const go = () => {
          if (!when()) { window.setTimeout(go, 16); return }
          away = false
          soon()
        }
        go()
      },
    }
  }, [tabHoldsRef, toast])

  /** What was chosen last. Counted at the click, before anything is waited for: the order of the clicks counts, not which save ends first. */
  const openRequestRef = useRef(0)
  const openRequestPathRef = useRef<string | null>(null)
  /** What was chosen (in the list, a tab, a search hit, a link, a file from the file manager): how often, and what is still opening. */
  const choicesRef = useRef({ count: 0, opening: new Set<Promise<boolean>>() })
  const openNoteUntracked = useCallback(async (path: string, own = false): Promise<boolean> => {
    const picture = isImageDocumentPath(path) && Boolean(window.fanotes.importOfficeDocument)
    const office = picture || Boolean(officeKindOfPath(path))
    // A note the app opens by itself never takes the place of one the user has chosen.
    if (own && choicesRef.current.opening.size) return false
    // A file that nothing here can show, or a second one to convert, is refused below: the note chosen before it still opens.
    if (office ? !officeBusyRef.current : isOpenableNotePath(path) || isHtmlFilePath(path) || /\.story$/iu.test(path)) {
      openRequestRef.current += 1
      openRequestPathRef.current = path
    }
    const request = openRequestRef.current
    /**
     * Another note was chosen since, also the one on the screen: asked after every wait. Without it a note clicked first came
     * seconds later, when a slow save was through, and took the pen and the keys. The same note chosen twice goes on.
     */
    const overtaken = () => request !== openRequestRef.current && openRequestPathRef.current !== path
    /** Still the same choice, under the name its note has now: not counted again. */
    const openInstead = (now: string) => { choicesRef.current.count -= 1; return openNoteRef.current(now) }
    const openAgain = (now: string) => own ? openNoteNowRef.current(now, true) : openInstead(now)
    // Renamed while the pen was still writing in the note that leaves: it opens under its new name, once the tabs have it. Deleted: nothing opens.
    const turn = noteMoveTurn()
    const moved = () => notePathNow(path, turn) !== path
    const openMoved = async () => {
      await noteAfterMove(path)
      const now = notePathNow(path, turn)
      if (now === null || request !== openRequestRef.current) return false
      chosenNoteMoved(path, now)
      return openInstead(now)
    }
    if (activePathRef.current && activePathRef.current !== path) {
      // Saving ends the stroke under the pen, so a stroke under way is finished first.
      // Another note was chosen meanwhile: that one opens.
      if (drawingBoardRef.current?.penDown() && !await penUp(() => request === openRequestRef.current)) return false
      // Book the last keystrokes under the note that is leaving before its editor unmounts.
      editorRef.current?.settleHeldTyping()
      // Activating the split note swaps the panes. Its buffer has to land first,
      // or the new main editor opens the copy from before those keystrokes.
      if (splitPathRef.current === path) splitEditorRef.current?.settleHeldTyping()
      if (!await flushLayersNow()) return false
      if (overtaken()) return false
      if (moved()) return openMoved()
    }
    // A stroke made as this note was left is still on its way into the file: its board begins with it, and never saves beside it.
    if (await lateInkSaved(path) && overtaken()) return false
    if (isHtmlFilePath(path)) {
      // A web page opens read-only in its own tab; it is never read or saved as a note.
      if (!window.fanotes.htmlFile) {
        toast('HTML-Dateien lassen sich nur in der Desktop-App öffnen.', 'info')
        return false
      }
      closeMainViews()
      const name = fileName(path)
      setHtmlTabs((current) => current.some((tab) => tab.path === path) ? current : [...current, { path, title: name }])
      setHtmlActivePath(path)
      return true
    }
    if (/\.story$/iu.test(path)) {
      // A story opens in the writing mode; the notes stay as they are underneath.
      setWritingPath(path)
      return true
    }
    // The web build cannot convert anything: a picture there stays a file that does not open.
    if (office) {
      // Word/PowerPoint/pictures: converted to a PDF note next to it (or the earlier conversion), which opens instead.
      const convert = window.fanotes.importOfficeDocument
      if (!convert) {
        toast('Word- und PowerPoint-Dateien lassen sich nur in der Desktop-App öffnen.', 'info')
        return false
      }
      if (officeBusyRef.current) {
        if (officeBusyRef.current !== path) toast('Es wird gerade ein anderes Dokument umgewandelt.', 'info')
        return false
      }
      const officeSession = vaultSessionGenerationRef.current
      officeBusyRef.current = path
      try {
        // Opening makes a note beside the file. That is asked the first time; whoever agreed knows it, and gets the notice below.
        if (!officeNotesAccepted() && !await convert(path, { lookupOnly: true })) {
          if (!await requestConfirm(uiFormat('FaNotes öffnet „{p1}“ als PDF-Notiz und legt sie im selben Ordner an. Darauf kannst du schreiben. Das Original bleibt unverändert.', 'FaNotes opens “{p1}” as a PDF note and creates it in the same folder. You can write on it. The original stays unchanged.', { p1: fileName(path) }), {
            title: uiText('Als PDF-Notiz öffnen?', 'Open as a PDF note?'), confirmLabel: uiText('PDF-Notiz anlegen', 'Create PDF note'), danger: false,
          })) return false
          acceptOfficeNotes()
          if (officeSession !== vaultSessionGenerationRef.current) return false
        }
        setOfficeBusy({ path, reconvert: false })
        const result = picture
          ? await (await import('./lib/imagePdf')).importImageDocument(window.fanotes, path, () => officeSession === vaultSessionGenerationRef.current)
          : await convert(path)
        if (!result || officeSession !== vaultSessionGenerationRef.current) return false
        if (result.created) {
          vaultStructureRevisionRef.current += 1
          try { await refreshTree() } catch (error) { console.warn('FaNotes-Dateibaum konnte nach der Umwandlung nicht aktualisiert werden:', error) }
        }
        if (overtaken()) return false
        // Only the conversion that made the PDF note says so, never a later reopen.
        if (result.created && !officeToastedRef.current.has(result.pdfPath)) {
          officeToastedRef.current.add(result.pdfPath)
          toast('Als PDF-Notiz geöffnet. Das Original bleibt unverändert.', 'success')
        }
        return await openInstead(result.pdfPath)
      } catch (error) {
        if (officeSession === vaultSessionGenerationRef.current) {
          toast(error instanceof Error && error.message ? error.message : 'Das Dokument konnte nicht umgewandelt werden.', 'error')
        }
        return false
      } finally {
        officeBusyRef.current = null
        setOfficeBusy(null)
      }
    }
    if (isForeignFilePath(path) && window.fanotes.openOutside) {
      // Listed because it is the user's file, not because FaNotes can show it.
      try {
        if (await window.fanotes.openOutside(path) === 'revealed') toast(uiFormat('FaNotes kann „{p1}“ nicht anzeigen. Die Datei ist im Dateimanager markiert.', 'FaNotes cannot show “{p1}”. The file is selected in the file manager.', { p1: fileName(path) }), 'info')
      } catch {
        toast('Die Datei lässt sich nicht öffnen.', 'error')
      }
      return false
    }
    if (!isOpenableNotePath(path)) {
      toast('Diese Datei lässt sich nicht als Notiz öffnen.', 'info')
      return false
    }
    const session = vaultSessionGenerationRef.current
    const structureRevision = vaultStructureRevisionRef.current
    // A page the user opened stays in front of a note the app opens by itself.
    if (!own) closeMainViews()
    // Activating the note shown in the second pane swaps the panes instead of
    // showing the same note twice.
    // Another note is just taking the place of this one: it opens once its tab has the new one.
    while (replacedNotesRef.current.taking.has(path)) {
      await new Promise((resolve) => { window.setTimeout(resolve, 50) })
      if (request !== openRequestRef.current) return false
    }
    const previousActive = activePathRef.current
    const swapIntoSplit = splitPathRef.current === path && previousActive && previousActive !== path
    const existing = tabsRef.current.find((tab) => tab.path === path)
    // A later open wins; an earlier one still preparing must not switch back.
    const sequence = ++openSequenceRef.current
    if (existing) {
      if (session !== vaultSessionGenerationRef.current) return false
      // A note with handwriting returns as its last settled picture, in this frame, while the live board is prepared.
      const snapshotShown = path !== previousActive && !swapIntoSplit && !splitPathRef.current && tabHoldsRef.current[path]?.kind !== 'resolving'
        && showTabSnapshot(path, existing.content, inputModeOfNote(path))
      // From its first painted frame on the picture is the note that is seen.
      if (snapshotShown) leaveSheet(previousActive, path)?.changed()
      let strokes = snapshotShown ? keepStrokesFor(path) : null
      let shown = false
      const current = () => session === vaultSessionGenerationRef.current && sequence === openSequenceRef.current && !overtaken()
      try {
        if (!isPdfNotePath(path)) await loadMarkdownEditor()
        if (path !== previousActive) await prepareDocumentOpen(path, existing.content)
        if (!current()) return false
        if (snapshotShown) {
          // Let the picture reach the screen before the heavy render of the live note starts.
          await new Promise<void>((resolve) => { requestAnimationFrame(() => { window.setTimeout(resolve, 0) }) })
          if (!current()) return false
        }
        if (!await settleLeavingInk(path, current) || !current()) return false
        if (moved()) return await openMoved()
        // Closed meanwhile, or another note took its place: there is nothing to show under this path.
        const now = tabsRef.current.find((tab) => tab.path === path)
        if (!now) return false
        // Another note is taking its place since: from the start, with that one. No stroke was kept, or that would still wait.
        if (replacedNotesRef.current.taking.has(path)) return await openInstead(path)
        strokes ??= path === previousActive ? null : keepStrokesFor(path)
        revealOpenedNote(path, now.content, swapIntoSplit ? previousActive : null)
        shown = true
        strokes?.deliver()
      } finally {
        // However this ends without the note on the screen: its picture goes, and nothing keeps the pen off the boards.
        if (!shown) {
          if (snapshotShown) hideTabSnapshot()
          strokes?.drop()
        }
      }
      noteActivated()
      return true
    }
    const requestKey = `${session}:${structureRevision}:${path}`
    // Asked for again while it is still being read (a double click, a click on the note the start is opening): that read
    // goes on and counts as the latest wish. Otherwise the second click would cancel the first and open nothing itself.
    const underWay = openingNotesRef.current.get(requestKey)
    if (underWay) {
      underWay.sequence = sequence
      return underWay.done
    }
    let settle: (shown: boolean) => void = () => undefined
    const opening = { sequence, done: new Promise<boolean>((resolve) => { settle = resolve }) }
    openingNotesRef.current.set(requestKey, opening)
    try {
      // A new note took its title as its name meanwhile: that was not the user, so the click still counts and the note is read again.
      const latest = () => opening.sequence === openSequenceRef.current && !overtaken()
      const namedMeanwhile = () => session === vaultSessionGenerationRef.current && latest()
        && namedRevisionRef.current > structureRevision
      const tab = await readNoteTab(path)
      if (
        session !== vaultSessionGenerationRef.current ||
        structureRevision !== vaultStructureRevisionRef.current
      ) return namedMeanwhile() ? openAgain(path) : false
      const { content } = tab
      if (!isPdfNotePath(path)) await loadMarkdownEditor()
      await prepareDocumentOpen(path, content)
      if (
        session !== vaultSessionGenerationRef.current ||
        structureRevision !== vaultStructureRevisionRef.current ||
        !latest()
      ) return namedMeanwhile() ? openAgain(path) : false
      if (!await settleLeavingInk(path, latest)) return false
      if (
        session !== vaultSessionGenerationRef.current ||
        structureRevision !== vaultStructureRevisionRef.current ||
        !latest()
      ) return namedMeanwhile() ? openAgain(path) : false
      // Nothing waits between here and `deliver`: the pen is not kept off the boards by an open that ended.
      const strokes = path === previousActive ? null : keepStrokesFor(path)
      setTagIndex((current) => ({ ...current, [path]: parseNoteTags(content) }))
      // Read after every rename so far (the revision above): the file under this name is another note than one that moved away.
      reusedPathsRef.current.add(path)
      // A note clicked in the sidebar takes the place of the preview tab; that one is closed the normal way, so nothing in it is lost.
      const fromSidebar = previewClickRef.current === path
      // Double-clicked meanwhile: a tab that stays, at the same place.
      const asPreview = !keepOnOpenRef.current.delete(path) && fromSidebar
      const replaced = fromSidebar ? tabsRef.current.filter((item) => item.preview && !item.popout && item.path !== splitPathRef.current && item.path !== path).map((item) => item.path) : []
      setTabs((current) => addTab(current, asPreview ? { ...tab, preview: true } : tab, replaced[0] ?? null))
      if (own && document.activeElement?.closest('[aria-modal="true"], input, textarea, select')) quietNoteRef.current = path
      revealOpenedNote(path, content, swapIntoSplit ? previousActive : null)
      strokes?.deliver()
      for (const earlier of replaced) void closePreviewRef.current(earlier)
      return true
    } catch (error) {
      if (
        session === vaultSessionGenerationRef.current &&
        structureRevision === vaultStructureRevisionRef.current
      ) {
        // A listed file that is not there: the row is a ghost (a sync, another program or a failed clean-up took the file).
        // It goes, with a short notice, but only when the main process is certain: an unreachable drive keeps its rows.
        if (await window.fanotes.entryMissing(path).catch(() => false)) {
          const sync = treeSyncRef.current!
          const ticket = sync.begin()
          const fresh = await window.fanotes.getTree({ shown: true, fresh: true }).catch(() => null)
          if (fresh) sync.accept(ticket, fresh)
          if (session === vaultSessionGenerationRef.current && !(fresh && treeHasPath(fresh, path))) {
            setTabs((current) => current.filter((tab) => tab.path !== path))
            toast('Diese Notiz gibt es nicht mehr.', 'info')
            return false
          }
        }
        toast(error instanceof Error ? error.message : 'Notiz konnte nicht geöffnet werden.', 'error')
        // Typing must not continue in the note that is still shown behind the failed click.
        const focused = document.activeElement
        if (focused instanceof HTMLElement && focused.closest('.cm-editor')) focused.blur()
      }
      return false
    } finally {
      openingNotesRef.current.delete(requestKey)
      settle(activePathRef.current === path)
    }
  }, [closeMainViews, flushLayersNow, keepStrokesFor, penUp, prepareDocumentOpen, readNoteTab, refreshTree, requestConfirm, revealOpenedNote, settleLeavingInk, toast])
  /** The note of the last click in the sidebar: it opens in the preview tab. */
  const previewClickRef = useRef<string | null>(null)
  const sidebarOpenRef = useRef<{ path: string; open: Promise<boolean> } | null>(null)
  /** Double-clicked before its tab was there. */
  const keepOnOpenRef = useRef(new Set<string>())
  const closePreviewRef = useRef<(path: string) => Promise<void>>(async () => undefined)
  const keepTabOpen = useCallback((path: string) => {
    if (tabsRef.current.some((tab) => tab.path === path)) setTabs((current) => keepTab(current, path))
    else keepOnOpenRef.current.add(path)
  }, [])
  const lastSidebarClickRef = useRef(0)
  const makeRoomTimerRef = useRef(0)
  const openNoteFromSidebar = useCallback((path: string) => {
    lastSidebarClickRef.current = performance.now()
    window.clearTimeout(makeRoomTimerRef.current)
    // The second click of a double click, while the note is still being read, belongs to the first one.
    const running = sidebarOpenRef.current
    if (running?.path === path) return running.open
    previewClickRef.current = path
    const open = openNoteRef.current(path).then((opened) => {
      // In a narrow window the sidebar lies over the page: it makes room once the note is there, but not before a double
      // click is over. Its second click would land on the page and could draw there.
      window.clearTimeout(makeRoomTimerRef.current)
      if (opened) makeRoomTimerRef.current = window.setTimeout(() => {
        if (window.matchMedia(NARROW_WINDOW).matches) setSidebarVisible(false)
      }, Math.max(0, lastSidebarClickRef.current + DOUBLE_CLICK_OVER_MS - performance.now()))
      return opened
    }).finally(() => {
      if (previewClickRef.current === path) previewClickRef.current = null
      if (sidebarOpenRef.current?.open === open) sidebarOpenRef.current = null
    })
    sidebarOpenRef.current = { path, open }
    return open
  }, [])
  /** A note the app opened by itself while the user was in a dialog or a field: it does not take the focus. */
  const quietNoteRef = useRef<string | null>(null)
  const openNoteNow = useCallback((path: string, own = false): Promise<boolean> => {
    quietNoteRef.current = null
    if (!own && !/\.story$/iu.test(path)) window.dispatchEvent(new Event(CLOSE_WRITING_EVENT))
    if (!insertStepRef.current()) return trackActivity('open', openNoteUntracked(path, own))
    return insertStepDone(6_000, 4_500).then((done) => {
      if (done) return trackActivity('open', openNoteUntracked(path, own))
      toast('Handschrift konnte nicht gespeichert werden.', 'error')
      return false
    })
  }, [insertStepDone, openNoteUntracked, toast])
  const openNoteNowRef = useRef(openNoteNow)
  useEffect(() => { openNoteNowRef.current = openNoteNow }, [openNoteNow])
  const openNote = useCallback((path: string) => {
    const choices = choicesRef.current
    choices.count += 1
    // What is typed from now on belongs to this note, however long it takes to open (lib/editorHandoff). A web page or a story takes
    // no text, but the old note gets none of it either. The note on the screen has its editor. A Word file or a picture is converted
    // first, another file goes to another program: the old note stays in use meanwhile and keeps its keys.
    const note = isOpenableNotePath(path)
    const opensHere = note || isHtmlFilePath(path) || /\.story$/iu.test(path)
    if (opensHere && (path !== activePathRef.current || !editorRef.current)) noteChosen(path, note && !isPdfNotePath(path), !drawingOpenRef.current)
    else {
      noSwitchTo(path)
      // Its editor is there: it has the keyboard at once, not only after this opening went through.
      if (path === activePathRef.current) {
        editorRef.current?.focus()
        openNoteChosen()
      }
    }
    const opening = openNoteNow(path)
    choices.opening.add(opening)
    const over = () => { choices.opening.delete(opening) }
    opening.then((shown) => { over(); if (!shown) noteNotOpened(path); else if (opensHere && !note) openedWithoutEditor(path) }, () => { over(); noteNotOpened(path) })
    return opening
  }, [openNoteNow])
  /**
   * A note the app opens by itself (start, first run, another folder). What the user chose wins, whichever is read first: a
   * note goes on opening and stays, a page stays in front. Only when a choice did not open, and nothing else is there, does
   * the app's own note come after it.
   */
  const openOwnNote = useCallback(async (path: string) => {
    const choices = choicesRef.current
    const session = vaultSessionGenerationRef.current
    for (let seen = -1; seen !== choices.count;) {
      while (choices.opening.size) await Promise.allSettled(choices.opening)
      if (activePathRef.current || session !== vaultSessionGenerationRef.current) return
      seen = choices.count
      if (await openNoteNow(path, true)) return
    }
  }, [openNoteNow])

  /**
   * A note that was just made or imported opens, but never over one chosen since: it only gets its tab. Asking for it is a choice
   * itself, counted when the work on it begins (`since`). True when it is on the screen.
   */
  const madeLastRef = useRef(0)
  const openMade = useCallback(async (path: string, since: number) => {
    if (choicesRef.current.count === since) return openNoteRef.current(path)
    const session = vaultSessionGenerationRef.current
    const tab = isOpenableNotePath(path) ? await readNoteTab(path).catch(() => null) : null
    if (tab && session === vaultSessionGenerationRef.current) setTabs((current) => addTab(current, tab))
    return false
  }, [readNoteTab])

  const closeHtmlTab = useCallback((path: string) => {
    setHtmlTabs((current) => current.filter((tab) => tab.path !== path))
    // The note area comes back; another web page tab stays one click away.
    setHtmlActivePath((current) => current === path ? null : current)
  }, [])

  /** "Als Notiz übernehmen": the page as a Markdown note next to it (a free name, never over another file), then opened. */
  const convertHtmlToNote = useCallback(async (path: string, html: string, remote: Map<string, HtmlRemoteResult> | null) => {
    const since = ++choicesRef.current.count
    const api = window.fanotes.htmlFile
    if (!api) return
    const session = vaultSessionGenerationRef.current
    try {
      const markdown = await htmlFileToMarkdown(html, path, api, remote)
      if (session !== vaultSessionGenerationRef.current) return
      const slash = path.lastIndexOf('/')
      const stem = fileName(path).replace(/\.html?$/iu, '').trim() || 'Webseite'
      vaultStructureRevisionRef.current += 1
      const created = await window.fanotes.createNote(slash > 0 ? path.slice(0, slash) : undefined, `${stem}.md`)
      await window.fanotes.writeFile(created.relativePath, markdown ? `${markdown}\n` : '')
      vaultStructureRevisionRef.current += 1
      await refreshTree().catch(() => undefined)
      if (session !== vaultSessionGenerationRef.current) return
      toast(uiFormat('Als Notiz „{p1}“ übernommen. Die Webseite bleibt unverändert.', 'Saved as note “{p1}”. The web page stays unchanged.', { p1: fileName(created.relativePath) }), 'success')
      await openMade(created.relativePath, since)
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) toast(error instanceof Error && error.message ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : 'Die Seite konnte nicht als Notiz übernommen werden.', 'error')
    }
  }, [openNote, refreshTree, toast])

  /** "Original geändert": converts again into a new PDF note. The earlier one keeps its ink and is never overwritten. */
  const reconvertOffice = useCallback(async (sourcePath: string) => {
    const since = ++choicesRef.current.count
    const convert = window.fanotes.importOfficeDocument
    if (!convert || officeBusyRef.current) return
    const session = vaultSessionGenerationRef.current
    officeBusyRef.current = sourcePath
    setOfficeBusy({ path: sourcePath, reconvert: true })
    try {
      const result = isImageDocumentPath(sourcePath)
        ? await (await import('./lib/imagePdf')).importImageDocument(window.fanotes, sourcePath, () => session === vaultSessionGenerationRef.current, { reconvert: true })
        : await convert(sourcePath, { reconvert: true })
      if (!result || session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      try { await refreshTree() } catch (error) { console.warn('FaNotes-Dateibaum konnte nach der Umwandlung nicht aktualisiert werden:', error) }
      await openMade(result.pdfPath, since)
      toast('Neue PDF-Notiz aus dem geänderten Original erstellt. Die frühere Notiz bleibt mit deiner Handschrift erhalten.', 'success')
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) toast(error instanceof Error && error.message ? error.message : 'Das Dokument konnte nicht umgewandelt werden.', 'error')
    } finally {
      officeBusyRef.current = null
      setOfficeBusy(null)
    }
  }, [openNote, refreshTree, toast])

  /** Shows a row in the sidebar tree (opens the sidebar, expands the folders, scrolls). */
  const revealInTree = useCallback((path: string) => {
    setSidebarVisible(true)
    setRevealPath(null)
    window.requestAnimationFrame(() => setRevealPath(path))
  }, [])

  /** Context menu of a .docx/.pptx or picture: jump to the PDF note made from it without converting anything. */
  const showOfficePdf = useCallback(async (sourcePath: string) => {
    const lookup = window.fanotes.importOfficeDocument
    if (!lookup) return
    try {
      const result = await lookup(sourcePath, { lookupOnly: true }) as OfficeImportResult | null
      if (!result) {
        toast('Aus diesem Dokument gibt es noch keine PDF-Notiz. Öffne es einmal, um sie zu erstellen.', 'info')
        return
      }
      revealInTree(result.pdfPath)
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : 'Das PDF konnte nicht gefunden werden.', 'error')
    }
  }, [revealInTree, toast])

  /** Files dragged from the file manager onto the tree (or a folder in it). */
  const importDroppedFilesRef = useRef<(files: File[], destFolder: string) => Promise<void>>(async () => undefined)
  const importDroppedFiles = useCallback(async (droppedFiles: File[], destFolder: string) => {
    const since = ++choicesRef.current.count
    const importFile = window.fanotes.importDroppedFile
    let files = droppedFiles
    if (!importFile || !files.length) return
    const session = vaultSessionGenerationRef.current
    vaultStructureRevisionRef.current += 1
    const parentPath = destFolder && folderPaths(tree).has(destFolder) ? destFolder : undefined
    const isImage = (file: File) => /^image\/(?:png|jpeg|webp)$/u.test(file.type) || /\.(?:png|jpe?g|webp)$/iu.test(file.name)
    const allImages = files.filter(isImage)
    const images = allImages.slice(0, 10)
    files = files.filter((file) => !isImage(file))
    const imported: Array<{ relativePath: string; kind: 'pdf' | 'note' | 'office' | 'html' }> = []
    // Pictures beyond the limit are reported instead of dropped silently.
    const failed: string[] = allImages.slice(10).map((image) => image.name)
    let lastError = ''
    // Files beyond the per-drop limit are reported instead of dropped silently.
    failed.push(...files.slice(50).map((file) => file.name))
    for (const file of files.slice(0, 50)) {
      // A vault switch in the middle of the drop must not write the remaining files into the new vault.
      if (session !== vaultSessionGenerationRef.current) return
      try {
        imported.push(await importFile({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), parentPath }))
      } catch (error) {
        failed.push(file.name)
        lastError = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : ''
      }
    }
    if (session !== vaultSessionGenerationRef.current) return
    vaultStructureRevisionRef.current += 1
    // A picture becomes a new note that holds it, the same way a pasted picture lands in a note.
    const imageNotes: string[] = []
    for (const image of images) {
      if (session !== vaultSessionGenerationRef.current) return
      try {
        const created = await window.fanotes.createNote(parentPath, `${image.name.replace(/\.[^.]+$/u, '') || 'Bild'}.md`)
        try { await refreshTree() } catch (error) { console.warn('FaNotes-Dateibaum konnte nach dem Import nicht aktualisiert werden:', error) }
        if (!await openNote(created.relativePath)) throw new Error('Die Notiz konnte nicht geöffnet werden.')
        // The picture goes to the note the screen shows: wait for the render that switched to it.
        for (let wait = 0; wait < 60 && renderedActivePathRef.current !== created.relativePath; wait += 1) await new Promise((resolve) => window.setTimeout(resolve, 50))
        // Never put the picture into another note when the new one did not open in time or the tab was switched.
        if (renderedActivePathRef.current !== created.relativePath || activePathRef.current !== created.relativePath) throw new Error('Die Notiz konnte nicht geöffnet werden.')
        await dropImageRef.current?.(image)
        imageNotes.push(created.relativePath)
      } catch (error) {
        failed.push(image.name)
        lastError = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : ''
      }
    }
    try { await refreshTree() } catch (error) { console.warn('FaNotes-Dateibaum konnte nach dem Import nicht aktualisiert werden:', error) }
    for (const path of imageNotes) imported.push({ relativePath: path, kind: 'note' })
    let singlePictureNote = false
    if (imageNotes.length) {
      // The last picture's note is already open; no second open for it.
      if (imported.length === imageNotes.length && imageNotes.length === 1) singlePictureNote = true
    }
    if (singlePictureNote) toast(uiFormat('Notiz „{p1}“ mit dem Bild angelegt.', 'Created note “{p1}” with the picture.', { p1: fileName(imageNotes[0]) }), 'success')
    else {
      if (imported.length === 1 && imported[0].kind !== 'office' && !imageNotes.length) await openMade(imported[0].relativePath, since)
      else if (imported.length) revealInTree(imported[0].relativePath)
    }
    if (imported.length && !singlePictureNote) toast(imported.length === 1 ? uiFormat('„{p1}“ importiert.', 'Imported “{p1}”.', { p1: fileName(imported[0].relativePath) }) : uiFormat('{p1} Dateien importiert.', '{p1} files imported.', { p1: imported.length }), 'success')
    if (failed.length) toast((failed.length === 1 ? uiFormat('„{p1}“ konnte nicht importiert werden.', '“{p1}” could not be imported.', { p1: failed[0] }) : uiFormat('{p1} Dateien konnten nicht importiert werden.', '{p1} files could not be imported.', { p1: failed.length })) + (lastError ? ` ${lastError}` : ''), 'error')
  }, [openNote, refreshTree, revealInTree, toast, tree])
  importDroppedFilesRef.current = importDroppedFiles

  /**
   * Bring back the tabs, pins and split the vault was left with. The active
   * note was already chosen by the startup path; the other tabs load quietly.
   */
  const popoutsRef = useRef<ReturnType<typeof useNotePopouts> | null>(null)
  const restoreTabs = useCallback(async (vaultPath: string, currentTree: VaultEntry[]) => {
    if (workspaceRestoredRef.current) return
    workspaceRestoredRef.current = true
    const session = vaultSessionGenerationRef.current
    workspaceAppliedRef.current = false
    const memory = loadWorkspaceMemory(vaultPath)
    if (!memory) { workspaceAppliedRef.current = true; return }
    const existing = new Set(collectNotePaths(currentTree))
    const remembered = pruneWorkspaceMemory(memory, (path) => existing.has(path))
    if (!remembered.tabs.length) { workspaceAppliedRef.current = true; return }
    const missing = remembered.tabs.filter((path) => !tabsRef.current.some((tab) => tab.path === path))
    const loaded = await Promise.all(missing.map((path) => readNoteTab(path).catch(() => null)))
    if (session !== vaultSessionGenerationRef.current) return
    const loadedByPath = new Map(loaded.flatMap((tab) => tab ? [[tab.path, tab] as const] : []))
    setTabs((current) => {
      const byPath = new Map(current.map((tab) => [tab.path, tab] as const))
      const ordered: NoteTab[] = []
      for (const path of remembered.tabs) {
        const tab = byPath.get(path) ?? loadedByPath.get(path)
        if (tab) ordered.push({ ...tab, pinned: remembered.pinned.includes(path), ...(remembered.preview === path ? { preview: true } : {}) })
      }
      for (const tab of current) if (!remembered.tabs.includes(tab.path)) ordered.push(tab)
      return ordered
    })
    for (const tab of loadedByPath.values()) {
      setTagIndex((current) => current[tab.path] ? current : { ...current, [tab.path]: parseNoteTags(tab.content) })
    }
    if (remembered.split && remembered.split !== activePathRef.current) setSplitPath(remembered.split)
    workspaceAppliedRef.current = true
  }, [readNoteTab])
  /** The tabs, then the notes that had a window of their own. */
  const restoreWorkspace = useCallback(async (vaultPath: string, currentTree: VaultEntry[]) => {
    if (workspaceRestoredRef.current) return
    const session = vaultSessionGenerationRef.current
    // Read before the tabs come back: they are written again as they do.
    const memory = loadWorkspaceMemory(vaultPath)
    const existing = new Set(collectNotePaths(currentTree))
    const toCome = new Set(memory?.popouts?.filter((path) => existing.has(path)))
    popoutsToComeRef.current = toCome
    await restoreTabs(vaultPath, currentTree)
    if (session !== vaultSessionGenerationRef.current) return
    await popoutsRef.current?.restore([...toCome], memory?.tabs ?? [], (path) => { toCome.delete(path) })
  }, [restoreTabs])

  useEffect(() => {
    if (!window.fanotes) {
      setFatalError('Die sichere Desktop-Schnittstelle fehlt. Bitte FaNotes als Desktop-App und nicht als normale Webseite starten.')
      return
    }
    let alive = true
    let freshTreeTimer: number | null = null
    let freshTreeIdle: number | null = null
    let editorWarmupFrame: number | null = null
    void (async () => {
      try {
        // Desktop starts this tiny config IPC while the English catalog is
        // loading. That overlaps independent I/O without moving any heavy
        // editor, recognition, updater, or vault work into the start phase.
        const data = await (startupBootstrap ?? window.fanotes.bootstrap())
        if (!alive) return
        setBootstrap(data)
        const launchedSettings = { ...defaultSettingsForPlatform(window.fanotes.platform), ...migrateSavedSettings(data.settings) }
        settingsRef.current = launchedSettings
        setSettings(launchedSettings)
        const start = chooseStartSurface(Boolean(data.onboardingRequired))
        if (start.surface === 'onboarding') return
        // Let the shell paint first, then parse the editor chunk in parallel
        // with local tree-cache/NAS work. The shared promise also prevents the
        // later React.lazy render from scheduling a duplicate module request.
        editorWarmupFrame = window.requestAnimationFrame(() => {
          void loadMarkdownEditor()
          // Through the board loader: a board mounted after this renders
          // directly instead of suspending its first frame (InkBoardComponent).
          window.requestIdleCallback(() => { void loadDrawingBoardModule() }, { timeout: 4_000 })
        })
        try {
          const sync = treeSyncRef.current!
          // The workspace memory is written on every tab/split change; lastOpenNotePath
          // goes through an async settings save and can lag behind a swap or a quick reload.
          const preferredStartNote = () => preferredVaultNote(loadWorkspaceMemory(data.vaultPath), launchedSettings.lastOpenNotePath)
          const loadFreshTree = async () => {
            const freshTicket = sync.begin()
            let nextTree = await window.fanotes.getTree({ shown: true })
            if (!alive) return
            let nextNote = chooseRestoredNote(
              preferredStartNote(),
              collectNotePaths(nextTree),
              firstNote(nextTree),
            )
            if (!nextNote) {
              // Only a verified live scan may decide that the vault is empty.
              // A stale empty cache must never create a surprise note.
              const created = await window.fanotes.createNote(undefined, translateUiText('Erste Notiz'))
              if (!alive) return
              const createdTicket = sync.begin()
              nextTree = await window.fanotes.getTree({ shown: true })
              sync.accept(createdTicket, nextTree)
              nextNote = created.relativePath
            }
            if (!sync.accept(freshTicket, nextTree)) nextTree = treeRef.current
            // This runs up to 48 s after the start: a page the user opened meanwhile is not replaced by a note.
            if (nextNote && !activePathRef.current && !mainViewOpenRef.current) await openOwnNote(nextNote)
            if (alive) await restoreWorkspace(data.vaultPath, nextTree)
          }

          const startupTicket = sync.begin()
          const cachedTree = await window.fanotes.getCachedTree().catch(() => null)
          if (!alive) return
          const startupTree = cachedTree ?? await window.fanotes.getFastTree()
          if (!alive) return
          if (startupTree.length) {
            sync.accept(startupTicket, startupTree)
            const startupNote = chooseRestoredNote(
              preferredStartNote(),
              collectNotePaths(startupTree),
              firstNote(startupTree),
            )
            if (start.openLastNote && startupNote) await openOwnNote(startupNote)
            if (alive) await restoreWorkspace(data.vaultPath, startupTree)

            // Cached starts and the first optimized Dirent scan both receive
            // full timestamps/sizes only after the note is already editable.
            freshTreeTimer = window.setTimeout(() => {
              freshTreeIdle = window.requestIdleCallback(() => {
                void loadFreshTree().catch((error) => {
                  if (alive) toast(friendlyFileError(error, 'Der Vault konnte nicht aktualisiert werden.'), 'error')
                })
              }, { timeout: 30_000 })
            }, STARTUP_TREE_REFRESH_DELAY_MS)
          } else {
            await loadFreshTree()
          }
        } catch (error) {
          if (alive) toast(`${friendlyVaultError(error)} Du kannst in den Einstellungen einen anderen Vault wählen.`, 'error')
        }
      } catch (error) {
        if (alive) setFatalError(error instanceof Error ? error.message : 'FaNotes konnte nicht gestartet werden.')
      }
    })()
    return () => {
      alive = false
      if (freshTreeTimer !== null) window.clearTimeout(freshTreeTimer)
      if (freshTreeIdle !== null) window.cancelIdleCallback(freshTreeIdle)
      if (editorWarmupFrame !== null) window.cancelAnimationFrame(editorWarmupFrame)
    }
  }, [openOwnNote, startupBootstrap, toast])

  useEffect(() => {
    if (!bootstrap) return
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => window.fanotes.reportRendererReady())
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) window.cancelAnimationFrame(secondFrame)
    }
  }, [bootstrap?.vaultPath, bootstrap?.onboardingRequired])

  const completeOnboarding = useCallback(async (subjects: string[], profile: NoteProfileId = 'school') => {
    const data = await window.fanotes.completeOnboarding(subjects)
    setBootstrap(data)
    try {
      const language = getUiContentLanguage()
      const folderName = templatesFolderName(language)
      await window.fanotes.createFolder(undefined, folderName)
      for (const seed of templatesToSeed([], profile)) {
        const template = localizeTemplate(seed, language)
        const created = await window.fanotes.createNote(folderName, template.fileName)
        await window.fanotes.writeFile(created.relativePath, template.markdown)
      }
    } catch {
      /* templates are also available from the command palette */
    }
    setSettings({ ...defaultSettingsForPlatform(window.fanotes.platform), ...migrateSavedSettings(data.settings) })
    const onboardingSync = treeSyncRef.current!
    let onboardingTicket = onboardingSync.begin()
    let initialTree = await window.fanotes.getTree({ shown: true })
    let initialNote = startNoteAfterOnboarding(initialTree, firstNote)
    if (!initialNote) {
      const created = await window.fanotes.createNote(undefined, translateUiText('Erste Notiz'))
      onboardingTicket = onboardingSync.begin()
      initialTree = await window.fanotes.getTree({ shown: true })
      initialNote = created.relativePath
    }
    onboardingSync.accept(onboardingTicket, initialTree)
    if (initialNote) await openOwnNote(initialNote)
    // A fresh vault has no workspace to restore, but from here on it remembers one.
    await restoreWorkspace(data.vaultPath, initialTree)
  }, [openOwnNote, restoreWorkspace])

  /**
   * The people of a share session, but only while the note in front of you (main pane or split) belongs to it, and
   * only those in that note: a shared note open in a background tab, or another note of the same shared folder,
   * shows nobody.
   */
  const sharePeopleIn = useCallback((session: ShareEditClient): SharePeople | null => {
    const inFront = [activePathRef.current, splitPathRef.current].find((path) => path && session.owns(path))
    if (!inFront) return null
    const sharePath = session.sharePathFor(inFront)
    return { editors: session.peopleWhoCanEdit(), present: session.peopleEditing(sharePath || undefined), self: session.name }
  }, [])

  /** The same gate pushEditableShare checks first: a live share that owns this note. */
  const editableShareOwns = useCallback((path: string) => {
    const liveEdit = shareEditRef.current
    if (!liveEdit || shareEditApplyingRef.current || !liveEdit.owns(path)) return false
    return Boolean(liveEdit.sharePathFor(path))
  }, [])

  const pushEditableShare = useCallback((path: string, rawPatch: Parameters<ShareEditClient['editNote']>[1]) => {
    const liveEdit = shareEditRef.current
    if (!liveEdit || shareEditApplyingRef.current || !liveEdit.owns(path)) return
    // Handwriting and text boxes in the live document (newer server): nothing goes through POST /edit.
    if (publicShareLive.inkLiveFor(path) || publicShareLive.isPaused(path)) return
    // A note edited live sends its text through the live document; this session carries ink and text boxes only.
    const patch = publicShareLive.isBound(path) ? { ...rawPatch, content: undefined } : rawPatch
    if (patch.content === undefined && patch.ink === undefined && patch.textFields === undefined) return
    const sharePath = liveEdit.sharePathFor(path)
    if (!sharePath) return
    const sent = patch.content
    void liveEdit.editNote(sharePath, patch).then(() => {
      if (shareEditRef.current !== liveEdit) return
      setSharePeople(sharePeopleIn(liveEdit))
      if (sent === undefined) return
      const tab = tabsRef.current.find((candidate) => candidate.path === path)
      if (!tab || tab.content !== sent) return
      if (pendingWrites.current.has(path) && pendingWrites.current.get(path) !== sent) return
      const merged = liveEdit.noteContent(sharePath)
      if (tab.content !== merged) {
        if (pendingWrites.current.get(path) === sent) pendingWrites.current.delete(path)
        const updated = tabsRef.current.map((candidate) => (
          candidate.path === path && candidate.content === sent
            ? { ...candidate, content: merged, savedContent: merged }
            : candidate
        ))
        tabsRef.current = updated
        shareEditApplyingRef.current = true
        showTabsNow((current) => current.map((candidate) => (
          candidate.path === path && candidate.content === sent
            ? { ...candidate, content: merged, savedContent: merged }
            : candidate
        )))
        window.setTimeout(() => { shareEditApplyingRef.current = false }, 0)
      }
      const open = tabsRef.current.find((candidate) => candidate.path === path)
      const buffered = pendingWrites.current.get(path) ?? open?.content
      if (open && buffered === merged) {
        if (pendingWrites.current.get(path) === merged) pendingWrites.current.delete(path)
        liveEdit.absorb(sharePath, { content: merged })
      }
    }).catch(() => undefined)
  }, [])

  /**
   * A save of a note that is being renamed, moved or deleted. Its tab still has the old name, and a file written under that
   * would be a second note: the save goes to the note's new name once the tab has it. Undefined: nothing of that is under way.
   */
  const saveAfterMove = useCallback((path: string, content: string, options?: { quiet?: boolean; untyped?: boolean }): Promise<boolean> | undefined => {
    const session = vaultSessionGenerationRef.current
    const moved = noteAfterMove(path)
    if (!moved) return undefined
    // Statistics alone: they stay in the window and go with the next save.
    if (options?.quiet && options.untyped) return Promise.resolve(true)
    const textOf = (note: string) => pendingWrites.current.get(note) ?? tabsRef.current.find((tab) => tab.path === note)?.content
    const own = textOf(path) === content
    const saved = moved.then((now) => {
      if (session !== vaultSessionGenerationRef.current) return false
      // In the trash, with everything typed before (`trashEntry`).
      if (now === null) return true
      // The tab did not follow (the app failed after the file had moved): its text stays unsaved until the watcher finds the new place.
      if (!tabsRef.current.some((tab) => tab.path === now)) return false
      // What was typed since goes along: the text of this save may be older than what the move has saved already.
      return saveContentRef.current?.(now, own ? textOf(now) ?? content : content, options) ?? false
    })
    return Promise.race([saved, new Promise<boolean>((resolve) => { window.setTimeout(() => resolve(false), SAVE_MOVE_WAIT_MS) })])
  }, [])

  const saveContentUntracked = useCallback(async (path: string, content: string, options?: { quiet?: boolean; untyped?: boolean; retry?: number }): Promise<boolean> => {
    const timer = saveTimers.current.get(path)
    if (timer) window.clearTimeout(timer)
    saveTimers.current.delete(path)
    const following = saveAfterMove(path, content, options)
    if (following) return following
    // The file was deleted or edited outside FaNotes and nobody has decided yet: write nothing, keep the text.
    if (tabHoldsRef.current[path]) {
      // A conflict resolution holds the tab for a moment; its text is saved when the lock is released.
      if (tabHoldsRef.current[path]?.kind === 'resolving') {
        if (!options?.quiet) toast('Der Konflikt wird gerade aufgelöst – gleich wieder bearbeitbar.', 'info')
        return false
      }
      if (!options?.quiet) toast('Speichern ist pausiert: Diese Notiz wurde ausserhalb von FaNotes verändert. Entscheide zuerst im Hinweis über dem Text.', 'info')
      return false
    }
    // A save nobody typed (statistics only: the text is the one the tab loaded) must not put that text back over a
    // newer file: the sync may have replaced it while the watcher has not reported it yet. The tab is checked and reloads.
    // Nor over a text the app itself wrote since (a save, an inserted note, its undo): this one is only written while the
    // file and the tab still hold exactly it. Otherwise nothing is written, and the statistics go with the next save.
    const loaded = options?.untyped ? tabsRef.current.find((candidate) => candidate.path === path) : undefined
    const nobodyTyped = Boolean(loaded && sameNoteText(content, loaded.savedContent))
    const statistics = nobodyTyped && !pendingHistoryInkRef.current.has(path)
    if (nobodyTyped && !isPdfNotePath(path)) {
      const disk: TabDiskState = await window.fanotes.readFile(path).then((text) => ({ exists: true as const, content: text }), (error: unknown) => (isMissingFileError(error) ? { exists: false as const } : null))
      const now = tabsRef.current.find((candidate) => candidate.path === path)
      if (!noteAfterMove(path) && ((now && !sameNoteText(content, now.savedContent)) || decideUntypedSave({ content, savedContent: content, disk }).action === 'skip')) {
        if (pendingWrites.current.get(path) === content) pendingWrites.current.delete(path)
        void checkTabPathRef.current?.(path)
        return true
      }
      // A rename may have begun while the file was read. From here on nothing is waited for until the write is under way.
      const movedOn = saveAfterMove(path, content, options)
      if (movedOn) return movedOn
    }
    // A Markdown file outside the vault: written in place by the main process, with nothing of FaNotes added to it.
    const outside = isExternalNotePath(path)
    // The versions this text was made from. The file may hold one of them, nothing else: a version written meanwhile
    // (the sync merged another device's edit into it) is refused, merged into the tab and saved with it.
    const basedOn = tabsRef.current.find((candidate) => candidate.path === path)
    const expect = statistics && !outside ? [noteTextFingerprint(content)] : basedOn && !outside ? savableVersions(tabOwnWritesRef.current.get(path), basedOn.savedContent) : undefined
    if (outside && options?.untyped) return true
    // A statistics-only write (no typing happened) must not flash "Speichern…".
    if (!options?.quiet) setSaveState('saving')
    try {
      const now = Date.now()
      flushPageStats(path, now, true)
      const body = stripFamdPayload(content)
      const unreadableStats = outside || pageStatsUnreadableRef.current.has(path)
      const session = unreadableStats ? null : pageStatsRef.current.get(path)
      const savedSession = session ? recordDocumentSaved(session, body, now) : null
      if (savedSession) pageStatsRef.current.set(path, savedSession)
      // No session and a failed companion read: write the markdown only.
      // Embedding a fresh session would replace the statistics still on disk.
      let nextContent = savedSession ? writePageStatsIntoNote(content, snapshotPageStats(savedSession)) : content
      const historyInk = pendingHistoryInkRef.current.get(path)
      if (historyInk) {
        const parsed = parseFamd(nextContent)
        nextContent = serializeFamd(stripFamdPayload(nextContent), {
          ...(parsed.payload ?? emptyFamdPayload()),
          ink: historyInk,
        }, famdEncodingForSave(nextContent))
      }
      const statisticsOnly = isStatisticsOnlySave({ untyped: options?.untyped, quiet: options?.quiet, historyInk: Boolean(historyInk), pdf: isPdfNotePath(path), content, savedContent: loaded?.savedContent })
      // Also when the tab closes or the app quits: writing the text again would tidy up its end, and a note that was only looked at would be a changed one.
      const untouched = !historyInk && content === tabsRef.current.find((candidate) => candidate.path === path)?.savedContent
      const visibleContent = stripFamdPayload(nextContent)
      // The vault watcher reports this write a moment later; it must not look like an outside edit.
      if (!statistics) noteOwnWrite(path, visibleContent)
      const written = await writingNote(path, window.fanotes.writeFile(isPdfNotePath(path) ? companionNotePath(path, '.famd') : path, nextContent, expect || statisticsOnly || untouched ? { ...(expect ? { expect } : {}), ...(statisticsOnly ? { statisticsOnly } : {}), ...(untouched ? { untouched } : {}) } : undefined))
      // The tree's "zuletzt geändert" order follows a save without a rescan (the watcher ignores the open note's own writes).
      if (written?.modifiedAt && !outside) {
        const touched = touchTreeEntry(treeRef.current, path, written.modifiedAt)
        if (touched !== treeRef.current) treeSyncRef.current!.patch(touched, { path, modifiedAt: written.modifiedAt })
      }
      addonRuntime.emit('note:saved', { path, title: fileName(path).replace(/\.(md|markdown|pdf)$/iu, ''), length: visibleContent.length })
      // Document search re-reads changed notes in the background (debounced).
      if (!options?.quiet && !outside) void import('./lib/docSearch/service').then(({ docSearch }) => docSearch.notifyChanged())
      // A statistics-only save must not start a sync. The timer still runs;
      // the engine then sees the same note and skips the upload.
      // A statistics tick must not count as the user clearing the note.
      if (!options?.quiet && !outside) {
        const parsed = parseFamd(content)
        const prose = stripFamdPayload(content).replace(/<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->/gu, '').trim()
        const fieldText = parsed.payload?.textFields?.some((field) => field.text.trim().length > 0) ?? false
        if (!prose && !inkHasMarks(parsed.payload) && !fieldText) {
          syncEngine.markCleared(isPdfNotePath(path) ? companionNotePath(path, '.famd') : path)
        }
        // `expect` held: the tab was made from the whole file on the disk, so a much shorter text is a real cut.
        if (expect && !options?.untyped && !isPdfNotePath(path)) syncEngine.markEdited(path)
        syncEngine.notifyLocalChange()
      }
      if (!outside) publicShareLive.noteSaved(path, visibleContent)
      if (!options?.quiet && !outside) pushEditableShare(path, { content: visibleContent })
      if (!options?.quiet && !outside) refreshLinksRef.current()
      if (savedSession) {
        // Activity during the write builds on the saved session; only the
        // revision that actually reached the disk counts as persisted.
        const latest = pageStatsRef.current.get(path)
        if (latest) pageStatsRef.current.set(path, markPageStatsPersisted(latest, savedSession.revision, savedSession.dwellMs))
      }
      setTagIndex((current) => ({ ...current, [path]: parseNoteTags(visibleContent) }))
      if (pendingWrites.current.get(path) === content || pendingWrites.current.get(path) === nextContent || pendingWrites.current.get(path) === visibleContent) {
        pendingWrites.current.delete(path)
      }
      pendingHistoryInkRef.current.delete(path)
      // The editor keeps the text exactly as typed. The saved body only differs
      // in trailing whitespace (stripFamdPayload trims it), and pushing that
      // trimmed body back replaced the document after every autosave — a new
      // empty line was dropped and the cursor snapped to the last line with text.
      // Statistics alone change no text: whatever the tab holds by now (another save, an undone insertion) is newer.
      const settled = (tab: NoteTab): NoteTab => (tab.path === path && (tab.content === content || !statistics) ? { ...tab, savedContent: tab.content === content ? content : visibleContent } : tab)
      noteTabSaved(path)
      // What the next save expects in the file, before React has rendered.
      tabsRef.current = tabsRef.current.map(settled)
      setTabs((current) => current.map(settled))
      saveFailuresRef.current.delete(path)
      setSaveState(pendingWrites.current.size ? 'saving' : 'saved')
      return true
    } catch (error) {
      if (isStaleNoteError(error) && statistics) {
        // The text went on while these statistics were on their way: they go with its next save.
        if (pendingWrites.current.get(path) === content) pendingWrites.current.delete(path)
        setSaveState(pendingWrites.current.size ? 'saving' : 'saved')
        void checkTabPathRef.current?.(path)
        return true
      }
      if (isStaleNoteError(error) && (options?.retry ?? 0) < 3) {
        // The file holds a version this text was not made from: the tab takes it in (both edits), then saves that.
        return saveAfterStale({
          settle: () => settleTabPathRef.current(path),
          pending: () => pendingWrites.current.get(path),
          held: () => Boolean(tabHoldsRef.current[path]),
          othersPending: () => [...pendingWrites.current.keys()].some((other) => other !== path && !tabHoldsRef.current[other]),
          // With what was typed or merged in meanwhile it is an edit, no longer a save of the statistics.
          save: (latest) => saveContentUntracked(path, latest, { ...options, untyped: options?.untyped && latest === content, retry: (options?.retry ?? 0) + 1 }),
          setState: setSaveState,
        })
      }
      if (options?.quiet && options.untyped && isMissingFileError(error)) {
        // Statistics of a note whose file is gone: nothing typed is lost, the look at the file says what happened.
        void checkTabPathRef.current?.(path)
        return false
      }
      setSaveState('error')
      const failures = (saveFailuresRef.current.get(path) ?? 0) + 1
      saveFailuresRef.current.set(path, failures)
      // One toast per outage; the retries stay quiet and the indicator shows the state.
      if (failures === 1) toast(friendlyFileError(error, 'Speichern fehlgeschlagen.'), 'error')
      // The note may have been deleted, renamed or replaced outside FaNotes: reconcile the tab with its file.
      void checkTabPathRef.current?.(path)
      // Keep trying (1 s, 2 s, 4 s ... up to 30 s) until the write goes through.
      // A typed edit replaces this timer with its own autosave.
      if (!options?.quiet) {
        const delay = Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5))
        const timer = window.setTimeout(() => {
          saveTimers.current.delete(path)
          const latest = pendingWrites.current.get(path)
          if (latest === undefined || tabHoldsRef.current[path]) return
          void saveContentRef.current?.(path, latest)
        }, delay)
        saveTimers.current.set(path, timer)
      }
      return false
    }
  }, [flushPageStats, noteOwnWrite, noteTabSaved, pushEditableShare, saveAfterMove, tabHoldsRef, tabOwnWritesRef, toast])
  const saveContent = useCallback((path: string, content: string, options?: { quiet?: boolean; untyped?: boolean }) => {
    const save = trackActivity('save', saveContentUntracked(path, content, options))
    const running = runningSavesRef.current.get(path) ?? new Set<Promise<boolean>>()
    runningSavesRef.current.set(path, running.add(save))
    const done = () => { running.delete(save); if (!running.size && runningSavesRef.current.get(path) === running) runningSavesRef.current.delete(path) }
    save.then(done, done)
    return save
  }, [saveContentUntracked])
  saveContentRef.current = saveContent

  /** Writes statistics that moved on without any typing, without touching the save indicator. */
  const persistPageStatsQuietly = useCallback((path: string, minDwellDeltaMs: number) => {
    const session = pageStatsRef.current.get(path)
    if (!session || !pageStatsNeedPersist(session, minDwellDeltaMs)) return
    // A pending typed edit already carries the statistics with it.
    if (pendingWrites.current.has(path) || saveTimers.current.has(path)) return
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab) return
    void saveContent(path, tab.content, { quiet: true, untyped: true })
  }, [saveContent])

  useEffect(() => {
    let ticks = 0
    let lastSign = Date.now()
    const sign = () => { lastSign = Date.now() }
    const signs = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'focus'] as const
    for (const name of signs) window.addEventListener(name, sign, { capture: true, passive: true })
    const id = window.setInterval(() => {
      // Hidden window: the visibilitychange handler below already closed the visible span.
      if (typeof document !== 'undefined' && document.hidden) return
      const path = activePathRef.current
      if (!path) return
      flushPageStats(path, Date.now(), Date.now() - lastSign < IDLE_AFTER_MS)
      ticks += 1
      if (ticks % PAGE_STATS_PERSIST_TICKS === 0) persistPageStatsQuietly(path, 0)
    }, 1000)
    const onVisibility = () => {
      const path = activePathRef.current
      if (!path) return
      const visible = typeof document === 'undefined' ? true : !document.hidden
      flushPageStats(path, Date.now(), visible)
      if (!visible) persistPageStatsQuietly(path, PAGE_STATS_MIN_DWELL_DELTA_MS)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(id)
      for (const name of signs) window.removeEventListener(name, sign, { capture: true })
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [flushPageStats, persistPageStatsQuietly])

  // A new note whose title was typed over takes that title as its name when it is left (a rename under the typing hands would
  // take the editor away). A name given by hand, or a title that is still the first one, changes nothing.
  const nameFreshNoteRef = useRef<(path: string, stem: string) => Promise<void>>(async () => undefined)
  useEffect(() => {
    const fresh = freshNoteRef.current
    if (!fresh || fresh.path === activePath || fresh.path === splitPath || modePathRef.current === fresh.path) return
    freshNoteRef.current = null
    void nameFreshNoteRef.current(fresh.path, fresh.stem)
  }, [activePath, splitPath])

  // Leaving a note writes its statistics once the text is settled.
  useEffect(() => {
    const previous = previousActivePathRef.current
    previousActivePathRef.current = activePath
    if (previous && previous !== activePath) persistPageStatsQuietly(previous, PAGE_STATS_MIN_DWELL_DELTA_MS)
  }, [activePath, persistPageStatsQuietly])

  const convertAllNotesToCurrentStandard = useCallback(async () => {
    const paths = collectNotePaths(treeRef.current)
    let converted = 0
    let skipped = 0
    let failed = 0
    for (const path of paths) {
      const name = path.split('/').pop() || path
      if (!isNoteFileName(name)) {
        skipped += 1
        continue
      }
      const readPath = isPdfNotePath(path) ? companionNotePath(path, '.famd') : path
      try { await againWhenReplaced(async () => {
        const open = tabsRef.current.find((tab) => tab.path === path)
        const live = pendingWrites.current.get(path) ?? (open && open.content !== open.savedContent ? open.content : null)
        let markdown = ''
        try {
          markdown = live ?? await window.fanotes.readFile(readPath)
        } catch {
          skipped += 1
          return
        }
        // Handwriting lives in the companion, and readFile strips that payload.
        // Without it the upgrade always looks like a note that has no ink.
        // A note with handwriting that still waits to be saved is left as it is.
        if (unsavedInkRef.current?.waitsFor(path)) {
          skipped += 1
          return
        }
        const embedded = await readNoteInk(path, markdown, { unsaved: false })
        let source = markdown
        if (embedded?.drawingJson) {
          try {
            const ink = JSON.parse(inkJsonForRewrite(embedded)) as Record<string, unknown>
            source = serializeFamd(markdown, { ...emptyFamdPayload(), ink })
          } catch {
            source = markdown
          }
        }
        // Also for a clean tab: the user may have typed (and autosave written) while the ink was read above.
        const latest = pendingWrites.current.get(path) ?? tabsRef.current.find((tab) => tab.path === path)?.content
        if (noteEditedSinceRead(markdown, latest)) {
          skipped += 1
          return
        }
        const result = convertNoteSourceToCurrentStandard(source)
        if (!result.converted) {
          skipped += 1
          return
        }
        if (!result.source || result.source === source) {
          skipped += 1
          return
        }
        // Only over the text read above (for an unsaved tab: the one it was made from), and with the handwriting that arrived since.
        await window.fanotes.writeFile(readPath, result.source, {
          expect: [markdown, ...(live !== null && open ? [open.savedContent] : [])].map(noteTextFingerprint),
          inkBase: embedded?.inkVersion ?? '',
        })
        converted += 1
        const visibleSource = stripFamdPayload(result.source)
        // Keystrokes typed while the write was in flight armed a newer autosave: leave it alone.
        const newerPending = pendingWrites.current.get(path)
        if (shouldKeepAutosaveAfterRewrite(markdown, newerPending, tabsRef.current.find((tab) => tab.path === path)?.content)) {
          // keep the timer and the pending entry
        } else {
          const timer = saveTimers.current.get(path)
          if (timer) window.clearTimeout(timer)
          saveTimers.current.delete(path)
          if (newerPending === markdown) pendingWrites.current.delete(path)
        }
        showTabsNow((current) => current.map((tab) => {
          if (tab.path !== path) return tab
          if (tab.content !== markdown && pendingWrites.current.get(path) !== markdown) return { ...tab, savedContent: visibleSource }
          return { ...tab, content: visibleSource, savedContent: visibleSource }
        }))
      }) } catch {
        failed += 1
      }
    }
    return { converted, skipped, failed }
  }, [])

  const convertAllFamdNotes = useCallback(async () => {
    if (!window.fanotes.convertFamdNotes) return { converted: 0, skipped: 0, failed: 0 }
    return window.fanotes.convertFamdNotes()
  }, [])

  /** Copies of typed text that could not go into a shared note. One that cannot be written is kept and holds the close. */
  const [asideCopies] = useState(() => new AsideCopies({
    write: (path, text, name) => userShares.keepDivergedCopy(path, text, name),
    onKept: (copy) => toastRef.current(`Deine Änderungen aus der Zeit ohne Verbindung konnten nicht zusammengeführt werden. Sie liegen als Kopie unter „${fileName(copy)}“.`, 'info'),
    onFailed: () => toastRef.current('Deine Änderungen aus der Zeit ohne Verbindung konnten nicht gesichert werden.', 'error'),
  }))
  const toastRef = useRef(toast)
  toastRef.current = toast
  /** Goes up when the open PDF is another file: it is read and laid out anew. */
  const [pdfFileTurn, setPdfFileTurn] = useState(0)
  /** Pages of boards that have closed and could not write them. */
  const [keptTurn, setKeptTurn] = useState(0)
  const keptChangedRef = useRef<(path: string) => void>(() => undefined)
  const [unsavedInk] = useState(() => new UnsavedInk<DrawingSavePayload>({
    pathOf: (page) => boardNoteNow(page) || '',
    onChange: (path) => keptChangedRef.current(path),
    onSay: (path, word) => {
      const { text, kind } = unsavedInkWords(stripExtension(fileName(path)), word)
      toastRef.current(text, kind)
    },
    keep: (key, entry) => keepInRecovery(key, entry, (side) => pdfSideRef.current?.waitingSide(side)),
  }))
  const unsavedInkRef = useRef(unsavedInk)
  /** Why nothing may be left behind or restarted, when saving again cannot help: these strokes are for the recovery, which quitting starts. */
  const unsavedInkStuck = useCallback(() => (unsavedInk.stuck === null ? null : uiFormat('Was du auf „{p1}“ gezeichnet hast, kann nicht auf diese Seite gespeichert werden. Beende FaNotes und öffne es wieder: Dann kannst du es wiederherstellen.', 'What you drew on “{p1}” cannot be saved onto this page. Quit FaNotes and open it again: then you can restore it.', { p1: stripExtension(fileName(unsavedInk.stuck)) })), [unsavedInk])
  useEffect(() => {
    waitingInkPage = (path) => waitingPage(unsavedInk, path)
    return () => { waitingInkPage = async () => null }
  }, [unsavedInk])
  const splitInkFlushRef = useRef<SplitInkFlush | null>(null)
  /** Saves the ink of the second pane, which is not the open note's (`flushDrawing`). False: it is not saved, and stays on its board. */
  const flushSplitInk = useCallback(async () => {
    try {
      await splitInkFlushRef.current?.flush()
      return true
    } catch (error) {
      toastRef.current(error instanceof Error ? error.message : 'Handschrift konnte nicht gespeichert werden.', 'error')
      return false
    }
  }, [])
  const keepTypedAside = useCallback((text: string, path: string) => asideCopies.add(path, text), [asideCopies])

  const flushPendingWrites = useCallback(async (options?: { keepHeld?: boolean }): Promise<boolean> => {
    editorRef.current?.settleHeldTyping()
    splitEditorRef.current?.settleHeldTyping()
    saveTimers.current.forEach((timer) => window.clearTimeout(timer))
    saveTimers.current.clear()
    // What a reader typed while the note was being joined becomes a copy: it is on the disk before anything closes.
    // One that cannot be written keeps nothing else from being saved, but the answer is no.
    const asideKept = await asideCopies.settle()
    // Paused tabs (their file was deleted or edited outside FaNotes) are not written. Whoever closes the
    // app or the vault gets their unsaved text kept as conflict copies instead, so that neither side is lost.
    if (!options?.keepHeld) {
      // A running conflict resolution only holds its tabs briefly and saves their text on release: wait for it
      // (bounded) instead of parking that text as a conflict copy.
      const waitUntil = Date.now() + CONFLICT_QUIT_WAIT_MS
      while (Date.now() < waitUntil && Object.values(tabHoldsRef.current).some((hold) => hold?.kind === 'resolving')) await new Promise<void>((resolve) => { window.setTimeout(resolve, 100) })
      for (const path of Object.keys(tabHoldsRef.current)) {
        if (!await parkHeldTabRef.current(path)) return false
      }
    }

    // A new edit can arrive while an earlier IPC write is in flight. Repeat
    // with the latest snapshots instead of silently dropping that newer edit.
    // Open notes whose statistics moved on since their last write go along.
    // They are no text that waits to be written: as such they kept a reload or the undo of an insertion off the page.
    const statistics: Array<Promise<boolean>> = []
    for (const { path, content, savedContent } of tabsWithNewStats()) {
      if (content !== savedContent) pendingWrites.current.set(path, content)
      else statistics.push(saveContent(path, content, { untyped: true }))
    }
    const statisticsKept = async () => (await Promise.all(statistics)).every(Boolean)
    for (let pass = 0; pass < 8; pass += 1) {
      const pending = [...pendingWrites.current.entries()].filter(([path]) => !tabHoldsRef.current[path])
      if (!pending.length) return await statisticsKept() && asideKept
      const results = await Promise.all(pending.map(([path, content]) => saveContent(path, content, { untyped: true })))
      if (results.some((saved) => !saved)) return false
    }
    return await statisticsKept() && asideKept && [...pendingWrites.current.keys()].every((path) => tabHoldsRef.current[path])
  }, [asideCopies, saveContent, tabHoldsRef, tabsWithNewStats])

  const saveCurrentWork = useCallback(async (announce = false, flushLayers = flushDocumentLayers): Promise<boolean> => {
    if (!activePathRef.current) {
      if (announce) toast('Öffne zuerst eine Notiz, die gespeichert werden kann.', 'info')
      return false
    }
    const documentLayersSaved = await flushLayers()
    const notesSaved = documentLayersSaved && await flushPendingWrites({ keepHeld: true })
    if (notesSaved && tabHoldsRef.current[activePathRef.current ?? '']) {
      toast(tabHoldsRef.current[activePathRef.current ?? '']?.kind === 'resolving'
        ? 'Der Konflikt wird gerade aufgelöst – gleich wieder bearbeitbar.'
        : 'Speichern ist pausiert: Diese Notiz wurde ausserhalb von FaNotes verändert. Entscheide zuerst im Hinweis über dem Text.', 'info')
      return false
    }
    if (notesSaved) {
      setSaveState('saved')
      if (announce) toast('Alles sicher gespeichert.', 'success')
      return true
    }
    if (documentLayersSaved) toast('Die Notiz konnte nicht vollständig gespeichert werden.', 'error')
    return false
  }, [flushDocumentLayers, flushPendingWrites, tabHoldsRef, toast])

  const flushPendingEntry = useCallback(async (entryPath: string): Promise<boolean> => {
    const belongsToEntry = (candidate: string) => candidate === entryPath || candidate.startsWith(`${entryPath}/`)
    if (activePathRef.current && belongsToEntry(activePathRef.current)) editorRef.current?.settleHeldTyping()
    if (splitPathRef.current && belongsToEntry(splitPathRef.current)) splitEditorRef.current?.settleHeldTyping()
    ;[...saveTimers.current.entries()].forEach(([path, timer]) => {
      if (!belongsToEntry(path)) return
      window.clearTimeout(timer)
      saveTimers.current.delete(path)
    })
    if (splitPathRef.current && belongsToEntry(splitPathRef.current) && !tabHoldsRef.current[splitPathRef.current] && !await flushSplitInk()) return false
    // Paused tabs inside the entry keep their unsaved text as conflict copies; nothing is written to their files.
    // A tab held by a running conflict resolution is released with its text saved: wait for that (bounded) first.
    const resolvingUntil = Date.now() + CONFLICT_QUIT_WAIT_MS
    while (Date.now() < resolvingUntil && Object.entries(tabHoldsRef.current).some(([path, hold]) => belongsToEntry(path) && hold?.kind === 'resolving')) await new Promise<void>((resolve) => { window.setTimeout(resolve, 100) })
    for (const path of Object.keys(tabHoldsRef.current)) {
      if (belongsToEntry(path) && !await parkHeldTabRef.current(path)) return false
    }
    for (let pass = 0; pass < 8; pass += 1) {
      const pending = [...pendingWrites.current.entries()].filter(([path]) => belongsToEntry(path) && !tabHoldsRef.current[path])
      if (!pending.length) return true
      const results = await Promise.all(pending.map(([path, content]) => saveContent(path, content)))
      if (results.some((saved) => !saved)) return false
    }
    return ![...pendingWrites.current.keys()].some((path) => belongsToEntry(path) && !tabHoldsRef.current[path])
  }, [flushSplitInk, saveContent, tabHoldsRef])

  const flushSettings = useCallback(async (): Promise<boolean> => {
    for (let pass = 0; pass < 8; pass += 1) {
      if (settingsTimer.current) window.clearTimeout(settingsTimer.current)
      settingsTimer.current = null
      const revision = settingsRevisionRef.current
      const snapshot = settingsRef.current
      try {
        const persisted = await window.fanotes.saveSettings(snapshot)
        settingsPersistedRevisionRef.current = Math.max(settingsPersistedRevisionRef.current, revision)
        if (settingsRevisionRef.current === revision) {
          settingsRef.current = persisted
          return true
        }
        // A newer setting arrived while the IPC was in flight. Loop and save
        // that generation before allowing a Vault switch or process close.
      } catch (error) {
        toast(error instanceof Error ? error.message : 'Einstellungen konnten nicht gespeichert werden.', 'error')
        return false
      }
    }
    return settingsPersistedRevisionRef.current >= settingsRevisionRef.current
  }, [toast])

  const resetAppData = useCallback(async () => {
    if (settingsTimer.current) window.clearTimeout(settingsTimer.current)
    settingsTimer.current = null
    const layersSaved = await flushDocumentLayers() && await flushSplitInk() && (await saveLateInk(), await unsavedInk.flush()) && noInkWaits()
    const notesSaved = layersSaved && await flushPendingWrites()
    if (!notesSaved) throw new Error(unsavedInkStuck() ?? 'Offene Änderungen konnten nicht gespeichert werden. Der Reset wurde abgebrochen.')
    await window.fanotes.resetAppData()
  }, [flushDocumentLayers, flushPendingWrites, flushSplitInk, unsavedInk, unsavedInkStuck, noInkWaits])

  /**
   * Typed text arrives bound to the note it was typed into. Each editor passes
   * its own path, so a change flushed while the panes switch is booked under
   * the note it belongs to and never under whichever note is active by then.
   */
  // Tag index per note: immediate for normal notes, after a typing pause for huge ones (QA-006).
  const tagIndexTimers = useRef(new Map<string, number>())
  const scheduleTagIndex = useCallback((path: string, content: string) => {
    const pending = tagIndexTimers.current.get(path)
    if (pending !== undefined) { window.clearTimeout(pending); tagIndexTimers.current.delete(path) }
    if (content.length < LARGE_NOTE_CHARS) {
      setTagIndex((current) => ({ ...current, [path]: parseNoteTags(content) }))
      return
    }
    tagIndexTimers.current.set(path, window.setTimeout(() => {
      tagIndexTimers.current.delete(path)
      const tags = parseNoteTags(content)
      startTransition(() => setTagIndex((current) => ({ ...current, [path]: tags })))
    }, LARGE_NOTE_SETTLE_MS * 2))
  }, [])
  const updateContentFor = useCallback((rawPath: string, content: string) => {
    if (!rawPath) return
    // An editor that flushes after its note was renamed or moved books the text under the new name.
    let path = rawPath
    const now = Date.now()
    for (let hop = 0; hop < 8 && !reusedPathsRef.current.has(path); hop += 1) {
      const moved = [...movedPathsRef.current.entries()]
        .find(([from, move]) => now - move.at < MOVED_PATH_ALIAS_MS && (path === from || path.startsWith(`${from}/`)))
      if (!moved) break
      path = `${moved[1].to}${path.slice(moved[0].length)}`
    }
    // Nothing to book it under: the tab is closed, or another vault is open and may have a note of the same name.
    // (tabsRef follows a render later, so a note that was just opened counts too.)
    if (!tabsRef.current.some((tab) => tab.path === path) && (path !== rawPath || (path !== activePathRef.current && path !== splitPathRef.current))) return
    if ([...mutatingEntryPathsRef.current].some((entry) => path === entry || path.startsWith(`${entry}/`))) return
    const session = pageStatsRef.current.get(path)
    if (session) pageStatsRef.current.set(path, touchPageModified(session, now))
    setTabs((current) => current.map((tab) => tab.path === path ? { ...tab, content, preview: undefined } : tab))
    scheduleTagIndex(path, content)
    // First keystroke after a save: the file may have changed outside FaNotes since; check before autosave can win.
    const firstKeystroke = !pendingWrites.current.has(path) && !tabHoldsRef.current[path]
    pendingWrites.current.set(path, content)
    if (firstKeystroke) void checkTabPathRef.current?.(path)
    addonNoteChangedRef.current?.(path, content)
    // A paused tab (its file was deleted or edited outside FaNotes) keeps what is typed but saves nothing.
    if (tabHoldsRef.current[path]) return
    setSaveState('saving')
    const existing = saveTimers.current.get(path)
    if (existing) window.clearTimeout(existing)
    const timer = window.setTimeout(() => { void saveContent(path, content) }, settings.autosaveDelay)
    saveTimers.current.set(path, timer)
  }, [saveContent, settings.autosaveDelay, tabHoldsRef])

  const updateContent = useCallback((content: string) => {
    if (activePath) updateContentFor(activePath, content)
  }, [activePath, updateContentFor])

  /**
   * The note's text with everything typed so far. The editor hands its changes over in coalesced batches, so a marker
   * added to the stale text would overwrite the last words (or be overwritten by them): flush first.
   */
  const noteContentFlushed = useCallback((path: string) => {
    if (path === activePathRef.current) editorRef.current?.flushChanges()
    return pendingWrites.current.get(path) ?? tabsRef.current.find((tab) => tab.path === path)?.content ?? ''
  }, [])

  const latestNoteContent = useCallback((path: string) => (
    pendingWrites.current.get(path) ?? tabsRef.current.find((tab) => tab.path === path)?.content ?? null
  ), [])

  /**
   * Changes the text of one note, whichever note is open by now. `updateContent` writes the open note: after a wait that
   * is another one, and it got the whole text of the first.
   */
  const changeNoteText = useCallback((path: string, change: (text: string) => string) => rewriteNoteText({
    read: (target) => window.fanotes.readFile(target),
    write: (target, text, guard) => window.fanotes.writeFile(target, text, guard),
    inOpenNote: (target, edit) => {
      // Without a text of its own there is nothing to change here: the file is read.
      if (latestNoteContent(target) === null) return false
      const text = noteContentFlushed(target)
      const next = edit(text)
      if (next !== text) updateContentFor(target, next)
      return true
    },
  }, path, change), [latestNoteContent, noteContentFlushed, updateContentFor])

  // The eraser in pen mode also takes PDF text highlights off, undoable with the ink.
  const updateContentForRef = useRef(updateContentFor)
  updateContentForRef.current = updateContentFor
  const pdfMarkEraseHost = useMemo(() => createPdfMarkEraseHost({
    notePath: () => activePathRef.current || null,
    pages: () => document.querySelector('.unified-note-view.is-main-pane .unified-paper.is-pdf-note')
      ?? document.querySelector('.unified-paper.is-pdf-note'),
    read: latestNoteContent,
    write: (path, content) => { if (!inkRefused(path)) updateContentForRef.current(path, content) },
  }), [latestNoteContent])

  /** `atLast` is awaited right before the note goes off the screen, after everything that takes time. */
  const closeTabNow = useCallback(async (path: string, atLast?: () => Promise<void>) => {
    if (activePathRef.current === path) settlePaperViewMemory()
    const session = pageStatsRef.current.get(path)
    let statsNeedWrite = false
    if (session) {
      const closed = closePageStats(session, Date.now())
      const idle: PageStatsSession = {
        ...idlePageStatsSession(closed),
        revision: session.revision,
        persistedRevision: session.persistedRevision,
        persistedDwellMs: session.persistedDwellMs,
      }
      pageStatsRef.current.set(path, idle)
      // The stay on the page is written with the note even when nothing was typed.
      statsNeedWrite = pageStatsNeedPersist(idle, PAGE_STATS_MIN_DWELL_DELTA_MS)
    }
    if (activePathRef.current === path) editorRef.current?.settleHeldTyping()
    if (splitPathRef.current === path) splitEditorRef.current?.settleHeldTyping()
    if (activePathRef.current === path && !await flushLayersNow()) return
    // The file is gone or changed outside: nothing is written there, and the page is kept when its board closes.
    if (splitPathRef.current === path && !tabHoldsRef.current[path] && !await flushSplitInk()) return
    // A paused tab is not written. Its unsaved text is kept as a conflict copy before the tab goes.
    const held = Boolean(tabHoldsRef.current[path])
    if (held && !await parkHeldTabRef.current(path)) return
    const currentTabs = tabsRef.current
    const closing = currentTabs.find((tab) => tab.path === path)
    const latestContent = pendingWrites.current.get(path) ?? closing?.content
    if (!held && closing && latestContent !== undefined && (latestContent !== closing.savedContent || statsNeedWrite)) {
      // pendingWrites is updated synchronously by CodeMirror and can be newer
      // than tabsRef until React's passive effect runs. Never overwrite it
      // with the stale tab snapshot during a rapid type-and-close gesture.
      pendingWrites.current.set(closing.path, latestContent)
      // A PDF nobody typed in: only its reading time is written. If its .famd holds a newer text by now, that one stays, and
      // the tab still closes. As an edit it would be refused, and the board of the tab that stays would write its old page.
      const saved = await saveContent(closing.path, latestContent, isPdfNotePath(path) && latestContent === closing.savedContent ? { untyped: true } : undefined)
      // Keep the tab open after an I/O failure or if the user produced a newer
      // edit while this save was in flight.
      if (!saved || pendingWrites.current.has(closing.path)) return
    }
    // tabsRef is synced by an effect, so after a close it lags until React renders. Closing several tabs
    // in a row (close all/others) is kept correct below by updating the refs at once.
    // The neighbour that takes over opens like any other document: prepared first. Once more if it is another one by then.
    let prepared: string | null = null
    for (let round = 0; round < 2 && activePathRef.current === path; round += 1) {
      const neighbour = closeTabSuccessor(visibleTabs(tabsRef.current).map((tab) => tab.path), path, splitPathRef.current).active
      const next = tabsRef.current.find((tab) => tab.path === neighbour)
      if (!next || next.path === prepared) break
      await prepareDocumentOpen(next.path, next.content)
      prepared = next.path
    }
    await atLast?.()
    // Typed while the tab was being saved: it stays open, like after any newer edit.
    // Also what was typed while the neighbour was prepared: a closed note with a save still to come would take a quick entry
    // written to its file meanwhile away again.
    if (activePathRef.current === path) editorRef.current?.settleHeldTyping()
    if (splitPathRef.current === path) splitEditorRef.current?.settleHeldTyping()
    const unsaved = pendingWrites.current.get(path)
    if (!held && unsaved !== undefined && unsaved !== tabsRef.current.find((tab) => tab.path === path)?.savedContent) return
    // A note with a window of its own goes on there: it only leaves the tab bar.
    const goesOn = !held && Boolean(tabsRef.current.find((tab) => tab.path === path)?.popout)
    if (!goesOn) closedTabsRef.current = rememberClosedTab(closedTabsRef.current, path)
    // Asked again: a note opened while the neighbour was being prepared stays on the screen, with the typing in it.
    const wasActive = activePathRef.current === path
    const successor = wasActive ? closeTabSuccessor(visibleTabs(tabsRef.current).map((tab) => tab.path), path, splitPathRef.current) : null
    const stillOpen = tabsAfterClose(tabsRef.current, path, goesOn)
    tabsRef.current = stillOpen
    setTabs((current) => tabsAfterClose(current, path, goesOn))
    if (successor) {
      leaveSheet(path, successor.active)
      if (splitPathRef.current && splitPathRef.current !== successor.split) leaveSheet(splitPathRef.current, successor.split, { split: true })
      activePathRef.current = successor.active
      splitPathRef.current = successor.split
      setActivePath(successor.active)
      setSplitPath(successor.split)
    } else {
      if (splitPathRef.current === path) { leaveSheet(path, null, { split: true }); splitPathRef.current = null }
      setSplitPath((current) => current === path ? null : current)
    }
  }, [flushLayersNow, flushSplitInk, leaveSheet, prepareDocumentOpen, saveContent, tabHoldsRef])
  closePreviewRef.current = async (path) => {
    // Edited, pinned, double-clicked or put into the split view meanwhile: it is no preview any more and stays.
    const still = () => tabsRef.current.some((tab) => tab.path === path && tab.preview && !tab.pinned && !tab.popout && tab.content === tab.savedContent)
      && !pendingWrites.current.has(path) && !tabHoldsRef.current[path] && activePathRef.current !== path && splitPathRef.current !== path
    if (!still()) { keepTabOpen(path); return }
    const reopenable = closedTabsRef.current
    await closeTabNow(path)
    // "Reopen closed tab" is for tabs the person closed.
    if (!tabsRef.current.some((tab) => tab.path === path)) closedTabsRef.current = reopenable
  }
  const closeTab = useCallback(async (path: string) => {
    if (await insertStepDone(6_000, 4_500)) return closeTabNow(path)
    toast('Handschrift konnte nicht gespeichert werden.', 'error')
  }, [closeTabNow, insertStepDone, toast])

  /** True while this device holds unsaved work for a path – the sync engine then leaves that file alone until the next cycle. */
  const isLogicalSyncPathBusy = useCallback((path: string) => {
    // The open story's files: the writing mode holds them in memory and saves from there.
    // Its other files wait until it is closed (the sync then merges them paragraph by paragraph).
    // Its scenes and manifest may be written while nothing is unsaved there; the editor then merges them live.
    if (writingPathRef.current && path.startsWith(`${writingPathRef.current}/`)) return storySyncBusy(writingPathRef.current, path)
    const companionOwner = path.endsWith('.famd') ? tabsRef.current.find((tab) => companionNotePath(tab.path, '.famd') === path)?.path : undefined
    const notePath = companionOwner ?? path
    if (pendingWrites.current.has(notePath) || saveTimers.current.has(notePath)) return true
    // Paused until the user decides what happens to the outside change: the sync must not decide it either.
    if (tabHoldsRef.current[notePath]) return true
    const tab = tabsRef.current.find((candidate) => candidate.path === notePath)
    if (tab && tab.content !== tab.savedContent) return true
    // Ink and worksheet layers live in the .famd companion; while they are open here, the other device's copy waits.
    if (path.endsWith('.famd') && activePathRef.current === notePath && (drawingOpenRef.current || drawingDirtyRef.current)) return true
    return false
  }, [tabHoldsRef])

  const isSyncPathBusy = useCallback((path: string): boolean => {
    // A .fanote archive is busy when the note it holds is (its logical paths, docs/FANOTE_FORMAT.md 2.7). An edit
    // that is already in its working copy is merged entry by entry when the archive is packed.
    if (/\.fanote$/iu.test(path)) {
      const stem = path.slice(0, -'.fanote'.length)
      if (writingPathRef.current === `${stem}.story`) return true
      return ['.md', '.markdown', '.famd', '.pdf'].some((extension) => isLogicalSyncPathBusy(`${stem}${extension}`))
    }
    return isLogicalSyncPathBusy(path)
  }, [isLogicalSyncPathBusy])

  /** Logical note paths a sync path stands for (a `.fanote`: the note it holds, under any of its paths), with the tab that owns each. */
  const syncPathNotes = useCallback((path: string) => {
    const logical = /\.fanote$/iu.test(path)
      ? ['.md', '.markdown', '.famd', '.pdf'].map((extension) => `${path.slice(0, -'.fanote'.length)}${extension}`)
      : [path]
    return logical.map((candidate) => {
      const owner = candidate.endsWith('.famd') ? tabsRef.current.find((tab) => companionNotePath(tab.path, '.famd') === candidate)?.path : undefined
      return { candidate, notePath: owner ?? candidate }
    })
  }, [])

  /**
   * Why a conflict of this sync path cannot be resolved now, after `prepareConflictFiles` saved what it could. Unlike
   * the sync's busy check, an open note with everything saved is no reason, also in pen mode (the board is reloaded
   * from the resolved file afterwards). An outside change waiting for the user's decision is.
   */
  const conflictBusyReason = useCallback((path: string): ConflictBusyReason | null => {
    const writing = writingPathRef.current
    if (writing && path.startsWith(`${writing}/`)) return storySyncBusy(writing, path) ? 'story' : null
    if (writing && /\.fanote$/iu.test(path) && writing === `${path.slice(0, -'.fanote'.length)}.story`) return 'story'
    let reason: ConflictBusyReason | null = null
    for (const { candidate, notePath } of syncPathNotes(path)) {
      const hold = tabHoldsRef.current[notePath]
      if (hold && hold.kind !== 'resolving') return 'hold'
      const tab = tabsRef.current.find((entry) => entry.path === notePath)
      if (pendingWrites.current.has(notePath) || saveTimers.current.has(notePath) || (tab && tab.content !== tab.savedContent)) reason = 'unsaved'
      if (candidate.endsWith('.famd') && activePathRef.current === notePath && drawingDirtyRef.current) reason = 'unsaved'
      if (lateInkFor(notePath)) reason = 'unsaved'
    }
    return reason
  }, [lateInkFor, syncPathNotes, tabHoldsRef])

  /** Notes whose drawing board was closed for a running conflict resolution, to open again when it is over. */
  const conflictBoardsRef = useRef(new Set<string>())
  // The board's open and close (defined further down) for the conflict lock.
  const conflictOpenDrawingRef = useRef<() => void>(() => undefined)
  const conflictCloseDrawingRef = useRef<() => void>(() => undefined)

  /**
   * Before a conflict is compared or resolved: the open notes it concerns save what they hold (typing, autosave
   * timers, ink, worksheet answers, text fields) through the usual save paths, and open `.fanote` working copies are
   * packed (one that cannot be is returned in `failed`). A tab paused for an outside change saves nothing
   * (conflictBusyReason then says so).
   *
   * With `lock` (the resolution itself): the tabs are then made read-only and a drawing board on one of them is closed,
   * and that has reached the screen before this returns. From then on nothing can be typed or drawn into a file the
   * resolution may replace or remove; what slipped in before shows as unsaved in conflictBusyReason and refuses.
   * releaseConflictFiles undoes it.
   */
  const prepareConflictFiles = useCallback(async (paths: string[], options?: { lock: boolean }) => {
    const notes = new Set(paths.flatMap((path) => syncPathNotes(path).map((entry) => entry.notePath)).filter((notePath) => tabsRef.current.some((tab) => tab.path === notePath)))
    const active = activePathRef.current
    if (active && notes.has(active)) editorRef.current?.flushChanges()
    if (splitPathRef.current && notes.has(splitPathRef.current)) splitEditorRef.current?.flushChanges()
    // The board's ink first: saving it may change the note's text (an ink marker) and start another autosave.
    if (active && notes.has(active)) await flushDocumentLayers()
    for (const notePath of notes) if (!tabHoldsRef.current[notePath]) await saveLateInk(notePath)
    for (const notePath of notes) {
      if (tabHoldsRef.current[notePath]) continue
      const tab = tabsRef.current.find((entry) => entry.path === notePath)
      const latest = pendingWrites.current.get(notePath) ?? (tab && tab.content !== tab.savedContent ? tab.content : undefined)
      if (latest !== undefined) await saveContent(notePath, latest)
    }
    const failed: string[] = []
    for (const path of paths) {
      if (!/\.fanote$/iu.test(path) || !window.fanotes.flushFanoteArchive) continue
      try {
        await window.fanotes.flushFanoteArchive(path)
      } catch {
        failed.push(path)
      }
    }
    if (options?.lock) {
      for (const notePath of notes) {
        if (!tabHoldsRef.current[notePath]) setTabHold(notePath, { kind: 'resolving', at: Date.now() })
      }
      const board = activePathRef.current
      if (board && notes.has(board) && drawingOpenRef.current) {
        conflictBoardsRef.current.add(board)
        conflictCloseDrawingRef.current()
      }
      // Let React put the read-only editors and the closed board on screen before the checks run.
      // A minimized or hidden window never fires animation frames (background throttling), so the wait is capped:
      // the resolution goes on after at most CONFLICT_FRAME_WAIT_MS (React has rendered the lock by then).
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(resolve, CONFLICT_FRAME_WAIT_MS)
        window.requestAnimationFrame(() => { window.setTimeout(() => { window.clearTimeout(timeout); resolve() }, 0) })
      })
    }
    return { failed }
  }, [flushDocumentLayers, saveContent, saveLateInk, setTabHold, syncPathNotes, tabHoldsRef])

  /** The resolution is over (resolved, changed or failed): the tabs are writable again and a closed board reopens. */
  const releaseConflictFiles = useCallback((paths: string[]) => {
    const notes = new Set(paths.flatMap((path) => syncPathNotes(path).map((entry) => entry.notePath)))
    for (const notePath of notes) {
      if (tabHoldsRef.current[notePath]?.kind === 'resolving') setTabHold(notePath, null)
      if (!tabsRef.current.some((tab) => tab.path === notePath)) continue
      // A keystroke that came in while the tab was locked is saved now; the tab is checked against its file.
      const latest = pendingWrites.current.get(notePath)
      if (latest !== undefined) void saveContentRef.current?.(notePath, latest)
      void checkTabPathRef.current?.(notePath)
    }
    for (const notePath of [...conflictBoardsRef.current]) {
      if (!notes.has(notePath)) continue
      conflictBoardsRef.current.delete(notePath)
      if (activePathRef.current === notePath && !drawingOpenRef.current) window.setTimeout(() => { if (activePathRef.current === notePath && !tabHoldsRef.current[notePath]) conflictOpenDrawingRef.current() }, 0)
    }
  }, [setTabHold, syncPathNotes, tabHoldsRef])

  /** Handwriting of `path` was reported as changed. The second column, which shows a page of its own, reads it anew. */
  const inkArrived = useCallback((path: string) => {
    inkArrivalsRef.current.set(companionNotePath(path, '.famd'), inkArrivals(path) + 1)
    if (splitPathRef.current === path) setSplitInkSeq((current) => current + 1)
  }, [inkArrivals])

  /** The open tab of this note shows the text its file has now (`noteTextShown`). A stroke that waits stays with the version it was made on. */
  const noteShown = useCallback((path: string, content: string) => {
    const main = renderedActivePathRef.current === path && drawingSessionRef.current.path === path ? drawingBoardRef.current : null
    const split = splitPathRef.current === path ? splitInkFlushRef.current?.board() : null
    noteTextShown(path, isPdfNotePath(path) ? null : content, [main?.inkName(), split?.inkName()])
  }, [])
  /** A save does not know the note any more: the window takes in what is there now, and the save asks again. */
  const settleNote = useCallback(async (path: string) => {
    if (isPdfNotePath(path)) noteTextShown(path, null, [])
    await checkTabPathRef.current(path)
  }, [])
  /**
   * A file changed under an open tab (another device through the sync, another
   * program through the vault watcher): take its text for a tab that holds
   * nothing unsaved. `content` is the text when the caller already read it. A
   * changed `.famd` also reloads the statistics and the handwriting. A tab with
   * unsaved text is left alone: false.
   */
  const reloadCleanTab = useCallback(async (path: string, famdTouched: boolean, content?: string, written = false): Promise<boolean> => {
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    if (famdTouched && !written) inkArrived(path)
    /** The change is reported once. Whatever ends this before the board has the page: `bringInk` brings it. */
    const later = (taken: boolean) => {
      if (famdTouched && !written && tab && activePathRef.current === path) {
        bringArrived(path)
        // Not while the page grew here: the boxes of the file can still have their places on the smaller one (GrownMarks).
        if (!drawingDirtyRef.current && grownLinksRef.current?.path !== path) void refreshNoteTextFieldsRef.current()
      }
      return taken
    }
    if (!tab || tab.content !== tab.savedContent || pendingWrites.current.has(path)) return later(false)
    try {
      const saves = tabSavesRef.current.get(path)
      const fresh = content === undefined ? await readNoteTab(path, true) : { content }
      if (saves !== tabSavesRef.current.get(path)) return later(false)
      const open = tabsRef.current.find((candidate) => candidate.path === path)
      // Typed meanwhile, or saved or reloaded meanwhile (then the text read may be older than the file).
      if (!open || open.content !== open.savedContent || open.savedContent !== tab.savedContent || pendingWrites.current.has(path)) return later(false)
      // The tab knows this version now: a later save may replace it.
      noteOwnWrite(path, fresh.content)
      showTabsNow((current) => current.map((candidate) => candidate.path === path && candidate.content === candidate.savedContent ? { ...candidate, content: fresh.content, savedContent: fresh.content } : candidate))
      if (!written) noteShown(path, fresh.content)
      setTagIndex((current) => ({ ...current, [path]: parseNoteTags(fresh.content) }))
      // The file is there again with its own text: whatever paused this tab is over.
      if (tabHoldsRef.current[path]?.kind !== 'resolving') setTabHold(path, null)
      if (famdTouched && grownLinksRef.current?.path === path) grownLinksRef.current.check = true
      if (!famdTouched || (!written && activePathRef.current === path && drawingDirtyRef.current)) return later(true)
      // The open session was loaded from the previous companion. Keeping it
      // would write those statistics and that ink back over the other device.
      pageStatsRef.current.delete(path)
      pageStatsUnreadableRef.current.delete(path)
      await preparePageStats(path)
      if (activePathRef.current === path && !pageStatsUnreadableRef.current.has(path)) {
        activatePageStats(path, fresh.content)
      }
      // `written`: the app wrote the files itself, and the caller brings the ink (showWrittenInk).
      if (written || activePathRef.current !== path || drawingDirtyRef.current) return later(true)
      const opening = pageStillRead(path)
      if (opening) bringInkRef.current(path)
      const requestId = opening ? drawingLoadRequestRef.current : ++drawingLoadRequestRef.current
      const inkTurn = arrivedInkTurnRef.current
      const shownLinks = noteLinksRef.current
      const [document, storedLinks] = await Promise.all([
        readNoteInk(path, fresh.content, { sure: true }).catch(() => undefined),
        window.fanotes.readNoteLinks?.(path).catch(() => undefined),
        refreshNoteTextFieldsRef.current(),
      ])
      if (requestId !== drawingLoadRequestRef.current || activePathRef.current !== path || drawingDirtyRef.current) return later(true)
      // A stroke was drawn and saved while the page was read: this page is older than the board. It is read again when the pen rests.
      if (inkTurn !== arrivedInkTurnRef.current) {
        if (!opening) bringArrived(path)
        return true
      }
      const failed = document === undefined && !opening
      // The other device's links too: the next write of the list would drop what it does not know.
      const grownPage = grownLinksRef.current?.path === path ? grownLinksRef.current.page : null
      const keepOwn = () => {
        const { sourceWidth, sourceHeight } = JSON.parse(document?.drawingJson ?? '{}') as { sourceWidth?: number; sourceHeight?: number }
        return sourceWidth === grownPage?.width && sourceHeight === grownPage?.height && keepGrownLinksRef.current(path, storedLinks ?? [])
      }
      if (Array.isArray(storedLinks) && noteLinksPathRef.current === path && noteLinksRef.current === shownLinks && !linkWritesRef.current && !noteLinkWriterRef.current?.unsaved(path) && !(grownPage && keepOwn())) {
        if (heldLinkPlacesRef.current) linksOfFileRef.current = storedLinks
        else {
          noteLinksRef.current = storedLinks
          setNoteLinks(storedLinks)
        }
      }
      if (failed) bringArrived(path)
      else if (!opening && document !== undefined) showArrivedInk(path, document, requestId)
      return true
    } catch {
      // The note vanished between the change list and the read (the next tree refresh reflects that), or its text could not be read.
      return later(false)
    }
  }, [activatePageStats, bringArrived, inkArrived, noteOwnWrite, noteShown, pageStillRead, preparePageStats, readNoteTab, setTabHold, showArrivedInk])

  /**
   * Text typed here and a newer version of the file, put together (`merged`, from useExternalTabChanges): the tab shows
   * it at once (the editor keeps the caret and the keys it has not reported yet), counts the file's version as saved and
   * writes the merge with the next autosave. Ink the other side added is loaded like for a reload.
   */
  const takeArrivedText = useCallback((path: string, merged: string, disk: string, famdTouched: boolean) => {
    const timer = saveTimers.current.get(path)
    if (timer) window.clearTimeout(timer)
    saveTimers.current.delete(path)
    noteOwnWrite(path, disk)
    const unsaved = !sameNoteText(merged, disk)
    // Set before the editor sees the text: it may report keys it still held right away.
    if (unsaved) pendingWrites.current.set(path, merged)
    else pendingWrites.current.delete(path)
    const take = (tab: NoteTab): NoteTab => (tab.path === path ? { ...tab, content: merged, savedContent: unsaved ? disk : merged } : tab)
    tabsRef.current = tabsRef.current.map(take)
    showTabsNow((current) => current.map(take))
    noteShown(path, disk)
    scheduleTagIndex(path, merged)
    if (unsaved && !saveTimers.current.has(path)) {
      saveTimers.current.set(path, window.setTimeout(() => {
        saveTimers.current.delete(path)
        const latest = pendingWrites.current.get(path)
        if (latest !== undefined && !tabHoldsRef.current[path]) void saveContentRef.current?.(path, latest)
      }, settingsRef.current.autosaveDelay))
    }
    if (famdTouched && grownLinksRef.current?.path === path) grownLinksRef.current.check = true
    if (!famdTouched) return
    inkArrived(path)
    if (activePathRef.current !== path) return
    if (drawingDirtyRef.current || pageStillRead(path)) {
      bringInkRef.current(path)
      return
    }
    // The other device's strokes: the board shows them before anything is drawn on top.
    const requestId = ++drawingLoadRequestRef.current
    const inkTurn = arrivedInkTurnRef.current
    void readNoteInk(path, merged, { sure: true }).catch(() => undefined).then((document) => {
      if (activePathRef.current !== path) return
      if (document === undefined || requestId !== drawingLoadRequestRef.current || inkTurn !== arrivedInkTurnRef.current || drawingDirtyRef.current) bringArrived(path)
      else showArrivedInk(path, document, requestId)
    })
  }, [bringArrived, inkArrived, noteOwnWrite, noteShown, pageStillRead, scheduleTagIndex, showArrivedInk, showTabsNow, tabHoldsRef])

  /** Files another device changed: refresh the tree, reload clean open tabs, drop tabs of deleted notes. */
  const applyRemoteChanges = useCallback(async ({ written, removed }: { written: string[]; removed: string[] }) => {
    pinStore.changed(written, removed)
    const treeBefore = treeRef.current
    if (writingPathRef.current) notifyStoryWritten(writingPathRef.current, written)
    const writtenAt = Date.now()
    for (const entryPath of written) syncWrittenRef.current.set(entryPath, writtenAt)
    // The tree fetched next is the watcher's new baseline, so nobody else reports these files: the open Tasks page or calendar reads its list again.
    const touchedList = (notePath: string) => [...written, ...removed].some((path) => path === notePath || path === notePath.replace(/\.md$/u, '.fanote'))
    if (touchedList(CALENDAR_NOTE_PATH)) setCalendarReloadToken((value) => value + 1)
    if (touchedList(HOMEWORK_NOTE_PATH)) setHomeworkReloadToken((value) => value + 1)
    // Also for a note that is just being opened and has no tab yet.
    for (const famd of new Set(written.flatMap((path) => (/\.(?:fanote|famd)$/iu.test(path) ? [companionNotePath(path.replace(/\.fanote$/iu, '.famd'), '.famd')] : [])))) inkArrivalsRef.current.set(famd, inkArrivals(famd) + 1)
    // A tree that cannot be read now says nothing about the notes: the open ones take their change all the same.
    await refreshTree().catch((error: unknown) => {
      console.warn('FaNotes-Dateibaum konnte nach dem Abgleich nicht aktualisiert werden:', error)
      const session = vaultSessionGenerationRef.current
      const again = (waits: number[]) => {
        if (waits.length) window.setTimeout(() => { if (session === vaultSessionGenerationRef.current) void refreshTree().catch(() => again(waits.slice(1))) }, waits[0])
      }
      again([1_000, 5_000, 20_000])
    })
    if (removed.length && treeRef.current !== treeBefore) {
      const gone = removed.map((path) => path.endsWith('.fanote') ? logicalPathOfArchive(treeBefore, path) : path)
      void pinStore.removed(gone, new Set(collectTreePaths(treeRef.current)), new Set(tabsRef.current.map((tab) => tab.path)))
    }
    const stories = new Set([...written, ...removed].flatMap((path) => /^(.+?\.story)\//iu.exec(path)?.[1] ?? []))
    if (stories.size) void import('./lib/docSearch/service').then(({ docSearch }) => { for (const story of stories) docSearch.notifyStoryChanged(story) })
    // A `.fanote` is open under its logical path (`A/X.md`, `A/X.famd`): its tab follows the archive.
    const openNotesOf = (path: string) => (/\.fanote$/iu.test(path)
      ? syncPathNotes(path).map((entry) => entry.notePath).filter((notePath) => tabsRef.current.some((tab) => tab.path === notePath))
      : [path])
    const closing = new Set(removed.flatMap(openNotesOf))
    leaveGoneNotes((path) => closing.has(path), visibleTabs(tabsRef.current).find((tab) => !closing.has(tab.path))?.path ?? null)
    for (const path of closing) {
      if (!tabsRef.current.some((tab) => tab.path === path)) continue
      setTabs((current) => current.filter((tab) => tab.path !== path))
      setSplitPath((current) => current === path ? null : current)
      setActivePath((currentActive) => {
        if (currentActive !== path) return currentActive
        const remaining = visibleTabs(tabsRef.current).filter((tab) => tab.path !== path)
        return remaining[0]?.path ?? null
      })
    }
    const touched = new Set<string>()
    if (written.includes(RECOGNITION_MODEL_SYNC_PATH) && settingsRef.current.syncHandwritingModel && window.fanotes.readRecognitionModel) {
      const raw = await window.fanotes.readRecognitionModel().catch(() => null)
      const bundle = raw ? parseRecognitionBundle(raw) : null
      if (bundle) {
        await putHandwritingSamples(bundle.samples as Awaited<ReturnType<typeof getHandwritingSamples>>).catch(() => undefined)
        await putMathLayoutExamples(bundle.layouts as Awaited<ReturnType<typeof getMathLayoutExamples>>).catch(() => undefined)
        await putHandwritingLabels(bundle.labels as Awaited<ReturnType<typeof getImportedLabels>>).catch(() => undefined)
      }
    }
    // An archive holds the note's ink as well: its open board reloads with the text.
    const archiveTouched = new Set<string>()
    for (const path of written) {
      for (const tab of tabsRef.current) {
        if (tab.path === path || companionNotePath(tab.path, '.famd') === path) touched.add(tab.path)
      }
      if (/\.fanote$/iu.test(path)) for (const notePath of openNotesOf(path)) { touched.add(notePath); archiveTouched.add(notePath) }
    }
    for (const path of touched) {
      const famdPath = companionNotePath(path, '.famd')
      // Text typed meanwhile is not lost and does not hide the other device's edit: the tab merges both now.
      if (!await reloadCleanTab(path, archiveTouched.has(path) || written.includes(famdPath) || (isPdfNotePath(path) && written.includes(path)))) void checkTabPathRef.current?.(path)
    }
  }, [inkArrivals, leaveGoneNotes, pinStore, reloadCleanTab, refreshTree, syncPathNotes])

  /** A conflict resolution replaced an open note's files: its tab, statistics and drawing board take them from disk. */
  const reloadAfterConflict = useCallback(async ({ keep, pairs, written }: { keep: ConflictKeep; pairs: Array<{ path: string; copyPath: string }>; written: string[] }) => {
    const isOpen = (notePath: string) => tabsRef.current.some((tab) => tab.path === notePath)
    const stemOf = (path: string) => path.replace(/\.[^./]+$/u, '')
    let reopen: string | null = null
    const { count } = choicesRef.current
    for (const [index, pair] of pairs.entries()) {
      // The copy's file is gone (kept as the note, removed, or renamed): its tab must not stay on it, or its board would
      // save new ink into a file of that name again, beside the note. It was saved before the resolution.
      const holder = keep === 'both' ? (written[index] ?? pair.path) : pair.path
      for (const copyTab of syncPathNotes(pair.copyPath).map((entry) => entry.notePath).filter(isOpen)) {
        const destination = `${stemOf(holder)}${copyTab.slice(stemOf(copyTab).length)}`
        if (activePathRef.current === copyTab) reopen = destination
        tabsRef.current = tabsRef.current.filter((tab) => tab.path !== copyTab)
        setTabs((current) => current.filter((tab) => tab.path !== copyTab))
        if (splitPathRef.current === copyTab) splitPathRef.current = null
        setSplitPath((current) => (current === copyTab ? null : current))
        if (activePathRef.current === copyTab) {
          leaveSheet(copyTab, visibleTabs(tabsRef.current)[0]?.path ?? null, { gone: true })
          activePathRef.current = visibleTabs(tabsRef.current)[0]?.path ?? null
          setActivePath(activePathRef.current)
        }
      }
      // The chosen version replaced the note: its tab, statistics and board take it from disk.
      if (keep === 'copy') {
        for (const notePath of syncPathNotes(pair.path).map((entry) => entry.notePath).filter(isOpen)) await reloadCleanTab(notePath, true)
      }
    }
    if (reopen && choicesRef.current.count === count) await openNote(reopen)
  }, [openNote, reloadCleanTab, syncPathNotes])

  const openSharesRef = useRef<() => void>(() => undefined)
  const syncDepsRef = useRef({ isSyncPathBusy, syncPathNotes, applyRemoteChanges, pinStore, toast, conflictBusyReason, prepareConflictFiles, releaseConflictFiles, reloadAfterConflict, openConflicts: () => openSettings('conflicts') })
  syncDepsRef.current = { isSyncPathBusy, syncPathNotes, applyRemoteChanges, pinStore, toast, conflictBusyReason, prepareConflictFiles, releaseConflictFiles, reloadAfterConflict, openConflicts: () => openSettings('conflicts') }
  // Test-only: a check writes a file into the vault and reports it here, as the sync layer does when a change is applied
  // (the sync layer itself holds a change back while the note is busy). Does nothing unless the check set `__beautifyTest`.
  useEffect(() => {
    const hooks = window as unknown as { __beautifyTest?: unknown; __injectRemoteChange?: (change: { written: string[]; removed: string[] }) => void }
    hooks.__injectRemoteChange = (change) => { if (hooks.__beautifyTest) void syncDepsRef.current.applyRemoteChanges(change) }
    return () => { delete hooks.__injectRemoteChange }
  }, [])

  // Desktop: link shares carry PDF notes, handwriting pages and pictures (their files are uploaded once by hash).
  useEffect(() => {
    if (isWeb || window.fanotes?.platform === 'browser-preview') return undefined
    enableShareFiles()
    return () => registerShareFiles(null)
  }, [isWeb])

  // Editable link shares (desktop): bound notes follow the share live, also while they are not open.
  const publicShareDepsRef = useRef({ reloadCleanTab, noteOwnWrite, toast })
  publicShareDepsRef.current = { reloadCleanTab, noteOwnWrite, toast }
  const publicShareState = useSyncExternalStore(publicShareLive.subscribe, publicShareLive.getState)
  useEffect(() => {
    const sync = window.fanotes.sync
    if (!liveEnabled || !sync || !bootstrap?.vaultPath) return undefined
    void publicShareLive.attach({
      vaultId: () => sync.vaultId(),
      readState: (id) => sync.readState(id),
      writeState: (id, json) => sync.writeState(id, json),
      // A PDF note's text (its text marks) is the body of its .famd. A binding to something that is not a note
      // (a moved or renamed file) is left alone, never read.
      readFile: (path) => (isPdfNotePath(path)
        ? window.fanotes.readFile(companionNotePath(path, '.famd')).catch(() => null)
        : isTextNotePath(path) ? window.fanotes.readFile(path).catch(() => null) : Promise.resolve(null)),
      pickSource: async (path) => (window.fanotes.shareSource ? (await chooseShareSource(path, await window.fanotes.getTree()))?.source : undefined),
      writeFile: async (path, text, over) => {
        if (!isTextNotePath(path) && !isPdfNotePath(path)) return
        publicShareDepsRef.current.noteOwnWrite(path, stripFamdPayload(text))
        await window.fanotes.writeFile(isPdfNotePath(path) ? companionNotePath(path, '.famd') : path, text, { expect: [noteTextFingerprint(over)] })
      },
      onBusy: (error) => publicShareDepsRef.current.toast(error.message, 'info'),
      readPage: (path) => readSharedNotePage(path),
      writePage: (path, page) => writeSharedNotePage(path, page),
      isOpen: (path) => tabsRef.current.some((tab) => tab.path === path) && (activePathRef.current === path || splitPathRef.current === path),
      origin: () => resolveShareOrigin(),
      onWritten: (path) => {
        void publicShareDepsRef.current.reloadCleanTab(path, false)
        syncEngine.notifyLocalChange()
      },
      onStopped: (binding) => publicShareDepsRef.current.toast(uiFormat('Die Freigabe von „{p1}“ wurde beendet. Die Notiz bleibt bei dir.', 'The share of “{p1}” was stopped. You keep the note.', { p1: fileName(binding.vaultPath) }), 'info'),
      identity: () => shareIdentityFor(syncEngine.getState().account, settingsRef.current),
      legacyIdentity: () => legacyShareIdentity(settingsRef.current),
      authHeaders: () => syncEngine.authHeaders(),
    })
    return () => { publicShareLive.detach() }
  }, [liveEnabled, bootstrap?.vaultPath])

  useEffect(() => {
    if (!syncApi) return
    syncEngine.attach(syncApi, {
      platform: window.fanotes.platform,
      deviceName: () => settingsRef.current.syncDeviceName,
      automatic: () => settingsRef.current.syncAutomatic,
      vaultSync: () => settingsRef.current.syncVaultEnabled !== false,
      setVaultSync: (enabled) => { applySettingsRef.current({ ...settingsRef.current, syncVaultEnabled: enabled }) },
      excludedPrefixes: () => syncPrefixesFromSetting(settingsRef.current.syncExcludedFolders),
      includeRecognitionModel: () => settingsRef.current.syncHandwritingModel === true,
      includeHistory: () => settingsRef.current.syncNoteHistory === true,
      includeAttachments: () => settingsRef.current.syncAttachments !== false,
      isPathBusy: (path) => syncDepsRef.current.isSyncPathBusy(path),
      prepareConflict: (paths, options) => syncDepsRef.current.prepareConflictFiles(paths, options),
      releaseConflict: (paths) => syncDepsRef.current.releaseConflictFiles(paths),
      conflictBusy: (path) => syncDepsRef.current.conflictBusyReason(path),
      afterConflict: (change) => syncDepsRef.current.reloadAfterConflict(change),
      appVersion: () => APP_VERSION,
      // Desktop: keep the last synced version of each note so edits on two devices merge instead of clashing.
      onExternalRenames: (renames) => syncDepsRef.current.pinStore.renamed(renames),
      mergeBases: window.fanotes.platform !== 'web' && window.fanotes.platform !== 'browser-preview',
      onApplied: (change) => {
        void syncDepsRef.current.applyRemoteChanges(change)
        // Old-format files that arrive from another device are converted in place, silently, a few seconds later.
        fanoteMigration.noteApplied(change)
      },
      onNewConflicts: (groups) => syncDepsRef.current.toast(
        groups.length === 1
          ? uiFormat('„{p1}“ hat zwei Fassungen. Beide sind gesichert.', '“{p1}” has two versions. Both are kept.', { p1: groups[0].title })
          : uiFormat('{p1} Notizen haben zwei Fassungen. Alle sind gesichert.', '{p1} notes have two versions. All are kept.', { p1: String(groups.length) }),
        'info', { label: uiText('Vergleichen', 'Compare'), run: () => syncDepsRef.current.openConflicts() }),
      onNotice: (text) => syncDepsRef.current.toast(text, 'info', undefined, 'stay'),
      onSignedOut: (reason) => syncDepsRef.current.toast(reason, 'error'),
      onDiagnostic: createSyncDiagnostics({
        platform: window.fanotes.platform,
        appVersion: APP_VERSION,
        noteState: (path) => {
          if (syncDepsRef.current.isSyncPathBusy(path)) return 'editing'
          const notes = new Set(syncDepsRef.current.syncPathNotes(path).map((item) => item.notePath))
          return tabsRef.current.some((tab) => notes.has(tab.path)) ? 'open' : 'closed'
        },
      }),
    })
    if (window.fanotes.platform !== 'web' && window.fanotes.platform !== 'browser-preview') {
      // Shares between users (desktop): the push channel opens once the sync engine has an account.
      userShares.attach(syncApi, {
        isPathBusy: (path) => syncDepsRef.current.isSyncPathBusy(path),
        hasUnsaved: (path) => syncDepsRef.current.conflictBusyReason(path) !== null,
        archiveOf: (logicalPath) => { const archive = syncPathOfEntry(treeRef.current, logicalPath); return archive !== logicalPath ? archive : null },
        prepareFiles: async (paths) => { const result = await syncDepsRef.current.prepareConflictFiles(paths); if (result.failed.length) throw new Error('not packed') },
        onApplied: (change) => { void syncDepsRef.current.applyRemoteChanges(change) },
        formerTexts: async (path) => {
          const ink = /\.famd$/iu.test(path)
          const texts: string[] = []
          for (const candidate of ink ? [path, companionNotePath(path, '.md')] : [path]) {
            const snapshots = await window.fanotes.listNoteHistory?.(candidate).catch(() => []) ?? []
            for (const snapshot of snapshots.slice(0, 10)) {
              const kept = await window.fanotes.readNoteHistory?.(candidate, snapshot.id).catch(() => null)
              if (kept) texts.push(ink && candidate !== path ? kept.companion ?? '' : kept.content)
            }
          }
          return texts
        },
        onResting: (shares) => {
          const view = { label: uiText('Ansehen', 'View'), run: () => openSharesRef.current() }
          // Two different doubts: which vault a share belongs to, and which note was shared.
          const [notes, vaults] = [shares.filter((share) => share.unsent), shares.filter((share) => !share.unsent)]
          if (vaults.length) syncDepsRef.current.toast(vaults.length === 1
            ? uiFormat('Die Freigabe „{p1}“ ruht: FaNotes weiss nicht sicher, ob sie zu diesem Vault gehört. Deine Notizen bleiben, wie sie sind.', 'The share “{p1}” is paused: FaNotes is not sure whether it belongs to this vault. Your notes stay as they are.', { p1: vaults[0].name })
            : uiFormat('{p1} Freigaben ruhen: FaNotes weiss nicht sicher, ob sie zu diesem Vault gehören. Deine Notizen bleiben, wie sie sind.', '{p1} shares are paused: FaNotes is not sure whether they belong to this vault. Your notes stay as they are.', { p1: String(vaults.length) }), 'info', view, 'stay')
          if (notes.length) syncDepsRef.current.toast(notes.length === 1
            ? uiFormat('Die Freigabe „{p1}“ ruht: FaNotes weiss nicht sicher, ob „{p2}“ die Notiz ist, die du geteilt hast. Deine Notizen bleiben, wie sie sind.', 'The share “{p1}” is paused: FaNotes is not sure whether “{p2}” is the note you shared. Your notes stay as they are.', { p1: notes[0].name, p2: notes[0].unsent })
            : uiFormat('{p1} Freigaben ruhen: FaNotes weiss nicht sicher, welche Notizen du geteilt hast. Deine Notizen bleiben, wie sie sind.', '{p1} shares are paused: FaNotes is not sure which notes you shared. Your notes stay as they are.', { p1: String(notes.length) }), 'info', view, 'stay')
        },
        onIncoming: (share) => {
          const text = share.status === 'accepted'
            ? uiFormat('{p1} hat „{p2}“ mit dir geteilt. Es liegt unter „{p3}“.', '{p1} shared “{p2}” with you. It is under “{p3}”.', { p1: share.peer, p2: share.name, p3: SHARED_INBOX_FOLDER })
            : uiFormat('{p1} möchte „{p2}“ mit dir teilen. Nimm es in der Seitenleiste unter „{p3}“ an.', '{p1} wants to share “{p2}” with you. Accept it in the sidebar under “{p3}”.', { p1: share.peer, p2: share.name, p3: SHARED_INBOX_FOLDER })
          syncDepsRef.current.toast(text, 'info')
          try {
            if (typeof Notification !== 'undefined' && !document.hasFocus()) {
              const show = () => { new Notification('FaNotes', { body: text }) }
              if (Notification.permission === 'granted') show()
              else if (Notification.permission !== 'denied') void Notification.requestPermission().then((permission) => { if (permission === 'granted') show() })
            }
          } catch { /* notifications are optional */ }
        },
        onGone: (share, why, kept) => kept.length ? syncDepsRef.current.toast(uiFormat('Die Freigabe „{p1}“ von {p2} ist beendet. Was du geändert hast und noch nicht gesendet war, bleibt auf diesem Gerät: {p3}', 'The share “{p1}” from {p2} has ended. What you changed and was not sent yet stays on this device: {p3}', { p1: share.name, p2: share.peer, p3: kept.length > 3 ? `${kept.slice(0, 3).join(', ')} … (${kept.length})` : kept.join(', ') }), 'info')
          : syncDepsRef.current.toast(why === 'revoked' && share.vault === 'here' ? `${share.peer} hat die Freigabe „${share.name}“ beendet. Die Kopie wurde entfernt.` : `Die Freigabe „${share.name}“ von ${share.peer} ist beendet.`, 'info'),
        onDeclined: (share) => syncDepsRef.current.toast(uiFormat('{p1} hat deine Freigabe „{p2}“ abgelehnt.', '{p1} declined your share “{p2}”.', { p1: share.peer, p2: share.name }), 'info'),
      })
      userShares.start()
    }
    // Sync never delays startup: the first cycle runs once the notes are on screen.
    let cancelled = false
    const timer = window.setTimeout(() => { if (!cancelled) void syncEngine.start() }, 2500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      syncEngine.dispose()
    }
  }, [syncApi])

  useEffect(() => {
    if (!settings.syncHandwritingModel || !window.fanotes.writeRecognitionModel) return
    let cancelled = false
    const publish = async () => {
      const [samples, layouts, labels, previousRaw] = await Promise.all([
        getHandwritingSamples(),
        getMathLayoutExamples(),
        getImportedLabels(),
        window.fanotes.readRecognitionModel?.() ?? Promise.resolve(null),
      ])
      if (cancelled) return
      const previous = typeof previousRaw === 'string' ? parseRecognitionBundle(previousRaw) : null
      const bundle = {
        ...(previous ?? emptyRecognitionBundle()),
        samples,
        layouts,
        labels,
        exportedAt: new Date().toISOString(),
      }
      await window.fanotes.writeRecognitionModel?.(serializeRecognitionBundle(bundle))
      syncEngine.notifyLocalChange()
    }
    void publish().catch(() => undefined)
    return () => { cancelled = true }
  }, [settings.syncHandwritingModel])

  const cycleTabs = useCallback((direction: 1 | -1) => {
    const currentTabs = visibleTabs(tabsRef.current)
    if (currentTabs.length < 2) return
    const currentIndex = Math.max(0, currentTabs.findIndex((tab) => tab.path === activePathRef.current))
    const nextIndex = (currentIndex + direction + currentTabs.length) % currentTabs.length
    markNoteOpenOrigin('tab', currentTabs[nextIndex].path)
    void openNote(currentTabs[nextIndex].path)
  }, [openNote])

  /** Ctrl+1 … Ctrl+9 */
  const openTabByDigit = useCallback((digit: number) => {
    const shown = visibleTabs(tabsRef.current)
    const index = tabIndexForDigit(digit, shown.length)
    if (index === null) return
    markNoteOpenOrigin('tab', shown[index].path)
    void openNote(shown[index].path)
  }, [openNote])

  /**
   * Several notes one after the other (tabs brought back, files from the file manager). Once the user chose another note the
   * rest only get their tabs: none of them comes over that one. False then.
   */
  const openInTurn = useCallback(async (paths: readonly string[]) => {
    const session = vaultSessionGenerationRef.current
    let since = choicesRef.current.count
    const free = () => choicesRef.current.count === since
    for (const path of paths) {
      if (free()) {
        const opening = openNoteRef.current(path)
        since = choicesRef.current.count
        if (await opening.catch(() => false) || free()) continue
      }
      if (session !== vaultSessionGenerationRef.current) return false
      await openMade(path, since)
    }
    return free()
  }, [openMade])

  /** Ctrl+Shift+T: the most recently closed tab that still exists. */
  const reopenClosedTab = useCallback(async () => {
    const existing = new Set(collectNotePaths(treeRef.current))
    const batch = closedBatchRef.current
    if (batch.length > 1 && closedTabsRef.current[0] === batch[0]) {
      closedBatchRef.current = []
      closedTabsRef.current = closedTabsRef.current.filter((entry) => !batch.includes(entry))
      const restorable = batch.filter((path) => existing.has(path) && !tabsRef.current.some((tab) => tab.path === path))
      if (restorable.length) {
        if (await openInTurn(restorable)) await openNote(restorable[0])
        return
      }
    }
    while (closedTabsRef.current.length) {
      const [path, ...rest] = closedTabsRef.current
      closedTabsRef.current = rest
      if (existing.has(path) && !visibleTabs(tabsRef.current).some((tab) => tab.path === path)) {
        await openNote(path)
        return
      }
    }
    toast('Kein kürzlich geschlossener Tab.', 'info')
  }, [openInTurn, openNote, toast])

  const closeTabsOf = useCallback(async (anchor: string, scope: 'others' | 'right') => {
    for (const path of tabsToClose(visibleTabs(tabsRef.current), anchor, scope)) await closeTab(path)
  }, [closeTab])

  /** Closes every unpinned tab. Each one is flushed and saved by closeTab, so no edit is lost. */
  const closeAllTabs = useCallback(async () => {
    const current = visibleTabs(tabsRef.current)
    const targets = current.filter((tab) => !tab.pinned).map((tab) => tab.path)
    if (!targets.length) return
    const active = activePathRef.current
    // The active tab goes last so focus does not hop through neighbours that are about to close too.
    const sequence = [...targets.filter((path) => path !== active), ...targets.filter((path) => path === active)]
    // closeTab records every tab it really closed on the stack; a failed save leaves the tab (and the stack) alone.
    closedTabsRef.current = closedTabsRef.current.filter((entry) => !targets.includes(entry))
    for (const path of sequence) await closeTab(path)
    const closed = targets.filter((path) => closedTabsRef.current.includes(path))
    if (!closed.length) return
    // Leftmost tab on top: repeated Ctrl+Shift+T brings the tabs back in their old order.
    closedBatchRef.current = closed
    closedTabsRef.current = [...closed, ...closedTabsRef.current.filter((entry) => !closed.includes(entry))].slice(0, Math.max(CLOSED_TABS_LIMIT, closed.length))
  }, [closeTab])

  const togglePinTab = useCallback((path: string) => {
    setTabs((current) => togglePinnedTab(current, path))
  }, [])

  const moveTab = useCallback((fromPath: string, toPath: string | null, side: 'before' | 'after') => {
    setTabs((current) => {
      if (toPath === null) return reorderTabs(current, fromPath, null)
      if (side === 'before') return reorderTabs(current, fromPath, toPath)
      const toIndex = current.findIndex((tab) => tab.path === toPath)
      const after = current[toIndex + 1]
      return reorderTabs(current, fromPath, after && after.path !== fromPath ? after.path : after ? toPath : null)
    })
  }, [])

  const navigateHistory = useCallback(async (direction: -1 | 1) => {
    const exists = (path: string) => tabsRef.current.some((tab) => tab.path === path) || collectNotePaths(treeRef.current).includes(path)
    const before = noteHistoryRef.current
    const step = stepNoteHistory(before, direction, exists)
    if (!step.path || step.path === activePathRef.current) return
    // Point the history at the target first: the visit effect then sees the
    // active note already at the cursor and records nothing new.
    noteHistoryRef.current = step.history
    setNoteHistory(step.history)
    // Not over a newer step.
    if (!await openNote(step.path) && noteHistoryRef.current === step.history) {
      noteHistoryRef.current = before
      setNoteHistory(before)
    }
  }, [openNote])

  const swapSplitPanes = useCallback(async () => {
    const split = splitPathRef.current
    const active = activePathRef.current
    if (!split || !active || split === active) return
    // openNote swaps the panes itself when the split note is activated.
    await openNote(split)
  }, [openNote])

  const toggleSplitOrientation = useCallback(() => {
    setSplitLayout((current) => ({ ...current, orientation: current.orientation === 'columns' ? 'rows' : 'columns' }))
  }, [])

  const createStory = useCallback(async (parent?: string) => {
    const { storyHost, createProject } = await import('./writing/storage')
    const { writerId } = await import('./writing/model/ids')
    const host = storyHost()
    if (!host) {
      toast('Geschichten gibt es in dieser Version nicht.', 'error')
      return
    }
    try {
      const english = getUiLanguage() === 'en'
      const path = await createProject(host, parent ?? '', { title: english ? 'New story' : 'Neue Geschichte', language: english ? 'en-US' : 'de', size: 'A5', deviceId: writerId() })
      await refreshTree()
      syncEngine.notifyLocalChange()
      setWritingPath(path)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Die Geschichte konnte nicht angelegt werden.', 'error')
    }
  }, [refreshTree, toast])

  /** Folder an imported story goes into; undefined while the import dialog is closed. */
  const [storyImportParent, setStoryImportParent] = useState<string | undefined>(undefined)
  const importStoryFile = useCallback(async (story: import('./writing/import/build').ImportedStory) => {
    const { storyHost, saveImportedProject } = await import('./writing/storage')
    const host = storyHost()
    if (!host) throw new Error('Geschichten gibt es in dieser Version nicht.')
    const path = await saveImportedProject(host, storyImportParent ?? '', story)
    setStoryImportParent(undefined)
    await refreshTree()
    syncEngine.notifyLocalChange()
    setWritingPath(path)
  }, [refreshTree, storyImportParent])

  /** Where a new note without a folder of its own goes: the default folder when it is there, else the main folder. */
  const defaultFolderIn = (entries: VaultEntry[]) => {
    const folder = normalizePath(settingsRef.current.defaultFolder ?? '')
    return folder && folderPaths(entries).has(folder) ? { folder, missing: '' } : { folder: undefined, missing: folder }
  }
  /** Says once per session that the default folder is gone: a note that lies elsewhere than set is not found again. */
  const missingFolderToldRef = useRef('')
  const tellMissingFolder = useCallback((folder: string) => {
    if (!folder || missingFolderToldRef.current === folder) return
    missingFolderToldRef.current = folder
    toast(uiFormat('Den Standardordner „{p1}“ gibt es nicht. Die Notiz liegt im Hauptordner.', 'The default folder “{p1}” does not exist. The note is in the main folder.', { p1: folder }), 'info', { label: uiText('Einstellung öffnen', 'Open setting'), run: () => openSettingsRef.current?.('files', 'settings-files') })
  }, [toast])

  /** The note at `path` was just made or named: the person goes on writing at the end of its text (lib/editorHandoff). */
  const writeInNewNote = useCallback((path: string) => {
    const attempt = () => {
      if (!newNoteWaits()) return
      const main = activePathRef.current === path
      // Pages, a PDF and the pen tools take no text, and another note may have been opened meanwhile.
      if ((!main && splitPathRef.current !== path) || isPdfNotePath(path) || drawingOpenRef.current) { noNewNote(); return }
      const editor = main ? editorRef.current : splitEditorRef.current
      const shown = editor?.getText()
      const text = pendingWrites.current.get(path) ?? tabsRef.current.find((tab) => tab.path === path)?.content
      // Only once the heading has the new name: a change of the text from outside must not meet what is being typed.
      if (editor && typeof shown === 'string' && text !== undefined && sameNoteText(shown, text) && editor.continueAtEnd(path, takeNewNoteTyping)) return
      window.setTimeout(attempt, 16)
    }
    attempt()
  }, [])

  const makeNote = useCallback(async (parent?: string, startRename = false) => {
    const since = madeLastRef.current = ++choicesRef.current.count
    const session = vaultSessionGenerationRef.current
    vaultStructureRevisionRef.current += 1
    const home = parent === undefined ? defaultFolderIn(tree) : null
    const requestedParent = home?.folder ?? normalizePath(parent ?? '')
    const targetParent = requestedParent && folderPaths(tree).has(requestedParent)
      ? requestedParent
      : undefined
    let result: CreateResult
    try {
      result = await window.fanotes.createNote(targetParent)
    } catch (error) {
      if (session !== vaultSessionGenerationRef.current) return
      // A folder can disappear between the tree snapshot and the write (for
      // example through NAS sync). Retry only the actual creation at the vault
      // root; never create a duplicate merely because the later UI refresh or
      // editor opening failed.
      if (targetParent) {
        try {
          result = await window.fanotes.createNote()
        } catch (fallbackError) {
          if (session === vaultSessionGenerationRef.current) {
            toast(fallbackError instanceof Error ? fallbackError.message : 'Notiz konnte nicht erstellt werden.', 'error')
          }
          return
        }
      } else {
        toast(error instanceof Error ? error.message : 'Notiz konnte nicht erstellt werden.', 'error')
        return
      }
    }
    if (session !== vaultSessionGenerationRef.current) return
    vaultStructureRevisionRef.current += 1
    try {
      await refreshTree()
    } catch (error) {
      // The note already exists at this point. Opening it directly keeps the
      // editor usable even if a slow/remounted vault cannot refresh its full
      // tree in the same moment.
      console.warn('FaNotes-Dateibaum konnte nach dem Erstellen nicht aktualisiert werden:', error)
    }
    if (session !== vaultSessionGenerationRef.current) return
    try {
      if (choicesRef.current.count !== since) {
        // Another note was chosen meanwhile: what was typed for this one goes into neither. Made after this one: it is that one's.
        if (madeLastRef.current === since) noNewNote()
        await openMade(result.relativePath, since)
        toast('Neue Notiz erstellt.', 'success')
        return true
      }
      freshNoteRef.current = { path: result.relativePath, stem: stripExtension(fileName(result.relativePath)) }
      // An active tag filter hides the new note, and with it the field for its name.
      if (startRename) clearTagFilter()
      else newNoteIs(result.relativePath)
      // The title is selected: what is typed first replaces it (it stood before the "#" and broke the heading).
      if (!startRename) rememberNoteCaret(result.relativePath, { anchor: 2, head: 2 + freshNoteRef.current.stem.length })
      await openNote(result.relativePath)
      if (startRename) setRenameRequest({ path: result.relativePath, token: Date.now() })
      toast('Neue Notiz erstellt.', 'success')
      tellMissingFolder(home?.missing ?? '')
      return true
    } catch (error) {
      toast(
        `Die Notiz wurde erstellt, konnte aber nicht geöffnet werden: ${error instanceof Error ? error.message : 'Unbekannter Fehler'}`,
        'error',
      )
    }
  }, [clearTagFilter, openNote, refreshTree, tellMissingFolder, toast, tree])
  const createNote = useCallback(async (parent?: string, startRename = false) => {
    // What is typed from now on is the name or the title of the new note, not text of the one on the screen.
    if (startRename || !drawingOpenRef.current) holdTypingForNewNote()
    if (!await makeNote(parent, startRename).catch((error) => { noNewNote(); throw error })) noNewNote()
  }, [makeNote])

  const copyPlainText = useCallback(async (value: string, success: string) => {
    try {
      if (navigator.clipboard?.writeText && window.isSecureContext) {
        await navigator.clipboard.writeText(value)
        toast(success, 'success')
        return
      }
    } catch {
      // Some browsers reject the async clipboard API even after a click.
    }
    try {
      const area = document.createElement('textarea')
      area.value = value
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.append(area)
      area.select()
      const copied = document.execCommand('copy')
      area.remove()
      if (!copied) throw new Error('copy failed')
      toast(success, 'success')
    } catch {
      toast('Kopieren wurde vom Browser blockiert.', 'error')
    }
  }, [toast])

  /** A file outside the vault has no FaNotes data: vault-only actions say so and point to "In FaNotes übernehmen" instead of failing. */
  const refuseOutsideNote = useCallback((path: string | null | undefined, what: string): boolean => {
    if (!path || !isExternalNotePath(path)) return false
    toast(what, 'info')
    return true
  }, [toast])

  const copyWikiLink = useCallback((path: string) => {
    if (refuseOutsideNote(path, 'Wiki-Links gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    void copyPlainText(wikiLinkForNote(path), 'Wiki-Link kopiert.')
  }, [copyPlainText, refuseOutsideNote, toast])

  const copyPdfPageLink = useCallback((path: string, page: number) => {
    const pageWord = getUiLocale().startsWith('de') ? 'S.' : 'p.'
    void copyPlainText(pdfPageLinkMarkdown(path, page, pageWord), 'Link zur Seite kopiert.')
  }, [copyPlainText])

  /** Follows a link of a note, a text box or a PDF: web address, note, PDF page or heading. */
  const openHyperlink = useCallback(async (href: string, sourcePath: string) => {
    const link = parseHyperlink(href)
    const failed = () => toast('Der Link konnte nicht geöffnet werden.', 'error')
    if (!link) { failed(); return }
    if (link.kind === 'external') {
      await window.fanotes.openExternal(link.url).catch(failed)
      return
    }
    let path: string | null
    if (isExternalNotePath(sourcePath)) {
      // A relative link in a file outside the vault: only another Markdown file next to it (checked and registered by the main process).
      const asked = /\.(?:md|markdown)$/iu.test(link.target) ? link.target : `${link.target}.md`
      path = await window.fanotes.externalFile?.resolveLink(sourcePath, asked).catch(() => '') || null
    } else {
      path = resolveNoteLinkPath(link.target, link.anchor, sourcePath, treeRef.current)
    }
    if (!path) { toast('Die verlinkte Notiz wurde nicht gefunden.', 'error'); return }
    // A note that is already on screen stays in its column, so a script beside the notes only turns its page.
    const onScreen = path === activePathRef.current || path === splitPathRef.current
    if (!onScreen && !await openNote(path)) return
    if (!link.anchor) return
    if (isPdfNotePath(path)) {
      const page = pageFromAnchor(link.anchor)
      if (!page) return
      const { requestPdfReveal } = await import('./lib/docSearch/reveal')
      requestPdfReveal(path, page, '')
      return
    }
    const session = vaultSessionGenerationRef.current
    // The editor of a note that just opened mounts a moment later.
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (session !== vaultSessionGenerationRef.current) return
      const editor = path === splitPathRef.current && path !== activePathRef.current ? splitEditorRef.current : editorRef.current
      const text = editor?.getText()
      if (editor && typeof text === 'string' && (onScreen || text === tabsRef.current.find((tab) => tab.path === path)?.content)) {
        const line = headingLineForAnchor(text, link.anchor)
        if (!line) return
        // The first pan works with estimated line heights; the later ones land on the rendered line.
        for (const wait of [0, 120, 400]) {
          if (wait) await new Promise((resolve) => window.setTimeout(resolve, wait))
          if (session !== vaultSessionGenerationRef.current) return
          if (activePathRef.current !== path && splitPathRef.current !== path) return
          editor.showLine(line)
        }
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 100))
    }
  }, [openNote, toast])

  // Notes and PDFs in windows of their own (lib/useNotePopouts.ts).
  const popouts = useNotePopouts({
    tabs, tabsRef, setTabs, activePath, splitPath, holds: tabHolds, holdsRef: tabHoldsRef, settings, paperByPath: notePaperByPath,
    vaultSession: () => vaultSessionGenerationRef.current,
    readTab: readNoteTab, openNote, closeTab, write: updateContentFor, save: saveContent, openLink: openHyperlink, toast,
    currentText: (path) => {
      if (path === splitPathRef.current) splitEditorRef.current?.flushChanges()
      return noteContentFlushed(path)
    },
    localPath: (path) => localNotePath(treeRef.current, path),
    resolveLink: (href, source) => {
      const link = parseHyperlink(href)
      const path = link?.kind === 'note' && !isExternalNotePath(source) ? resolveNoteLinkPath(link.target, link.anchor, source, treeRef.current) : null
      return link?.kind === 'note' && path ? { path, anchor: link.anchor } : null
    },
  })
  popoutsRef.current = popouts
  const popOutActive = () => { const path = commandNotePath(); if (path) void popouts.popOut(path) }
  const popOutActiveRef = useRef(popOutActive)
  popOutActiveRef.current = popOutActive

  const insertStamp = useCallback((withTime: boolean) => {
    const path = commandNotePath()
    const tab = path ? tabsRef.current.find((item) => item.path === path) : null
    if (!path || !tab || tab.kind === 'pdf' || isPdfNotePath(path)) {
      toast('Öffne eine Notiz, um das Datum einzufügen.', 'info')
      return
    }
    if (drawingOpenRef.current && focusedPaneRef.current === commandPane()) {
      toast('Wechsle zur Tastatur, um das Datum in den Text zu setzen.', 'info')
      return
    }
    const editor = focusedNoteTextFieldEditor() ?? commandEditor()
    const stamp = formatNoteStamp(settingsRef.current.dateFormat || 'YYYY-MM-DD', new Date(), withTime)
    const text = editor?.getText()
    const selection = editor?.getSelection()
    const before = text && selection ? text.slice(0, selection.from) : ''
    const inserted = editor?.insertText(stampToInsert(before, stamp), 'cursor') ?? false
    if (!inserted) toast('Das Datum konnte nicht eingefügt werden.', 'error')
  }, [toast])

  /** One-step flashcard from the editor selection: "Term: definition" or a fill-in-the-blank card. */
  const addCardFromSelection = useCallback((kind: 'pair' | 'cloze') => {
    const path = commandNotePath()
    const editor = commandEditor()
    if (!path || isPdfNotePath(path) || !editor) {
      toast('Öffne eine Notiz und markiere Text für die Karteikarte.', 'info')
      return
    }
    editor.flushChanges()
    const text = editor.getText()
    const selection = editor.getSelection()
    if (!selection || selection.to <= selection.from || text == null) {
      toast('Markiere zuerst Text für die Karteikarte.', 'info')
      return
    }
    const card = kind === 'cloze' ? clozeFromSelection(text, selection.from, selection.to) : splitTermDefinition(selection.text)
    if (!card) {
      toast(kind === 'cloze' ? 'Markiere ein Wort oder eine Wendung innerhalb eines Satzes.' : 'Markiere „Begriff: Definition“ oder nutze die Lückenkarte.', 'info')
      return
    }
    updateContentFor(path, appendQuestionCard(text, card.front, card.back))
    toast('Karteikarte angelegt.', 'success')
  }, [toast, updateContentFor])

  const toggleTask = useCallback(() => {
    const path = commandNotePath()
    if (!path || isPdfNotePath(path)) {
      toast('Öffne eine Notiz, um die Aufgabe umzuschalten.', 'info')
      return
    }
    if (drawingOpenRef.current && focusedPaneRef.current === commandPane()) {
      toast('Wechsle zur Tastatur, um Text einzufügen.', 'info')
      return
    }
    if (!(focusedNoteTextFieldEditor() ?? commandEditor())?.toggleTasks()) toast('Wechsle zur Tastatur, um Text einzufügen.', 'info')
  }, [toast])

  /**
   * A second note with the same text. Handwriting gets its own drawing, and
   * each worksheet is copied so answers on the original stay put.
   */
  const duplicateNote = useCallback(async (path: string) => {
    const since = ++choicesRef.current.count
    if (refuseOutsideNote(path, 'Duplizieren gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    if (!path || isPdfNotePath(path)) {
      toast('Eine PDF-Notiz bleibt die Datei selbst.', 'info')
      return
    }
    if (activePathRef.current === path || splitPathRef.current === path) {
      if (activePathRef.current === path) editorRef.current?.flushChanges()
      if (splitPathRef.current === path) splitEditorRef.current?.flushChanges()
      if (activePathRef.current === path && !await flushDocumentLayers()) return
    }
    const openTab = tabsRef.current.find((item) => item.path === path)
    const pending = pendingWrites.current.get(path)
    const dirty = pending ?? (openTab && openTab.content !== openTab.savedContent ? openTab.content : null)
    if (dirty !== null && !await saveContent(path, dirty)) return

    const session = vaultSessionGenerationRef.current
    let createdPath: string | null = null
    const clonedWorksheetIds: string[] = []
    try {
      const sourceTab = tabsRef.current.find((item) => item.path === path)
      const sourceMarkdown = stripFamdPayload(sourceTab?.content ?? await window.fanotes.readFile(path))
      // A damaged `.famd` goes along byte for byte once the duplicate is written. The web app has the strokes beside it. Beside one
      // of a later version the asking refuses; of two notes of the name the other one is duplicated, without that file.
      const damaged = ['damaged', 'newer'].includes((await window.fanotes.famdOwner?.(path, 'duplicate'))?.outcome ?? '')
      const ink = damaged && !isWeb ? null : await readNoteInk(path, sourceMarkdown)
      const links = damaged ? [] : window.fanotes.readNoteLinks ? await window.fanotes.readNoteLinks(path) : []
      const paper = !damaged && window.fanotes.readNotePaperStyle ? await window.fanotes.readNotePaperStyle(path) : null
      const parent = parentPath(path)
      const stem = duplicatePreferredStem(fileName(path), translateUiText('Kopie'))
      vaultStructureRevisionRef.current += 1
      let created: CreateResult
      try {
        created = await window.fanotes.createNote(parent || undefined, stem)
      } catch {
        created = await window.fanotes.createNote(undefined, stem)
      }
      if (session !== vaultSessionGenerationRef.current) return
      createdPath = created.relativePath

      let markdown = withoutInkMarker(sourceMarkdown)
      let worksheetSkipped = false
      const idMap = new Map<string, string>()
      const importFromData = window.fanotes.importWorksheetFromData
      for (const worksheetId of worksheetIdsIn(sourceMarkdown)) {
        if (!importFromData) {
          markdown = withoutWorksheetMarker(markdown, worksheetId)
          worksheetSkipped = true
          continue
        }
        try {
          const original = await window.fanotes.readWorksheet(worksheetId)
          const extension = original.sourceRelativePath.split('.').pop()?.toLocaleLowerCase('en-US') || 'png'
          const bytes = await window.fanotes.readAssetBytes(original.sourceRelativePath)
          const createdWorksheet = await importFromData({
            name: `Kopie.${extension === 'jpeg' ? 'jpg' : extension}`,
            mimeType: original.mimeType,
            bytes,
          })
          const saved = await window.fanotes.saveWorksheet(clonedWorksheetDocument(createdWorksheet, original))
          clonedWorksheetIds.push(saved.id)
          idMap.set(worksheetId, saved.id)
        } catch {
          markdown = withoutWorksheetMarker(markdown, worksheetId)
          worksheetSkipped = true
        }
      }
      markdown = retargetWorksheetMarkers(markdown, idMap)

      let inkCopied = false
      if (ink?.drawingJson) {
        try {
          const drawingJson = inkJsonForRewrite(ink)
          const asset = await window.fanotes.saveDrawing({
            title: drawingTitleFromJson(drawingJson, ink.title || stem),
            drawingJson,
            noteRelativePath: created.relativePath,
          })
          markdown = withInkMarker(markdown, asset.id)
          inkCopied = true
        } catch {
          inkCopied = false
        }
      }
      await window.fanotes.writeFile(created.relativePath, markdown)
      if (links.length && window.fanotes.writeNoteLinks) {
        await window.fanotes.writeNoteLinks(created.relativePath, links.map((link) => ({
          ...link,
          id: newNoteLinkId(),
          sourcePath: created.relativePath,
        }))).catch(() => undefined)
      }
      let textFields: NoteTextField[] = []
      if (damaged) await window.fanotes.famdOwner!(path, 'duplicate', created.relativePath)
      else if (path === activePathRef.current) {
        await flushNoteTextFieldsRef.current()
        textFields = noteTextFieldsRef.current
      } else if (window.fanotes.readNoteCompanion) {
        const companion = await window.fanotes.readNoteCompanion(path).catch(() => null)
        textFields = parseNoteTextFields(companion?.textFields)
      }
      if (textFields.length && window.fanotes.writeNoteTextFields) {
        await window.fanotes.writeNoteTextFields(created.relativePath, textFields.map((field) => ({
          ...field,
          id: newNoteTextFieldId(),
        }))).catch(() => undefined)
      }
      if (paper && window.fanotes.setNotePaperStyle) {
        await window.fanotes.setNotePaperStyle(created.relativePath, paper).catch(() => undefined)
      }
      if (session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      try {
        await refreshTree()
      } catch (error) {
        console.warn('FaNotes-Dateibaum konnte nach dem Duplizieren nicht aktualisiert werden:', error)
      }
      if (session !== vaultSessionGenerationRef.current) return
      createdPath = null
      const opened = await openMade(created.relativePath, since)
      if (!opened && choicesRef.current.count === since + 1) {
        toast('Die Notiz wurde dupliziert, konnte aber nicht geöffnet werden.', 'info')
        return
      }
      if (worksheetSkipped || (ink?.drawingJson && !inkCopied)) toast('Notiz dupliziert. Handschrift oder ein Arbeitsblatt ließ sich nicht mitkopieren.', 'info')
      else toast('Notiz dupliziert.', 'success')
    } catch (error) {
      for (const worksheetId of clonedWorksheetIds) {
        await window.fanotes.deleteWorksheet(worksheetId).catch(() => undefined)
      }
      if (createdPath) {
        const leftover = createdPath
        // The delete goes to the server only when the entry is certainly gone (an unreachable drive may still hold it).
        const left = await syncEngine.beginLeaving(leftover)
        try {
          if (await trashLeftover(leftover, window.fanotes, () => session === vaultSessionGenerationRef.current)) syncEngine.markGone(leftover, await filesGoneWith(leftover))
        } finally { left() }
      }
      if (session === vaultSessionGenerationRef.current) {
        toast(error instanceof Error ? error.message : 'Notiz konnte nicht dupliziert werden.', 'error')
      }
    }
  }, [flushDocumentLayers, openNote, refreshTree, saveContent, toast])

  /**
   * Fold the boxes now on disk (`stored`) into the open note, box by box.
   * `known` is the disk state this window compared against: what it sent
   * for a write, or the state it saw last for a plain re-read. Boxes another
   * window, device or share editor added or changed come in. What this window
   * changed since `known` stays, and so does a box that was rejected because
   * it lost against a newer edit or a later delete only if it changed again.
   */
  const absorbStoredTextFields = useCallback((path: string, known: readonly NoteTextField[], stored: readonly NoteTextField[], session: number) => {
    if (session !== textFieldSessionRef.current) {
      // The note was closed and opened again meanwhile. The new copy may have read the disk before this
      // write landed, so read once more when the queue gets to it.
      if (textFieldSavePathRef.current === path) refreshNoteTextFieldsRef.current()
      return
    }
    if (textFieldSavePathRef.current !== path) {
      textFieldBasesRef.current.set(path, [...stored])
      return
    }
    // The stored boxes could not be read when the note was opened: what a closing browser tab kept comes back now.
    const rescue = textFieldBasesRef.current.has(path) ? null : foldNoteTextFieldRescue(path, stored)
    // Places that are only on screen (HeldPlaces) are no change made here: the boxes are compared where the file has them.
    const held = heldFieldPlacesRef.current
    const shown = noteTextFieldsRef.current
    const live = held ? takeNoteTextFieldPlaces(shown, known) : shown
    let merged = parseNoteTextFields(mergeNoteTextFields(known, live, stored))
    textFieldBasesRef.current.set(path, noteTextFieldsKnown(known, merged, stored))
    if (rescue) {
      merged = parseNoteTextFields(mergeNoteTextFields(stored, merged, rescue.fields))
      textFieldBasesRef.current.set(path, rescue.known)
    }
    if (!noteTextFieldsEqual(merged, live)) {
      if (held) merged = [...held.placeFields(merged)]
      noteTextFieldsRef.current = merged
      setNoteTextFields(merged)
    }
    if (!rescue) return
    textFieldDirtyRef.current = true
    void flushNoteTextFieldsRef.current()
  }, [])

  /**
   * Writes the open note's boxes. The caller waits until this write and every
   * earlier one has finished, so `true` means the boxes are on disk.
   * Only what changed since the last read or write is sent, and the main
   * process merges it into the boxes stored right now. Another window's boxes
   * therefore survive, and they come back in the result.
   */
  /** `closing`: the page is going away, so the save must not wait behind a queued re-read. */
  const flushNoteTextFields = useCallback((closing = false): Promise<boolean> => {
    // The box being edited holds keys the app has not seen yet (its editor reports a moment after typing).
    flushNoteTextFieldEditors()
    if (textFieldTimerRef.current !== null) {
      window.clearTimeout(textFieldTimerRef.current)
      textFieldTimerRef.current = null
    }
    const from = textFieldSavePathRef.current
    if (!from || !textFieldDirtyRef.current) {
      return textFieldQueueRef.current.writes() > 0 ? textFieldQueueRef.current.drained() : Promise.resolve(true)
    }
    const api = window.fanotes
    if (typeof api.mergeNoteTextFields !== 'function' && typeof api.writeNoteTextFields !== 'function') {
      textFieldDirtyRef.current = false
      return Promise.resolve(true)
    }
    // Boxes are written as they stand on screen: a page grown only there is saved with them.
    savePageOfHeldPlaces(heldFieldPlacesRef)
    // Captured now: the open note and its boxes are swapped as soon as another note opens.
    const captured = noteTextFieldsRef.current
    const session = textFieldSessionRef.current
    const turn = noteMoveTurn()
    textFieldDirtyRef.current = false
    const job = async () => {
      // Renamed since: the boxes are the note's, not the old name's.
      let path = notePathNow(from, turn) ?? from
      try {
        // Not known (its companion could not be read): only boxes made here are sent, none counts as deleted.
        const known = textFieldBasesRef.current.get(path)
        const base = known ?? []
        // A re-read queued before this save may have brought in boxes that are in `base` but not in `captured`:
        // they would count as deleted here. While the note is open, its boxes as they are now are the right ones.
        const fields = session === textFieldSessionRef.current && textFieldSavePathRef.current === path ? noteTextFieldsRef.current : captured
        const persist = persistableNoteTextFields(fields, base)
        let stored: NoteTextField[]
        if (typeof api.mergeNoteTextFields === 'function') {
          const ops = diffNoteTextFields(base, persist, Date.now())
          if (!ops.upserts.length && !ops.deletes.length) return true
          const result = await writeNoteInk(from, turn, (now) => { path = now; return api.mergeNoteTextFields!(now, ops) })
          stored = Array.isArray(result) ? parseNoteTextFields(result) : persist
        } else {
          stored = parseNoteTextFields(await writeNoteInk(from, turn, (now) => { path = now; return api.writeNoteTextFields!(now, persist) }))
        }
        absorbStoredTextFields(path, persist, stored, session)
        // This window's boxes are on disk now, with anything a closed tab had kept (folded in when `known` was read).
        if (known) clearNoteTextFieldRescue(path)
        pushEditableShare(path, { textFields: publicShareTextFields(stored) })
        return true
      } catch (error) {
        if (textFieldSavePathRef.current === path && textFieldSessionRef.current === session) textFieldDirtyRef.current = true
        toast(error instanceof Error ? error.message : 'Das Textfeld konnte nicht gespeichert werden.', 'error')
        return false
      }
    }
    // Only re-reads may be queued ahead of a closing save; a running save keeps its order.
    return closing && textFieldQueueRef.current.writes() === 0 ? job() : textFieldQueueRef.current.run(job)
  }, [absorbStoredTextFields, pushEditableShare, toast])
  flushNoteTextFieldsRef.current = flushNoteTextFields

  /** Reads the boxes on disk again, so another window's or device's boxes show up without a local edit. True once they were read. */
  const refreshNoteTextFields = useCallback(async (): Promise<boolean> => {
    const path = textFieldSavePathRef.current
    const api = window.fanotes
    if (!path || path !== activePathRef.current || typeof api.mergeNoteTextFields !== 'function') return false
    let read = false
    const session = textFieldSessionRef.current
    await textFieldQueueRef.current.run(async () => {
      try {
        if (session !== textFieldSessionRef.current) return true
        const result = await api.mergeNoteTextFields!(path, { upserts: [], deletes: [] })
        read = true
        // Not readable when the note was opened, but now: all stored boxes are new here.
        const late = !textFieldBasesRef.current.has(path) && companionUnreadableRef.current.delete(path)
        const known = late ? [] : textFieldBasesRef.current.get(path)
        // No companion yet, or the note was not read yet: there is nothing to compare with.
        if (!known || !(late || Array.isArray(result))) return true
        absorbStoredTextFields(path, known, parseNoteTextFields(result), session)
      } catch {
        // A failed re-read changes nothing; the next focus tries again.
      }
      return true
    }, false)
    return read
  }, [absorbStoredTextFields])
  refreshNoteTextFieldsRef.current = refreshNoteTextFields

  useEffect(() => {
    const onWake = () => { if (!document.hidden) void refreshNoteTextFields() }
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [refreshNoteTextFields])

  const queueNoteTextFields = useCallback((path: string) => {
    setTabs((current) => keepTab(current, path))
    textFieldSavePathRef.current = path
    textFieldDirtyRef.current = true
    const now = Date.now()
    if (textFieldTimerRef.current !== null) window.clearTimeout(textFieldTimerRef.current)
    else textFieldDirtySinceRef.current = now
    // Typing keeps pushing the save back, but never past 5 s after the first unsaved edit.
    const wait = Math.max(0, Math.min(650, 5000 - (now - textFieldDirtySinceRef.current)))
    textFieldTimerRef.current = window.setTimeout(() => {
      textFieldTimerRef.current = null
      void flushNoteTextFieldsRef.current()
    }, wait)
  }, [])

  /** `placesOnly`: the sheet moved the boxes, not the user. */
  const rememberNoteTextFields = useCallback((path: string, fields: readonly NoteTextField[], commit: boolean, placesOnly = false) => {
    // A shared note one may only read: nothing typed here would ever reach the others.
    if (textFieldsReadOnlyRef.current) return
    if (!placesOnly) textFieldsChangedPathRef.current = path
    savePageOfHeldPlaces(heldFieldPlacesRef)
    const next = parseNoteTextFields(fields)
    noteTextFieldsRef.current = next
    setNoteTextFields(next)
    if (commit) {
      textFieldDirtyRef.current = true
      setTabs((current) => keepTab(current, path))
      textFieldSavePathRef.current = path
      void flushNoteTextFields()
      return
    }
    queueNoteTextFields(path)
  }, [flushNoteTextFields, queueNoteTextFields])

  /** `inFile`: the list as the file is known to hold it, when that is not the one on the screen. */
  const persistNoteLinks = useCallback(async (path: string, links: readonly NoteLinkRecord[], inFile?: readonly NoteLinkRecord[]) => {
    // Only the change from the list known here is written: links of another device or window that this list lacks stay in the
    // file (listMerge.mjs). A list not read from this note (its read has not come back, or failed) knows nothing of the file.
    const loaded = noteLinksPathRef.current === path
    // Places that are only on screen (HeldPlaces) are a change: the file has the links where they were.
    const held = activePathRef.current === path && heldLinkPlacesRef.current
    const base = inFile ?? (!loaded ? [] : held ? linksOfFileRef.current : noteLinksRef.current)
    if (activePathRef.current === path) savePageOfHeldPlaces(heldLinkPlacesRef)
    const sent = [...links]
    // Shown only while this note is the open one (a link set just before a switch must not show on the next note).
    if (loaded && activePathRef.current === path) {
      noteLinksRef.current = sent
      setNoteLinks(sent)
    }
    if (!window.fanotes.writeNoteLinks) return
    const writer = noteLinkWriterRef.current ??= createListWriter<NoteLinkRecord>({
      write: (target, list, before) => writeNoteInk(target, noteMoveTurn(), (path) => window.fanotes.writeNoteLinks!(path, [...list], before)),
      // The next change starts from what the file holds now. A link keeps its place on the screen: a page that grew since has moved it.
      take: (target, stored, from) => {
        if (activePathRef.current !== target || (noteLinksPathRef.current === target && noteLinksRef.current !== from)) return
        const places = new Map(noteLinksRef.current.map(({ id, page, x, y, side, aspect }) => [id, { page, x, y, side, aspect }]))
        noteLinksPathRef.current = target
        const next = stored.map((link) => (places.has(link.id) ? { ...link, ...places.get(link.id) } : link))
        if (JSON.stringify(next) === JSON.stringify(noteLinksRef.current)) return
        noteLinksRef.current = next
        setNoteLinks(next)
      },
    })
    linkWritesRef.current += 1
    // Until everything is through, a failed change that goes once more included.
    try { await writer.send(path, sent, base, loaded) } finally { linkWritesRef.current -= 1 }
  }, [])

  /** The stored links stand where they were before the page grew here: their places on the grown page are written again. */
  const keepGrownLinks = useCallback((path: string, stored: readonly NoteLinkRecord[]) => {
    const grown = grownLinksRef.current
    if (grown?.path !== path || activePathRef.current !== path || noteLinksPathRef.current !== path) return false
    const isOld = (link: NoteLinkRecord) => Boolean(grown.links.get(link.id)?.some((place) => samePlace(place, link)))
    if (!stored.length || !stored.every(isOld) || noteLinksRef.current.some(isOld) || !sameMarkIds(stored, noteLinksRef.current)) return false
    void persistNoteLinks(path, noteLinksRef.current, stored).catch(() => undefined)
    return true
  }, [persistNoteLinks])
  keepGrownLinksRef.current = keepGrownLinks

  // A remap (the ink board grew the page, a box got its sheet basis) is written only for the note on screen,
  // and only as a remap of the very marks this note read from disk. A board or layer that still held the
  // last note's marks during a switch wrote them, remapped against this note's sheet, into this note.
  const remapPlacedNoteLinks = useCallback((links: readonly NoteLinkRecord[], held?: HeldPlaces, page?: { width: number; height: number }) => {
    if (isPdfActive) return
    const path = activeTab?.path
    if (held) {
      // The app's own list moves, not the board's copy: that one can be a render behind the read of the note. A list still
      // being read is moved when it comes (applyCompanion).
      const before = heldLinkPlacesRef.current
      if (!before) linksOfFileRef.current = noteLinksRef.current
      heldLinkPlacesRef.current = before ? { ...held, placeLinks: (list) => held.placeLinks(before.placeLinks(list)) } : held
      noteLinksRef.current = [...held.placeLinks(noteLinksRef.current)]
      setNoteLinks(noteLinksRef.current)
      return
    }
    if (!path || (links === noteLinksRef.current && !heldLinkPlacesRef.current)) return
    if (noteLinksPathRef.current !== path || !sameMarkIds(links, noteLinksRef.current)) return
    if (!links.length) return
    if (page) {
      rememberGrownPlaces(grownMarksOf(path, page).links, heldLinkPlacesRef.current ? linksOfFileRef.current : noteLinksRef.current, links)
    }
    void persistNoteLinks(path, links).catch(() => undefined)
  }, [activeTab?.path, isPdfActive, persistNoteLinks])

  const remapPlacedTextFields = useCallback((fields: readonly NoteTextField[], held?: HeldPlaces, page?: { width: number; height: number }) => {
    if (isPdfActive) return
    const path = activeTab?.path
    if (held) {
      const before = heldFieldPlacesRef.current
      heldFieldPlacesRef.current = before ? { ...held, placeFields: (list) => held.placeFields(before.placeFields(list)) } : held
      noteTextFieldsRef.current = [...held.placeFields(noteTextFieldsRef.current)]
      setNoteTextFields(noteTextFieldsRef.current)
      return
    }
    if (!path || (fields === noteTextFieldsRef.current && !heldFieldPlacesRef.current)) return
    if (textFieldSavePathRef.current !== path || textFieldsWrittenPathRef.current === path) return
    // The note's boxes are still being read: the places wait for them (applyPendingTextFieldPlaces) instead of being dropped.
    if (!textFieldBasesRef.current.has(path)) {
      pendingTextFieldPlacesRef.current = { path, fields }
      return
    }
    // A remap moves boxes (page grow, section edit, basis); it never changes what they say. Only the places are
    // taken, by id, onto the newest boxes: a remap built from a list a keystroke older cannot undo that keystroke,
    // and a box added meanwhile neither blocks it nor is touched.
    const next = takeNoteTextFieldPlaces(noteTextFieldsRef.current, fields)
    if (!page && next !== noteTextFieldsRef.current) boxHistoryRef.current.dropPlaces()
    if (page) rememberGrownPlaces(grownMarksOf(path, page).fields, heldFieldPlacesRef.current ? textFieldBasesRef.current.get(path) ?? [] : noteTextFieldsRef.current, next)
    if (next !== noteTextFieldsRef.current || heldFieldPlacesRef.current) rememberNoteTextFields(path, next, true, true)
  }, [activeTab?.path, isPdfActive, rememberNoteTextFields])
  const growBoxSteps = useCallback((place: (fields: readonly NoteTextField[]) => readonly NoteTextField[], held: boolean) => {
    // Held places end with the first change; what is held now begins anew.
    if (!heldFieldPlacesRef.current) boxHistoryRef.current.endHeld(true)
    boxHistoryRef.current.grow(place, held)
  }, [])
  /** The ink board loaded a page (or goes): places that were only on screen end, the boxes and links stand as in the file. */
  const placesOfFile = useCallback(() => {
    const path = activeTab?.path
    if (isPdfActive || !path || textFieldSavePathRef.current !== path) return null
    if (heldFieldPlacesRef.current) {
      heldFieldPlacesRef.current = null
      boxHistoryRef.current.endHeld(false)
      noteTextFieldsRef.current = [...takeNoteTextFieldPlaces(noteTextFieldsRef.current, textFieldBasesRef.current.get(path) ?? [])]
      setNoteTextFields(noteTextFieldsRef.current)
    }
    if (heldLinkPlacesRef.current) {
      heldLinkPlacesRef.current = null
      noteLinksRef.current = [...linksOfFileRef.current]
      setNoteLinks(noteLinksRef.current)
    }
    // Not read yet: they come to the board with the read.
    if (noteLinksPathRef.current !== path || !textFieldBasesRef.current.has(path)) return null
    return { fields: noteTextFieldsRef.current, links: noteLinksRef.current }
  }, [activeTab?.path, isPdfActive])
  applyPendingTextFieldPlacesRef.current = (path: string) => {
    const pending = pendingTextFieldPlacesRef.current
    if (!pending || pending.path !== path) return
    pendingTextFieldPlacesRef.current = null
    const next = takeNoteTextFieldPlaces(noteTextFieldsRef.current, pending.fields)
    if (next !== noteTextFieldsRef.current) rememberNoteTextFields(path, next, true, true)
  }

  const persistNoteBackups = useCallback(async (path: string, backups: NoteBackupSnapshot[]) => {
    // Only the change from the list known here is written, so no backup this window has not read is dropped (listMerge.mjs):
    // none is known while the read has not finished or failed.
    const base = noteBackupsReadyPathRef.current === path ? noteBackupsRef.current : []
    const stored = window.fanotes.writeNoteBackups ? await window.fanotes.writeNoteBackups(path, listNoteBackups(backups, path), base) : backups
    if (activePathRef.current !== path) return
    noteBackupsRef.current = listNoteBackups(stored, path)
    noteBackupsReadyPathRef.current = path
    setNoteBackups(noteBackupsRef.current)
  }, [])

  const persistSubjectBooks = useCallback(async (list: SubjectBookRecord[]) => {
    if (!subjectBooksLoadedRef.current) {
      throw new Error('Die Fachbücher konnten nicht gelesen werden. Es wurde nichts überschrieben.')
    }
    const next = parseSubjectBooks(list)
    subjectBooksRef.current = next
    subjectBooksDiskRef.current = next
    setSubjectBooks(next)
    setSubjectBooksDisk(next)
    if (window.fanotes.writeSubjectBooks) await window.fanotes.writeSubjectBooks(next)
  }, [])

  const refreshSubjectBooksFromDisk = useCallback(async () => {
    setSubjectBooksHydrating(true)
    try {
      const disk = window.fanotes.readSubjectBooks ? await window.fanotes.readSubjectBooks() : []
      const parsed = parseSubjectBooks(disk)
      subjectBooksLoadedRef.current = true
      subjectBooksDiskRef.current = parsed
      setSubjectBooksDisk(parsed)
      setSubjectBooks((memory) => mergeSubjectBooksPreferDisk(memory, parsed))
    } catch {
      // Keep the books already on screen when the file cannot be read.
    } finally {
      setSubjectBooksHydrating(false)
    }
  }, [])

  const attachBookToSubject = useCallback(async (subjectPath: string) => {
    if (!window.fanotes.importSubjectBook) {
      toast('Bücher können in dieser Umgebung nicht hinzugefügt werden.', 'info')
      return
    }
    try {
      const created = await window.fanotes.importSubjectBook(subjectPath)
      if (!created) return
      const next = attachSubjectBook(subjectBooks, { subjectPath, bookPath: created.relativePath })
      await persistSubjectBooks(next.list)
      await refreshTree()
      toast('Buch zum Fach hinzugefügt. Oben blendest du die Ansicht ein.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Buch konnte nicht hinzugefügt werden.', 'error')
    }
  }, [persistSubjectBooks, refreshTree, subjectBooks, toast])

  const detachBookFromSubject = useCallback(async (subjectPath: string) => {
    try {
      await persistSubjectBooks(detachSubjectBook(subjectBooks, subjectPath))
      if (currentBook?.subjectPath === subjectPath) setBookOpen(false)
      toast('Buch vom Fach entfernt. Die PDF-Datei bleibt im Ordner.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Buch konnte nicht entfernt werden.', 'error')
    }
  }, [currentBook?.subjectPath, persistSubjectBooks, subjectBooks, toast])

  const toggleBookView = useCallback(() => {
    const next = toggleSubjectBookView(bookOpen, bookPlacement)
    const leavingPopout = bookPlacement === 'popout' && !next.open
    if (leavingPopout) setSubjectBooksHydrating(true)
    setBookOpen(next.open)
    setBookPlacement(next.placement)
    if (leavingPopout) void refreshSubjectBooksFromDisk()
  }, [bookOpen, bookPlacement, refreshSubjectBooksFromDisk])

  const placeBookView = useCallback((placement: SubjectBookPlacement) => {
    const next = applySubjectBookPlacement(placement)
    const leavingPopout = bookPlacement === 'popout' && next.placement !== 'popout'
    if (leavingPopout) setSubjectBooksHydrating(true)
    setBookOpen(next.open)
    if (next.placement) setBookPlacement(next.placement)
    if (leavingPopout) {
      void window.fanotes.closeSubjectBookPopout?.()
      void refreshSubjectBooksFromDisk()
    }
  }, [bookPlacement, refreshSubjectBooksFromDisk])

  const handleBookPage = useCallback((page: number, pageCount: number) => {
    if (!currentBook || !subjectBooksLoadedRef.current) return
    const patched = patchSubjectBookPage(subjectBooksDiskRef.current, currentBook, page, pageCount)
    const current = subjectBooksDiskRef.current.find((book) => book.subjectPath === currentBook.subjectPath)
    const next = patched.find((book) => book.subjectPath === currentBook.subjectPath)
    if (!next || next.lastPage === current?.lastPage) return
    subjectBooksDiskRef.current = patched
    setSubjectBooksDisk(patched)
    setSubjectBooks((memory) => mergeSubjectBooksPreferDisk(memory, patched))
    if (window.fanotes.writeSubjectBooks) void window.fanotes.writeSubjectBooks(patched)
  }, [currentBook])

  /** Backs up the open note. Throws a readable error; callers decide how to show it. */
  const snapshotActiveNote = useCallback(async () => {
    const path = activePathRef.current
    if (!path) throw new Error('Öffne zuerst eine Notiz, die gesichert werden kann.')
    if (!isBackupNotePath(path)) throw new Error('Für diesen Notiztyp gibt es keine Textbackups.')
    editorRef.current?.flushChanges()
    const live = pendingWrites.current.get(path) ?? tabsRef.current.find((tab) => tab.path === path)?.content ?? ''
    const { list } = createNoteBackup(noteBackupsRef.current, { notePath: path, content: live })
    await persistNoteBackups(path, list)
  }, [persistNoteBackups])

  const snapshotCurrentNote = useCallback(async () => {
    if (!activePathRef.current) {
      toast('Öffne zuerst eine Notiz, die gesichert werden kann.', 'info')
      return
    }
    try {
      await snapshotActiveNote()
      toast('Backup gespeichert.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Backup konnte nicht erstellt werden.', 'error')
    }
  }, [snapshotActiveNote, toast])

  /**
   * A note's text as it is right now. An unreadable note throws: a failed read must never turn into an
   * empty "current text" that then gets backed up or compared.
   */
  const readLiveNoteText = useCallback(async (path: string): Promise<string> => {
    if (path === activePathRef.current) editorRef.current?.flushChanges()
    const pending = pendingWrites.current.get(path)
    if (pending !== undefined) return pending
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    if (tab && tab.content !== '') return tab.content
    // No tab yet, or an empty one that may still be loading: the file decides.
    const stored = (await readNoteTab(path)).content
    return stored !== '' ? stored : tab?.content ?? ''
  }, [readNoteTab])

  const readStoredBackups = useCallback(async (path: string): Promise<NoteBackupSnapshot[]> => {
    const unreadable = 'Die vorhandenen Backups konnten nicht gelesen werden. Es wurde nichts überschrieben.'
    if (!window.fanotes.readNoteBackups) throw new Error(unreadable)
    let stored: unknown
    try {
      stored = await window.fanotes.readNoteBackups(path)
    } catch {
      throw new Error(unreadable)
    }
    if (!Array.isArray(stored)) throw new Error(unreadable)
    return listNoteBackups(stored, path)
  }, [])

  /** Writes what changed from `base` (the list as it was read) to `list` and keeps the toolbar's list in step when it is the open note. */
  const writeStoredBackups = useCallback(async (path: string, list: NoteBackupSnapshot[], base: readonly NoteBackupSnapshot[]) => {
    if (!window.fanotes.writeNoteBackups) throw new Error('Backups können in dieser Umgebung nicht gespeichert werden.')
    const next = listNoteBackups(await window.fanotes.writeNoteBackups(path, listNoteBackups(list, path), base), path)
    if (activePathRef.current === path) {
      noteBackupsRef.current = next
      noteBackupsReadyPathRef.current = path
      setNoteBackups(next)
    }
  }, [])

  /** An automatic version of the note: its text, and its handwriting when it has any. */
  const readHistoryVersion = useCallback(async (path: string, snapshotId: string): Promise<{ text: string; ink: Record<string, unknown> | null }> => {
    if (!window.fanotes.readNoteHistory) throw new Error('Der Verlauf ist hier nicht verfügbar.')
    const snapshot = await window.fanotes.readNoteHistory(historyPathFor(path), snapshotId)
    const raw = typeof snapshot.content === 'string' ? snapshot.content : ''
    const companion = typeof snapshot.companion === 'string' ? snapshot.companion : ''
    // A markdown snapshot stores the text. Its .famd companion, or a PDF
    // snapshot that is the .famd file itself, carries the handwriting.
    // The handwriting of this name belongs to the PDF or another note: only the text can come back into this one.
    const owner = await window.fanotes.famdOwner?.(path)
    const ink = owner?.says ? null : parseFamd(companion || raw).payload?.ink
    return { text: stripFamdPayload(raw), ink: ink && typeof ink === 'object' && !Array.isArray(ink) ? ink as Record<string, unknown> : null }
  }, [])

  /** Puts an automatic version's text (and handwriting) into the note's tab. Returns the restored text; saving is the caller's job. */
  const applyHistoryVersion = useCallback(async (path: string, snapshotId: string): Promise<string> => {
    const { text: restored, ink } = await readHistoryVersion(path, snapshotId)
    if (ink) {
      pendingHistoryInkRef.current.set(path, ink)
      const markerId = noteInkId(restored)
      const id = markerId || (typeof ink.id === 'string' ? ink.id : 'famd-ink')
      setDrawingSession({
        key: drawingSessionKeyRef.current + 1,
        document: {
          id,
          title: typeof ink.title === 'string' ? ink.title : 'Handschrift',
          updatedAt: new Date().toISOString(),
          imageRelativePath: '',
          dataRelativePath: companionNotePath(path, '.famd'),
          drawingJson: JSON.stringify({ ...ink, id }),
        },
        path,
      })
      drawingSessionKeyRef.current += 1
    } else {
      pendingHistoryInkRef.current.delete(path)
    }
    updateContentFor(path, restored)
    return restored
  }, [readHistoryVersion, updateContentFor])

  /** The note is open together and everything of it is in the shared document: its text, and its ink when a board shows it. */
  const liveSettled = useCallback((path: string) => {
    const { note, status, kind, mayWrite } = liveStateRef.current
    if (activePathRef.current !== path || !note || note.path !== path || kind !== 'user' || !mayWrite || status !== 'live') return false
    editorRef.current?.flushChanges()
    return latestNoteContent(path) === note.ytext.toString()
  }, [latestNoteContent])

  /**
   * How an older version of this note is restored. 'live': it is open together, so the version goes into the shared document as
   * a change of one's own. A new board behind that document (the way of a note that is not shared, 'alone') would bring back what
   * was drawn since and add strokes it cannot find again a second time, also where nobody else may write. Throws when neither is
   * possible: without a connection the version would be gone as soon as the note is joined.
   */
  const restoreWay = useCallback(async (path: string): Promise<'alone' | 'live'> => {
    const offered = () => userShares.isShared(path) && !userShares.isAccepted(path)
    const alone = () => !publicShareLive.isBound(path) && !publicShareLive.isPaused(path) && !liveStateRef.current.connecting && !liveStateRef.current.note && (!userShares.isShared(path) || offered())
    if (alone()) return 'alone'
    if (publicShareLive.isBound(path) || publicShareLive.isPaused(path) || isPdfNotePath(path)) throw new Error('Diese Notiz ist geteilt. Beende zuerst die Freigabe. Es wurde nichts überschrieben.')
    // A note opened for this is joined first.
    for (let waited = 0; waited < 20_000; waited += 100) {
      if (userShares.canWriteAt(path) === false) throw new Error('Diese geteilte Notiz kannst du nur lesen. Es wurde nichts überschrieben.')
      if (liveSettled(path)) return 'live'
      if (alone()) return 'alone'
      await new Promise((resolve) => { window.setTimeout(resolve, 100) })
    }
    throw new Error('Diese Notiz ist geteilt und gerade nicht verbunden. Versuche es noch einmal, wenn die Verbindung steht. Es wurde nichts überschrieben.')
  }, [liveSettled])

  /** The board of a note that is open together, once its strokes are in the shared document. */
  const liveBoardStrokes = useCallback(async (path: string) => {
    if (drawingSessionRef.current.path !== path || !drawingSessionRef.current.key) setDrawingSession({ key: (drawingSessionKeyRef.current += 1), document: null, path })
    for (let waited = 0; waited < 20_000 && activePathRef.current === path; waited += 40) {
      const strokes = drawingBoardRef.current?.liveStrokes()
      if (strokes) return strokes
      await new Promise((resolve) => { window.setTimeout(resolve, 40) })
    }
    throw new Error('Die Handschrift ist gerade in Gebrauch. Versuche es gleich noch einmal. Es wurde nichts überschrieben.')
  }, [])

  /** The note's text as it is on disk right now (a PDF note's text lives in its `.famd` companion). */
  const readDiskNoteText = useCallback(async (path: string): Promise<string> => {
    try {
      return stripFamdPayload(await window.fanotes.readFile(isPdfNotePath(path) ? companionNotePath(path, '.famd') : path))
    } catch {
      throw new Error('Die Notiz konnte nicht von der Festplatte gelesen werden. Es wurde nichts überschrieben.')
    }
  }, [])

  /**
   * Restores a manual backup or an automatic version of any note. Nothing is replaced before the current state is kept:
   *  - the text ON DISK (it may be newer than the tab, e.g. a sync pulled it) is stored as "Vor Wiederherstellung";
   *  - unsaved tab text that differs from the disk is stored as well;
   *  - when the disk or the tab differs from what the dialog showed, the user is asked first;
   *  - a version restore also keeps the current text and handwriting (companion) as a history entry.
   * If any of that fails nothing is replaced. The caller has already confirmed the restore itself.
   */
  const restoreBackupEntry = useCallback(async (path: string, kind: 'backup' | 'version', id: string, shown: string | null = null) => {
    // A `.fanote` (ZIP) or another non-text file is never read or written as text.
    if (!isBackupNotePath(path)) throw new Error('Dieser Notiztyp lässt sich nicht über Backups wiederherstellen.')
    if (path !== activePathRef.current) {
      if (!await openNote(path)) throw new Error('Die Notiz konnte nicht geöffnet werden.')
      // Let the opened tab settle before its text is replaced.
      await new Promise<void>((resolve) => { window.setTimeout(resolve, 60) })
    }
    const way = kind === 'version' ? await restoreWay(path) : 'alone'
    // Asked again before anything is replaced: the note can be shared, opened by others or lose its connection meanwhile.
    const sameWay = async () => {
      if (kind === 'version' && await restoreWay(path) !== way) throw new Error('Die Freigabe dieser Notiz hat sich gerade geändert. Versuche es noch einmal. Es wurde nichts überschrieben.')
    }
    const version = way === 'live' ? await readHistoryVersion(path, id) : null
    let seen: ReadonlySet<string> = new Set()
    if (version?.ink) {
      // What is on the page now is written first, so the entry kept below holds it. Whatever is drawn after that stays.
      await liveBoardStrokes(path)
      await drawingBoardRef.current?.flush()
      seen = await liveBoardStrokes(path)
    }
    editorRef.current?.flushChanges()
    const disk = await readDiskNoteText(path)
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    const tabText = pendingWrites.current.get(path) ?? tab?.content ?? disk
    // Line endings and trailing blank lines do not count: the editor and the file differ in them without any edit.
    const sameText = (a: string, b: string) => a === b || a.replace(/\r\n/gu, '\n').trimEnd() === b.replace(/\r\n/gu, '\n').trimEnd()
    // A PDF note has no editable text: its tab and the dialog hold other forms of it than the companion's text, so only
    // text notes compare. Its current state (with the ink) is kept as a history entry below before anything is replaced.
    const textNote = !isPdfNotePath(path)
    const tabDiffers = textNote && !sameText(tabText, disk)
    const diskChanged = textNote && shown !== null && !sameText(shown, disk)
    if (tabDiffers || diskChanged) {
      const question = tabDiffers
        ? 'Die Notiz hat Änderungen, die noch nicht gespeichert sind oder neuer sind als die Datei. Beide Stände werden vorher als Backup „Vor Wiederherstellung“ gesichert. Trotzdem wiederherstellen?'
        : 'Die Notiz hat sich geändert, seit sie hier angezeigt wurde (zum Beispiel durch die Synchronisierung). Der neuere Stand wird vorher als Backup „Vor Wiederherstellung“ gesichert. Trotzdem wiederherstellen?'
      if (!await requestConfirm(question, { title: 'Notiz wiederherstellen', confirmLabel: 'Wiederherstellen' })) {
        throw new Error('Abgebrochen. Es wurde nichts überschrieben.')
      }
    }
    const stored = await readStoredBackups(path)
    let backupText = ''
    if (kind === 'backup') {
      const checked = checkNoteBackupRestore(stored, id, path, disk)
      if (!checked.ok) {
        throw new Error(checked.reason === 'truncated'
          ? 'Dieses Backup ist unvollständig (die Notiz war beim Sichern zu groß). Es wird nicht über die längere Notiz geschrieben.'
          : 'Dieses Backup gibt es nicht.')
      }
      backupText = checked.content
    }
    if (kind === 'version') {
      // The history entry keeps the handwriting companion too; without it a restore could lose ink.
      const hasInk = isPdfNotePath(path) || /\.famd$/iu.test(path) || Boolean(noteInkId(disk))
      if (window.fanotes.keepNoteHistoryPoint) {
        try {
          // Strokes that are only on the page yet are written first, so the entry holds them.
          if (way === 'alone' && drawingSessionRef.current.path === path) await drawingBoardRef.current?.flush()
          await window.fanotes.keepNoteHistoryPoint(historyPathFor(path))
        } catch {
          throw new Error('Der aktuelle Stand konnte nicht im Verlauf gesichert werden. Es wurde nichts überschrieben.')
        }
      } else if (hasInk) {
        throw new Error('Handschrift lässt sich hier nicht aus dem Verlauf wiederherstellen, weil der aktuelle Stand nicht gesichert werden kann. Es wurde nichts überschrieben.')
      }
    }
    if (kind === 'version') await window.fanotes.restoreNoteHistoryFiles?.(historyPathFor(path), id)
    await sameWay()
    // The states being replaced are stored first; if that fails nothing is replaced.
    let { list } = createNoteBackup(stored, { notePath: path, content: disk, label: NOTE_BACKUP_BEFORE_RESTORE_LABEL })
    if (tabDiffers && tabText !== '') {
      list = createNoteBackup(list, { notePath: path, content: tabText, label: NOTE_BACKUP_BEFORE_RESTORE_LABEL, id: `nb-${Date.now().toString(36)}-tab` }).list
    }
    // Backups another window or device added since the list was read are merged in by id (the write replaces the whole list).
    const known = new Set(stored.map((item) => item.id))
    const fresh = (await readStoredBackups(path)).filter((item) => !known.has(item.id) && !list.some((item2) => item2.id === item.id))
    if (fresh.length) list = capNoteBackups([...list, ...fresh].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)))
    await writeStoredBackups(path, list, [...stored, ...fresh])
    await sameWay()
    if (version) {
      // What was typed since, here or by somebody else, is kept as well before the text is replaced.
      const kept = [disk, tabText]
      for (let round = 0; ; round += 1) {
        await restoreWay(path)
        if (version.ink) await liveBoardStrokes(path)
        // No wait from here to the end of the replacing, so nothing can come in between.
        if (!liveSettled(path) || (version.ink && !drawingBoardRef.current?.liveStrokes())) {
          if (round >= 20) throw new Error('Die Notiz wird gerade bearbeitet. Versuche es gleich noch einmal. Es wurde nichts überschrieben.')
          continue
        }
        const now = latestNoteContent(path) ?? ''
        if (now !== '' && !kept.some((text) => sameText(text, now))) {
          if (round >= 20) throw new Error('Die Notiz wird gerade bearbeitet. Versuche es gleich noch einmal. Es wurde nichts überschrieben.')
          const before = await readStoredBackups(path)
          list = createNoteBackup(before, { notePath: path, content: now, label: NOTE_BACKUP_BEFORE_RESTORE_LABEL, id: `nb-${Date.now().toString(36)}-live${round}` }).list
          await writeStoredBackups(path, list, before)
          kept.push(now)
          continue
        }
        if (version.ink) {
          const done = drawingBoardRef.current?.replaceLiveInk(version.ink, seen) ?? 'busy'
          if (done === 'sections') throw new Error('Klappe zuerst alle Abschnitte der Handschrift auf. In einer geteilten Notiz lässt sich eine Version mit zugeklappten Abschnitten nicht wiederherstellen. Es wurde nichts überschrieben.')
          if (done !== 'done') throw new Error('Die Handschrift dieser Version lässt sich hier nicht einsetzen. Es wurde nichts überschrieben.')
        }
        // The ink stays the one of the open page, so the text keeps naming that.
        const inkId = noteInkId(now)
        const text = inkId ? attachNoteInk(version.text.replace(NOTE_INK_MARKER, `<!-- fanotes-ink:${inkId} -->`), inkId) : version.text
        // At once, so what somebody types in the next moment joins the restored text.
        flushSync(() => updateContentFor(path, text))
        break
      }
      editorRef.current?.flushChanges()
      if (!await saveContent(path, latestNoteContent(path) ?? version.text)) throw new Error('Der wiederhergestellte Stand konnte nicht gespeichert werden.')
      if (version.ink) await drawingBoardRef.current?.flush()
      toast('Wiederhergestellt. Der vorherige Stand liegt als Backup „Vor Wiederherstellung“ bereit.', 'success')
      return
    }
    let restored = backupText
    if (kind === 'backup') updateContentFor(path, backupText)
    else restored = await applyHistoryVersion(path, id)
    if (!await saveContent(path, restored)) throw new Error('Der wiederhergestellte Stand konnte nicht gespeichert werden.')
    toast('Wiederhergestellt. Der vorherige Stand liegt als Backup „Vor Wiederherstellung“ bereit.', 'success')
  }, [applyHistoryVersion, latestNoteContent, liveBoardStrokes, liveSettled, openNote, readDiskNoteText, readHistoryVersion, restoreWay, readStoredBackups, requestConfirm, saveContent, toast, updateContentFor, writeStoredBackups])

  const deleteBackupEntry = useCallback(async (path: string, id: string) => {
    const stored = await readStoredBackups(path)
    await writeStoredBackups(path, deleteNoteBackup(stored, id, path), stored)
  }, [readStoredBackups, writeStoredBackups])

  const copyBackupAsNote = useCallback(async (path: string, name: string, content: string) => {
    const slash = path.lastIndexOf('/')
    vaultStructureRevisionRef.current += 1
    const created = await window.fanotes.createNote(slash > 0 ? path.slice(0, slash) : undefined, name)
    await window.fanotes.writeFile(created.relativePath, content)
    vaultStructureRevisionRef.current += 1
    await refreshTree().catch(() => undefined)
    toast('Als neue Notiz gespeichert.', 'success')
    setBackupBrowser(null)
    await openNote(created.relativePath)
  }, [openNote, refreshTree, toast])

  /** A kept version as a new note, whole: with its handwriting, pictures and PDF. */
  const copyVersionAsNote = useCallback(async (path: string, id: string, createdAt: string) => {
    if (!window.fanotes.copyNoteHistory) throw new Error('Der Verlauf ist hier nicht verfügbar.')
    vaultStructureRevisionRef.current += 1
    const created = await window.fanotes.copyNoteHistory(path && isPdfNotePath(path) ? historyPathFor(path) : path, id, createdAt)
    vaultStructureRevisionRef.current += 1
    await refreshTree().catch(() => undefined)
    toast('Als neue Notiz gespeichert.', 'success')
    setBackupBrowser(null)
    if (/\.story$/iu.test(created.relativePath)) setWritingPath(created.relativePath)
    else await openNote(created.relativePath)
  }, [openNote, refreshTree, toast])

  const openBackupBrowser = useCallback((filter: TimelineFilter = 'all') => {
    if (refuseOutsideNote(activePathRef.current, 'Den Versionsverlauf gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    setBackupBrowser({ filter, notePaths: collectNotePaths(treeRef.current).filter(isBackupNotePath) })
  }, [])

  // Toggled on the element, not through className: the drawing board adds its own classes
  // (has-ink-extent) to the sheet, and a className re-render would wipe them and squish the ink.
  useLayoutEffect(() => {
    const paper = unifiedPaperRef.current
    if (!paper) return
    paper.classList.toggle('is-placing-note-link', noteLinkPlacing)
    paper.classList.toggle('is-placing-text-field', textFieldPlacing)
  }, [noteLinkPlacing, textFieldPlacing, activeTab?.path])
  // `has-worksheet` likewise: it comes with a pasted picture or with worksheets that load after the note opened, and
  // in className it rewrote the whole class list, dropping what the PDF view, the drawing board and the camera had
  // put there (without is-pdf-sized a PDF note's ink and text boxes stayed hidden). Every render, since the sheet
  // element can be replaced; a toggle to the state it already has does not touch the attribute.
  const sheetHasWorksheet = worksheetSession.documents.length > 0

  // A click on a PDF page is where a picture pasted next goes (like a caret in text). A right-click there opens the
  // page menu: paste a picture, pick one from a file.
  useEffect(() => {
    pdfPastePointRef.current = null
    setPdfPictureMenu(null)
    const paper = unifiedPaperRef.current
    if (!isPdfActive && paper && !isWeb && window.fanotes.pickPdfToInsert) {
      // A text or handwriting note: the right-click offers "PDF einfügen" at the clicked spot (a misspelled word's own menu
      // and the fields of the note keep theirs).
      const onNoteMenu = (event: MouseEvent) => {
        if (event.defaultPrevented || drawingOpenRef.current || !(event.target instanceof Element)) return
        if (event.target.closest('.sheet-image, .note-text-field, .note-link, textarea, input, select, .worksheet-textbox, .editor-more-menu')) return
        event.preventDefault()
        pdfInsertPointRef.current = { x: event.clientX, y: event.clientY }
        setPdfPictureMenu({ x: event.clientX, y: event.clientY, canCopy: Boolean(window.getSelection()?.toString().trim()), kind: 'note' })
      }
      paper.addEventListener('contextmenu', onNoteMenu)
      return () => paper.removeEventListener('contextmenu', onNoteMenu)
    }
    if (!isPdfActive || !paper) return
    const onMenu = (event: MouseEvent) => {
      if (drawingOpenRef.current || !(event.target instanceof Element)) return
      if (event.target.closest('.sheet-image, .note-text-field, .note-link, textarea, input, select, [contenteditable="true"], .pdf-note-toolbar, .pdf-note-sidebar')) return
      const onPage = pdfPageRects(paper).some((item) => event.clientX >= item.left && event.clientX <= item.left + item.width && event.clientY >= item.top && event.clientY <= item.top + item.height)
      if (!onPage) return
      event.preventDefault()
      setPdfPictureMenu({ x: event.clientX, y: event.clientY, canCopy: Boolean(window.getSelection()?.toString().trim()), kind: 'pdf' })
    }
    paper.addEventListener('contextmenu', onMenu)
    const remember = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('.sheet-image, .note-text-field, .pdf-note-toolbar, .pdf-note-sidebar')) return
      // The ink board may lie over the pages: the page is the one under the point.
      const rect = pdfPageRects(paper).find((item) => event.clientX >= item.left && event.clientX <= item.left + item.width && event.clientY >= item.top && event.clientY <= item.top + item.height)
      pdfPastePointRef.current = rect ? { page: rect.page, side: rect.side, u: (event.clientX - rect.left) / rect.width, v: (event.clientY - rect.top) / rect.height } : null
    }
    paper.addEventListener('pointerdown', remember, true)
    return () => {
      paper.removeEventListener('pointerdown', remember, true)
      paper.removeEventListener('contextmenu', onMenu)
    }
  }, [activeTab?.path, isPdfActive, isWeb])
  useLayoutEffect(() => {
    unifiedPaperRef.current?.classList.toggle('has-worksheet', sheetHasWorksheet)
    // How many the note names, read or not (sheetMayGrowLeft).
    if (unifiedPaperRef.current) unifiedPaperRef.current.dataset.worksheetCount = String(activeWorksheetMarkerKey ? new Set(activeWorksheetMarkerKey.split('\0')).size : 0)
  })

  const startNoteLinkPlacement = useCallback(() => {
    if (refuseOutsideNote(activePathRef.current, 'Verlinkungen gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    if (!activePathRef.current) {
      toast('Öffne zuerst eine Notiz, um eine Verlinkung zu setzen.', 'info')
      return
    }
    if (inkRefused(activePathRef.current)) return
    setTextFieldPlacing(false)
    setNoteLinkPlacing((current) => !current)
  }, [toast])

  const startTextFieldPlacement = useCallback(() => {
    if (refuseOutsideNote(activePathRef.current, 'Textfelder gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    if (!activePathRef.current) {
      toast('Öffne zuerst eine Notiz, um ein Textfeld einzufügen.', 'info')
      return
    }
    if (inkRefused(activePathRef.current)) return
    if (textFieldsReadOnlyRef.current) {
      toast('Diese geteilte Notiz kannst du nur lesen.', 'info')
      return
    }
    setNoteLinkPlacing(false)
    setTextFieldPlacing((current) => !current)
  }, [toast])

  // "Formularfelder": a text box fitted to a detected field of the PDF page. A field that already has its box
  // gets the keyboard instead of a second one; a check box is ticked and unticked.
  const fillFormField = useCallback((hit: PdfFormHit): boolean => {
    const path = activePathRef.current
    if (!path) return false
    if (inkRefused(path)) return true
    const boxes = noteTextFieldsRef.current
    const existing = textBoxOfFormField(boxes, hit.field, hit.page)
    if (textFieldsReadOnlyRef.current && (!existing || existing.form?.kind === 'check')) {
      toast('Diese geteilte Notiz kannst du nur lesen.', 'info')
      return true
    }
    if (existing) {
      if (existing.form?.kind === 'check') rememberNoteTextFields(path, boxes.filter((box) => box.id !== existing.id), true)
      else setTextFieldFocusId(existing.id)
      return true
    }
    if (boxes.length >= 200) {
      toast('Auf dieser Notiz sind schon 200 Textfelder.', 'info')
      return false
    }
    const box = formFieldTextBox(hit.field, hit.page)
    if (!box) return false
    const tick = box.form?.kind === 'check'
    // A tick is complete at once. An empty box is not committed: the layer drops it again when nothing is typed.
    rememberNoteTextFields(path, [...boxes, box], tick)
    setTextFieldPlacing(false)
    if (!tick) setTextFieldFocusId(box.id)
    return true
  }, [rememberNoteTextFields, toast])

  const stepFormField = useCallback((box: NoteTextField, direction: 1 | -1): boolean => {
    const path = activePathRef.current
    if (!path || !settingsRef.current.pdfFormFields) return false
    const hit = pdfFormStep(path, box, direction)
    return hit ? fillFormField(hit) : false
  }, [fillFormField])

  const placeTextFieldAt = useCallback((point: { page: number; x: number; y: number; aspect?: number; side?: boolean }) => {
    const path = activePathRef.current
    if (!path) return
    // With "Formularfelder" on, the text tool snaps to the field under the pointer.
    if (settingsRef.current.pdfFormFields && !point.side) {
      const hit = pdfFormFieldAt(path, point.page, point.x, point.y)
      if (hit && fillFormField(hit)) return
    }
    if (noteTextFieldsRef.current.length >= 200) {
      toast('Auf dieser Notiz sind schon 200 Textfelder.', 'info')
      return
    }
    const field = placeNoteTextField(point)
    // Not committed yet: an empty box that is never typed into is dropped again
    // by the layer and must not reach the disk.
    rememberNoteTextFields(path, [...noteTextFieldsRef.current, field], false)
    setTextFieldPlacing(false)
    setTextFieldFocusId(field.id)
  }, [fillFormField, rememberNoteTextFields, toast])

  /** An answer of the AI as a text box below the place it is about (handwriting, a picture, a PDF page). Returns an undo. */
  const insertAiTextBox = useCallback((text: string, below: { left: number; top: number; width: number; height: number }) => {
    const path = activePathRef.current
    if (!path || textFieldsReadOnlyRef.current || noteTextFieldsRef.current.length >= 200 || inkRefused(path)) return null
    const field = answerTextField(unifiedPaperRef.current, isPdfNotePath(path), text, below)
    if (!field) return null
    rememberNoteTextFields(path, [...noteTextFieldsRef.current, field], true)
    return () => { if (activePathRef.current === path) rememberNoteTextFields(path, noteTextFieldsRef.current.filter((entry) => entry.id !== field.id), true) }
  }, [rememberNoteTextFields])

  /** The typed title of a dissolved section, as a text box in its place. Taken out again (undo) only as long as nobody changed its text. */
  const sectionTitleToTextBox = useCallback((title: string, place: { x: number; y: number; aspect: number }) => {
    const path = activePathRef.current
    // Boxes not read yet: a list written now would stand for the whole list of the note.
    if (!path || isPdfNotePath(path) || textFieldsReadOnlyRef.current || !textFieldBasesRef.current.has(path) || noteTextFieldsRef.current.length >= 200 || inkRefused(path)) return null
    const placed = placeNoteTextField({ page: 1, ...place })
    const field: NoteTextField = { ...placed, y: Math.max(0, Math.min(1, place.y)), text: title, fontSize: 20, bold: true }
    rememberNoteTextFields(path, [...noteTextFieldsRef.current, field], true)
    return () => {
      if (activePathRef.current !== path || noteTextFieldsRef.current.find((entry) => entry.id === field.id)?.text !== title) return
      rememberNoteTextFields(path, noteTextFieldsRef.current.filter((entry) => entry.id !== field.id), true)
    }
  }, [rememberNoteTextFields])

  const changeTextFieldText = useCallback((id: string, text: string) => {
    const path = activePathRef.current
    if (!path) return
    rememberNoteTextFields(path, patchNoteTextField(noteTextFieldsRef.current, id, { text }), false)
  }, [rememberNoteTextFields])

  const changeTextFieldGeometry = useCallback((id: string, patch: { page?: number; x?: number; y?: number; width?: number; aspect?: number; side?: boolean }, commit: boolean) => {
    const path = activePathRef.current
    if (!path) return
    rememberNoteTextFields(path, patchNoteTextField(noteTextFieldsRef.current, id, patch), commit)
  }, [rememberNoteTextFields])

  const changeTextFieldStyle = useCallback((id: string, patch: { fontSize?: number; color?: string | undefined; bold?: boolean | undefined }) => {
    const path = activePathRef.current
    if (!path) return
    rememberNoteTextFields(path, patchNoteTextField(noteTextFieldsRef.current, id, patch), true)
  }, [rememberNoteTextFields])

  // Strg+Z for what happens to a whole box: taken off, moved, made wider (lib/boxHistory.ts).
  const noteDepths = useCallback(() => ({ text: editorRef.current?.historyDepth() ?? null, ink: drawingBoardRef.current?.historyDepth() ?? null }), [])
  /** With the sheet its height was measured against: a sheet that grows before the step is taken back moves the box right. */
  const onSheetNow = useCallback((field: NoteTextField) => {
    const paper = isPdfActive ? null : unifiedPaperRef.current
    return paper?.offsetWidth ? noteTextFieldsWithBasis([field], paper.offsetHeight / paper.offsetWidth)[0] : field
  }, [isPdfActive])
  const rememberTextFieldMove = useCallback((id: string, before: Partial<NoteTextField>) => {
    const field = noteTextFieldsRef.current.find((entry) => entry.id === id)
    if (!field) return
    boxHistoryRef.current.add(onSheetNow({ ...field, ...before }), field, noteDepths())
    if (activePathRef.current) pdfMarkHistory.endRedo(activePathRef.current)
  }, [noteDepths, onSheetNow])
  const boxStep = useCallback((direction: 'undo' | 'redo', from: BoxStepFrom, limit: { only?: string; than?: number } = {}): boolean => {
    const path = activePathRef.current
    // An inserted note is being taken back or brought back: its files are written, the key waits there.
    if (!path || textFieldsReadOnlyRef.current || insertStepRef.current()) return false
    const session = textFieldSessionRef.current
    const note = noteName(path)
    const waiting = boxKeysRef.current
    // Keys for the note that was open before stay with it.
    if (waiting?.session === session) { waiting.keys.push(direction); return true }
    const fields = noteTextFieldsRef.current
    const unread = boxFileUnreadRef.current === session
    const next = boxHistoryRef.current.step(direction, { fields, from, depths: noteDepths(), ...limit }, unread)
    if (!next) return false
    if (next.length <= fields.length) { rememberNoteTextFields(path, next, true); return true }
    // A box comes back: the file is read first. Another device or window may have typed in it, which keeps it there (with that text).
    const back = next[next.length - 1]
    const mine = { session, keys: [] as Array<'undo' | 'redo'> }
    boxKeysRef.current = mine
    const read = Promise.all([refreshNoteTextFieldsRef.current(), noteMade(path).catch(() => null), boxNoteMadeRef.current])
      .then(([ok, now, then]) => (!ok ? 'unread' : now && then && now !== then ? 'other' : 'read'), () => 'unread')
    let timer = 0
    const late = new Promise<string>((resolve) => { timer = window.setTimeout(() => resolve('unread'), BOX_READ_WAIT_MS) })
    void Promise.race([read, late]).then((answer) => {
      window.clearTimeout(timer)
      if (boxKeysRef.current === mine) boxKeysRef.current = null
      // Renamed meanwhile: it is the same note, and the box belongs to it.
      const path = activePathRef.current
      if (session !== textFieldSessionRef.current || !path || noteName(path) !== note) return
      // Another note has taken the name: nothing of this one belongs there.
      if (answer === 'other') boxHistoryRef.current.clear()
      else if (answer === 'read') {
        if (!noteTextFieldsRef.current.some((field) => field.id === back.id)) rememberNoteTextFields(path, [...noteTextFieldsRef.current, back], true)
      } else {
        // The box can come back once the file was read. Until then the keys go to the text, the pen and the moves.
        boxHistoryRef.current.putBack(direction)
        boxFileUnreadRef.current = session
        toast('Das Textfeld kommt noch nicht zurück: Die Datei der Notiz lässt sich gerade nicht lesen.', 'error')
        const again = async (last: Promise<string>): Promise<void> => {
          if (await last === 'read') { if (boxFileUnreadRef.current === session) boxFileUnreadRef.current = null; return }
          await new Promise((resolve) => { window.setTimeout(resolve, BOX_READ_AGAIN_MS) })
          if (session === textFieldSessionRef.current) await again(Promise.resolve(refreshNoteTextFieldsRef.current()).then((ok) => (ok ? 'read' : 'unread')))
        }
        void again(read)
      }
      // Pressed meanwhile: now, in their order.
      for (const key of mine.keys) (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: key === 'undo' ? 'z' : 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: key === 'redo', bubbles: true, cancelable: true }))
    })
    return true
  }, [noteDepths, rememberNoteTextFields, toast])
  boxStepRef.current = boxStep
  const stepMoveOfTextField = useCallback((id: string, direction: 'undo' | 'redo') => boxStep(direction, 'page', { only: id }), [boxStep])

  const finishTextFieldEdit = useCallback(() => { void flushNoteTextFieldsRef.current() }, [])

  const clearTextFieldFocus = useCallback(() => setTextFieldFocusId(null), [])

  const removePlacedTextField = useCallback((id: string) => {
    const path = activePathRef.current
    if (!path) return
    const removed = noteTextFieldsRef.current.find((field) => field.id === id)
    if (removed?.text.trim()) {
      boxHistoryRef.current.add(onSheetNow(removed), null, noteDepths())
      boxNoteMadeRef.current = noteMade(path).catch(() => null)
      pdfMarkHistory.endRedo(path)
    }
    rememberNoteTextFields(path, noteTextFieldsRef.current.filter((field) => field.id !== id), true)
    setTextFieldFocusId((current) => current === id ? null : current)
  }, [noteDepths, onSheetNow, rememberNoteTextFields])

  const applyNoteLinkStyle = useCallback(async (style: NoteLinkStyleId) => {
    setNoteLinkStyle(style)
    const selected = noteLinksRef.current.find((link) => link.id === selectedNoteLinkId)
    const path = activePathRef.current
    if (!selected || !path) return
    const next = restyleNoteLink(selected, style)
    const links = noteLinksRef.current.map((link) => link.id === next.id ? next : link)
    try {
      await persistNoteLinks(path, links)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Der Verlinkungsstil konnte nicht gespeichert werden.', 'error')
    }
  }, [persistNoteLinks, selectedNoteLinkId, toast])

  const removePlacedNoteLink = useCallback(async (link: NoteLinkRecord) => {
    const path = activePathRef.current
    if (!path) return
    if (!await requestConfirm('Verlinkung wirklich entfernen? Die verlinkte Notiz bleibt im Vault.', { title: 'Verlinkung entfernen' })) return
    // Another note came up while the question was open: its list is not this note's.
    if (activePathRef.current !== path) return
    try {
      const links = removeNoteLink(noteLinksRef.current, link.id)
      await persistNoteLinks(path, links)
      setSelectedNoteLinkId((current) => current === link.id ? null : current)
      toast('Verlinkung entfernt.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Die Verlinkung konnte nicht entfernt werden.', 'error')
    }
  }, [persistNoteLinks, requestConfirm, toast])

  const removeSelectedNoteLink = useCallback(async () => {
    const selected = noteLinksRef.current.find((link) => link.id === selectedNoteLinkId)
    if (!selected) return
    await removePlacedNoteLink(selected)
  }, [removePlacedNoteLink, selectedNoteLinkId])

  const placeNoteLinkAt = useCallback(async (point: { page: number; x: number; y: number; side?: boolean; aspect?: number }) => {
    const sourcePath = activePathRef.current
    if (!sourcePath) return
    const session = vaultSessionGenerationRef.current
    const requestedParent = linkedNoteParent(sourcePath)
    const targetParent = requestedParent && folderPaths(treeRef.current).has(requestedParent)
      ? requestedParent
      : undefined
    try {
      const created = await window.fanotes.createNote(targetParent, linkedNotePreferredName(sourcePath))
      if (session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      try {
        await refreshTree()
      } catch (error) {
        console.warn('FaNotes-Dateibaum konnte nach der Verlinkung nicht aktualisiert werden:', error)
      }
      if (session !== vaultSessionGenerationRef.current) return
      const link = placeNewNoteLink({
        sourcePath,
        page: point.page,
        x: point.x,
        y: point.y,
        side: point.side,
        aspect: point.aspect,
        style: noteLinkStyle,
      }, { targetPath: created.relativePath })
      // Not noteLinksRef as it is now: the user may have opened another note while the new one was created.
      await persistNoteLinks(sourcePath, [...noteLinksLoadedFor(noteLinksPathRef.current, sourcePath, noteLinksRef.current), link])
      if (activePathRef.current === sourcePath) setSelectedNoteLinkId(link.id)
      setNoteLinkPlacing(false)
      toast('Verlinkung gesetzt. Tippen öffnet die neue Notiz.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Die Verlinkung konnte nicht erstellt werden.', 'error')
    }
  }, [noteLinkStyle, persistNoteLinks, refreshTree, toast])

  const followPlacedNoteLink = useCallback(async (link: NoteLinkRecord) => {
    const target = localNotePath(treeRef.current, activateNoteLink(link))
    const source = activePathRef.current
    if (!target || !source) return
    // The visit history records the jump; Zurück (Alt+←) returns to the source.
    await openNote(target)
  }, [openNote])

  const importPdfNote = useCallback(async (parent?: string) => {
    const since = ++choicesRef.current.count
    const session = vaultSessionGenerationRef.current
    vaultStructureRevisionRef.current += 1
    const requestedParent = normalizePath(parent ?? settings.defaultFolder ?? '')
    const targetParent = requestedParent && folderPaths(tree).has(requestedParent)
      ? requestedParent
      : undefined
    try {
      const result = await window.fanotes.importPdfNote(targetParent)
      if (!result) return
      if (session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      try {
        await refreshTree()
      } catch (error) {
        console.warn('FaNotes-Dateibaum konnte nach dem PDF-Import nicht aktualisiert werden:', error)
      }
      if (session !== vaultSessionGenerationRef.current) return
      await openMade(result.relativePath, since)
      toast(`PDF „${stripExtension(fileName(result.relativePath))}“ ist jetzt eine Notiz.`, 'success')
      if (parent === undefined && requestedParent && !targetParent) tellMissingFolder(requestedParent)
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) {
        toast(error instanceof Error ? error.message : 'Das PDF konnte nicht als Notiz importiert werden.', 'error')
      }
    }
  }, [openNote, refreshTree, settings.defaultFolder, tellMissingFolder, toast, tree])

  /** The "Importieren" button: several files of many types in one go (desktop); the web build keeps the PDF import. */
  const importFiles = useCallback(async (parent?: string) => {
    const pick = window.fanotes.importFiles
    if (!pick) { await importPdfNote(parent); return }
    const session = vaultSessionGenerationRef.current
    vaultStructureRevisionRef.current += 1
    const requestedParent = normalizePath(parent ?? settings.defaultFolder ?? '')
    const targetParent = requestedParent && folderPaths(tree).has(requestedParent) ? requestedParent : undefined
    const clean = (error: unknown) => (error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : '')
    try {
      const outcome = await pick(targetParent)
      if (!outcome || session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      try { await refreshTree() } catch (error) { console.warn('FaNotes-Dateibaum konnte nach dem Import nicht aktualisiert werden:', error) }
      const convertible = outcome.imported.filter((entry) => entry.kind === 'office' || entry.kind === 'image')
      const converted: string[] = []
      const conversionFailed: string[] = []
      let lastReason = ''
      for (const [index, entry] of convertible.entries()) {
        if (session !== vaultSessionGenerationRef.current) return
        toast(uiFormat('Umwandlung {p1} von {p2} …', 'Converting {p1} of {p2} …', { p1: index + 1, p2: convertible.length }), 'info')
        try {
          const result = entry.kind === 'image'
            ? await (await import('./lib/imagePdf')).importImageDocument(window.fanotes, entry.relativePath, () => session === vaultSessionGenerationRef.current)
            : await window.fanotes.importOfficeDocument?.(entry.relativePath)
          if (!result) throw new Error('')
          converted.push(result.pdfPath)
        } catch (error) {
          conversionFailed.push(entry.name)
          lastReason = clean(error)
        }
      }
      if (session !== vaultSessionGenerationRef.current) return
      if (converted.length) { vaultStructureRevisionRef.current += 1; try { await refreshTree() } catch { /* the tree refreshes on the next change */ } }
      const openable = outcome.imported.filter((entry) => entry.kind === 'pdf' || entry.kind === 'note' || entry.kind === 'html').map((entry) => entry.relativePath)
      const last = converted.length ? converted[converted.length - 1] : openable[openable.length - 1]
      if (last) await openNote(last)
      if (outcome.onenote.length) {
        setWorksheetImportOpen(false)
        setOneNoteDialogOpen(true)
        toast('Wähle die OneNote-Datei im OneNote-Import aus.', 'info')
      }
      const parts: string[] = []
      const importedCount = outcome.imported.length - conversionFailed.length
      if (importedCount > 0) parts.push(uiFormat('Importiert: {p1}.', 'Imported: {p1}.', { p1: importedCount }))
      if (converted.length) parts.push(uiFormat('Als PDF-Notiz umgewandelt: {p1}.', 'Converted to PDF notes: {p1}.', { p1: converted.length }))
      if (outcome.fanote) parts.push(uiFormat('.fanote-Notizen geöffnet: {p1}.', '.fanote notes opened: {p1}.', { p1: outcome.fanote }))
      if (outcome.skipped.length) parts.push(uiFormat('Übersprungen (Dateityp nicht unterstützt): {p1}.', 'Skipped (file type not supported): {p1}.', { p1: outcome.skipped.map((entry) => entry.name).join(', ') }))
      const failedNames = [...outcome.failed.map((entry) => entry.name), ...conversionFailed]
      if (failedNames.length) {
        const reason = lastReason || outcome.failed.map((entry) => entry.reason).find(Boolean) || ''
        parts.push(uiFormat('Nicht importiert oder umgewandelt: {p1}. Originale bleiben unverändert.', 'Not imported or converted: {p1}. Originals stay unchanged.', { p1: failedNames.join(', ') }) + (reason ? ` ${reason}` : ''))
      }
      if (parts.length) toast(parts.join(' '), failedNames.length || (outcome.skipped.length && !importedCount && !outcome.fanote) ? 'error' : 'success')
      if (parent === undefined && requestedParent && !targetParent && outcome.imported.length) tellMissingFolder(requestedParent)
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) toast(clean(error) || 'Die Dateien konnten nicht importiert werden.', 'error')
    }
  }, [importPdfNote, openNote, refreshTree, settings.defaultFolder, tellMissingFolder, toast, tree])

  const createFolder = useCallback(async (parent?: string, startRename = false) => {
    const session = vaultSessionGenerationRef.current
    vaultStructureRevisionRef.current += 1
    if (startRename) holdTypingForNewNote()
    try {
      const created = await window.fanotes.createFolder(parent)
      if (session !== vaultSessionGenerationRef.current) { noNewNote(); return }
      vaultStructureRevisionRef.current += 1
      // An active tag filter hides folders without matching notes: the new folder must stay visible.
      clearTagFilter()
      setRevealPath(created.relativePath)
      await refreshTree()
      if (startRename) setRenameRequest({ path: created.relativePath, token: Date.now() })
      toast(parent ? `Unterordner in „${parent.split('/').pop()}“ erstellt.` : 'Neuer Ordner erstellt.', 'success')
    } catch (error) {
      noNewNote()
      if (session === vaultSessionGenerationRef.current) toast(error instanceof Error ? error.message : 'Ordner konnte nicht erstellt werden.', 'error')
    }
  }, [refreshTree, toast])

  const duplicateFolder = useCallback(async (path: string) => {
    const session = vaultSessionGenerationRef.current
    try {
      // Unsaved text of open notes in the folder goes to disk first, so the copy has it.
      editorRef.current?.flushChanges()
      splitEditorRef.current?.flushChanges()
      for (const [pendingPath, content] of [...pendingWrites.current.entries()]) {
        if (pendingPath.startsWith(`${path}/`) && !await saveContent(pendingPath, content)) return
      }
      vaultStructureRevisionRef.current += 1
      const created = await window.fanotes.duplicateFolder!(path)
      if (session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      clearTagFilter()
      setRevealPath(created.relativePath)
      await refreshTree()
      toast('Ordner dupliziert.', 'success')
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) toast(friendlyFileError(error, 'Der Ordner konnte nicht dupliziert werden.'), 'error')
    }
  }, [refreshTree, saveContent, toast])

  const openFolderPath = useCallback((path: string) => {
    setFolderPathTarget(path)
    setFolderPathInitial([])
    setFolderPathError(null)
    setFolderPathMoved(null)
    setFolderPathConflicts([])
    void window.fanotes.getFolderLocations(path).then((result) => {
      setFolderPathInitial(result.paths)
    }).catch((error: unknown) => {
      setFolderPathError(readableError(error, 'Ordnerpfad konnte nicht gelesen werden.'))
    })
  }, [])

  const saveFolderPath = useCallback(async (paths: string[], moveContents: boolean) => {
    if (!folderPathTarget) return
    const session = vaultSessionGenerationRef.current
    setFolderPathBusy(true)
    setFolderPathError(null)
    try {
      const result = await window.fanotes.setFolderLocations(folderPathTarget, paths, moveContents)
      if (session !== vaultSessionGenerationRef.current) return
      vaultStructureRevisionRef.current += 1
      setFolderPathInitial(result.paths)
      setFolderPathMoved(result.moved)
      setFolderPathConflicts(result.conflicts)
      await refreshTree()
      if (session !== vaultSessionGenerationRef.current) return
      if (result.conflicts.length === 0) {
        setFolderPathTarget(null)
        toast(result.moved > 0 ? (result.moved === 1 ? '1 Datei verschoben.' : `${result.moved} Dateien verschoben.`) : 'Ordnerpfad gespeichert.', 'success')
      }
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) {
        setFolderPathError(readableError(error, 'Ordnerpfad konnte nicht gespeichert werden.'))
      }
    } finally {
      if (session === vaultSessionGenerationRef.current) setFolderPathBusy(false)
    }
  }, [folderPathTarget, refreshTree, toast])

  const setFolderColor = useCallback(async (path: string, color: string | null) => {
    const session = vaultSessionGenerationRef.current
    try {
      await window.fanotes.setFolderColor(path, color)
      if (session !== vaultSessionGenerationRef.current) return
      await refreshTree()
      if (session !== vaultSessionGenerationRef.current) return
      toast(color ? 'Ordnerfarbe gespeichert.' : 'Ordnerfarbe auf Standard zurückgesetzt.', 'success')
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) {
        toast(error instanceof Error ? error.message : 'Ordnerfarbe konnte nicht gespeichert werden.', 'error')
      }
    }
  }, [refreshTree, toast])

  const setFileColor = useCallback(async (path: string, color: string | null) => {
    const session = vaultSessionGenerationRef.current
    try {
      if (!window.fanotes.setFileColor) throw new Error('Dokumentfarben gibt es in dieser Version nicht.')
      await window.fanotes.setFileColor(path, color)
      if (session !== vaultSessionGenerationRef.current) return
      await refreshTree()
      if (session !== vaultSessionGenerationRef.current) return
      toast(color ? 'Dokumentfarbe gespeichert.' : 'Dokumentfarbe auf Standard zurückgesetzt.', 'success')
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) {
        toast(error instanceof Error ? error.message : 'Dokumentfarbe konnte nicht gespeichert werden.', 'error')
      }
    }
  }, [refreshTree, toast])

  /** A calendar lesson: opens the note of that day in the subject's folder, creating folder and note when missing. */
  /**
   * Opens (or creates) the note of a lesson or the revision note of an exam in the subject's folder. The folder comes
   * from `.fanotes/schulnetz/subjects.json` (shared with Kanti+), else the folder-name guess, else a new folder; a
   * guessed or new folder is stored there so every device and Kanti+ keep using it.
   */
  const openSchoolNoteNow = useCallback(async (input: { kind: 'lesson' | 'exam', subject: string, when: string, courseId?: string, room?: string }) => {
    const since = ++choicesRef.current.count
    const session = vaultSessionGenerationRef.current
    const courseId = input.courseId ?? ''
    try {
      const tree = treeRef.current
      const topLevel = tree.filter((entry) => entry.kind === 'folder').map((entry) => entry.name)
      const subjects = parseSubjectsDoc(await window.fanotes.readSchoolSubjects?.().catch(() => null))
      const choice = resolveSubjectFolder(input.subject, courseId, subjects, [...folderPaths(tree)], topLevel)
      const title = input.kind === 'exam' ? examNoteTitle(input.subject, input.when) : lessonNoteTitle(input.subject, input.when)
      const known = [...filePaths(tree)].find((candidate) => candidate.startsWith(`${choice.folder}/${title}.`))
      const remember = autoEntryFor(input.subject, courseId, choice, subjects)
      if (remember) await window.fanotes.writeSchoolSubjects?.({ [remember[0]]: remember[1] }).catch(() => undefined)
      if (known) { await openNote(known); return }
      if (!choice.existing) {
        await window.fanotes.createFolder('', choice.folder)
        vaultStructureRevisionRef.current += 1
      }
      const folderEntry = (function find(list: typeof tree): (typeof tree)[number] | null {
        for (const entry of list) {
          if (entry.kind !== 'folder') continue
          if (entry.relativePath === choice.folder) return entry
          const inner = entry.children ? find(entry.children) : null
          if (inner) return inner
        }
        return null
      })(tree)
      const siblings = (folderEntry?.children ?? []).filter((entry) => entry.kind === 'file').map((entry) => entry.name)
      const markdown = input.kind === 'exam'
        ? examNoteMarkdown({ subject: input.subject, when: input.when, room: input.room ?? '', lessonNotes: earlierLessonNotes(siblings, input.when.slice(0, 10)) })
        : lessonNoteMarkdown(input.subject, input.when)
      const result = await window.fanotes.createNote(choice.folder, title)
      if (session !== vaultSessionGenerationRef.current) return
      // The starter text: createNote returns the logical .md path for a .fanote note too, and writeFile writes it into
      // the archive, so every new note opens with it. Only a non-Markdown path (none today) stays as created.
      if (/\.(md|markdown)$/iu.test(result.relativePath)) await window.fanotes.writeFile(result.relativePath, markdown).catch(() => undefined)
      vaultStructureRevisionRef.current += 1
      await refreshTree()
      if (session !== vaultSessionGenerationRef.current) return
      await openMade(result.relativePath, since)
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) toast(error instanceof Error ? error.message : 'Die Notiz zur Stunde konnte nicht geöffnet werden.', 'error')
    }
  }, [openNote, refreshTree, toast])
  // Clicks run one after the other, and each reads the newest tree: a double click opens the note (and folder) the first
  // click created instead of making "Mathe 2" and a second note.
  const schoolNoteQueueRef = useRef<Promise<void>>(Promise.resolve())
  const openSchoolNote = useCallback((input: { kind: 'lesson' | 'exam', subject: string, when: string, courseId?: string, room?: string }): Promise<void> => {
    const run = schoolNoteQueueRef.current.then(() => openSchoolNoteNow(input))
    schoolNoteQueueRef.current = run.catch(() => undefined)
    return run
  }, [openSchoolNoteNow])
  const openLessonNote = useCallback((subject: string, when: string, courseId = '') => openSchoolNote({ kind: 'lesson', subject, when, courseId }), [openSchoolNote])
  /** The folders the Kanti+ tab's subject list offers (all of them) and guesses from (top-level). */
  const kantiFolders = useMemo(() => (kantiOpen ? { all: [...folderPaths(tree)], top: tree.filter((entry) => entry.kind === 'folder').map((entry) => entry.name) } : { all: [], top: [] }), [kantiOpen, tree])

  /** Ctrl+Shift+N: appends a to-do line to the root note "Inbox" (created when missing); an open Inbox tab takes it live. */
  const captureToInbox = useCallback(async (text: string): Promise<boolean> => {
    const session = vaultSessionGenerationRef.current
    const entry = formatCaptureEntry(text, new Date())
    if (!entry) return false
    try {
      const inboxPath = 'Inbox.md'
      // An open Inbox hands its changes over in coalesced batches: flush the editor first so the last keystrokes are not overwritten.
      const inboxOpen = tabsRef.current.some((tab) => tab.path === inboxPath)
      const current = inboxOpen ? noteContentFlushed(inboxPath) : latestNoteContent(inboxPath)
      if (current === null && !filePaths(treeRef.current).has(inboxPath)) {
        const created = await window.fanotes.createNote(undefined, 'Inbox')
        if (session !== vaultSessionGenerationRef.current) return false
        await window.fanotes.writeFile(created.relativePath, appendCapture('', entry, 'Inbox'))
        vaultStructureRevisionRef.current += 1
        await refreshTree()
      } else await changeNoteText(inboxPath, (text) => appendCapture(text, entry, 'Inbox'))
      if (session === vaultSessionGenerationRef.current) toast('Zum Posteingang hinzugefügt.', 'success')
      return true
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) toast(error instanceof Error ? error.message : 'Der Posteingang konnte nicht gespeichert werden.', 'error')
      return false
    }
  }, [changeNoteText, latestNoteContent, noteContentFlushed, refreshTree, toast])

  /** Opens "Verschieben nach …" for entries that can move (flushes nothing itself; moveEntry saves first). */
  const openMoveTo = useCallback((paths: string[]) => {
    const list = paths.filter((item) => Boolean(item) && !isExternalNotePath(item))
    if (list.length) setMoveToPaths(list)
  }, [])


  const remapNotePaperPaths = useCallback((from: string, to: string | null) => {
    remapHeadingFolds(headingFoldScopeRef.current, from, to)
    setNotePaperByPath((current) => {
      const next = { ...current }
      Object.entries(current).forEach(([candidate, style]) => {
        if (candidate !== from && !candidate.startsWith(`${from}/`)) return
        delete next[candidate]
        if (to !== null) next[candidate === from ? to : `${to}${candidate.slice(from.length)}`] = style
      })
      return next
    })
  }, [])

  const renamedPageStatsKey = (key: string, from: string, to: string) => (
    key === from || key.startsWith(`${from}/`)
      ? (key === from ? to : `${to}${key.slice(from.length)}`)
      : key
  )

  const remapPageStats = useCallback((from: string, to: string) => {
    const next = new Map<string, PageStatsSession>()
    pageStatsRef.current.forEach((session, key) => {
      next.set(renamedPageStatsKey(key, from, to), session)
    })
    pageStatsRef.current = next
    pageStatsUnreadableRef.current = new Set([...pageStatsUnreadableRef.current].map((key) => renamedPageStatsKey(key, from, to)))
    const nextInk = new Map<string, Record<string, unknown>>()
    pendingHistoryInkRef.current.forEach((ink, key) => {
      nextInk.set(renamedPageStatsKey(key, from, to), ink)
    })
    pendingHistoryInkRef.current = nextInk
  }, [])

  const forgetPageStats = useCallback((path: string) => {
    for (const key of [...pageStatsRef.current.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) pageStatsRef.current.delete(key)
    }
    for (const key of [...pageStatsUnreadableRef.current]) {
      if (key === path || key.startsWith(`${path}/`)) pageStatsUnreadableRef.current.delete(key)
    }
    for (const key of [...pendingHistoryInkRef.current.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) pendingHistoryInkRef.current.delete(key)
    }
  }, [])

  // Another note took the place of an open one (lib/replacedNote.ts).
  const openPaths = JSON.stringify(tabs.map((tab) => tab.path))
  /** `taking`: from the first save of the old note until its tab has the new one. */
  const replacedNotesRef = useRef({ busy: new Set<string>(), taking: new Set<string>(), told: new Set<string>(), progress: new Map<string, ReplacedNoteProgress>() })
  useEffect(() => {
    const open = JSON.parse(openPaths) as string[]
    // A tab that was closed on the way is opened anew with the note that is there: nothing goes on for it.
    const { progress, told } = replacedNotesRef.current
    for (const [path, { taken }] of progress) {
      if (open.includes(path) || (taken?.notePath && open.includes(taken.notePath))) continue
      progress.delete(path)
      told.delete(path)
      for (const locked of [path, taken?.notePath]) if (locked && tabHoldsRef.current[locked]?.kind === 'resolving') setTabHold(locked, null)
    }
    void window.fanotes.reportWindowNotes?.({ open }).catch(() => undefined)
  }, [openPaths, bootstrap?.vaultPath, setTabHold, tabHoldsRef])
  const keepBesideRef = useRef<(path: string, text: string) => Promise<string | null>>(async () => null)
  /** The tab of `path` starts anew with the note that is there now (`notePath`). Fails without a change to the tab, which stays locked. */
  const loadReplacedNote = useCallback(async (path: string, taken: TakenNote): Promise<void> => {
    const { notePath } = taken
    if (!tabsRef.current.some((tab) => tab.path === path)) return
    const [wasActive, wasSplit] = [activePathRef.current === path, splitPathRef.current === path]
    if (wasActive) { leaveSheet(path, null, { gone: true }); activePathRef.current = null; setActivePath(null) }
    if (wasSplit) { splitPathRef.current = null; setSplitPath(null) }
    // The editor and the board that go still remember their state while they unmount: let that happen first.
    await new Promise<void>((resolve) => {
      const timeout = window.setTimeout(resolve, CONFLICT_FRAME_WAIT_MS)
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => { window.clearTimeout(timeout); resolve() }))
    })
    let fresh: NoteTab | null = null
    const old = tabsRef.current.find((tab) => tab.path === path)
    if (!old) return
    // Keys pressed while the tab was locked waited in its editor and came out as it closed: they belong to the old note too.
    try {
      if (notePath) fresh = await readNoteTab(notePath)
      const late = pendingWrites.current.get(path)
      if (late !== undefined && !isPdfNotePath(path) && !sameNoteText(late, old.savedContent)) {
        if (taken.copyPath) await window.fanotes.writeFile(taken.copyPath, late)
        else taken.copyPath = await keepBesideRef.current(path, late) ?? undefined
        if (!taken.copyPath) throw new Error('no copy')
      }
    } catch (error) {
      replacedNotesRef.current.taking.delete(path)
      if (wasActive && !activePathRef.current) await openNote(path).catch(() => undefined)
      if (wasSplit && !splitPathRef.current && activePathRef.current !== path) { splitPathRef.current = path; setSplitPath(path) }
      throw error
    }
    const timer = saveTimers.current.get(path)
    if (timer) window.clearTimeout(timer)
    saveTimers.current.delete(path)
    pendingWrites.current.delete(path)
    tabOwnWritesRef.current.delete(path)
    conflictBoardsRef.current.delete(path)
    preparedInkRef.current = null
    preparedCompanionRef.current = null
    forgetPageStats(path)
    forgetHistoryState(path)
    if (isPdfNotePath(path)) await import('./lib/pdfPrepare').then((module) => module.discardPreparedPdfDocument()).catch(() => undefined)
    const there = tabsRef.current.some((tab) => tab.path !== path && tab.path === notePath)
    const next = (current: NoteTab[]) => current.flatMap((tab) => (tab.path !== path ? [tab] : fresh && !there ? [{ ...fresh, pinned: tab.pinned, popout: tab.popout, hidden: tab.hidden }] : []))
    tabsRef.current = next(tabsRef.current)
    showTabsNow(next)
    forgetTabSnapshot(path)
    replacedNotesRef.current.taking.delete(path)
    // Locked until the main process knows that the new note is shown.
    setTabHold(path, null)
    if (fresh) setTabHold(fresh.path, { kind: 'resolving', at: Date.now() })
    await refreshTree().catch(() => undefined)
    if (!fresh) return
    // Who goes on typing would type into a note they have not seen: the new one waits for a click.
    forgetTyping()
    if (wasActive && !activePathRef.current) await openNote(fresh.path).catch(() => undefined)
    if (wasSplit && !splitPathRef.current && activePathRef.current !== fresh.path) { splitPathRef.current = fresh.path; setSplitPath(fresh.path) }
  }, [forgetPageStats, openNote, readNoteTab, refreshTree, setTabHold, showTabsNow])
  /**
   * Strokes made on the picture of the old note, or before it had its board, go onto its page first, and a pen that writes there
   * finishes: the copy of the old note has all of it then. Meanwhile the note is saved as ever, into its working copy; the main
   * process keeps that until this window takes the new note, and writes nothing to the file. A lost pen (cancelled, window left,
   * no more samples) ends the wait. False: something is not saved. It stays on the page, and the main process asks again.
   */
  const oldNoteSaved = useCallback(async (path: string): Promise<boolean> => {
    const keptFor = () => [...keptStrokesRef.current].filter((kept) => kept.path === path)
    const strokesWait = () => keptFor().some((kept) => kept.waits())
    const writing = () => strokesWait() || leavingRef.current.some((left) => left.path === path && left.watch.penDown()) || (activePathRef.current === path && Boolean(drawingBoardRef.current?.penDown() || drawingBoardRef.current?.penRests()))
    const until = performance.now() + LEAVING_PEN_LIMIT_MS
    let writingAt = writing() ? performance.now() : -Infinity
    while (performance.now() - writingAt < PEN_PAUSE_MS && performance.now() < until) {
      await new Promise((resolve) => { window.setTimeout(resolve, 50) })
      if (writing()) writingAt = performance.now()
    }
    if (strokesWait() || (activePathRef.current === path && !await flushLayersNow())) return false
    // A stroke made as it was left goes along as well.
    await lateInkSaved(path)
    if (lateInkFor(path)) return false
    for (const kept of keptFor()) kept.end()
    return true
  }, [flushLayersNow, lateInkFor, lateInkSaved])
  const noteReplaced = useCallback(async ({ archivePath, notePath: path }: { archivePath: string; notePath: string }) => {
    const { busy, taking, told, progress } = replacedNotesRef.current
    const api = window.fanotes
    if (busy.has(path) || !api.takeReplacedNote || !api.showsReplacedNote) return
    if (!progress.has(path) && !tabsRef.current.some((tab) => tab.path === path)) return
    busy.add(path)
    const done: ReplacedNoteProgress = progress.get(path) ?? {}
    const tellKept = () => {
      if (!told.has(path)) toast(uiFormat('Eine andere Notiz heisst jetzt „{p1}“. Deine Änderungen an der bisherigen liessen sich noch nicht als Kopie sichern. Sie bleiben hier offen.', 'Another note is now called “{p1}”. Your changes to the previous one could not be saved as a copy yet. They stay open here.', { p1: stripExtension(fileName(path)) }), 'error')
      told.add(path)
    }
    try {
      if (!done.taken && !await oldNoteSaved(path)) { tellKept(); return }
      taking.add(path)
      // The deleted file that this tab waited for is another note now: what the tab has belongs into the old one's copy.
      if (!done.taken && tabHoldsRef.current[path]?.kind === 'deleted') setTabHold(path, null)
      const result = await takeReplacedNote({
        saveAndLock: async () => {
          // A board with unsaved ink is not closed: `unsaved` says so then, and nothing is taken.
          if (activePathRef.current === path && !await flushDrawing(true)) return
          // Handwriting that could not be saved so far, as while the file was missing: it is the old note's as well.
          if (unsavedInk.waitsFor(path)) await unsavedInk.flush()
          await prepareConflictFiles([path], { lock: true })
        },
        unsaved: () => conflictBusyReason(path) !== null || unsavedInk.waitsFor(path),
        unlock: (taken) => releaseConflictFiles([...new Set([path, taken?.notePath ?? path])]),
        leaveShares: async () => { userShares.leaveNote(path); await publicShareLive.leaveNote(path) },
        take: () => api.takeReplacedNote!(archivePath),
        load: (taken) => loadReplacedNote(path, taken),
        loaded: () => api.showsReplacedNote!(archivePath),
      }, done)
      const name = stripExtension(fileName(path))
      // Until it worked, the main process asks again every few seconds.
      const { taken } = done
      if (result.result === 'locked' && tabsRef.current.some((tab) => tab.path === path || tab.path === taken?.notePath)) progress.set(path, done)
      else progress.delete(path)
      if (result.result === 'kept') { tellKept(); return }
      if (result.result === 'locked') {
        if (!told.has(path)) toast(uiFormat('Eine andere Notiz heisst jetzt „{p1}“, liess sich aber noch nicht laden. Solange ist sie gesperrt. FaNotes versucht es weiter.', 'Another note is now called “{p1}”, but it could not be loaded yet. It is locked until then. FaNotes keeps trying.', { p1: name }), 'error')
        told.add(path)
        return
      }
      told.delete(path)
      if (result.result !== 'shown') return
      const { copyPath } = result
      if (copyPath) toast(uiFormat('Eine andere Notiz heisst jetzt „{p1}“. Deine bisherige mit deinen Änderungen heisst „{p2}“.', 'Another note is now called “{p1}”. Your previous one with your changes is called “{p2}”.', { p1: name, p2: stripExtension(fileName(copyPath)) }), 'info', { label: uiText('Öffnen', 'Open'), run: () => { void openNote(copyPath) } }, 'notice')
    } finally {
      busy.delete(path)
      taking.delete(path)
    }
  }, [conflictBusyReason, flushDrawing, unsavedInk, loadReplacedNote, oldNoteSaved, openNote, prepareConflictFiles, releaseConflictFiles, setTabHold, tabHoldsRef, toast])
  const noteReplacedRef = useRef(noteReplaced)
  noteReplacedRef.current = noteReplaced
  useEffect(() => window.fanotes.onNoteReplaced?.((note) => { void noteReplacedRef.current(note) }), [])

  /** The split, the history and the closed-tab stack follow a renamed or moved entry. */
  const remapWorkspacePaths = useCallback((from: string, to: string) => {
    recordNoteMove(from, to)
    movedPathsRef.current.delete(to)
    movedPathsRef.current.set(from, { to, at: Date.now() })
    for (const path of [...reusedPathsRef.current]) if (path === from || path.startsWith(`${from}/`)) reusedPathsRef.current.delete(path)
    remapSavedPaperViewMemory(from, to)
    remapSavedNoteCarets(from, to)
    // The open note may have no mode on record yet (a new one goes on with the mode in use): the pen stays out when it gets its name.
    const modePath = modePathRef.current && remapPath(modePathRef.current, from, to)
    if (modePath) writeDocInputMode(modePathRef.current!, drawingOpenRef.current)
    remapDocInputModes(from, to)
    if (modePath) modePathRef.current = modePath
    remapSavedPdfTurns(from, to)
    // An open web page (.html) follows its file like a note tab does.
    setHtmlTabs((current) => current.some((tab) => remapPath(tab.path, from, to) !== null) ? current.map((tab) => {
      const next = remapPath(tab.path, from, to)
      return next === null ? tab : { path: next, title: tab.title === fileName(tab.path) ? fileName(next) : tab.title }
    }) : current)
    setHtmlActivePath((current) => (current ? remapPath(current, from, to) ?? current : current))
    const nextHistory = remapNoteHistory(noteHistoryRef.current, from, to)
    noteHistoryRef.current = nextHistory
    setNoteHistory(nextHistory)
    closedTabsRef.current = closedTabsRef.current.map((path) => remapPath(path, from, to) ?? path)
    pinStore.move(from, to)
    updatePinnedNotes((current) => current.map((path) => remapPath(path, from, to) ?? path))
    // The tag index follows the file; otherwise the old tags would stay behind and a new note at the old path would inherit them.
    for (const [timerPath, timer] of [...tagIndexTimers.current]) {
      if (timerPath === from || timerPath.startsWith(`${from}/`)) { window.clearTimeout(timer); tagIndexTimers.current.delete(timerPath) }
    }
    setTagIndex((current) => remapPathKeys(current, from, to))
  }, [pinStore, updatePinnedNotes])

  const forgetWorkspacePaths = useCallback((path: string) => {
    setSplitPath((current) => (current && (current === path || current.startsWith(`${path}/`)) ? null : current))
    // A trashed web page closes its tab.
    const gone = (entry: string) => entry === path || entry.startsWith(`${path}/`)
    setHtmlTabs((current) => current.some((tab) => gone(tab.path)) ? current.filter((tab) => !gone(tab.path)) : current)
    setHtmlActivePath((current) => (current && gone(current) ? null : current))
    const nextHistory = forgetNoteHistory(noteHistoryRef.current, path)
    noteHistoryRef.current = nextHistory
    setNoteHistory(nextHistory)
    closedTabsRef.current = closedTabsRef.current.filter((entry) => entry !== path && !entry.startsWith(`${path}/`))
    // A pin must not outlive its note: a new note with the same path would otherwise show up pinned.
    pinStore.move(path, null)
    updatePinnedNotes((current) => current.filter((entry) => entry !== path && !entry.startsWith(`${path}/`)))
    for (const [timerPath, timer] of [...tagIndexTimers.current]) {
      if (timerPath === path || timerPath.startsWith(`${path}/`)) { window.clearTimeout(timer); tagIndexTimers.current.delete(timerPath) }
    }
    setTagIndex((current) => dropPathKeys(current, path))
  }, [pinStore, updatePinnedNotes])

  /**
   * The open tabs, the active note and the second pane follow a renamed or moved file or folder. The refs are behind the state
   * until React has rendered, and whatever runs before that must already find the note at its new path: `updateContentFor`
   * would drop the words typed meanwhile, or the corrected heading.
   */
  const followOpenPaths = useCallback((from: string, to: string) => {
    const follow = (tab: NoteTab): NoteTab => {
      const next = remapPath(tab.path, from, to)
      return next === null ? tab : { ...tab, path: next, title: stripExtension(fileName(next)) }
    }
    const followPath = <P extends string | null>(path: P) => (path ? remapPath(path, from, to) ?? path : path) as P
    // First the names: the pages below are drawn by them, and must stay the pages they are.
    carryNoteNames([...tabsRef.current.map((tab) => tab.path), ...[activePathRef.current, splitPathRef.current].filter((path) => path !== null)], (path) => remapPath(path, from, to))
    // What the open page knows its note by. It is not read again: a stroke or a letter of this moment stays where it is.
    for (const ref of [textFieldSavePathRef, noteLinksPathRef, noteBackupsReadyPathRef, textFieldsWrittenPathRef, textFieldsPathRef, textFieldsChangedPathRef, sharedWritablePathRef]) ref.current = followPath(ref.current)
    for (const ref of [grownLinksRef, pendingTextFieldPlacesRef, carriedInkRef]) if (ref.current) ref.current.path = followPath(ref.current.path)
    for (const kept of keptStrokesRef.current) kept.path = followPath(kept.path)
    textFieldBasesRef.current = new Map([...textFieldBasesRef.current].map(([path, known]) => [followPath(path), known]))
    pdfSideRef.current?.follow(followPath)
    drawingSessionRef.current = { ...drawingSessionRef.current, path: followPath(drawingSessionRef.current.path) }
    setDrawingSession((session) => ({ ...session, path: followPath(session.path) }))
    setInkReadPath(followPath)
    setInkPagePath(followPath)
    tabsRef.current = tabsRef.current.map(follow)
    activePathRef.current = followPath(activePathRef.current)
    splitPathRef.current = followPath(splitPathRef.current)
    // A page on its way to the board goes on under the new name.
    const owed = inkOwedRef.current
    if (owed && followPath(owed) !== owed) {
      inkOwedRef.current = null
      if (remakeOwedRef.current) remakeOwedRef.current = followPath(remakeOwedRef.current)
      if (activePathRef.current === followPath(owed)) bringInkRef.current(followPath(owed))
    }
    setTabs((current) => current.map(follow))
    setActivePath(followPath)
    setSplitPath(followPath)
    noteMoveShown(from)
  }, [])

  /**
   * The window takes over the new path of a note or folder whose file is there already: tabs, unsaved text and what is remembered
   * for it. One part that fails keeps none of the others back, or the note's next save would go to the old name. Returns the
   * unsaved text, which now belongs to the new path.
   */
  const takeNewPath = useCallback((path: string, nextPath: string): [string, string][] => {
    const movedPending: [string, string][] = []
    vaultStructureRevisionRef.current += 1
    try {
      eachStep([
        () => remapNotePaperPaths(path, nextPath),
        () => remapWorkspacePaths(path, nextPath),
        () => remapPageStats(path, nextPath),
        () => [...saveTimers.current.entries()].forEach(([timerPath, timer]) => {
          if (remapPath(timerPath, path, nextPath) === null) return
          window.clearTimeout(timer)
          saveTimers.current.delete(timerPath)
        }),
        () => followOpenPaths(path, nextPath),
        () => [...pendingWrites.current.entries()].forEach(([pendingPath, content]) => {
          const movedPath = remapPath(pendingPath, path, nextPath)
          if (movedPath === null) return
          pendingWrites.current.delete(pendingPath)
          pendingWrites.current.set(movedPath, content)
          movedPending.push([movedPath, content])
        }),
      ])
    } finally { noteMoveShown(path) }
    return movedPending
  }, [followOpenPaths, remapNotePaperPaths, remapPageStats, remapWorkspacePaths])

  /** Everything open or remembered under a note's path follows it to its new one (the file is there already). */
  const followRenamedPath = useCallback(async (path: string, nextPath: string, refresh = true) => {
    const renamedPending = takeNewPath(path, nextPath)
    try {
      if (refresh) await refreshTree()
    } finally {
      await Promise.all(renamedPending.map(([renamedPath, content]) => saveContent(renamedPath, content)))
    }
  }, [refreshTree, saveContent, takeNewPath])

  const showMovedRef = useRef<(items: MovedItem[], folder: string) => void>(() => undefined)
  const beginChangeRef = useRef<() => EntryChange>(() => { throw new Error('not rendered yet') })
  const renameEntry = useCallback(async (path: string, nextName: string) => {
    if (refuseOutsideNote(path, 'Umbenennen gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    const change = beginChangeRef.current()
    const { session } = change
    const active = activePathRef.current
    const split = splitPathRef.current
    if (split && (split === path || split.startsWith(`${path}/`))) splitEditorRef.current?.settleHeldTyping()
    if (active && (active === path || active.startsWith(`${path}/`))) {
      editorRef.current?.settleHeldTyping()
      if (!await flushDocumentLayers()) {
        toast('Umbenennen abgebrochen: Handschrift oder Arbeitsblatt konnte nicht sicher gespeichert werden.', 'error')
        return
      }
    }
    vaultStructureRevisionRef.current += 1
    // A note stored as .fanote is tracked by sync under its archive path, not under the logical `path`.
    const syncPath = syncPathOfEntry(treeRef.current, path)
    const inside = filesInFolder(treeRef.current, path)
    // The names first, then the saves being written (whileNoteMoves), then the look: nothing may be waited for between it and the file call.
    const left = await syncEngine.beginLeaving(syncPath)
    let nextPath: string
    let failure: Error | null = null
    try {
      const moved = await whileNoteMoves(path, async () => {
        const ready = await change.before(syncPath, inside)
        if (!ready) return null
        return { to: await window.fanotes.renameEntry(path, nextName, ready.vaultId), ready }
      }, (done) => done?.to || undefined)
      if (!moved) { left(true); return }
      const { ready } = moved
      nextPath = moved.to
      // The file has moved: from here on nothing may keep the tabs from following it.
      if (nextPath && nextPath !== path) {
        const goneWith = await filesGoneWith(path).catch(() => null)
        failure = eachStep([
          () => syncEngine.markGone(syncPath, goneWith),
          () => accountStatsRef.current?.move(path, nextPath),
          () => followSharesToPath(path, syncPath, nextPath, ready.vaultId, inside, ready.there),
        ])
      }
    } finally { left() }
    if (session !== vaultSessionGenerationRef.current) { noteMoveShown(path); return }
    await followRenamedPath(path, nextPath)
    if (failure) toast(failure.message, 'error')
    // The generated "# Untitled note" first line follows the new name; a heading the user wrote stays.
    if (/\.(?:md|markdown)$/iu.test(nextPath) && nextPath !== path) {
      const oldStem = stripExtension(fileName(path))
      const newStem = stripExtension(fileName(nextPath))
      try {
        const openTab = tabsRef.current.find((tab) => tab.path === nextPath || tab.path === path)
        if (openTab) {
          // With the letters its editor has not reported yet: the new heading must not be put into an older text.
          if (nextPath === splitPathRef.current) splitEditorRef.current?.flushChanges()
          const current = noteContentFlushed(nextPath)
          const updated = retitleGeneratedHeading(current, oldStem, newStem)
          if (updated !== null) updateContentFor(nextPath, updated)
        } else await changeNoteText(nextPath, (text) => retitleGeneratedHeading(text, oldStem, newStem) ?? text)
      } catch (error) {
        console.warn('FaNotes: Überschrift der umbenannten Notiz konnte nicht angepasst werden:', error)
        if (error instanceof NoteInUseError) toast(error.message, 'info')
      }
    }
    return nextPath
  }, [changeNoteText, flushDocumentLayers, followRenamedPath, noteContentFlushed, toast, updateContentFor])

  // A PDF and a note of one name (docs/FANOTE_FORMAT.md 11.6): why the first stroke did not start, and the way out. Never without the tap.
  useEffect(() => onFamdRefusal(({ text, pdfPath }) => {
    toast(text, 'info', pdfPath && window.fanotes.pdfOwnName ? {
      label: uiText('Dem PDF einen eigenen Namen geben', 'Give the PDF its own name'),
      run: () => {
        void (async () => {
          const name = await window.fanotes.pdfOwnName?.(pdfPath)
          if (name) await renameEntry(pdfPath, name)
        })().catch((error: unknown) => toast(error instanceof Error ? error.message : uiText('Das PDF konnte nicht umbenannt werden.', 'The PDF could not be renamed.'), 'error'))
      },
    } : undefined, WHY)
  }), [renameEntry, toast])
  // The sync was bringing a file of the name when the page was opened: now it is known whose the handwriting is, and the page shows it.
  useEffect(() => onFamdSettled({
    open: (path) => activePathRef.current === path || splitPathRef.current === path,
    bring: async (path) => {
      if (isPdfNotePath(path)) await (await loadPdfNoteViewModule()).pdfFrameAgain(path)
      if (!await reloadCleanTab(path, true)) await checkTabPathRef.current(path)
    },
  }), [reloadCleanTab])
  useEffect(() => { void famdPageOpened(activeTab?.path) }, [activeTab?.path])
  useEffect(() => { void famdPageOpened(splitTab?.path) }, [splitTab?.path])
  useEffect(() => {
    void refreshFamdOwner(activePathRef.current)
    void refreshFamdOwner(splitPathRef.current)
  }, [tree])

  nameFreshNoteRef.current = async (path, stem) => {
    // Its last words and its statistics are written first: a write still under way would look for the old name.
    await Promise.resolve()
    for (let round = 0; round < 5; round += 1) {
      await Promise.allSettled([...(runningSavesRef.current.get(path) ?? [])])
      const unsaved = pendingWrites.current.get(path)
      if (unsaved === undefined && !runningSavesRef.current.has(path)) break
      if (unsaved !== undefined && !await saveContent(path, unsaved)) return
    }
    if (pendingWrites.current.has(path) || tabHoldsRef.current[path]) return
    const text = tabsRef.current.find((tab) => tab.path === path)?.content ?? await window.fanotes.readFile(path).catch(() => null)
    const wanted = text === null ? null : ownPathForNewNote(path, stem, text, bootstrap?.vaultPath ?? '')
    if (!wanted) return
    // On the screen again: the name comes when it is left the next time.
    if (activePathRef.current === path || splitPathRef.current === path) { freshNoteRef.current ??= { path, stem }; return }
    // Taken already: the note keeps its first name.
    if (collectNotePaths(treeRef.current).some((entry) => entry.toLocaleLowerCase() === wanted.toLocaleLowerCase())) return
    // renameEntry raises the revision twice: before the rename and after it.
    namedRevisionRef.current = vaultStructureRevisionRef.current + 2
    await renameEntry(path, fileName(wanted)).catch((error) => console.warn('FaNotes: a new note could not take its title as its name:', error))
  }

  // A PDF, page or writing project called like the task list or the calendar makes room for it (docs/MANAGED_NOTES_MERGE.md).
  useEffect(() => {
    setManagedNameClearer(async (title) => {
      const tree = await refreshTree()
      for (const { path, name } of notesInTheWay(tree, title)) await renameEntry(path, name)
    })
    return () => setManagedNameClearer(async () => undefined)
  }, [refreshTree, renameEntry])

  /** After an import of old notes: open notes and the sidebar first, then the notice, so it never speaks of a state the sidebar does not show. */
  showOldNotesImportRef.current = async (result) => {
    const session = vaultSessionGenerationRef.current
    for (const { from, to } of result.renamed) {
      accountStatsRef.current?.move(from, to)
      await followRenamedPath(from, to, false).catch(() => undefined)
    }
    // Reads the tree again, and open notes whose path belongs to another archive now. The watcher would do it only
    // after a second, on a network drive after up to two minutes.
    await applyRemoteChanges({ written: result.reread, removed: [] }).catch(() => undefined)
    void fanoteMigration.refresh()
    if (session !== vaultSessionGenerationRef.current) return
    const { text, stays } = importNotice(result)
    toast(text, 'info', { label: uiText('Ansehen', 'View'), run: () => openSettings('experimental', 'settings-experimental') }, stays ? 'stay' : 'notice')
  }

  /**
   * An open note whose file was renamed or moved outside FaNotes: the tab, the
   * split, the history and the statistics follow it, as they do for a rename in
   * the app (without the file operation, which already happened). Returns the
   * unsaved text that now belongs to the new path; the caller saves it there.
   */
  const retargetOpenNote = useCallback((from: string, to: string): Array<[string, string]> => {
    remapNotePaperPaths(from, to)
    remapWorkspacePaths(from, to)
    remapPageStats(from, to)
    moveTabState(from, to)
    vaultStructureRevisionRef.current += 1
    const timer = saveTimers.current.get(from)
    if (timer) window.clearTimeout(timer)
    saveTimers.current.delete(from)
    followOpenPaths(from, to)
    const moved: Array<[string, string]> = []
    const unsaved = pendingWrites.current.get(from)
    if (unsaved !== undefined) {
      pendingWrites.current.delete(from)
      pendingWrites.current.set(to, unsaved)
      moved.push([to, unsaved])
    }
    // The main process did not move this file: the board gets its page once more as a version of the file under this name.
    if (activePathRef.current === to && drawingSessionRef.current.document) bringInkRef.current(to, { remake: true })
    return moved
  }, [followOpenPaths, moveTabState, remapNotePaperPaths, remapPageStats, remapWorkspacePaths])

  useArchiveReadOnly(window.fanotes?.platform === 'web', tree, useMemo(() => tabs.map((tab) => tab.path), [tabs]), tabHolds, tabHoldsRef, setTabHold)
  const externalTabs = useExternalTabChanges({
    holdsRef: tabHoldsRef,
    setHold: setTabHold,
    ownWritesRef: tabOwnWritesRef,
    savesRef: tabSavesRef,
    tabsRef,
    setTabs,
    pendingWrites,
    saveTimers,
    treeRef,
    mutatingEntryPathsRef,
    vaultSessionGenerationRef,
    activePathRef,
    flushEditors: () => {
      editorRef.current?.flushChanges()
      splitEditorRef.current?.flushChanges()
    },
    flushDocumentLayers,
    reloadCleanTab,
    noteShown,
    takeArrivedText,
    retargetOpenNote,
    settleTyping: (path: string) => {
      if (activePathRef.current === path) editorRef.current?.settleHeldTyping()
      if (splitPathRef.current === path) splitEditorRef.current?.settleHeldTyping()
    },
    saveContent,
    refreshTree,
    toast,
    deviceName: () => settingsRef.current.syncDeviceName ?? '',
  })
  parkHeldTabRef.current = externalTabs.parkHeldTab
  keepBesideRef.current = externalTabs.writeConflictCopy
  checkTabPathRef.current = externalTabs.checkPath
  settleTabPathRef.current = externalTabs.settlePath
  useExternalFilePolling(tabsRef, externalTabs.checkPath)
  const { treeShown } = externalTabs
  useEffect(() => treeShown(tree), [tree, treeShown])

  /** `change`: one of several that are moved in one go. */
  /** `moved`: takes the entry instead of a message of its own (several in one go, or the way back). */
  const moveEntry = useCallback(async (path: string, destFolder = '', change: EntryChange = beginChangeRef.current(), told?: { restoreName?: string; moved?: (item: MovedItem) => void; failed?: (reason: string) => void }): Promise<string | undefined> => {
    const { session } = change
    const failed = told?.failed ?? ((reason: string) => toast(reason, 'error'))
    const active = activePathRef.current
    const split = splitPathRef.current
    if (split && (split === path || split.startsWith(`${path}/`))) splitEditorRef.current?.settleHeldTyping()
    if (active && (active === path || active.startsWith(`${path}/`))) {
      editorRef.current?.settleHeldTyping()
      if (!await flushDocumentLayers()) {
        failed('Verschieben abgebrochen: Handschrift oder Arbeitsblatt konnte nicht sicher gespeichert werden.')
        return
      }
    }
    vaultStructureRevisionRef.current += 1
    try {
      const syncPath = syncPathOfEntry(treeRef.current, path)
      const inside = filesInFolder(treeRef.current, path)
      const left = await syncEngine.beginLeaving(syncPath)
      let nextPath: string
      let failure: Error | null = null
      try {
        const done = await whileNoteMoves(path, async () => {
          const ready = await change.before(syncPath, inside)
          if (!ready) return null
          return { to: await window.fanotes.moveEntry(path, destFolder, ready.vaultId, told?.restoreName), ready }
        }, (result) => result?.to || undefined)
        if (!done) { left(true); return }
        const { ready } = done
        nextPath = done.to
        // As in `renameEntry`: nothing may keep the tabs from following.
        if (nextPath && nextPath !== path) {
          const goneWith = await filesGoneWith(path).catch(() => null)
          failure = eachStep([
            () => syncEngine.markGone(syncPath, goneWith),
            () => accountStatsRef.current?.move(path, nextPath),
            () => followSharesToPath(path, syncPath, nextPath, ready.vaultId, inside, ready.there),
          ])
        }
      } finally { left() }
      if (session !== vaultSessionGenerationRef.current) { noteMoveShown(path); return }
      if (nextPath === path) return
      const movedPending = takeNewPath(path, nextPath)
      const item = { from: path, to: nextPath, turn: noteMoveTurn() }
      if (destFolder) setRevealPath(destFolder)
      try {
        await refreshTree()
      } finally {
        await Promise.all(movedPending.map(([movedPath, content]) => saveContent(movedPath, content)))
      }
      if (failure) { toast(failure.message, 'error'); return nextPath }
      if (told?.moved) told.moved(item)
      else showMovedRef.current([item], destFolder)
      return nextPath
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) {
        failed(error instanceof Error ? error.message : 'Verschieben fehlgeschlagen.')
      }
    }
  }, [flushDocumentLayers, refreshTree, saveContent, takeNewPath, toast])

  /** Several are moved in one go: none of them after another vault was opened. */
  const moveEntries = useCallback((paths: string[]) => {
    const change = beginChangeRef.current()
    change.ahead(paths.map((path) => ({ file: syncPathOfEntry(treeRef.current, path), inside: filesInFolder(treeRef.current, path) })))
    if (paths.length < 2) return async (path: string, folder: string) => (change.here() ? moveEntry(path, folder, change) : undefined)
    // One message for all of them, after the last one.
    const done: MovedItem[] = []
    let left = paths.length
    return async (path: string, folder: string) => {
      try {
        return change.here() ? await moveEntry(path, folder, change, { moved: (item) => { done.push(item) } }) : undefined
      } finally {
        left -= 1
        if (!left && done.length && change.here()) showMovedRef.current(done, folder)
      }
    }
  }, [moveEntry])
  /** The folder chosen last in "Verschieben nach …": several notes in a row mostly go to the same one. */
  const lastMoveFolderRef = useRef<string | null>(null)
  const moveEntriesTo = useCallback(async (paths: string[], folder: string) => {
    setMoveToPaths(null)
    lastMoveFolderRef.current = folder
    const move = moveEntries(paths)
    for (const path of paths) await move(path, folder)
  }, [moveEntries])

  /** The newest trash or move with a live Undo (toast window): Ctrl+Z outside editable fields runs it. */
  const trashUndoRef = useRef<{ id: number; run: () => void } | null>(null)
  const showTrashUndo = useCallback((items: TrashedItem[]) => {
    const restoreTrashed = window.fanotes.restoreTrashed
    const undoable = items.filter((item) => item.token)
    if (!undoable.length || !restoreTrashed) {
      // The web trash keeps 30 days of copies; without a token the entry was too large to keep.
      if (isWeb && items.some((item) => item.copyFailed)) toast('Gelöscht, aber die Papierkorb-Kopie konnte nicht gespeichert werden (kein Rückgängig).', 'error')
      else toast(isWeb ? 'Endgültig gelöscht (zu groß für den Papierkorb).' : 'In den Papierkorb verschoben.', 'success')
      return
    }
    // `arm` offers one Undo for `list`. When some items fail, the tree is refreshed for the ones that were
    // restored and a fresh Undo is armed for the rest, so they can be retried.
    const arm = (list: TrashedItem[], retryMessage?: string) => {
      const undoId = ++trashUndoCounter.current
      let used = false
      const run = () => {
        if (used) return
        used = true
        const { count } = choicesRef.current
        if (trashUndoRef.current?.id === undoId) trashUndoRef.current = null
        void (async () => {
          const restored: string[] = []
          const pending: TrashedItem[] = []
          const doneItems: TrashedItem[] = []
          let failure: unknown = null
          for (const item of list) {
            try {
              restored.push(...await restoreTrashed(item.token))
              doneItems.push(item)
              if (item.shareBindings.length && item.session === vaultSessionGenerationRef.current) void publicShareLive.restoreBindings(item.shareBindings)
              if (item.session === vaultSessionGenerationRef.current) returnShareSources(item.shareSources)
            } catch (error) {
              pending.push(item)
              failure ??= error
            }
          }
          const savedPins = doneItems.filter((item) => item.session === vaultSessionGenerationRef.current).flatMap((item) => item.folderPins)
          if (savedPins.length) pinStore.set(savedPins, true)
          try {
            if (restored.length || doneItems.length) await refreshTree()
            // The trash dropped the pins of the entries; bring them back for what was restored.
            const back = doneItems.flatMap((item) => item.pins).filter((pin) => restored.some((entry) => entry === pin || entry.startsWith(`${pin}/`) || pin.startsWith(`${entry}/`)))
            if (back.length) updatePinnedNotes((current) => [...current, ...back.filter((pin) => !current.includes(pin))])
          } catch { /* the tree refreshes on the next change */ }
          if (pending.length) {
            const message = failure instanceof Error && failure.message ? failure.message : 'Wiederherstellen fehlgeschlagen.'
            arm(pending, message)
            return
          }
          toast('Wiederhergestellt.', 'success')
          const first = restored[0]
          if (first && /\.(md|famd|pdf)$/iu.test(first) && choicesRef.current.count === count) void openNoteRef.current(first)
        })()
      }
      trashUndoRef.current = { id: undoId, run }
      window.setTimeout(() => { if (trashUndoRef.current?.id === undoId) trashUndoRef.current = null }, UNDO_TOAST_MS)
      if (retryMessage) toast(retryMessage, 'error', { label: 'Erneut versuchen', run })
      else toast(list.length === 1 ? 'In den Papierkorb verschoben.' : uiFormat('{p1} Einträge in den Papierkorb verschoben.', 'Moved {p1} items to the trash.', { p1: list.length }), 'success', { label: 'Rückgängig', run })
    }
    arm(undoable)
  }, [pinStore, refreshTree, toast, updatePinnedNotes])

  /** Says where the entries went and offers the way back; Ctrl+Z outside a text does the same as long as the message stands. */
  showMovedRef.current = (items, folder) => {
    const label = stripExtension(fileName(items[0].to))
    const target = folder.split('/').pop() ?? ''
    const message = items.length > 1
      ? folder
        ? uiFormat('{p1} Einträge nach „{p2}“ verschoben.', 'Moved {p1} items to “{p2}”.', { p1: items.length, p2: target })
        : uiFormat('{p1} Einträge in die oberste Ebene verschoben.', 'Moved {p1} items to the top level.', { p1: items.length })
      : folder ? `„${label}“ nach „${target}“ verschoben.` : `„${label}“ in die oberste Ebene verschoben.`
    const offered = isDesktopShell || items.every((item) => fileName(item.from) === fileName(item.to))
    const session = vaultSessionGenerationRef.current
    const undoId = ++trashUndoCounter.current
    let used = false
    const drop = () => {
      used = true
      if (trashUndoRef.current?.id === undoId) trashUndoRef.current = null
      setToasts((current) => current.filter((item) => item.action?.run !== run))
    }
    const undo: MoveUndo = { items, lost: new Set(), drop }
    const run = () => {
      if (used) return
      drop()
      if (session === vaultSessionGenerationRef.current) void takeMoveBack(undo)
    }
    moveUndosRef.current = newerMoveOf(moveUndosRef.current, items)
    if (!offered) { toast(message, 'success'); return }
    moveUndosRef.current = [...moveUndosRef.current.slice(-19), undo]
    trashUndoRef.current = { id: undoId, run }
    window.setTimeout(() => { if (trashUndoRef.current?.id === undoId) trashUndoRef.current = null }, UNDO_TOAST_MS)
    toast(message, 'success', { label: 'Rückgängig', run })
  }

  /** The way back, the last one first. One that cannot go stays where it is and is named; it keeps none of the others. */
  const takeMoveBack = async (undo: MoveUndo) => {
    const change = beginChangeRef.current()
    const left: NotBack[] = []
    const renamed: Array<{ name: string; now: string }> = []
    let back = 0
    // The list as it is on the disk now: the old folder can have gone meanwhile. Every move reads it again.
    await refreshTree().catch(() => undefined)
    moveUndosRef.current = moveUndosRef.current.filter((other) => other !== undo)
    if (!change.here()) return
    for (const item of [...undo.items].reverse()) {
      const now = movedItemNow(undo, item)
      const name = stripExtension(fileName(now ?? item.to))
      const at = (now ?? item.to).split('/').slice(0, -1).join('/')
      const folder = oldFolderNow(item)
      if (now === null) { left.push({ name, at, why: 'gone' }); continue }
      if (folder === at) { back += 1; continue }
      if (folder && !treeHasPath(treeRef.current, folder)) { left.push({ name, at, why: treeHasPath(treeRef.current, now) ? 'folder' : 'gone', folder }); continue }
      let reason = ''
      // Undo only the automatic name change. Keep a name the user chose afterwards.
      const restoreName = fileName(now) === fileName(item.to) && fileName(item.from) !== fileName(item.to) ? fileName(item.from) : undefined
      const next = await moveEntry(now, folder, change, { restoreName, moved: () => undefined, failed: (text) => { reason = sanitizeToastMessage(text) } })
      if (!change.here()) return
      if (!next) { left.push({ name, at, why: treeHasPath(await refreshTree().catch(() => treeRef.current), now) ? 'failed' : 'gone', reason }); continue }
      back += 1
      if (!restoreName && fileName(next) !== fileName(now)) renamed.push({ name, now: stripExtension(fileName(next)) })
    }
    if (renamed.length) toast(renamedBackMessage(renamed), 'info')
    if (left.length) toast(notBackMessage(left, back > 0), 'error')
    else if (!renamed.length) toast('Wieder am alten Ort.', 'success')
  }

  /** `batch`: one of several that are deleted in one go. */
  const trashEntry = useCallback(async (path: string, batch?: { items: TrashedItem[]; change: EntryChange }) => {
    const change = batch?.change ?? beginChangeRef.current()
    const { session } = change
    const folderPins = pinStore.under(path)
    const pins = pinnedNotesRef.current.filter((pin) => pin === path || pin.startsWith(`${path}/`))
    vaultStructureRevisionRef.current += 1
    let mutationMarked = false
    let syncPath = path
    let dropShares = null as (() => ReturnType<typeof dropShareSources>) | null
    let left: (refused?: boolean) => void = () => undefined
    try {
      const active = activePathRef.current
      if (active && (active === path || active.startsWith(`${path}/`)) && !await flushDocumentLayers()) {
        toast('Verschieben abgebrochen: Handschrift oder Arbeitsblatt konnte nicht sicher gespeichert werden.', 'error')
        return
      }
      // A stroke made as it was left goes into the trash with it.
      await saveLateInk()
      const saved = await flushPendingEntry(path)
      if (session !== vaultSessionGenerationRef.current) return
      if (!saved) {
        toast('Verschieben abgebrochen: Die letzten Änderungen konnten nicht sicher gespeichert werden.', 'error')
        return
      }
      // From here on nobody can type into it any more. What was typed while its text was being saved goes along, too.
      mutationMarked = true
      flushSync(() => setMutatingEntryPaths((current) => current.includes(path) ? current : [...current, path]))
      if (!await flushPendingEntry(path)) {
        toast('Verschieben abgebrochen: Die letzten Änderungen konnten nicht sicher gespeichert werden.', 'error')
        return
      }
      if (session !== vaultSessionGenerationRef.current) return
      mutatingEntryPathsRef.current.add(path)
      // A trashed note stops following its share (a new note at the same path must not join it); undo restores it.
      syncPath = syncPathOfEntry(treeRef.current, path)
      // Read from the tree before the row goes: which files are below the entry, for the shares that mean them.
      const inside = filesInFolder(treeRef.current, path)
      // The row goes at once: listing a large vault again takes a second or more. It comes back when the call fails.
      const shown = treeRef.current
      const without = pruneTreePath(shown, path)
      treeSyncRef.current!.patch(without)
      trashedPathsRef.current.add(path)
      const shareBindings = await publicShareLive.unbindUnder(path, syncPath).catch(() => [])
      left = await syncEngine.beginLeaving(syncPath)
      let trashed: { undoToken: Awaited<ReturnType<typeof window.fanotes.trashEntry>> } | null
      try {
        trashed = await whileNoteMoves(path, async () => {
          const ready = await change.before(syncPath, inside)
          if (!ready) return null
          dropShares = () => dropShareSources(path, syncPath, ready.vaultId, inside, ready.there)
          return { undoToken: await window.fanotes.trashEntry(path, ready.vaultId) }
        }, (done) => (done ? null : undefined))
      } catch (error) {
        if (session === vaultSessionGenerationRef.current && treeRef.current === without) treeSyncRef.current!.patch(shown)
        if (shareBindings.length && session === vaultSessionGenerationRef.current) void publicShareLive.restoreBindings(shareBindings)
        throw error
      }
      if (!trashed) {
        left(true)
        trashedPathsRef.current.delete(path)
        return
      }
      const { undoToken } = trashed
      syncEngine.markGone(syncPath, await filesGoneWith(path))
      left()
      const shareSources = dropShares!()
      if (session !== vaultSessionGenerationRef.current) return
      remapNotePaperPaths(path, null)
      vaultStructureRevisionRef.current += 1
      ;[...saveTimers.current.entries()].forEach(([timerPath, timer]) => {
        if (timerPath === path || timerPath.startsWith(`${path}/`)) {
          window.clearTimeout(timer)
          saveTimers.current.delete(timerPath)
        }
      })
      ;[...pendingWrites.current.keys()].forEach((pendingPath) => {
        if (pendingPath === path || pendingPath.startsWith(`${path}/`)) pendingWrites.current.delete(pendingPath)
      })
      setTabs((current) => current.filter((tab) => tab.path !== path && !tab.path.startsWith(`${path}/`)))
      forgetPageStats(path)
      noteMoveShown(path)
      const inTrash = (one: string) => one === path || one.startsWith(`${path}/`)
      const nextOf = (current: string | null) => {
        if (!current || !inTrash(current)) return current
        // Fall through to the neighbouring tab instead of an empty workspace.
        const shown = visibleTabs(tabsRef.current)
        const remaining = shown.filter((tab) => !inTrash(tab.path))
        const previousIndex = shown.findIndex((tab) => tab.path === current)
        return remaining[Math.min(Math.max(previousIndex, 0), remaining.length - 1)]?.path ?? null
      }
      leaveGoneNotes(inTrash, nextOf(activePathRef.current))
      forgetWorkspacePaths(path)
      setActivePath(nextOf)
      // The file is in the trash for good now. A scan from before may have listed the row again, and a tree that cannot
      // be read right now must neither keep it nor lose the undo.
      treeSyncRef.current!.patch(pruneTreePath(treeRef.current, path))
      trashedPathsRef.current.add(path)
      try {
        await refreshTree()
      } catch {
        window.setTimeout(() => { void refreshTree().catch(() => undefined) }, 1500)
      }
      const item: TrashedItem = { token: typeof undoToken === 'string' ? undoToken : '', copyFailed: undoToken === null && isWeb, pins, folderPins, shareBindings, shareSources, session }
      if (batch) batch.items.push(item)
      else showTrashUndo([item])
    } catch (error) {
      if (session === vaultSessionGenerationRef.current) {
        toast(error instanceof Error ? error.message : 'Der Eintrag konnte nicht in den Papierkorb verschoben werden.', 'error')
        // The file may be gone although a step failed: the listing is the truth, a row without a file must not stay.
        void (async () => {
          const listed = await refreshTree().catch(async () => {
            await new Promise((resolve) => window.setTimeout(resolve, 1500))
            return session === vaultSessionGenerationRef.current ? refreshTree().catch(() => null) : null
          })
          if (!listed || session !== vaultSessionGenerationRef.current || treeHasPath(listed, path)) return
          // A folder on a drive that is gone is simply missing from the listing. Only the main process can tell a file that is
          // certainly gone from one that is out of reach; in doubt nothing is deleted on the server and the error stands (the row
          // follows the listing: it is back with the drive).
          // (Asked about the vault it was in: the desktop may have another one open already.)
          if (!(await certainlyGone(path, window.fanotes.entryMissing, change.here)) || !(await change.sameVault())) return
          // The trash failed before anything went along with it.
          syncEngine.markGone(syncPath, [])
          // As after a trash that worked: a new note of this name is not the shared one.
          dropShares?.()
          leaveGoneNotes((one) => one === path || one.startsWith(`${path}/`), null)
          setTabs((current) => current.filter((tab) => tab.path !== path && !tab.path.startsWith(`${path}/`)))
          setActivePath((current) => (current && (current === path || current.startsWith(`${path}/`)) ? null : current))
        })()
      }
    } finally {
      left()
      noteMoveShown(path)
      if (mutationMarked) {
        mutatingEntryPathsRef.current.delete(path)
        setMutatingEntryPaths((current) => current.filter((entryPath) => entryPath !== path))
      }
    }
  }, [flushDocumentLayers, flushPendingEntry, forgetPageStats, forgetWorkspacePaths, leaveGoneNotes, pinStore, refreshTree, remapNotePaperPaths, saveLateInk, showTrashUndo, toast])

  /** Several entries from a multi-selection: one batch toast with one Undo for all of them. */
  const trashEntries = useCallback(async (paths: string[]) => {
    const change = beginChangeRef.current()
    const items: TrashedItem[] = []
    change.ahead(paths.map((path) => ({ file: syncPathOfEntry(treeRef.current, path), inside: filesInFolder(treeRef.current, path) })))
    for (const path of paths) if (change.here()) await trashEntry(path, { items, change })
    if (items.length && change.here()) showTrashUndo(items)
  }, [showTrashUndo, trashEntry])

  /** Changes the task list as the file holds it now (never a copy read earlier). Undefined: damaged, nothing was written. */
  const rewriteHomework = useCallback(async (change: (held: HomeworkDocument) => HomeworkDocument): Promise<HomeworkDocument | undefined> => {
    let result: HomeworkDocument | undefined
    await rewriteManagedNote(HOMEWORK_NOTE_PATH, HOMEWORK_NOTE_TITLE, (text) => {
      result = undefined
      const loaded = loadHomeworkMarkdown(text ?? '')
      if (!loaded.ok) return null
      result = change(loaded.document)
      return JSON.stringify(result) === JSON.stringify(loaded.document) ? null : serializeHomeworkMarkdown(result, text)
    })
    return result
  }, [])

  const syncPublishedHomework = useCallback(async (current: AppSettings, document?: HomeworkDocument) => {
    const channelId = current.homeworkApiChannelId
    if (!HOMEWORK_CHANNEL_ID_PATTERN.test(channelId)) return
    const origin = homeworkApiOriginFromLocation(window.fanotes?.platform)
    const previousSecret = lastHomeworkSecretRef.current
    const publishSecret = homeworkApiSecretReady(current.homeworkApiSecret) ? current.homeworkApiSecret : previousSecret
    const enabled = Boolean(current.experimentalHomeworkApi && homeworkApiSecretReady(current.homeworkApiSecret))
    if (!enabled) {
      if (!homeworkApiSecretReady(publishSecret)) return
      const result = await publishHomeworkList({
        enabled: false,
        channelId,
        secret: publishSecret,
        previousSecret,
        document: document ?? { version: 1, tasks: [] },
        origin,
      }).catch(() => undefined)
      if (result?.ok) lastHomeworkSecretRef.current = ''
      return
    }
    let nextDocument = document
    if (!nextDocument) {
      try {
        const loaded = loadHomeworkMarkdown(await window.fanotes.readFile(HOMEWORK_NOTE_PATH))
        if (!loaded.ok) return
        nextDocument = loaded.document
      } catch (error) {
        if (!isMissingNoteError(error)) return
        nextDocument = { version: 1, tasks: [] }
      }
    }
    const remote = await queryHomeworkList({
      channelId,
      secret: current.homeworkApiSecret,
      origin,
    }).catch(() => ({ ok: false, status: 0, payload: null }))
    // The server's list could not be read (offline, rate limited, server error): publishing the local list now would
    // wipe tasks that were created through the API. 404 and 401 mean there is nothing to read yet (first publish,
    // or a secret that is being replaced), and publishing is how that gets fixed.
    if (!remote.ok && (remote.status === 0 || remote.status === 429 || remote.status >= 500)) return
    if (remote.ok && remote.payload) {
      const listed = remote.payload.tasks
      const merged = await rewriteHomework((held) => mergeHomeworkFromRemote(held, listed)).catch(() => undefined)
      // Damaged or not writable: what is published is still the merge with the list.
      nextDocument = merged ?? mergeHomeworkFromRemote(nextDocument, listed)
    }
    const result = await publishHomeworkList({
      enabled: true,
      channelId,
      secret: current.homeworkApiSecret,
      previousSecret,
      document: nextDocument,
      origin,
    }).catch(() => undefined)
    if (result?.ok) {
      lastHomeworkSecretRef.current = current.homeworkApiSecret
      const publishedIds = nextDocument.tasks.map((task) => task.id)
      await rewriteHomework((held) => rememberPublishedHomeworkIds(held, publishedIds)).catch(() => undefined) // best effort
    }
  }, [])

  const remoteSupportSessionRef = useRef(remoteSupportSession)
  useEffect(() => { remoteSupportSessionRef.current = remoteSupportSession }, [remoteSupportSession])

  const stopRemoteSupport = useCallback(() => {
    const current = remoteSupportSessionRef.current
    remoteSupportSessionRef.current = null
    setRemoteSupportSession(null)
    if (!current) return
    const request = buildRemoteSupportStopRequest(current.token, homeworkApiOriginFromLocation(window.fanotes.platform))
    void fetch(request.url, { method: request.method, headers: request.headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => undefined)
  }, [])

  const startRemoteSupport = useCallback(() => {
    if (!settingsRef.current.experimentalRemoteSupport) return
    const session = startRemoteSupportSession()
    remoteSupportSessionRef.current = session
    setRemoteSupportSession(session)
    const request = buildRemoteSupportRegisterRequest(session.token, homeworkApiOriginFromLocation(window.fanotes.platform))
    void fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(request.body),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    }).catch(() => undefined)
  }, [])

  const applySettings = useCallback((next: AppSettings) => {
    const previous = settingsRef.current
    const revision = settingsRevisionRef.current + 1
    settingsRevisionRef.current = revision
    settingsRef.current = next
    writeSharedZoomSpeed(next.viewZoomSpeed)
    writeSharedZoomMaxPercent(next.viewZoomMax ?? 800)
    setSettings(next)
    if (previous.experimentalRemoteSupport && !next.experimentalRemoteSupport) stopRemoteSupport()
    if (settingsTimer.current) window.clearTimeout(settingsTimer.current)
    const timer = window.setTimeout(() => {
      if (settingsTimer.current === timer) settingsTimer.current = null
      // Write the latest state, not the snapshot this call was made with: a note remembered in the meantime (or any
      // other newer change) must not be rolled back by this delayed save.
      void window.fanotes.saveSettings(settingsRef.current)
        .then(() => {
          settingsPersistedRevisionRef.current = Math.max(settingsPersistedRevisionRef.current, revision)
        })
        .catch(() => toast('Einstellungen konnten nicht gespeichert werden.', 'error'))
      const homeworkChanged = previous.experimentalHomeworkApi !== next.experimentalHomeworkApi
        || previous.homeworkApiChannelId !== next.homeworkApiChannelId
        || previous.homeworkApiSecret !== next.homeworkApiSecret
      if (homeworkChanged) void syncPublishedHomework(next)
    }, 180)
    settingsTimer.current = timer
  }, [stopRemoteSupport, syncPublishedHomework, toast])

  // Which note each share means (shareSource.ts): kept through what happens to the notes in the app.
  const loadLiveShareRef = useRef(liveShareLoader(() => treeRef.current, () => ({
    fontSize: settingsRef.current.editorFontSize,
    lineHeight: settingsRef.current.lineHeight,
    contentWidth: settingsRef.current.contentWidth,
    readable: settingsRef.current.readableLineLength,
  })))
  // While the desktop has not handed out the whole share list, only a part of it (or nothing) is in the settings.
  const sharesProtectedRef = useRef(false)
  const sharesLoadedRef = useRef(false)
  sharesProtectedRef.current = Boolean(bootstrap?.protectedShares) && !sharesLoadedRef.current
  const lateLostSharesRef = useRef(new Map<string, string[]>())
  const changeShares = useCallback((change: (directory: ReturnType<typeof parseShareDirectory>) => ReturnType<typeof parseShareDirectory>) => {
    const before = parseShareDirectory(settingsRef.current.shareRecent)
    const next = change(before)
    if (next !== before) applySettings({ ...settingsRef.current, shareRecent: serializeShareDirectory(next) })
  }, [applySettings])
  const noteShareSourcesRef = useRef<(changes: ShareSourceChange[]) => void>(() => undefined)
  noteShareSourcesRef.current = (changes) => changeShares((directory) => applyShareSources(directory, changes))
  /** After a save: the live links get it. `note`: only the ones that show this note. */
  refreshLinksRef.current = (note) => {
    const refresh = () => queueLiveShareRefresh({
      settingsRecent: () => settingsRef.current.shareRecent ?? '',
      loadEntries: loadLiveShareRef.current,
      onSources: (changes) => noteShareSourcesRef.current(changes),
      ...(note === undefined ? {} : { note }),
    })
    // Not loaded yet (a locked keyring): this save still reaches its links once the list is there.
    if (sharesProtectedRef.current) void loadSecureSettings().then(refresh, () => undefined)
    if (settingsRef.current.shareRecent) refresh()
  }
  /** The open vault for the share list; undefined where notes are not looked up (the web app) or it is not known. */
  const vaultIdForShares = useCallback(async () => (window.fanotes.shareSource ? currentShareVaultId().then((id) => id ?? undefined, () => undefined) : undefined), [])
  /** A rename, a move or a deletion begins (entryChange.ts). */
  beginChangeRef.current = () => beginEntryChange({
    session: () => vaultSessionGenerationRef.current,
    vaultId: vaultIdForShares,
    folders: (vaultId) => [...userShares.sharedFolders(), ...linkedFolders(parseShareDirectory(settingsRef.current.shareRecent), vaultId)],
  })
  /** A note or folder was renamed or moved in the app (`file`: the entry on disk before that, `inside`: the files in the folder, `there`: see entryChange.ts). */
  const followSharesToPath = useCallback((from: string, file: string, to: string, vaultId: string | undefined, inside: readonly string[], there: FoldersThere) => {
    void publicShareLive.renamed(from, to, file)
    userShares.loseSources({ path: from, file, to, inside, there })
    if (!vaultId) return
    if (sharesProtectedRef.current) queueShareMove(parseShareDirectory(settingsRef.current.shareRecent), { path: from, file, to, vaultId })
    changeShares((directory) => moveShareSources(directory, { from, file, to, vaultId, inside, there }))
  }, [changeShares])
  /** It went to the trash. */
  const dropShareSources = useCallback((path: string, file: string, vaultId: string | undefined, inside: readonly string[], there: FoldersThere): LostShareSources => {
    const people = userShares.loseSources({ path, file, inside, there })
    if (!vaultId) return { links: [], people }
    const waiting = sharesProtectedRef.current ? queueShareMove(parseShareDirectory(settingsRef.current.shareRecent), { path, file, vaultId }) : undefined
    let links: string[] = []
    changeShares((directory) => { const lost = loseShareSources(directory, { path, file, vaultId, inside, there }); links = lost.ids; return lost.directory })
    return { links, people, waiting }
  }, [changeShares])
  const returnShareSources = useCallback((lost: LostShareSources) => {
    userShares.foundSources(lost.people)
    const late = lost.waiting && !unqueueShareMove(lost.waiting) ? lateLostSharesRef.current.get(lost.waiting) ?? [] : []
    if (lost.links.length || late.length) changeShares((directory) => restoreShareSources(directory, [...lost.links, ...late]))
  }, [changeShares])
  applySettingsRef.current = applySettings

  const loadSecureSettings = useCallback(() => {
    if (!window.fanotes.loadSecureSettings) return Promise.resolve()
    secureSettingsLoadRef.current ??= window.fanotes.loadSecureSettings()
      .then(({ protectedShares, ...loaded }) => {
        let shareRecent = combineLoadedShares(loaded.shareRecent ?? '', settingsRef.current.shareRecent)
        let waited: string[] = []
        // A list the keyring did not hand out yet is asked for again the next time it is needed.
        if (protectedShares) secureSettingsLoadRef.current = null
        else {
          sharesLoadedRef.current = true
          sharesProtectedRef.current = false
          // Notes renamed or deleted before the list was there.
          const caughtUp = applyShareMoves(parseShareDirectory(shareRecent))
          waited = caughtUp.ids
          if (waited.length) shareRecent = serializeShareDirectory(caughtUp.directory)
          for (const [id, links] of caughtUp.lost) lateLostSharesRef.current.set(id, links)
        }
        const secrets = { ...loaded, shareRecent }
        const next = { ...settingsRef.current, ...secrets }
        settingsRef.current = next
        setSettings((current) => ({ ...current, ...secrets }))
        if (waited.length) void window.fanotes.saveSettings(next).then(() => forgetShareMoves(waited), () => undefined)
        if (
          next.experimentalHomeworkApi
          && homeworkApiSecretReady(next.homeworkApiSecret)
          && HOMEWORK_CHANNEL_ID_PATTERN.test(next.homeworkApiChannelId)
        ) {
          lastHomeworkSecretRef.current = next.homeworkApiSecret
          void syncPublishedHomework(next)
        }
      })
      .catch((error) => {
        secureSettingsLoadRef.current = null
        throw error
      })
    return secureSettingsLoadRef.current
  }, [syncPublishedHomework])

  // The share list (links and owner keys) is stored like the API keys: load it right away when there is one.
  useEffect(() => {
    if (bootstrap?.protectedShares) void loadSecureSettings().catch(() => undefined)
  }, [bootstrap?.vaultPath, bootstrap?.protectedShares, loadSecureSettings])

  /**
   * The username for an editable share: the account's when signed in, otherwise this device's own name (kept only
   * in the settings). Asks once when there is none; an account without a username claims it on the account.
   */
  const requireShareUsername = useCallback((purpose: 'owner' | 'join'): Promise<PublicShareIdentity | null> => {
    const account = syncEngine.getState().account
    const identity = shareIdentityFor(account, settingsRef.current)
    // Signed in but the account has no username: a name that only exists on this device looks like a username to the
    // person, yet nobody can find them by it. Offer to claim it on the account once per session; declining keeps the device name.
    const offerClaim = Boolean(account && !account.username && !claimOfferedRef.current)
    if (identity && !offerClaim) return Promise.resolve(identity)
    if (offerClaim) claimOfferedRef.current = true
    return new Promise((resolve) => setShareUsernameAsk({ purpose, resolve: (picked) => resolve(picked ?? identity) }))
  }, [])

  const claimShareUsername = useCallback(async (draft: string): Promise<PublicShareIdentity> => {
    const name = draft.trim()
    const problem = deviceUsernameProblem(name)
    if (problem) throw new Error(problem)
    const account = syncEngine.getState().account
    if (account) {
      // Signed in without a username: it belongs to the account from now on (unique, the same on every device).
      await syncEngine.claimUsername(name)
      if (!deviceUsernameOf(settingsRef.current)) applySettings({ ...settingsRef.current, deviceUsername: name })
    } else {
      applySettings({ ...settingsRef.current, deviceUsername: name })
    }
    const identity = shareIdentityFor(syncEngine.getState().account, { ...settingsRef.current, deviceUsername: name })
    if (!identity) throw new Error('Der Benutzername konnte nicht gespeichert werden.')
    return identity
  }, [applySettings])

  /** The owner's notes of a new editable share are edited live from now on. */
  const startOwnerLiveShare = useCallback(async (payload: { id: string; kind: 'note' | 'folder'; notes: { path: string; content: string; type?: string }[] }, relativePath: string, source?: ShareSource) => {
    if (!liveEnabled) return
    const identity = await requireShareUsername('owner')
    if (!identity) {
      toast('Ohne Benutzernamen wird diese Notiz nicht live mitbearbeitet. Lege einen fest und teile sie erneut.', 'info')
      return
    }
    try {
      const { token } = await publicShareLive.join(payload.id, identity)
      for (const note of payload.notes) {
        // A picture is shared as it is; nothing of it is edited together.
        if (note.type === 'image') continue
        await publicShareLive.bind({
          shareId: payload.id,
          sharePath: note.path,
          vaultPath: payload.kind === 'note' ? relativePath : note.path,
          role: 'owner',
          name: identity.name,
          token,
          basis: note.content,
          ...(payload.kind === 'note' && source ? { source } : {}),
        })
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das gemeinsame Bearbeiten konnte nicht starten.', 'error')
    }
  }, [liveEnabled, requireShareUsername, toast])

  const shareVaultEntry = useCallback(async (requestedPath: string, mode: 'copy' | 'live' | 'edit') => {
    if (refuseOutsideNote(requestedPath, 'Teilen gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    if (shareInFlight.current || !requestedPath || !window.fanotes?.getTree || !window.fanotes.readFile) return
    shareInFlight.current = true
    try {
      // The running links, to show one instead of making a second.
      await loadSecureSettings().catch(() => undefined)
      let relativePath = requestedPath
      // A Word or PowerPoint file is shared as the PDF note it is converted to (converted now if it never was).
      if (officeKindOfPath(relativePath)) {
        const converted = window.fanotes.importOfficeDocument ? await window.fanotes.importOfficeDocument(relativePath).catch(() => null) : null
        if (!converted?.pdfPath) {
          toast('Die Datei konnte nicht in eine PDF-Notiz umgewandelt werden.', 'error')
          return
        }
        relativePath = converted.pdfPath
        if (converted.created) await refreshTree().catch(() => undefined)
      }
      // A live or shared link follows the note by itself: sharing it again shows the running link instead of making a duplicate.
      if (mode !== 'copy') {
        const running = findRunningShare(parseShareDirectory(settingsRef.current.shareRecent), relativePath, mode, await currentShareVaultId().catch(() => null))
        const followed = running && (mode === 'live' || publicShareLive.following().some((binding) => binding.shareId === running.id))
        if (running && followed && await readShare({ id: running.id, port: createFetchSharePort(), origin: resolveShareOrigin() }).then(Boolean, () => false)) {
          setShareLinkDialog({ path: relativePath, link: running.link, mode, title: running.title, reused: true })
          return
        }
      }
      const saved = await flushPendingEntry(relativePath)
      if (!saved) {
        toast('Die Notiz konnte nicht vollständig gespeichert werden.', 'error')
        return
      }
      const shareTree = await window.fanotes.getTree()
      const source = await chooseShareSource(relativePath, shareTree)
      const { entries: loaded, gone: skippedNotes, incomplete } = await loadNewShare(shareTree, relativePath, {
        fontSize: settingsRef.current.editorFontSize,
        lineHeight: settingsRef.current.lineHeight,
        contentWidth: settingsRef.current.contentWidth,
        readable: settingsRef.current.readableLineLength,
      }, mode === 'edit' ? 'edit' : 'copy')
      // An editable share is edited as text: the local FaMD payload (statistics, embedded ink) stays out of it.
      const entries = mode === 'edit' ? loaded.map((entry) => (typeof entry.content === 'string' ? { ...entry, content: stripFamdPayload(entry.content) } : entry)) : loaded
      const collected = collectShareNotes(entries, relativePath)
      if (collected.notes.length === 0) {
        if (incomplete.length > 0) toast(INCOMPLETE_NOTES_MESSAGE, 'error')
        else if (skippedNotes.length > 0) toast(uiText('Die Notiz wurde verschoben oder gelöscht und lässt sich nicht teilen.', 'The note was moved or deleted and cannot be shared.'), 'error')
        else toast(collected.kind === 'folder' ? 'Noch keine Notizen vorhanden' : 'Diese Notiz ist noch leer.', 'info')
        return
      }
      toast('Lädt hoch', 'info')
      const shareMode = mode === 'live' ? 'live' : mode === 'edit' ? 'edit' : 'copy'
      const published = await publishShare({
        entries,
        rootPath: relativePath,
        mode: shareMode,
        port: createFetchSharePort(),
        origin: resolveShareOrigin(),
        directory: parseShareDirectory(settingsRef.current.shareRecent),
        source,
      })
      applySettings({ ...settingsRef.current, shareRecent: serializeShareDirectory(published.directory) })
      setShareLinkDialog({ path: relativePath, link: published.record.link, mode: shareMode, title: published.record.title })
      if (skippedNotes.length > 0) toast(skippedNotes.length === 1 ? uiText('1 Notiz wurde ausgelassen: Sie wurde verschoben oder gelöscht.', '1 note was left out: it was moved or deleted.') : uiFormat('{p1} Notizen wurden ausgelassen: Sie wurden verschoben oder gelöscht.', '{p1} notes were left out: they were moved or deleted.', { p1: skippedNotes.length }), 'info')
      if (incomplete.length > 0) toast(INCOMPLETE_NOTES_MESSAGE, 'info')
      if (shareMode === 'edit') void startOwnerLiveShare(published.payload, relativePath, published.record.source)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Die Freigabe konnte nicht hochgeladen werden.', 'error')
    } finally {
      shareInFlight.current = false
    }
  }, [applySettings, flushPendingEntry, loadSecureSettings, refreshTree, startOwnerLiveShare, toast])

  const shareFolders = useCallback(() => {
    const folders = ['']
    const walk = (nodes: typeof treeRef.current) => {
      for (const node of nodes) {
        if (node.kind !== 'folder') continue
        folders.push(node.relativePath)
        if (node.children?.length) walk(node.children)
      }
    }
    walk(treeRef.current)
    return folders
  }, [])

  const acceptEditableShare = useCallback(async (rawId: string) => {
    const id = parseShareProtocol(rawId.includes('://') ? rawId : `fanotes://share/${rawId}`)
    if (!id) return
    try {
      // Opened again from the page: the note is already here and live.
      const bound = publicShareLive.following().find((binding) => binding.shareId === id)
      if (bound) {
        await openNote(bound.vaultPath)
        return
      }
      const payload = await readShare({ id, port: createFetchSharePort(), origin: resolveShareOrigin() })
      if (!payload || payload.mode !== 'edit') {
        if (payload && !payload.stopped) {
          // A view-only link (copy or live) cannot be joined: show it in the browser instead of a dead end.
          toast('Diese Freigabe ist nur zum Ansehen. Sie wird im Browser geöffnet.', 'info')
          void window.fanotes.openExternal(shareViewUrl(id, resolveShareOrigin())).catch(() => toast('Der Link konnte nicht geöffnet werden.', 'error'))
          return
        }
        toast(payload ? 'Diese Freigabe wurde beendet.' : 'Diese Freigabe gibt es nicht mehr.', 'info')
        return
      }
      const identity = await requireShareUsername('join')
      if (!identity) return
      shareJoinIdentityRef.current = identity
      shareJoinDoneRef.current = []
      setShareJoin(beginDesktopShareOpen(payload, shareFolders()))
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Die Freigabe konnte nicht geladen werden.', 'error')
    }
  }, [openNote, requireShareUsername, shareFolders, toast])

  useEffect(() => {
    if (!window.fanotes.onShareOpen) return undefined
    const stop = window.fanotes.onShareOpen((id) => { void acceptEditableShare(id) })
    // FaNotes was started by the link: the id waited in the main process until this listener existed.
    void window.fanotes.takePendingShareOpen?.().then((id) => { if (id) void acceptEditableShare(id) }).catch(() => undefined)
    return stop
  }, [acceptEditableShare])

  // fanotes://open links and search-index files (OS search results): the main process already checked the note.
  const noteLinkReady = Boolean(bootstrap?.vaultPath) && tree.length > 0
  useEffect(() => {
    if (!noteLinkReady || !window.fanotes.onNoteOpen) return undefined
    // Several notes can arrive at once (a multi-file launch): one after the other, each in its own tab, the last one focused.
    const openInOrder = (value: string[] | string) => {
      const paths = (Array.isArray(value) ? value : [value]).filter((entry) => typeof entry === 'string' && entry)
      noteOpenChainRef.current = noteOpenChainRef.current.then(async () => { await openInTurn(paths) })
    }
    const stop = window.fanotes.onNoteOpen(openInOrder)
    void window.fanotes.takePendingNoteOpen?.().then(openInOrder).catch(() => undefined)
    return stop
  }, [noteLinkReady])

  // Shares made by an older version (no live binding yet, e.g. one stuck since its session ended): the owner's
  // notes join live again, and what changed locally meanwhile is uploaded. The share list is app-wide, so only
  // shares of this vault are taken: another vault may hold an unrelated note at the same path. Shares made
  // before vault ids belong to the vault whose notes match their text (matchShareToVault); unsure means no.
  const adoptedSharesRef = useRef(new Set<string>())
  useEffect(() => {
    if (!liveEnabled || !bootstrap?.vaultPath || popoutBookPath) return undefined
    const identity = shareIdentityFor(syncState.account, settings)
    let cancelled = false
    void publicShareLive.ready().then(async () => {
      const vaultId = await currentShareVaultId().catch(() => null)
      if (cancelled || !vaultId) return
      const readLocal = async (path: string) => {
        const file = isTextNotePath(path) ? await window.fanotes.readFile(path).catch(() => null) : null
        return typeof file === 'string' ? stripFamdPayload(file) : null
      }
      const claimed: string[] = []
      for (const share of parseShareDirectory(settings.shareRecent).shares) {
        if (cancelled) break
        if (share.stopped || (share.mode !== 'edit' && share.mode !== 'live') || (share.vaultId && share.vaultId !== vaultId)) continue
        // A view-only live share only needs its vault; an editable one also its owner's name.
        if (share.mode === 'live' ? Boolean(share.vaultId) : !identity || publicShareLive.hasShare(share.id)) continue
        const key = `${vaultId}\n${share.id}`
        if (adoptedSharesRef.current.has(key)) continue
        adoptedSharesRef.current.add(key)
        try {
          const payload = await readShare({ id: share.id, port: createFetchSharePort(), origin: resolveShareOrigin() })
          if (!payload || payload.mode !== share.mode || cancelled) continue
          let notes = payload.notes.map((note) => ({ sharePath: note.path, vaultPath: payload.kind === 'note' ? share.rootPath : note.path }))
          if (!share.vaultId) {
            const match = await matchShareToVault({ payload, rootPath: share.rootPath, readLocal })
            if (!match.claim || cancelled) continue
            notes = match.matched
          }
          if (share.mode === 'edit' && identity) {
            const { token } = await publicShareLive.join(share.id, identity)
            for (const note of notes) {
              if (!note.vaultPath || publicShareLive.isBound(note.vaultPath)) continue
              // What the share remembers decides, not what the tree shows there now: its note may be in the trash. An older share
              // remembers nothing: its page has to have the very same text. Else the binding only waits.
              const shared = payload.notes.find((item) => item.path === note.sharePath)?.content ?? ''
              const known = payload.kind === 'note' ? share.source : share.source?.gone ? { gone: true as const } : undefined
              const doubt = !share.source && Boolean(window.fanotes.shareSource) && isTextNotePath(note.vaultPath) && stripFamdPayload(shared).trim() !== (await readLocal(note.vaultPath) ?? '').trim()
              const source = doubt ? { gone: true as const } : known
              await publicShareLive.bind({ shareId: share.id, sharePath: note.sharePath, vaultPath: note.vaultPath, role: 'owner', name: identity.name, token, basis: null, ...(source ? { source } : {}) }, false)
            }
          }
          if (!share.vaultId) claimed.push(share.id)
        } catch (error) {
          console.warn('[share-live] an earlier share could not join live', error instanceof Error ? error.message : error)
        }
      }
      // Still the same vault: the shares found here are recorded as this vault's.
      if (claimed.length && await currentShareVaultId().catch(() => null) === vaultId) {
        applySettings({ ...settingsRef.current, shareRecent: serializeShareDirectory(assignShareVault(parseShareDirectory(settingsRef.current.shareRecent), claimed, vaultId)) })
      }
    })
    return () => { cancelled = true }
  }, [applySettings, bootstrap?.vaultPath, liveEnabled, popoutBookPath, settings.shareRecent, settings.profileUsername, settings.profileOwnerId, settings.deviceUsername, syncState.account?.username])

  // The notes changed (or the app started): each share looks whether its note is still there, so the settings say at once when
  // one stands still, and a share made before notes were remembered learns its note. One that stands still looks again by itself
  // (the connection is back, a file can be read again): its notice goes, and what was written meanwhile goes out. The longer
  // nothing happens, the rarer (shareLooks.ts). The book's own window has an old copy of the list and stays out of it.
  useEffect(() => {
    if (!noteLinkReady || !window.fanotes.shareSource || popoutBookPath) return undefined
    const looks = startShareLooks({
      look: async () => {
        const input = { loadEntries: loadLiveShareRef.current, port: createFetchSharePort(), origin: resolveShareOrigin(), onSources: (changes: ShareSourceChange[]) => noteShareSourcesRef.current(changes) }
        const behind = await settleShareSources({ ...input, directory: parseShareDirectory(settingsRef.current.shareRecent) }).catch((error) => {
          console.warn('[share] the shared notes could not be looked up', error instanceof Error ? error.message : error)
          return [] as string[]
        })
        if (behind.length) queueLiveShareRefresh({ ...input, only: behind, settingsRecent: () => settingsRef.current.shareRecent ?? '' })
        await publicShareLive.recheck().catch(() => undefined)
        await userShares.recheck().catch(() => undefined)
      },
      waits: () => parseShareDirectory(settingsRef.current.shareRecent).shares.some((share) => (share.paused || share.unsent) && !share.stopped)
        || publicShareLive.list().some((binding) => binding.paused && !binding.stopped) || userShares.standsStill(),
    })
    window.addEventListener('online', looks.online)
    return () => { looks.stop(); window.removeEventListener('online', looks.online) }
  }, [noteLinkReady, popoutBookPath, tree, bootstrap?.vaultPath, settings.shareRecent])

  // Links made before owner keys get one: the server adopts it with the link's next upload or stop.
  useEffect(() => {
    if (popoutBookPath) return
    const directory = parseShareDirectory(settings.shareRecent)
    const keyed = withShareOwnerKeys(directory)
    if (keyed !== directory) applySettings({ ...settingsRef.current, shareRecent: serializeShareDirectory(withShareOwnerKeys(parseShareDirectory(settingsRef.current.shareRecent))) })
  }, [applySettings, popoutBookPath, settings.shareRecent])

  // Handwriting and text boxes of a live-bound note keep the share's own merge (the text is live).
  useEffect(() => {
    if (!liveEnabled || !activePath) return undefined
    const binding = publicShareLive.bindingFor(activePath)
    if (!binding) {
      // Another note has the path now: the older handwriting merge leaves the share as well.
      const previous = shareEditRef.current
      if (publicShareLive.isPaused(activePath) && previous?.owns(activePath)) {
        shareEditRef.current = null
        shareInkSessionRef.current = ''
        setSharePeople(null)
        setShareSessionToken((current) => current + 1)
        void previous.leave().catch(() => undefined)
      }
      return undefined
    }
    // The server keeps this note's handwriting and text boxes in the live document: the whole-page merge stays off.
    if (publicShareLive.inkLiveFor(activePath)) {
      const previous = shareEditRef.current
      if (previous?.owns(activePath)) {
        shareEditRef.current = null
        shareInkSessionRef.current = ''
        void previous.leave().catch(() => undefined)
      }
      return undefined
    }
    if (shareEditRef.current?.owns(activePath) && shareInkSessionRef.current === `${binding.shareId}\n${binding.vaultPath}`) return undefined
    let cancelled = false
    void (async () => {
      const port = createFetchSharePort()
      const origin = resolveShareOrigin()
      const payload = await readShare({ id: binding.shareId, port, origin })
      if (cancelled || !payload || payload.mode !== 'edit') return
      await shareEditRef.current?.leave().catch(() => undefined)
      const client = await openShareEditor({ share: payload, name: binding.name, port, origin, vaultPaths: { [binding.vaultPath]: binding.sharePath }, token: binding.token })
      if (cancelled) { void client.leave().catch(() => undefined); return }
      shareEditRef.current = client
      shareInkSessionRef.current = `${binding.shareId}\n${binding.vaultPath}`
      setSharePeople(sharePeopleIn(client))
      setShareSessionToken((current) => current + 1)
    })().catch(() => undefined)
    return () => { cancelled = true }
  }, [activePath, liveEnabled, publicShareState])

  // Switching tabs or panes: the presence follows the note in front of you right away, not at the next poll.
  useEffect(() => {
    const session = shareEditRef.current
    if (!session) return
    const next = sharePeopleIn(session)
    setSharePeople((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
  }, [activePath, splitPath, sharePeopleIn])

  // No open note belongs to the share session any more: stop polling and drop the presence header.
  useEffect(() => {
    const session = shareEditRef.current
    if (!session) return
    const open = [activePath, splitPath, ...tabs.map((tab) => tab.path)]
    if (open.some((path) => path && session.owns(path))) return
    shareEditRef.current = null
    shareInkSessionRef.current = ''
    setSharePeople(null)
    setShareSessionToken((current) => current + 1)
    void session.leave().catch(() => undefined)
  }, [activePath, splitPath, tabs])

  useEffect(() => {
    const session = shareEditRef.current
    if (!session) return undefined
    let stopped = false
    let shownFieldSignature = ''
    let shownInkSignature = ''
    // The ink pass below parses and serialises the whole drawing; when neither the share nor the open
    // drawing changed since it last ran, it would only repeat itself (once a second, for as long as the note is open).
    let inkPassKey = ''
    let inkPassJson: string | null = null
    const tick = async () => {
      if (stopped || shareEditRef.current !== session) return
      await session.pull().catch(() => undefined)
      if (stopped || shareEditRef.current !== session) return
      // Same people as a second ago: no new state, or the whole app renders once a second for nothing.
      const nextPeople = sharePeopleIn(session)
      setSharePeople((current) => (current === nextPeople || (current && nextPeople
        && current.editors.join('\n') === nextPeople.editors.join('\n')
        && current.present.join('\n') === nextPeople.present.join('\n')
        && current.self === nextPeople.self) ? current : nextPeople))
      const owned = tabsRef.current.filter((candidate) => session.owns(candidate.path) && !publicShareLive.isPaused(candidate.path))
      const tab = owned.find((candidate) => candidate.path === activePathRef.current)
        ?? owned.find((candidate) => candidate.path === splitPathRef.current)
        ?? owned[0]
      if (!tab) return
      const sharePath = session.sharePathFor(tab.path)
      if (!sharePath || publicShareLive.inkLiveFor(tab.path)) return
      const editorHandle = tab.path === activePathRef.current
        ? editorRef.current
        : tab.path === splitPathRef.current
          ? splitEditorRef.current
          : null
      const pending = editorHandle?.changesPending() ?? { coalescer: false, composing: false }
      const editorDoc = editorHandle?.getText() ?? null
      const remoteText = session.noteContent(sharePath)
      const basisText = session.basisContent(sharePath)
      const decision = publicShareLive.isBound(tab.path) ? 'hold' : shareTickDecision({
        editorDoc,
        coalescerPending: pending.coalescer,
        composing: pending.composing,
        remoteText,
        basisText,
      })
      if (decision === 'showRemote') {
        const next = remoteTextForEditor(basisText, remoteText, false)
        if (next !== null) {
          const applyShown = <T extends { path: string; content: string; savedContent: string }>(candidate: T): T => (
            candidate.path === tab.path && candidate.content === candidate.savedContent && !pendingWrites.current.has(candidate.path)
              ? { ...candidate, content: next, savedContent: next }
              : candidate
          )
          tabsRef.current = tabsRef.current.map(applyShown)
          shareEditApplyingRef.current = true
          showTabsNow((current) => current.map(applyShown))
          window.setTimeout(() => { shareEditApplyingRef.current = false }, 0)
        }
      } else if (decision === 'absorb' && editorDoc !== null) {
        session.absorb(sharePath, { content: editorDoc })
      }
      // Settled boxes only: while a box is being typed or saved, the next tick looks again.
      const boxesSettled = textFieldBasesRef.current.has(tab.path) && !textFieldDirtyRef.current && textFieldTimerRef.current === null && textFieldQueueRef.current.writes() === 0
      if (boxesSettled && tab.path === activePathRef.current) {
        const remoteFields = session.noteFields(sharePath)
        const fieldSig = (fields: readonly { page?: number; x?: number; y?: number; width?: number; fontSize?: number; text?: string }[]) => (
          JSON.stringify(fields.map((field) => [field.page, field.x, field.y, field.width, field.fontSize, field.text]))
        )
        const remoteSig = `${sharePath}\n${fieldSig(remoteFields)}`
        // The share holds boxes with text only, so a box still empty is not part of the comparison.
        const held = heldFieldPlacesRef.current
        const ownFields = held ? takeNoteTextFieldPlaces(noteTextFieldsRef.current, textFieldBasesRef.current.get(tab.path) ?? []) : noteTextFieldsRef.current
        const openFields = publicShareTextFields(ownFields)
        const openSig = `${sharePath}\n${fieldSig(openFields)}`
        if (openSig !== remoteSig) {
          // Per-box three-way merge against the share's basis: boxes others added or changed come in,
          // and what this window changed (and the share has not seen yet) stays.
          let sharedFields: ShareTextField[] | null = null
          try {
            sharedFields = session.prepareLocalEdit(sharePath, { textFields: openFields }).textFields ?? []
          } catch {
            sharedFields = null
          }
          if (sharedFields && fieldSig(sharedFields) !== fieldSig(openFields)) {
            const absorbed = applyRemoteTextFields(ownFields, sharedFields)
            const inProgress = ownFields.filter((field) => field.text.trim() === '')
            const arrivedFields = parseNoteTextFields([...absorbed, ...inProgress])
            const mergedFields = held ? [...held.placeFields(arrivedFields)] : arrivedFields
            noteTextFieldsRef.current = mergedFields
            setNoteTextFields(mergedFields)
            // The note on disk gets the boxes that arrived.
            textFieldDirtyRef.current = true
            textFieldSavePathRef.current = tab.path
            void flushNoteTextFieldsRef.current()
          }
          shownFieldSignature = remoteSig
        } else if (shownFieldSignature === remoteSig) {
          session.absorb(sharePath, { textFields: openFields })
        } else {
          shownFieldSignature = remoteSig
        }
      }
      const remoteInk = session.noteInk(sharePath)
      const openDrawing = drawingSessionRef.current
      const inkKeyOf = (current: typeof openDrawing) => `${sharePath}|${tab.path}|${session.version()}|${current.key}|${current.path}`
      if (!drawingDirtyRef.current && openDrawing.document && inkKeyOf(openDrawing) === inkPassKey && openDrawing.document.drawingJson === inkPassJson) return
      if (!drawingDirtyRef.current && openDrawing.path === tab.path && openDrawing.document) {
        const nextJson = drawingJsonWithRemoteInk(openDrawing.document.drawingJson, remoteInk)
        const wroteInk = nextJson !== openDrawing.document.drawingJson
        const painted = wroteInk ? { ...openDrawing.document, drawingJson: nextJson } : openDrawing.document
        if (wroteInk) {
          const nextSession = { ...openDrawing, document: painted }
          drawingSessionRef.current = nextSession
          setDrawingSession(nextSession)
        }
        if (remoteInk) {
          try {
            const shown = publicShareInk(JSON.parse(painted.drawingJson))
            const inkSig = shown ? `${sharePath}\n${JSON.stringify(shown)}` : ''
            if (wroteInk) {
              shownInkSignature = inkSig
            } else if (shown && shownInkSignature === inkSig) {
              session.absorb(sharePath, { ink: shown })
            } else {
              shownInkSignature = inkSig
            }
          } catch {
            /* The open drawing stays as it is when its ink cannot be read. */
          }
        }
        const settled = drawingSessionRef.current
        inkPassKey = inkKeyOf(settled)
        inkPassJson = settled.document?.drawingJson ?? null
      }
    }
    const timer = window.setInterval(() => { void trackActivity('sync', tick()) }, 1000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [shareSessionToken])

  /** The joiner picked a folder: the shared notes are written there and edited live from now on. */
  const finishShareJoin = useCallback(async (state: ShareOpenIdentity) => {
    const identity = shareJoinIdentityRef.current
    if (!identity) return
    try {
      const { token } = await publicShareLive.join(state.share.id, identity)
      const origin = resolveShareOrigin()
      // A newer server keeps handwriting and text boxes in the live document: the joiner's page starts empty and
      // fills from there (writing the record's copy too would double every stroke).
      const firstPath = state.files.find((file) => file.type !== 'image')?.sharePath
      const inkLive = firstPath
        ? await fetch(`${origin.replace(/\/$/u, '')}/api/v1/share/${state.share.id}/live/state?c=${encodeURIComponent(firstPath)}&since=0`, { cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : null)).then((body) => body?.ink === 1).catch(() => false)
        : false
      let first = ''
      // Folders made for one note of a folder share are there for the next (the tree is read again only at the end).
      const folders = new Set(shareFolders())
      for (const file of state.files) {
        // A retry after a partial failure: this share note was written and bound already.
        const joined = joinedShareNotePath([...publicShareLive.following(), ...shareJoinDoneRef.current], state.share.id, file.sharePath)
        if (joined) { first ||= joined; continue }
        // A new note (never over one that is already there; createNote picks a free name), folders as needed.
        const slash = file.relativePath.lastIndexOf('/')
        const parent = slash >= 0 ? file.relativePath.slice(0, slash) : ''
        const leaf = slash >= 0 ? file.relativePath.slice(slash + 1) : file.relativePath
        let made = ''
        for (const segment of parent ? parent.split('/') : []) {
          const next = made ? `${made}/${segment}` : segment
          made = folders.has(next) ? next : (await window.fanotes.createFolder(made || undefined, segment)).relativePath
          folders.add(made)
        }
        let target = ''
        try {
        if (file.type === 'image' && file.file && window.fanotes.importWorksheetFromData) {
          // A picture becomes a note that holds it (as a dropped picture does); it is not edited together.
          const bytes = await downloadShareFile(state.share.id, file.file, origin)
          const sheet = await window.fanotes.importWorksheetFromData({ name: file.file.name || leaf, mimeType: file.file.mime, bytes })
          const created = await window.fanotes.createNote(made || undefined, leaf)
          target = created.relativePath
          await window.fanotes.writeFile(created.relativePath, `# ${file.title}\n\n<!-- fanotes-worksheet:${sheet.id} -->\n`)
          shareJoinDoneRef.current.push({ shareId: state.share.id, sharePath: file.sharePath, vaultPath: created.relativePath })
          first ||= created.relativePath
          continue
        }
        if (file.type === 'pdf' && file.file && window.fanotes.createPdfNoteFromBytes) {
          const bytes = await downloadShareFile(state.share.id, file.file, origin)
          target = (await window.fanotes.createPdfNoteFromBytes({ bytes, name: leaf, parentPath: made || undefined })).relativePath
          // The text marks; and the ink frame of the owner's note, so strokes sit on the same spot of a turned page.
          await window.fanotes.writeFile(companionNotePath(target, '.famd'), file.content)
          const frame = file.sheet?.pdfFrame
          if ((frame === 1 || frame === 2) && window.fanotes.resolvePdfFrame) await window.fanotes.resolvePdfFrame(target, frame === 1 ? 'legacy' : 'page').catch(() => undefined)
        } else {
          target = (await window.fanotes.createNote(made || undefined, leaf)).relativePath
          await window.fanotes.writeFile(target, file.content)
        }
        if (inkLive) {
          const sheet = file.sheet ?? {}
          if (typeof sheet.sourceWidth === 'number' && typeof sheet.sourceHeight === 'number' && window.fanotes.saveDrawing) {
            const now = new Date().toISOString()
            await window.fanotes.saveDrawing({
              title: 'Handschrift',
              drawingJson: JSON.stringify({ ...sheet, schemaVersion: 1, title: 'Handschrift', strokes: [], createdAt: now, updatedAt: now }),
              noteRelativePath: target,
            }).catch(() => undefined)
          }
        } else if (file.ink && window.fanotes.saveDrawing) {
          await window.fanotes.saveDrawing({
            title: file.title || 'Handschrift',
            drawingJson: JSON.stringify(file.ink),
            noteRelativePath: target,
          }).catch(() => undefined)
        }
        await publicShareLive.bind({ shareId: state.share.id, sharePath: file.sharePath, vaultPath: target, role: 'editor', name: identity.name, token, basis: file.content })
        } catch (error) {
          // The half-written note goes to the trash, so the retry makes it once (notes bound before stay).
          if (target && !shareJoinDoneRef.current.some((entry) => entry.vaultPath === target) && !publicShareLive.isBound(target)) await window.fanotes.trashEntry(target).catch(() => undefined)
          throw error
        }
        first ||= target
      }
      shareJoinDoneRef.current = []
      setShareJoin(null)
      await refreshTree()
      if (first) await openNote(first)
    } catch (error) {
      const text = error instanceof ShareNameTakenError
        ? uiFormat('Der Name „{p1}“ wird in dieser Freigabe schon von jemand anderem verwendet.', 'The name “{p1}” is already used by somebody else in this share.', { p1: identity.name })
        : error instanceof Error ? error.message : 'Die Freigabe konnte nicht bearbeitet werden.'
      toast(text, 'error')
    }
  }, [openNote, refreshTree, shareFolders, toast])

  const resetSettings = useCallback(() => {
    if (settingsTimer.current) window.clearTimeout(settingsTimer.current)
    settingsTimer.current = null
    const previous = settingsRef.current
    const revision = settingsRevisionRef.current + 1
    settingsRevisionRef.current = revision
    // Only behaviour and tuning settings go back to defaults; personal choices, account, sync, AI keys and layout stay.
    const defaults = settingsAfterFullReset(previous, defaultSettingsForPlatform(window.fanotes.platform))
    settingsRef.current = { ...defaults }
    writeSharedZoomSpeed(defaults.viewZoomSpeed)
    writeSharedZoomMaxPercent(defaults.viewZoomMax)
    setSettings({ ...defaults })
    void window.fanotes.saveSettings(defaults)
      .then((persisted) => {
        settingsPersistedRevisionRef.current = Math.max(settingsPersistedRevisionRef.current, revision)
        if (settingsRevisionRef.current !== revision) return
        secureSettingsLoadRef.current = null
        settingsRef.current = persisted
        setSettings(persisted)
        toast('Verhaltensoptionen zurückgesetzt.', 'success')
      })
      .catch(() => toast('Die Standardeinstellungen konnten nicht gespeichert werden.', 'error'))
  }, [toast])

  const handleDrawingSettingsChange = useCallback((changes: Partial<AppSettings>) => {
    const { paperStyle: _ignoredPaper, ...rest } = changes
    if (Object.keys(rest).length) applySettings({ ...settingsRef.current, ...rest })
  }, [applySettings])

  const applyNotePaper = useCallback(async (path: string, paperStyle: PaperStyle) => {
    setNotePaperByPath((current) => current[path] === paperStyle ? current : { ...current, [path]: paperStyle })
    if (!window.fanotes.setNotePaperStyle) return
    try {
      await window.fanotes.setNotePaperStyle(path, paperStyle)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Der Notizhintergrund konnte nicht gespeichert werden.', 'error')
    }
  }, [toast])

  useEffect(() => {
    if (!bootstrap?.vaultPath) return
    if (settingsRef.current.experimentalHomeworkApi) void loadSecureSettings()
  }, [bootstrap?.vaultPath, loadSecureSettings])

  // The AI actions and "Answer with AI" need the saved key: read the protected secrets shortly after start once an AI
  // provider is set up (not for everyone: on Linux this wakes the keyring).
  const aiProviderSetUp = hasConnectedAiProvider(settings)
  useEffect(() => {
    if (!bootstrap?.vaultPath || !aiProviderSetUp || window.fanotes.platform === 'web') return undefined
    const timer = window.setTimeout(() => { void loadSecureSettings().catch(() => undefined) }, 2500)
    return () => window.clearTimeout(timer)
  }, [bootstrap?.vaultPath, aiProviderSetUp, loadSecureSettings])

  // Document search: one local index per vault, filled in the background.
  // It starts only after the file tree is on screen and the renderer is idle: opening the index
  // (IndexedDB, a second tree scan, the OCR host) used to compete with the first paint on slow machines.
  const startupTreeShown = tree.length > 0
  useEffect(() => {
    const vaultPath = bootstrap?.vaultPath
    if (!vaultPath || bootstrap?.onboardingRequired || !startupTreeShown) return
    let cancelled = false
    let idleHandle: number | null = null
    const timer = window.setTimeout(() => {
      idleHandle = window.requestIdleCallback(() => {
        idleHandle = null
        void import('./lib/docSearch/service').then(({ docSearch }) => {
          if (!cancelled) void docSearch.start({ api: window.fanotes, platform: window.fanotes.platform, vaultPath, version: APP_VERSION }).catch(() => undefined)
        })
      }, { timeout: 8_000 })
    }, DOC_SEARCH_START_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (idleHandle !== null) window.cancelIdleCallback(idleHandle)
      void import('./lib/docSearch/service').then(({ docSearch }) => docSearch.stop())
    }
  }, [bootstrap?.vaultPath, bootstrap?.onboardingRequired, startupTreeShown])
  useBackgroundReading(Boolean(bootstrap?.vaultPath) && !bootstrap?.onboardingRequired && startupTreeShown, settings.recognitionLanguage === 'de' ? 'de' : 'en')
  // System search: while the setting is on, the document index is mirrored to plain-text files for the OS search.
  const osSearchWanted = settings.osSearchEnabled && Boolean(window.fanotes?.syncOsSearch) && Boolean(bootstrap?.vaultPath) && startupTreeShown
  useEffect(() => {
    void import('./lib/docSearch/service').then(({ docSearch }) => docSearch.setOsSearch(osSearchWanted))
  }, [osSearchWanted, bootstrap?.vaultPath])
  // Folders excluded from the system search change: notes of a folder that is no longer excluded get their files back.
  const osExclusionKey = `${settings.syncExcludedFolders ?? ''}\n${settings.mcpExcludedFolders ?? ''}`
  useEffect(() => {
    if (!osSearchWanted) return
    void import('./lib/docSearch/service').then(({ docSearch }) => docSearch.setOsExclusions(osExclusionKey))
  }, [osSearchWanted, osExclusionKey])
  // Documents inside a cloud folder: the search files go to a local folder (or the feature stays off). Said once.
  useEffect(() => {
    if (!osSearchWanted || !window.fanotes?.getOsSearchStatus) return
    const timer = window.setTimeout(() => {
      void window.fanotes?.getOsSearchStatus?.().then((status) => {
        if (!status?.cloud) return
        try {
          if (window.localStorage.getItem('fanotes.osSearchCloudNotice') === status.cloud) return
          window.localStorage.setItem('fanotes.osSearchCloudNotice', status.cloud)
        } catch { /* shown again next time */ }
        toast(status.warning === 'cloud-off'
          ? 'Dein Dokumente-Ordner wird in die Cloud synchronisiert: Die Systemsuche bleibt aus, damit kein Notiztext hochgeladen wird.'
          : 'Dein Dokumente-Ordner wird in die Cloud synchronisiert: Die Suchdateien der Systemsuche liegen deshalb in einem lokalen Ordner.', 'info')
      }).catch(() => undefined)
    }, 6000)
    return () => window.clearTimeout(timer)
  }, [osSearchWanted, toast])
  const whatsNew = useWhatsNew({ ready: Boolean(bootstrap), onboardingRequired: Boolean(bootstrap?.onboardingRequired), treeShown: startupTreeShown, settingsRef, applySettings })
  // The card is a modal dialog above every other surface: global shortcuts must not open the palette, search or Settings behind it.
  const whatsNewOpenRef = useRef(false)
  whatsNewOpenRef.current = Boolean(whatsNew.openVersion)
  useEffect(() => {
    if (!tree.length) return
    void import('./lib/docSearch/service').then(({ docSearch }) => docSearch.notifyChanged())
  }, [tree])

  const openSettings = openSettingsRef.current = useCallback((section?: SettingsSection, target?: string) => {
    setSettingsSection(section)
    setSettingsTarget(target)
    void loadSecureSettings()
      .catch(() => undefined)
      .finally(() => setSettingsOpen(true))
  }, [loadSecureSettings])
  const openShareWithUser = (path: string, kind: ShareWithUserTarget['kind']) => {
    const archivePath = syncPathOfEntry(treeRef.current, path)
    setShareWithUser({ path, kind, name: fileName(path), pick: pickShare(path, archivePath !== path ? archivePath : undefined, () => window.fanotes.getTree()) })
  }
  openSharesRef.current = () => openSettings('sync', 'settings-sync-shares')

  const openLmStudio = useCallback(() => {
    setPaletteOpen(false)
    setSearchOpen(false)
    closeMainViews()
    void loadSecureSettings()
      .then(() => setLmStudioOpen(true))
      .catch((error) => toast(error instanceof Error ? error.message : 'Geschützte AI-Einstellungen konnten nicht geladen werden.', 'error'))
  }, [closeMainViews, loadSecureSettings, toast])

  /** Opens the AI actions where the text is: the selection menu (or the action named by `actionId`). */
  const openAiActions = useCallback((actionId?: string) => {
    void loadSecureSettings().catch(() => undefined)
    setPaletteOpen(false)
    setAiActionsRequest((current) => ({ token: (current?.token ?? 0) + 1, ...(actionId ? { actionId } : {}) }))
  }, [loadSecureSettings])

  /** Changes the open note without the editor (handwriting selections). Returns an undo for the toast. */
  const transformActiveNote = useCallback((change: (doc: string) => string) => {
    if (!activeTab || activeEntryMutating) return null
    const path = activeTab.path
    const before = pendingWrites.current.get(path) ?? activeTab.content
    const next = change(before)
    if (next === before) return null
    updateContentFor(path, next)
    return () => {
      const live = pendingWrites.current.get(path) ?? before
      if (live === next) updateContentFor(path, before)
    }
  }, [activeEntryMutating, activeTab, updateContentFor])

  const selectVault = useCallback(async () => {
    if (vaultSwitchInProgressRef.current) return
    vaultSwitchInProgressRef.current = true
    try {
      const documentLayersSaved = await flushDocumentLayers() && await flushSplitInk() && (await saveLateInk(), await unsavedInk.flush()) && noInkWaits()
      const [notesSaved, settingsSaved] = documentLayersSaved
        ? await Promise.all([flushPendingWrites(), flushSettings()])
        : [false, false]
      if (!notesSaved || !settingsSaved || !documentLayersSaved) {
        toast(unsavedInkStuck() ?? 'Vault-Wechsel abgebrochen: Nicht alle Änderungen konnten sicher gespeichert werden.', 'error')
        return
      }
      // Activity not written yet belongs to the vault being left.
      await accountStatsRef.current?.flush().catch(() => undefined)
      const selected = await window.fanotes.selectVault()
      if (!selected) return
      // Its folder is left: what is written on its picture from here on has no note any more.
      leaveSheet(activePathRef.current, null)
      vaultSessionGenerationRef.current += 1
      recordVaultLeft()
      searchRequestRef.current += 1
      pageStatsRef.current = new Map()
      pageStatsUnreadableRef.current = new Set()
      pendingHistoryInkRef.current = new Map()
      treeRef.current = []
      setTree([])
      setSearchLoading(false)
      drawingDirtyRef.current = false
      drawingOpenRef.current = false
      drawingLoadRequestRef.current += 1
      worksheetLoadRequestRef.current += 1
      worksheetDirtyIdsRef.current.clear()
      setDrawingOpen(false)
      setDrawingSession((current) => ({ key: current.key + 1, document: null, path: null }))
      setWorksheetSession((current) => ({ key: current.key + 1, documents: [] }))
      setBootstrap(selected)
      void syncEngine.switchVault().catch(() => undefined)
      void userShares.switchVault().catch(() => undefined)
      const selectedSettings = { ...defaultSettingsForPlatform(window.fanotes.platform), ...migrateSavedSettings(selected.settings) }
      const selectedSettingsRevision = settingsRevisionRef.current + 1
      settingsRevisionRef.current = selectedSettingsRevision
      settingsPersistedRevisionRef.current = selectedSettingsRevision
      settingsRef.current = selectedSettings
      setSettings(selectedSettings)
      // At once: the editor that goes away with this render must not book anything in the new vault.
      tabsRef.current = []
      activePathRef.current = null
      splitPathRef.current = null
      setTabs([])
      setActivePath(null)
      setSplitPath(null)
      setHtmlTabs([])
      // Pages of the folder being left; one opened from here on stays in front of the first note.
      closeMainViews()
      window.dispatchEvent(new Event(CLOSE_WRITING_EVENT))
      noteHistoryRef.current = EMPTY_NOTE_HISTORY
      setNoteHistory(EMPTY_NOTE_HISTORY)
      closedTabsRef.current = []
      workspaceRestoredRef.current = false
      lastSearchRef.current = ''
      lastMoveFolderRef.current = null
      setSearchQuery('')
      setSearchHits([])
      setSearchFailed(false)
      const nextTree = await refreshTree()
      const start = chooseStartSurface(Boolean(selected.onboardingRequired))
      const remembered = chooseRestoredNote(preferredVaultNote(loadWorkspaceMemory(selected.vaultPath), selectedSettings.lastOpenNotePath), collectNotePaths(nextTree), firstNote(nextTree))
      if (start.openLastNote && remembered) await openOwnNote(remembered)
      await restoreWorkspace(selected.vaultPath, nextTree)
      toast(`Vault „${selected.vaultName}“ geöffnet.`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Der Vault konnte nicht sicher gewechselt werden.', 'error')
    } finally {
      vaultSwitchInProgressRef.current = false
    }
  }, [closeMainViews, flushDocumentLayers, flushPendingWrites, flushSettings, openOwnNote, refreshTree, restoreWorkspace, toast])

  const checkForUpdates = useCallback(async () => {
    try {
      const next = await window.fanotes.checkForUpdates()
      setUpdateState(next)
      if (next.status === 'up-to-date') toast(`FaNotes ${next.currentVersion} ist aktuell.`, 'success')
      else if (next.status === 'available') toast(`FaNotes ${next.latestVersion} ist verfügbar.`, 'info')
      else if (next.status === 'error' && next.error) toast(next.error, 'error')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Die Updateprüfung ist fehlgeschlagen.', 'error')
    }
  }, [toast])

  const downloadUpdate = useCallback(async () => {
    try {
      // Show progress immediately — the IPC download only resolves when finished,
      // while fine-grained updates arrive via onUpdateState.
      setUpdateState((current) => ({
        ...current,
        status: 'downloading',
        progress: current.status === 'downloading' ? Math.max(current.progress, 0.01) : 0.01,
        downloadedBytes: current.status === 'downloading' ? current.downloadedBytes : 0,
        error: null,
        block: null,
      }))
      toast('Update-Download gestartet …', 'info')
      setUpdateState(await window.fanotes.downloadUpdate())
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Update konnte nicht heruntergeladen werden.', 'error')
      try {
        setUpdateState(await window.fanotes.getUpdateState())
      } catch {
        // Keep the optimistic downloading state only if recovery fails.
      }
    }
  }, [toast])

  const installUpdate = useCallback(async () => {
    try {
      const documentLayersSaved = await flushDocumentLayers() && await flushSplitInk() && (await saveLateInk(), await unsavedInk.flush()) && noInkWaits()
      const [notesSaved, settingsSaved] = documentLayersSaved
        ? await Promise.all([flushPendingWrites(), flushSettings()])
        : [false, false]
      if (!notesSaved || !settingsSaved || !documentLayersSaved) {
        toast(unsavedInkStuck() ?? 'Update abgebrochen: Nicht alle Änderungen konnten sicher gespeichert werden.', 'error')
        return
      }
      // Main closes the window through the normal save path, then the helper swaps the file and starts the new version.
      setUpdateState(await window.fanotes.installUpdate())
      toast('Notizen werden gespeichert, dann startet FaNotes mit der neuen Version neu.', 'info')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Update konnte nicht installiert werden.', 'error')
    }
  }, [flushDocumentLayers, flushPendingWrites, flushSettings, toast])

  const searchReadyRef = useRef(false)
  useEffect(() => { searchReadyRef.current = false }, [bootstrap?.vaultPath])
  useEffect(() => {
    const query = searchQuery.trim()
    const session = vaultSessionGenerationRef.current
    const requestId = ++searchRequestRef.current
    if (query.length < 2 || tagFilter) { setSearchHits([]); setSearchFailed(false); setSearchLoading(false); return }
    setSearchLoading(true)
    // On battery nothing is read for the search until somebody searches: handwriting nobody has read yet is read now.
    noteOcrDemand()
    const timer = window.setTimeout(() => {
      // The main-process index answers in milliseconds; a newer keystroke replaces this request there.
      // The first search after a start: what the saved index knows shows at once, the checked answer replaces it.
      if (!searchReadyRef.current) {
        void window.fanotes.search(query, { quick: true })
          .then((hits) => { if (hits.length && !searchReadyRef.current && session === vaultSessionGenerationRef.current && requestId === searchRequestRef.current) setSearchHits(hits) })
          .catch(() => undefined)
      }
      void window.fanotes.search(query, { supersede: 'sidebar' })
        .then((hits) => {
          searchReadyRef.current = true
          if (session === vaultSessionGenerationRef.current && requestId === searchRequestRef.current) {
            setSearchHits(hits)
            setSearchFailed(false)
          }
        })
        .catch(() => {
          if (session === vaultSessionGenerationRef.current && requestId === searchRequestRef.current) {
            setSearchHits([])
            setSearchFailed(true)
          }
        })
        .finally(() => {
          if (session === vaultSessionGenerationRef.current && requestId === searchRequestRef.current) setSearchLoading(false)
        })
    }, SEARCH_COALESCE_MS)
    return () => window.clearTimeout(timer)
  }, [searchQuery, tagFilter])

  const setToolbarFullscreenMode = useCallback((on: boolean) => {
    const api = window.fanotes
    if (!api?.setFullscreen) return
    setToolbarFullscreen(on)
    void api.setFullscreen(on).catch(() => setToolbarFullscreen(false))
  }, [])
  useEffect(() => window.fanotes?.onFullscreenChange?.((on) => { if (!on) setToolbarFullscreen(false) }), [])

  /** ¶ in the toolbar and Ctrl+Shift+8: show the Markdown marks or hide them Word-like. */
  const togglePdfFormFields = useCallback(() => {
    applySettings({ ...settingsRef.current, pdfFormFields: !settingsRef.current.pdfFormFields })
  }, [applySettings])

  const toggleFormattingMarks = useCallback(() => {
    applySettings({ ...settingsRef.current, showFormattingMarks: !settingsRef.current.showFormattingMarks })
  }, [applySettings])

  const formatMarkdown = useCallback((action: MarkdownFormatAction) => {
    if (!activePathRef.current || drawingOpen || overviewOpen || homeworkOpen) {
      toast('Öffne eine Notiz im Editor, um sie zu formatieren.', 'info')
      return
    }
    const path = commandNotePath()
    if (!path || isPdfNotePath(path)) {
      toast('Öffne eine Notiz im Editor, um sie zu formatieren.', 'info')
      return
    }
    if ([...mutatingEntryPathsRef.current].some((entry) => path === entry || path.startsWith(`${entry}/`))) {
      toast('Diese Notiz ist während der Dateiaktion schreibgeschützt.', 'error')
      return
    }
    if (!commandEditor()?.format(action)) toast('Die Formatierung konnte nicht angewandt werden.', 'error')
  }, [drawingOpen, homeworkOpen, overviewOpen, toast])

  const handleDrawingDirtyChange = useMemo(() => {
    const session = noteDrawingKey
    return (dirty: boolean) => {
      if (session !== drawingSessionKeyRef.current) return
      drawingDirtyRef.current = dirty
    }
  }, [noteDrawingKey])

  const handleInkActivity = useCallback((activity: InkActivity) => {
    const path = activePathRef.current
    if (!path) return
    keepTabOpen(path)
    if (activity.kind === 'stroke') recordInkStrokeFor(path, activity.stroke)
    else recordInkErasedFor(path, activity.removed)
  }, [keepTabOpen, recordInkErasedFor, recordInkStrokeFor])

  const closeDrawing = useCallback(() => {
    drawingOpenRef.current = false
    setDrawingOpen(false)
    return true
  }, [])

  // Removed pictures wait for their undo toast before the files go (id -> timer).
  const pendingWorksheetDeletes = useRef(new Map<string, number>())
  /** Deletes the files of removed pictures right now (quit): the undo time is over for a closing app. Capped, so quitting never hangs. */
  const commitPendingWorksheetDeletes = useCallback(async () => {
    const pending = [...pendingWorksheetDeletes.current]
    if (!pending.length) return
    pendingWorksheetDeletes.current.clear()
    for (const [, timer] of pending) window.clearTimeout(timer)
    await Promise.race([
      Promise.all(pending.map(([id]) => window.fanotes.deleteWorksheet(id)
        .then(() => window.fanotes.worksheetJournal?.({ op: 'remove', id, notePath: '' }))
        .catch(() => undefined))),
      new Promise<void>((resolve) => { window.setTimeout(resolve, 3000) }),
    ])
  }, [])

  // Pictures removed just before the last run ended without a clean quit: their files are deleted now, unless the note
  // they were removed from still references them.
  useEffect(() => {
    const timer = window.setTimeout(() => { void window.fanotes?.worksheetJournal?.({ op: 'sweep' }).catch(() => undefined) }, 1500)
    return () => window.clearTimeout(timer)
  }, [])

  /**
   * Handwriting that is not on disk, one entry for each page (`pageKey`): of boards that have closed, of the second pane, `front`
   * (that of the open note), and strokes that wait for their note. A page that has taken another one in stands for it.
   */
  const unsavedPages = useCallback((front: UnsentInk | null = null) => {
    const pages = new Map<string, UnsentInk>()
    const add = (page: UnsentInk) => {
      for (const held of page.pageHolds ?? []) pages.delete(held)
      pages.set(page.pageKey ?? `\0${page.noteRelativePath}`, page)
    }
    for (const { key, path, page, apart, whole } of unsavedInk.unsaved()) if (whole) add({ ...unsentInk(page, path, apart), pageKey: key })
    if (front) add(front)
    for (const { path, page } of unsavedInkPages()) add(unsentInk(page, path))
    for (const page of waitingPagesRef.current.values()) add(page)
    return [...pages.values()]
  }, [unsavedInk])

  /** Text that is not on disk: waiting writes and paused tabs. The note in front goes along as the text to its unsaved ink. */
  const unsavedNotes = useCallback((parked: ReadonlySet<string> = new Set()): CloseFailure => {
    const tabs = new Map(tabsRef.current.map((tab) => [tab.path, tab]))
    const held = Object.keys(tabHoldsRef.current).filter((path) => !parked.has(path))
    const front = [activePathRef.current, splitPathRef.current].filter((path): path is string => Boolean(path))
    const notes: CloseFailure['notes'] = []
    for (const path of new Set([...pendingWrites.current.keys(), ...held, ...front])) {
      const tab = tabs.get(path)
      // Keys that wait for a locked editor are in no text yet.
      const waiting = (path === activePathRef.current ? editorRef.current?.textWithHeldTyping() : null)
        ?? (path === splitPathRef.current ? splitEditorRef.current?.textWithHeldTyping() : null) ?? null
      const content = stripFamdPayload(waiting ?? pendingWrites.current.get(path) ?? tab?.content ?? '')
      const base = tab ? stripFamdPayload(tab.savedContent) : undefined
      // Page statistics alone also wait as a write; nobody typed anything then.
      const unsaved = (waiting !== null || pendingWrites.current.has(path) || held.includes(path)) && (base === undefined || !sameNoteText(content, base))
      notes.push({ path, content, base, unsaved })
    }
    // Under the name of the copy: the shared note itself is not this text's place.
    for (const copy of asideCopies.unwritten()) notes.push({ path: copy.name, content: copy.text, unsaved: true })
    // The app closes while a save of the open page hangs or fails, or its file is gone: what was drawn since is only on the board.
    // Without that, strokes on a page that is still not read, which cannot be written.
    const paused = tabHoldsRef.current[activePathRef.current ?? '']?.kind === 'deleted'
    const board = drawingBoardRef.current?.unsavedInk((closeInProgressRef.current || paused) && drawingDirtyRef.current) ?? null
    // That of a PDF with its side pages is a page of neither of its two files.
    const { page, sidePages } = pdfSideRef.current?.unsaved(board) ?? { page: board, sidePages: [] }
    const pageOf = boardNoteNow(page) || activePathRef.current
    const ink = unsavedPages(page && pageOf ? unsentInk(page, pageOf) : null)
    return { activePath: activePathRef.current, notes, ink, sidePages, stories: unsavedStoryFiles() }
  }, [asideCopies, tabHoldsRef, unsavedPages])
  unsavedNotesRef.current = unsavedNotes

  // A paused tab (its file is gone or changed outside) is not written, so the main process never sees its text. It gets a
  // copy in memory, in case this window hangs before the app is closed.
  const pausedHandoverRef = useRef(false)
  useEffect(() => {
    const paused = Object.keys(tabHolds).length > 0
    if (!window.fanotes?.unsaved || (!paused && !pausedHandoverRef.current)) return
    const timer = window.setTimeout(() => {
      const unsaved = unsavedNotes()
      // Once more when what is still being written here is on disk: main must not keep it as unsaved.
      pausedHandoverRef.current = paused || unsaved.notes.some((note) => note.unsaved)
      void window.fanotes.unsaved?.report({ ...unsaved, stage: 'saving' }).catch(() => undefined)
    }, 1_000)
    return () => window.clearTimeout(timer)
  }, [tabHolds, tabs, unsavedNotes])
  // The keys pressed while it is locked change no tab. Not put off by the next key: whoever goes on typing is covered too.
  const heldKeysTimerRef = useRef<number | null>(null)
  const typingHeld = useCallback(() => {
    if (!window.fanotes?.unsaved || heldKeysTimerRef.current !== null) return
    heldKeysTimerRef.current = window.setTimeout(() => {
      heldKeysTimerRef.current = null
      pausedHandoverRef.current = true
      void window.fanotes.unsaved?.report({ ...unsavedNotes(), stage: 'saving' }).catch(() => undefined)
    }, 1_000)
  }, [unsavedNotes])

  /** Saves everything before the window closes. One part that fails never keeps the others from being written. */
  const flushForClose = useCallback(async (sessionEnding = false): Promise<CloseFailure | null> => {
    // The sheet is still laid out. pagehide can run after the scroller has
    // collapsed, which used to store the top of the page.
    flushPaperViewMemory()
    // A file that is back (a drive was plugged in again) ends the pause of its tab.
    await Promise.all(Object.keys(tabHoldsRef.current).map((path) => checkTabPathRef.current?.(path)))
    let settings = flushSettings()
    let savers = runCloseSavers()
    let earlyText: Promise<boolean> | undefined
    // The step owns the board until it hands back any strokes drawn meanwhile. A slow handover is not a
    // failed save. Main asks whether to keep waiting even if the renderer hangs. Extend its timer only once.
    while (!sessionEnding && !await insertStepDone()) {
      void window.fanotes.unsaved?.report({ ...unsavedNotes(), stage: 'saving', waitingForInsert: !earlyText }).catch(() => undefined)
      // Save writable tabs even if the step never finishes. Leave paused tabs and the board alone.
      earlyText ??= flushPendingWrites({ keepHeld: true })
    }
    if (earlyText) {
      // The window was usable throughout the wait. Save the latest state after the first writes finish.
      settings = settings.then(flushSettings)
      savers = savers.then(runCloseSavers)
    }
    const stepDone = !sessionEnding || await insertStepDone(1_500)
    if (!stepDone) waitNoLonger()
    // A stroke on a note that was just left ends as it is. It waits for that note, not for the open one.
    for (const { watch } of leavingRef.current) watch.finish()
    const late = Promise.race([saveLateInk(), new Promise((resolve) => { window.setTimeout(resolve, sessionEnding ? 1_500 : 3_000) })])
    const waitingFor = (kept: object) => [...waitingInkRef.current].some((waiting) => waiting.kept === kept)
    const parts = { ink: true, worksheets: true, fields: true, done: false }
    const layers = Promise.all([
      // Strokes drawn during such a step that have no board yet (its note could not be opened again) are not saved.
      (stepDone ? flushDrawing(true) : Promise.resolve(false)).then((saved) => { parts.ink = saved && !carriedInkRef.current && ![...keptStrokesRef.current].some((kept) => kept.off() && !waitingFor(kept)) }),
      flushWorksheets().then((saved) => { parts.worksheets = saved }),
      flushNoteTextFieldsRef.current().then((saved) => { parts.fields = saved }),
    ]).then(() => { parts.done = true })
    // The first ink of a note adds its marker to the text, so the text goes second. But it does not wait for ink that hangs.
    await Promise.race([layers, new Promise((resolve) => { window.setTimeout(resolve, 3000) })])
    const inkFirst = parts.done
    const flushText = async () => await flushPendingWrites() || (await flushPendingWrites({ keepHeld: true }), false)
    if (earlyText) await earlyText
    let notesSaved = await flushText()
    await layers
    if (!inkFirst) notesSaved = await flushText()
    const { failed } = await savers
    await late
    // A disk that hangs: the recovery gets the page with them.
    for (const { handOn } of lateInkRef.current) handOn()
    if (unsavedInk.size && !await unsavedInk.flush()) failed.push(...unsavedInk.unsaved().map(({ path }) => ({ path, message: '' })))
    // Settings are written at every close; a failure only matters when one of them changed.
    const settingsLost = !await settings && settingsPersistedRevisionRef.current < settingsRevisionRef.current
    const parked = new Set<string>()
    if (!notesSaved) for (const path of Object.keys(tabHoldsRef.current)) if (await parkHeldTabRef.current(path)) parked.add(path)
    if (waitingInkRef.current.size) await readWaitingPages()
    for (const waiting of waitingInkRef.current) failed.push({ path: waiting.kept.path, message: '' })
    const unsaved = unsavedNotes(parked)
    const active = activePathRef.current ?? ''
    const layersFailed = !parts.ink || !parts.worksheets || !parts.fields
    if (!layersFailed && !failed.length && !settingsLost && (notesSaved || !unsaved.notes.some((note) => note.unsaved))) return null
    const gone = tabHoldsRef.current[active]?.kind === 'deleted' ? 'Diese Notiz wurde ausserhalb von FaNotes gelöscht.' : ''
    return {
      ...unsaved,
      notes: notesSaved ? unsaved.notes.map((note) => ({ ...note, unsaved: false })) : unsaved.notes,
      ink: parts.ink ? unsavedPages() : unsaved.ink,
      failed: [...failed, ...(layersFailed && active ? [{ path: active, message: gone }] : [])],
      settings: settingsLost,
    }
  }, [flushDrawing, flushPendingWrites, flushSettings, flushWorksheets, insertStepDone, unsavedInk, readWaitingPages, tabHoldsRef, unsavedNotes, unsavedPages])

  /** A line GlyphenWerk still reads is waited for after saving. The window stays usable meanwhile, so it then saves again. */
  const flushAndKeepTaughtLine = useCallback(async ({ sessionEnding }: CloseRequest) => {
    const failure = await flushForClose(sessionEnding)
    // At the end of an OS session the main process takes the window after 3 s.
    if (failure || !await taughtLineStored(sessionEnding ? 1_500 : 8_000)) return failure
    return flushForClose(sessionEnding)
  }, [flushForClose])

  const closeGuard = useCloseGuard({
    flush: flushAndKeepTaughtLine,
    snapshot: unsavedNotes,
    inProgressRef: closeInProgressRef,
    afterSaved: async () => {
      drawingDirtyRef.current = false
      // The notes are saved without the removed pictures: finish their deletion instead of leaving the files behind.
      await commitPendingWorksheetDeletes()
      // The time since the last statistics write (best effort; never blocks quitting).
      const activePath = activePathRef.current
      if (activePath) flushPageStats(activePath, Date.now(), false)
      await Promise.race([accountStatsRef.current?.flush().catch(() => undefined), new Promise((resolve) => { window.setTimeout(resolve, 1500) })])
    },
  })
  closeGuardResetRef.current = closeGuard.reset

  const unsavedRecovery = useUnsavedRecovery({
    ready: Boolean(bootstrap && !bootstrap.onboardingRequired),
    toast,
    onRestored: async (result) => {
      await refreshTree().catch(() => undefined)
      syncEngine.notifyLocalChange()
      const restored = result.notes.filter((note) => note.outcome === 'restored').map((note) => note.path)
      for (const path of restored) if (tabsRef.current.some((tab) => tab.path === path)) await reloadCleanTab(path, true)
      if (activePathRef.current && restored.includes(activePathRef.current)) refreshNoteTextFieldsRef.current()
      // Worksheets are read when their note opens: read the open note's again.
      if (activePathRef.current && restored.includes(activePathRef.current)) {
        setWorksheetSession((current) => ({ ...current, documents: [] }))
        setWorksheetReloadToken((value) => value + 1)
      }
    },
  })

  // In the browser there is no Main process to hold the window open: hand the
  // coalesced keystrokes to the app, start the writes, and let the browser ask
  // before it discards a page with unsaved work.
  useEffect(() => {
    if (!isWeb) return
    // Keeps a synchronous copy of unsaved boxes; the async save may not outlive the page.
    const rescueBoxes = () => {
      flushNoteTextFieldEditors()
      const path = textFieldSavePathRef.current
      const unsaved = textFieldDirtyRef.current || textFieldTimerRef.current !== null || textFieldQueueRef.current.writes() > 0
      if (path && unsaved) writeNoteTextFieldRescue(path, noteTextFieldsRef.current, textFieldBasesRef.current.get(path) ?? null)
      return unsaved
    }
    const guard = (event: BeforeUnloadEvent) => {
      flushPaperViewMemory()
      editorRef.current?.settleHeldTyping()
      splitEditorRef.current?.settleHeldTyping()
      // A text box is unsaved while it waits for its debounce and while a write is still running.
      const boxesUnsaved = rescueBoxes()
      const unsaved = pendingWrites.current.size > 0 || asideCopies.unwritten().length > 0 || drawingDirtyRef.current || worksheetDirtyIdsRef.current.size > 0 || boxesUnsaved || Boolean(splitInkFlushRef.current?.unsaved()) || unsavedInk.size > 0 || waitingInkRef.current.size > 0 || lateInkRef.current.size > 0
      if (!unsaved) return
      void saveLateInk()
      void flushSplitInk()
      void unsavedInk.flush()
      void flushDocumentLayers().then(() => flushPendingWrites()).catch(() => undefined)
      event.preventDefault()
      event.returnValue = ''
    }
    // A tab that is hidden, frozen or put in the back/forward cache may never run beforeunload.
    const saveBoxesOnHide = () => {
      if (document.visibilityState !== 'hidden') return
      rescueBoxes()
      void flushNoteTextFieldsRef.current()
    }
    const saveBoxesOnPageHide = () => {
      rescueBoxes()
      void flushNoteTextFieldsRef.current(true)
    }
    window.addEventListener('beforeunload', guard)
    window.addEventListener('pagehide', saveBoxesOnPageHide)
    document.addEventListener('visibilitychange', saveBoxesOnHide)
    return () => {
      window.removeEventListener('beforeunload', guard)
      window.removeEventListener('pagehide', saveBoxesOnPageHide)
      document.removeEventListener('visibilitychange', saveBoxesOnHide)
    }
  }, [asideCopies, flushDocumentLayers, flushPendingWrites, isWeb])

  /**
   * "In FaNotes übernehmen": the text of a Markdown file outside the vault becomes a note in the vault root (a free name,
   * never over another note) and the tab continues as that note. The file itself is not touched.
   */
  const adoptExternalNote = useCallback(async (path: string): Promise<string | null> => {
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab || !isExternalNotePath(path)) return null
    editorRef.current?.flushChanges()
    splitEditorRef.current?.flushChanges()
    const text = pendingWrites.current.get(path) ?? tabsRef.current.find((candidate) => candidate.path === path)?.content ?? tab.content
    try {
      vaultStructureRevisionRef.current += 1
      const created = await window.fanotes.createNote(undefined, `${stripExtension(fileName(path)).trim() || 'Notiz'}.md`)
      await window.fanotes.writeFile(created.relativePath, text.endsWith('\n') || !text ? text : `${text}\n`)
      const moved = retargetOpenNote(path, created.relativePath)
      await refreshTree().catch(() => undefined)
      await Promise.all(moved.map(([movedPath, content]) => saveContent(movedPath, content)))
      toast(uiFormat('Als Notiz „{p1}“ übernommen. Die Datei bleibt unverändert.', 'Saved as note “{p1}”. The file stays unchanged.', { p1: fileName(created.relativePath) }), 'success')
      return created.relativePath
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : 'Die Datei konnte nicht übernommen werden.', 'error')
      return null
    }
  }, [refreshTree, retargetOpenNote, saveContent, toast])

  /**
   * Handwriting, pictures and PDF pages need FaNotes' own note format, which must not be put into somebody else's file.
   * For a file outside the vault the person is asked whether to take it into FaNotes as a note; true when the tab is a vault note now.
   */
  const ensureNoteFormat = useCallback(async (reason: 'ink' | 'picture' | 'pdf'): Promise<boolean> => {
    const path = activePathRef.current
    if (!path || !isExternalNotePath(path)) return true
    const question = reason === 'ink'
      ? uiText('Handschrift braucht das FaNotes-Notizformat. FaNotes kann diese Datei als Notiz in deinen Vault übernehmen. Die Datei selbst bleibt unverändert.', 'Handwriting needs the FaNotes note format. FaNotes can take this file into your vault as a note. The file itself stays unchanged.')
      : reason === 'picture'
        ? uiText('Bilder brauchen das FaNotes-Notizformat. FaNotes kann diese Datei als Notiz in deinen Vault übernehmen. Die Datei selbst bleibt unverändert.', 'Pictures need the FaNotes note format. FaNotes can take this file into your vault as a note. The file itself stays unchanged.')
        : uiText('PDF-Seiten brauchen das FaNotes-Notizformat. FaNotes kann diese Datei als Notiz in deinen Vault übernehmen. Die Datei selbst bleibt unverändert.', 'PDF pages need the FaNotes note format. FaNotes can take this file into your vault as a note. The file itself stays unchanged.')
    const confirmed = await requestConfirm(question, { title: 'In FaNotes übernehmen', confirmLabel: 'In FaNotes übernehmen' })
    if (!confirmed) return false
    return Boolean(await adoptExternalNote(path))
  }, [adoptExternalNote, requestConfirm])
  const ensureNoteFormatRef = useRef(ensureNoteFormat)
  ensureNoteFormatRef.current = ensureNoteFormat

  const openDrawing = useCallback(() => {
    if (!activeTab) {
      toast('Öffne zuerst eine Notiz, um darauf handschriftlich zu schreiben.', 'info')
      return
    }
    if (isExternalNotePath(activeTab.path)) {
      // Writing needs the note format: ask, and continue with the pen once the file is a note.
      void ensureNoteFormatRef.current('ink').then((taken) => { if (taken) window.setTimeout(() => openDrawingRef.current(), 0) })
      return
    }
    if (tabHoldsRef.current[activeTab.path]) {
      toast('Diese Notiz ist pausiert, bis du den Hinweis über dem Text beantwortet hast.', 'info')
      return
    }
    const splitNote = splitPathRef.current
    if (focusedPaneRef.current === 'split' && splitNote && (isPdfNotePath(splitNote) || tabsRef.current.find((tab) => tab.path === splitNote)?.kind === 'pdf')) {
      // The pen layer of a PDF lives in the main pane only; say so instead of doing nothing.
      toast('Handschrift auf einem PDF gibt es in der Hauptspalte. Öffne es dort über „Als einzige Notiz öffnen“.', 'info')
      return
    }
    drawingOpenRef.current = true
    closeMainViews()
    setSearchOpen(false)
    setDrawingOpen(true)
    // A mounted session already shows this note's saved ink (keyboard mode
    // keeps one for notes with handwriting); the pen just becomes the input.
    if (noteDrawingKey > 0) return
    // Same FAMD-first read as the note switch. Reading only the library
    // record here resumed the pen on a stale copy of the page whenever the
    // `.famd` companion was newer, and the next save then overwrote the
    // newer strokes for good.
    const { path, content } = activeTab
    // The note is still opening: the read under way is this one, its board only comes earlier.
    if (pageStillRead(path)) {
      setDrawingSession((current) => (current.path === path && current.pending ? { ...current, key: Math.max(1, drawingLoadRequestRef.current) } : current))
      return
    }
    const requestId = ++drawingLoadRequestRef.current
    setDrawingSession({ key: requestId, document: null, path, pending: true })
    readOpeningPageRef.current(requestId, path, content)
  }, [activeTab, closeMainViews, noteDrawingKey, pageStillRead, toast])

  conflictOpenDrawingRef.current = openDrawing
  conflictCloseDrawingRef.current = closeDrawing

  const toggleDrawing = useCallback(() => {
    if (drawingOpenRef.current) closeDrawing()
    else {
      setGlyphenWerkOpen(false)
      openDrawing()
    }
  }, [closeDrawing, openDrawing])

  // The pen is put down while the note is paused: strokes could not be saved into a file that is gone or was edited elsewhere.
  useEffect(() => {
    if (drawingOpen && activePath && tabHolds[activePath]) closeDrawing()
  }, [activePath, closeDrawing, drawingOpen, tabHolds])

  const openNoteRef = useRef(openNote)
  const openDrawingRef = useRef(openDrawing)
  const closeDrawingRef = useRef(closeDrawing)
  const pendingBoardDriveRef = useRef<RemoteSupportBoardQueue | null>(null)
  useEffect(() => { openNoteRef.current = openNote }, [openNote])
  useEffect(() => { openDrawingRef.current = openDrawing }, [openDrawing])
  useEffect(() => { closeDrawingRef.current = closeDrawing }, [closeDrawing])
  useEffect(() => {
    if (!drawingOpen) {
      pendingBoardDriveRef.current = null
      return
    }
    let cancelled = false
    const pump = () => {
      if (cancelled) return
      pendingBoardDriveRef.current = flushRemoteSupportBoardDrive(drawingBoardRef.current, pendingBoardDriveRef.current)
      if (pendingBoardDriveRef.current) window.requestAnimationFrame(pump)
    }
    pump()
    return () => { cancelled = true }
  }, [drawingOpen, noteDrawingKey])

  useEffect(() => {
    if (!settings.experimentalRemoteSupport || !remoteSupportSession) return
    const session = remoteSupportSession
    const origin = homeworkApiOriginFromLocation(window.fanotes.platform)
    let cancelled = false
    const readLive = async () => {
      const board = drawingBoardRef.current?.supportSnapshot?.()
      return createRemoteSupportLiveState({
        version: APP_VERSION,
        platform: window.fanotes.platform || '',
        settings: { ...settingsRef.current },
        openNote: noteTitleFromPath(activePathRef.current || ''),
        openPath: activePathRef.current || '',
        vaultTree: collectVaultTreeNames(treeRef.current),
        tool: board?.tool || (drawingOpenRef.current ? 'pen' : 'keyboard'),
        mode: drawingOpenRef.current ? (board?.inkMode || 'ink') : 'keyboard',
      })
    }
    const applySideEffect = async (command: RemoteSupportCommand) => {
      if (command.kind === 'open-note') await openNoteRef.current(command.path)
      if (command.kind === 'set-tool') {
        if (!drawingOpenRef.current) openDrawingRef.current()
        pendingBoardDriveRef.current = applyRemoteSupportBoardDrive(
          drawingBoardRef.current,
          pendingBoardDriveRef.current,
          command,
        )
      }
      if (command.kind === 'set-mode') {
        if (command.mode === 'keyboard') {
          pendingBoardDriveRef.current = applyRemoteSupportBoardDrive(
            drawingBoardRef.current,
            pendingBoardDriveRef.current,
            command,
          )
          closeDrawingRef.current()
        } else {
          if (!drawingOpenRef.current) openDrawingRef.current()
          pendingBoardDriveRef.current = applyRemoteSupportBoardDrive(
            drawingBoardRef.current,
            pendingBoardDriveRef.current,
            command,
          )
        }
      }
      if (command.kind === 'pointer') injectRemoteSupportPointer(command)
      if (command.kind === 'key') injectRemoteSupportKey(command)
    }
    const tick = async () => {
      if (cancelled) return
      const poll = buildRemoteSupportPollRequest(session.token, origin)
      try {
        const response = await fetch(poll.url, { method: poll.method, headers: poll.headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
        if (!response.ok) return
        const payload = await response.json() as { commands?: Array<{ id: string; command: RemoteSupportCommand }> }
        const live = await readLive()
        for (const item of payload.commands || []) {
          const result = dispatchRemoteSupportCommand(session, settingsRef.current.experimentalRemoteSupport, session.token, item.command, live)
          if (result.ok && item.command.kind !== 'inspect') await applySideEffect(item.command)
          const report = buildRemoteSupportResultRequest(session.token, item.id, result, origin)
          await fetch(report.url, {
            method: report.method,
            headers: report.headers,
            body: JSON.stringify(report.body),
            cache: 'no-store',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
          }).catch(() => undefined)
        }
      } catch {
        /* relay may be offline until the site process picks up the route */
      }
    }
    const timer = window.setInterval(() => { void tick() }, 900)
    void tick()
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [remoteSupportSession, settings.experimentalRemoteSupport])

  // Send data: the main process owns queue and sending; this only tells the renderer which events to report.
  useEffect(() => {
    const on = settings.diagnosticsEnabled
    configureDiagnostics({ crashes: on && settings.diagnosticsCrashes, errors: on && settings.diagnosticsLogs, perf: on && settings.diagnosticsPerf, usage: on && settings.diagnosticsUsage }, { vaultPath: bootstrap?.vaultPath })
    startStallMonitor(on && settings.diagnosticsPerf)
  }, [settings.diagnosticsEnabled, settings.diagnosticsCrashes, settings.diagnosticsLogs, settings.diagnosticsPerf, settings.diagnosticsUsage, bootstrap?.vaultPath])

  useEffect(() => {
    if (!bootstrap) return
    let notes = 0
    let bytes = 0
    const walk = (entries: VaultEntry[]) => { for (const entry of entries) { if (entry.kind === 'folder') walk(entry.children ?? []); else { notes += 1; bytes += entry.size ?? 0 } } }
    walk(tree)
    setDiagnosticsVault(notes, bytes)
  }, [bootstrap, tree])

  useEffect(() => { if (settingsOpen) recordFeature(`view.settings-${settingsSection ?? 'open'}`) }, [settingsOpen, settingsSection])

  useEffect(() => {
    if (overviewOpen || glyphenWerkOpen) setSidebarToolsOpen(true)
  }, [overviewOpen, glyphenWerkOpen])

  const openSearchHit = useCallback(async (hit: SearchHit) => {
    setSearchOpen(false)
    lastSearchRef.current = searchQueryRef.current
    // The sidebar box is only a launcher for the vault search: a stale query would look like an active filter.
    setSearchQuery('')
    setSearchHits([])
    setSearchFailed(false)
    const reveal = (path: string) => {
      if (hit.textFieldId) { setBoxReveal({ path, id: hit.textFieldId }); return }
      if (!hit.inkAnchor) return
      setInkReveal({ path, y: hit.inkAnchor.y, token: Date.now() })
    }
    if (hit.unit === 'scene' && hit.sceneId) {
      // A story hit opens the writing mode at that scene (and the paragraph with the words).
      const { requestStoryReveal } = await import('./writing/reveal')
      requestStoryReveal(hit.relativePath, { sceneId: hit.sceneId, query: hit.query ?? '' })
    }
    if (hit.kind !== 'drawing' || !hit.drawingId) {
      if (await openNote(hit.relativePath)) reveal(hit.relativePath)
      // Document index hit on a PDF page: go to the page and mark the words there.
      if (hit.unit === 'pdf-page' && hit.page) {
        const { requestPdfReveal } = await import('./lib/docSearch/reveal')
        requestPdfReveal(hit.relativePath, hit.page, hit.query ?? '')
      }
      return
    }
    if (hit.notePath) {
      if (!(await openNote(hit.notePath))) return
      reveal(hit.notePath)
      drawingOpenRef.current = true
      setDrawingOpen(true)
      return
    }

    // The ink of a note that is gone. It never goes into the open one: that would replace the handwriting there.
    toast('Zu dieser Handschrift gibt es keine Notiz mehr.', 'info')
  }, [openNote, toast])

  // A search hit in a text box: the box comes into view as soon as it is laid out on its sheet.
  useEffect(() => {
    if (!boxReveal || boxReveal.path !== activePath) return
    let frame = 0
    const until = Date.now() + 8000
    let settled = 0
    const done = () => setBoxReveal(null)
    const look = () => {
      const box = document.querySelector(`[data-note-text-field="${CSS.escape(boxReveal.id)}"]`)?.closest<HTMLElement>('.note-text-field')
      const shown = box && getComputedStyle(box).opacity !== '0'
      // The lines of a note that just opened are still measured, which moves the box: it is kept in view until that is over.
      if (shown) {
        const { top, bottom } = box.getBoundingClientRect()
        if (!settled || top > window.innerHeight - 40 || bottom < 100) {
          box.scrollIntoView({ block: 'center', inline: 'nearest' })
          // The user asked for this spot: the sheet stops holding the place it opened at.
          announcePaperCameraMoved(box.closest('.paper-view, .unified-note-view'))
        }
        settled ||= Date.now() + 1500
      }
      // Not there in time (deleted meanwhile): given up, so a later visit of the note does not jump.
      if (Date.now() >= (settled || until)) done()
      else frame = window.requestAnimationFrame(look)
    }
    frame = window.requestAnimationFrame(look)
    // Whoever scrolls, clicks or types from now on decides where the note stands.
    const inputs = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    for (const input of inputs) window.addEventListener(input, done, { capture: true, passive: true })
    return () => {
      window.cancelAnimationFrame(frame)
      for (const input of inputs) window.removeEventListener(input, done, { capture: true })
      // The note was left before that: a later visit does not jump either.
      setBoxReveal((current) => (current === boxReveal ? null : current))
    }
  }, [activePath, boxReveal])

  useEffect(() => {
    if (!inkReveal || inkReveal.path !== activePath) return
    const frame = window.requestAnimationFrame(() => {
      const scroller = document.querySelector('.unified-note-view .cm-scroller') as HTMLElement | null
      if (!scroller) return
      scroller.scrollTop = scrollTopForNormalizedY(scroller.scrollHeight, scroller.clientHeight, inkReveal.y)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activePath, inkReveal])

  const showFiles = useCallback(() => {
    if (!closeDrawing()) return
    setSearchOpen(false)
    closeMainViews()
    setSidebarVisible(true)
  }, [closeDrawing, closeMainViews])

  const openOverview = useCallback(() => {
    if (!closeDrawing()) return
    closeMainViews()
    setOverviewOpen(true)
  }, [closeDrawing, closeMainViews])

  const openHomework = useCallback(() => {
    if (!closeDrawing()) return
    closeMainViews()
    setSearchOpen(false)
    setHomeworkOpen(true)
  }, [closeDrawing, closeMainViews])

  const openCalendar = useCallback(() => {
    if (!closeDrawing()) return
    closeMainViews()
    setSearchOpen(false)
    setCalendarOpen(true)
  }, [closeDrawing, closeMainViews])

  const openKanti = useCallback((section?: KantiSection) => {
    if (!closeDrawing()) return
    closeMainViews()
    setSearchOpen(false)
    // Without a section (the ribbon button) the view opens on Heute: an old focus (a grade notification) is dropped,
    // or every later remount would land on Noten again.
    setKantiFocus((current) => (section ? { section, seq: (current?.seq ?? 0) + 1 } : null))
    setKantiOpen(true)
  }, [closeDrawing, closeMainViews])

  const openStudy = useCallback(() => {
    if (!closeDrawing()) return
    closeMainViews()
    setStudyOpen(true)
  }, [closeDrawing, closeMainViews])

  /** A click on a Kanti+ notification: grades open the Kanti+ tab on Noten, `kanti:<section>` (the catch-up summary) that section, timetable and exams the calendar on that day. */
  const openSchoolTarget = useCallback((target: string) => {
    if (target === 'grades') { openKanti('grades'); return }
    const section = /^kanti:(today|timetable|grades|exams)$/u.exec(target)?.[1] as KantiSection | undefined
    if (section) { openKanti(section); return }
    const day = /^calendar:(\d{4}-\d{2}-\d{2})$/u.exec(target)?.[1]
    if (day) setCalendarFocus((current) => ({ day, seq: (current?.seq ?? 0) + 1 }))
    openCalendar()
  }, [openCalendar, openKanti])
  // Without a link (signed out, unlinked) the tab disappears; an open one closes.
  useEffect(() => { if (!schoolState.linked) setKantiOpen(false) }, [schoolState.linked])
  useSchoolSync({ settingsRef, accountId: syncState.account?.accountId ?? null, onOpen: openSchoolTarget })

  const openGlyphenWerk = useCallback(() => {
    if (!closeDrawing()) return
    setPaletteOpen(false)
    setSearchOpen(false)
    closeMainViews()
    setLmStudioOpen(false)
    setSidebarVisible(true)
    setGlyphenWerkOpen(true)
  }, [closeDrawing, closeMainViews])

  const openGlyphenWerkView = useCallback((view: GlyphenWerkView) => {
    setGlyphenWerkView(view)
    openGlyphenWerk()
  }, [openGlyphenWerk])

  const handleTrainingChanged = useCallback((sampleCount: number) => {
    if (sampleCount > 0) toast(`${sampleCount} persönliche Trainingsbeispiele sind aktiv.`, 'success')
  }, [toast])

  const handleGlyphenWerkTrainingChanged = useCallback(async (sampleCount: number) => {
    setGlyphenWerkSampleCount(sampleCount)
    if (drawingBoardRef.current) await drawingBoardRef.current.refreshTraining()
  }, [])

  const importTrainingFromSettings = useCallback(async (file: File) => {
    try {
      const { importGlyphenWerkZip, loadRecognitionResources } = await import('./lib/handwritingDb')
      const result = await importGlyphenWerkZip(file)
      const loaded = await loadRecognitionResources(true)
      if (drawingBoardRef.current) await drawingBoardRef.current.refreshTraining()
      const importedCount = result.importedSamples + result.importedLayoutExamples + result.importedLabels
      const warning = result.warnings[0] ? ` ${result.warnings[0]}` : ''
      toast(importedCount > 0
        ? `${result.importedSamples} Zeichen und ${result.importedLayoutExamples} Layout-Beispiele importiert. ${loaded.sampleCount} Beispiele sind jetzt aktiv.${warning}`
        : `Keine neuen Trainingsbeispiele gespeichert; Duplikate wurden ausgelassen.${warning}`,
      importedCount > 0 ? 'success' : 'info')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Training konnte nicht importiert werden.', 'error')
      throw error
    }
  }, [toast])

  const insertIntoNote = useCallback((value: string): InsertedNoteText | false => {
    const notePath = activePathRef.current
    const tab = notePath ? tabsRef.current.find((candidate) => candidate.path === notePath) : null
    if (!notePath || !tab) {
      toast('Öffne zuerst eine Notiz.', 'error')
      return false
    }
    if ([...mutatingEntryPathsRef.current].some((path) => notePath === path || notePath.startsWith(`${path}/`))) {
      toast('Diese Notiz wird gerade in den Papierkorb verschoben.', 'error')
      return false
    }
    if (tab.kind === 'pdf' || isPdfNotePath(notePath)) {
      toast('In einer PDF-Notiz bleibt erkannter Text in der Handschrift. Wechsle für getippten Text in eine normale Notiz.', 'info')
      return false
    }
    // The pen layer belongs to the open note: a rename between the insertion and its undo changes the path, not the note.
    const openPath = () => activePathRef.current || notePath
    const inserted = insertNoteText({
      read: () => noteContentFlushed(openPath()),
      write: (content) => updateContentForRef.current(openPath(), content),
      save: async () => {
        editorRef.current?.flushChanges()
        const pending = pendingWrites.current.get(openPath())
        return pending === undefined || await saveContentRef.current?.(openPath(), pending) === true
      },
    }, value)
    setFocusToken((current) => current + 1)
    toast('Handschrift wurde schön formatiert eingefügt.', 'success')
    return inserted
  }, [noteContentFlushed, toast])

  /** A save has found another note under the name of its own. The board of the open one gives way to that note. */
  const metOtherNote = useCallback((payload: DrawingSavePayload, notePath: string | null, error: unknown) => {
    if (payload.pageKey !== undefined) otherNotePagesRef.current.set(payload.pageKey, apartWhy(error))
    if (notePath && !payload.late) window.setTimeout(() => { if (!wasSetAside(payload.pageKey)) void openOtherNoteRef.current(notePath) }, 0)
  }, [])
  /** There is no note this page could be saved into. */
  const belongsNowhere = useCallback((payload: DrawingSavePayload): ApartWhy | null => otherNotePagesRef.current.get(payload.pageKey ?? '')
    ?? (payload.notePath !== undefined && notePathNow(payload.notePath, payload.noteTurn ?? noteMoveTurn()) === null ? 'gone' : null), [])
  const saveDrawingToNote = useCallback(async (payload: DrawingSavePayload, notePath: string | null) => {
    const session = vaultSessionGenerationRef.current
    // The note's file is gone: saving the strokes would create its handwriting file again as a note of its own.
    if (notePath && tabHoldsRef.current[notePath]?.kind === 'deleted') {
      throw new Error('Diese Notiz wurde ausserhalb von FaNotes gelöscht. Stelle sie wieder her oder speichere sie unter neuem Namen, damit die Handschrift gesichert werden kann.')
    }
    const { inkSummary, boardKey } = payload
    const log = (window as unknown as { __inkSaveTrace?: unknown[] }).__inkSaveTrace // test-only
    if (Array.isArray(log)) log.push({ board: payload.notePath, open: activePathRef.current, writes: notePath, id: payload.id })
    // What an earlier save found in the file: this one finds it again, unless the board has it by now.
    const owed = notePath !== null && notePath === activePathRef.current && inkOwedRef.current === notePath
    if (notePath === activePathRef.current) arrivedInkTurnRef.current += 1
    const saveTurn = arrivedInkTurnRef.current
    /** It took the place of a page that was on its way to the board: when it did not find those strokes, that page is brought after all. */
    const bringOwed = (savedJson?: string) => {
      if (owed && saveTurn === arrivedInkTurnRef.current && activePathRef.current === notePath) bringInkRef.current(notePath, { savedJson })
    }
    const grown = notePath && grownLinksRef.current?.path === notePath && grownLinksRef.current.check ? grownLinksRef.current : null
    if (grown) grown.check = false
    const late = boardKey === undefined ? undefined : lateMarksRef.current.get(boardKey)
    const asset = await saveBoardInk(unsavedInk, payload, notePath, async () => { if (notePath) await settleNote(notePath) }, () => (grown ? { grownMarks: { links: grownPlaces(grown.links, noteLinksRef.current), fields: grownPlaces(grown.fields, noteTextFieldsRef.current) } } : late ? { grownMarks: late } : {})).catch((error: unknown) => {
      if (grown) grown.check = true
      if (isAnotherNote(error)) {
        metOtherNote(payload, notePath, error)
        throw new AnotherNoteError('Unter diesem Namen liegt jetzt eine andere Notiz.', apartWhy(error))
      }
      bringOwed()
      if (isUnsureNote(error) || isUnreadNote(error)) throw new Error('Handschrift konnte nicht gespeichert werden.')
      throw error
    })
    if (notePath && grown) {
      // Where the save cannot place them itself (the web app), the links are looked at after it.
      void window.fanotes.readNoteLinks?.(notePath).then((stored) => { keepGrownLinksRef.current(notePath, stored) }, () => undefined)
    }
    // Both reads below parse the whole drawing on this thread (about 0.3 s each
    // on a 320k-sample note, after every autosave). Each now runs only when its
    // result is used: shared ink for a live share of this note, and the
    // drawing's own timestamp when the save did not return one.
    if (notePath && editableShareOwns(notePath)) {
      try {
        const parsed = JSON.parse(payload.drawingJson) as unknown
        if (parsed && typeof parsed === 'object') {
          pushEditableShare(notePath, { ink: publicShareInk(parsed) ?? null })
        }
      } catch {
        /* A local drawing still saves when the shared ink cannot be read. */
      }
    }
    if (notePath && inkSummary) recordInkSnapshotFor(notePath, inkSummary)
    let updatedAt = asset.updatedAt ?? new Date().toISOString()
    if (!asset.updatedAt) {
      try {
        const drawingData = JSON.parse(payload.drawingJson) as { updatedAt?: unknown }
        if (typeof drawingData.updatedAt === 'string') updatedAt = drawingData.updatedAt
      } catch {
        // Main validates the JSON; this fallback only keeps the immediate UI resilient.
      }
    }
    const document: DrawingLibraryDocument = {
      id: asset.id,
      title: asset.title ?? payload.title,
      updatedAt,
      imageRelativePath: asset.imageRelativePath,
      dataRelativePath: asset.dataRelativePath,
      drawingJson: payload.drawingJson,
      ...(asset.inkVersion ? { inkVersion: asset.inkVersion } : {}),
    }
    const imagePath = notePath ? relativeVaultPath(notePath, asset.imageRelativePath) : asset.imageRelativePath
    const safeTitle = payload.title.replace(/[\[\]]/g, '') || 'Handschrift'
    const result = { ...asset, markdown: `![${safeTitle}](${imagePath})` }
    if (session !== vaultSessionGenerationRef.current) return result
    if (notePath) {
      const tab = tabsRef.current.find((candidate) => candidate.path === notePath)
      const currentContent = pendingWrites.current.get(notePath) ?? tab?.content
      // The tab has closed while the ink was being saved: nobody here knows the text any more. The mark goes into what the
      // file holds, or nowhere: the ink is found without it, and the next save of the page adds it.
      if (currentContent === undefined) {
        if (!isPdfNotePath(notePath)) await changeNoteText(notePath, (text) => attachNoteInk(text, asset.id)).catch((error: unknown) => console.warn('FaNotes: the mark of the ink was not added:', error))
        return result
      }
      const nextContent = attachNoteInk(currentContent, asset.id)
      if (nextContent !== currentContent) {
        pendingWrites.current.set(notePath, nextContent)
        const existingTimer = saveTimers.current.get(notePath)
        if (existingTimer) window.clearTimeout(existingTimer)
        const timer = window.setTimeout(() => { void saveContent(notePath, nextContent) }, settingsRef.current.autosaveDelay)
        saveTimers.current.set(notePath, timer)
        // Last: an editor with keys the app had not seen yet reports both together, and that replaces this save.
        showTabsNow((current) => current.map((candidate) => candidate.path === notePath ? { ...candidate, content: nextContent } : candidate))
      }
    }
    if (asset.arrivedInk && notePath && splitPathRef.current === notePath) inkArrived(notePath)
    if (activePathRef.current !== notePath) return result
    const goesTo = savedPageGoesTo(drawingSessionRef.current, notePath, boardKey)
    if (goesTo === 'file' && notePath) bringInkRef.current(notePath)
    if (goesTo !== 'board') {
      bringOwed()
      return result
    }
    setDrawingSession((current) => current.path === notePath ? { ...current, document } : current)
    // A page it refused before counts no more: the next one is compared with the page it has just saved.
    remakeOwedRef.current = null
    // The file had strokes of another device, and has them beside ours now: the open board takes them in too.
    if (asset.arrivedInk && notePath) bringInkRef.current(notePath, { savedJson: payload.drawingJson })
    else bringOwed(payload.drawingJson)
    return result
  }, [changeNoteText, editableShareOwns, inkArrived, metOtherNote, settleNote, unsavedInk, pushEditableShare, recordInkSnapshotFor, saveContent, tabHoldsRef])
  /** Every ink save of the app. A board names its note; the note that is open counts only for one that does not. */
  const saveDrawingAssetUntracked = useCallback(async (payload: DrawingSavePayload, notePathOverride?: string | null) => {
    const note = notePathOverride ?? inkSaveNote(payload.notePath, activePath)
    return note ? writeNoteInk(note, payload.noteTurn ?? noteMoveTurn(), (path) => saveDrawingToNote(payload, path)) : saveDrawingToNote(payload, null)
  }, [activePath, saveDrawingToNote])
  const saveDrawingAsset = useCallback((payload: DrawingSavePayload, notePathOverride?: string | null) => trackActivity('save', saveDrawingAssetUntracked(payload, notePathOverride)), [saveDrawingAssetUntracked])

  /** A page whose board could not write it and is gone. `boardKey`: a save of it is none of the board that is open by then. */
  const keepUnsavedInk = useCallback((payload: DrawingSavePayload, reason: 'failed' | 'unread') => {
    // Kept with the page: the recovery of unsaved work writes it without this window.
    const late = lateMarksRef.current.get(payload.boardKey ?? -1)
    const nowhere = belongsNowhere(payload)
    const why = payload.why ?? nowhere ?? (reason === 'unread' ? 'unread' : null)
    unsavedInk.put({ ...payload, boardKey: payload.boardKey ?? -1, ...(late ? { grownMarks: late } : {}), ...(why ? { why } : {}) }, why ? 'apart' : 'retry', (page) => {
      // Trashed by now: there is no note to save it into.
      const gone = belongsNowhere(page)
      if (gone) throw new AnotherNoteError('Diese Notiz gibt es nicht mehr.', gone)
      return saveDrawingAsset({ ...page, late: true })
    })
  }, [belongsNowhere, saveDrawingAsset, unsavedInk])
  keepUnsavedInkRef.current = keepUnsavedInk
  // "Leere Seiten daneben" on PDF notes (desktop): while on, the ink board covers the side pages too.
  const reloadNoteInk = useCallback((path: string) => {
    if (pageStillRead(path)) {
      bringInkRef.current(path, { remake: true })
      return
    }
    const requestId = ++drawingLoadRequestRef.current
    const arrivals = inkArrivals(path)
    void readNoteInk(path, latestNoteContent(path) ?? '', { sure: true }).then((document) => {
      if (requestId !== drawingLoadRequestRef.current || activePathRef.current !== path) return
      if (arrivals !== inkArrivals(path)) {
        bringInkRef.current(path, { remake: true })
        return
      }
      remakeBoard(path, document, requestId)
    }, () => { if (requestId === drawingLoadRequestRef.current && activePathRef.current === path) bringInkRef.current(path, { remake: true }) })
  }, [inkArrivals, latestNoteContent, pageStillRead, remakeBoard])
  const pdfSide = usePdfSidePages({
    activePath,
    activeNote,
    isPdfActive,
    sessionKey: noteDrawingSession.key,
    title: activeTab?.title ?? '',
    readPdfInk: (path) => readNoteInk(path, latestNoteContent(path) ?? ''),
    flushBoard: async () => {
      await drawingBoardRef.current?.flush().catch(async (error: unknown) => {
        if (!isAnotherNote(error) || !activePathRef.current) throw error
        await openOtherNoteRef.current(activePathRef.current)
      })
    },
    boardInUse,
    reloadNoteInk,
    saveDrawing: saveDrawingAsset,
    onError: (message) => toast(message, 'error'),
    onUnreadable: (state) => toast(state === 'newer'
      ? uiFormat('Die leeren Seiten neben „{p1}“ brauchen eine neuere FaNotes-Version. FaNotes zeigt sie nicht an und überschreibt sie nicht.', 'The blank pages beside “{p1}” need a newer version of FaNotes. FaNotes does not show or overwrite them.', { p1: activeTab?.title ?? '' })
      : uiFormat('Die Datei der leeren Seiten neben „{p1}“ ist beschädigt. FaNotes kann sie nicht anzeigen und überschreibt sie nicht.', 'The file of the blank pages beside “{p1}” is damaged. FaNotes cannot show it and does not overwrite it.', { p1: activeTab?.title ?? '' }), 'error'),
    keepPage: keepUnsavedInk,
    keepSide: (key, payload, save, { stuck, apart }) => unsavedInk.put(payload, apart ? 'apart' : 'retry', save, { whole: false, stuck, key }),
    belongsNowhere,
    onOtherNote: (payload, error) => metOtherNote(payload, notePathNow(payload.notePath ?? '', payload.noteTurn ?? noteMoveTurn()), error),
    settle: settleNote,
    setApart: (key) => unsavedInk.setApart(key),
  })
  pdfSideShownRef.current = pdfSide.shown
  pdfSideRef.current = pdfSide
  const inkBoard = pdfSide.board ?? noteDrawingSession
  /**
   * The open board could not save: another note has the name of its own. That note is read first. When nobody draws, the page of
   * the board is set apart as it is and the note that is there now is shown: no stroke falls between the two.
   */
  const openingOtherRef = useRef(new Map<string, Promise<void>>())
  /** The subject book beside the note has a board of its own. */
  const bookInkRef = useRef<BookInk | null>(null)
  const saveDrawingAssetRef = useRef(saveDrawingAsset)
  saveDrawingAssetRef.current = saveDrawingAsset
  const bookInk = useMemo((): InkWindow => ({
    load: (path, fresh) => readNoteInk(path, '', { fresh, sure: true, unsaved: true }),
    save: (payload, path) => saveDrawingAssetRef.current(payload, path),
    keep: (payload, reason) => keepUnsavedInkRef.current(payload, reason),
    onOtherNote: (path) => openOtherNoteRef.current(path),
    take: (path) => takeWaitingInk(path, null),
    turn: keptTurn,
  }), [keptTurn, takeWaitingInk])
  openOtherNoteRef.current = (path) => {
    const running = openingOtherRef.current.get(path)
    if (running) return running
    const run = (async () => {
      if (splitPathRef.current === path && splitInkFlushRef.current) {
        let watch: Leaving | null = null
        await splitInkFlushRef.current.replace(() => { watch = leaveSheet(path, path, { split: true, setApart: true }) })
        ;(watch as Leaving | null)?.changed()
      }
      if (bookInkRef.current?.path === path) await bookInkRef.current.giveWay()
      if (activePathRef.current !== path || !drawingDirtyRef.current) return
      const pdf = isPdfNotePath(path) ? await import('./lib/pdfPrepare') : null
      let watch: Leaving | null = null
      const aside = () => {
        watch = leaveSheet(path, path, { setApart: true })
        drawingDirtyRef.current = false
        if (!pdf) return
        // The PDF that is there now is read anew.
        pdf.discardPreparedPdfDocument()
        setPdfFileTurn((turn) => turn + 1)
      }
      if (pdfSideRef.current?.board) {
        await pdfSideRef.current.replace(path, (document) => {
          aside()
          setDrawingSession((current) => (current.path === path ? { ...current, document } : current))
        }, () => Boolean(drawingBoardRef.current?.atWork()))
      } else await showWrittenInk(path, latestNoteContent(path) ?? '', aside)
      ;(watch as Leaving | null)?.changed()
    })().finally(() => { openingOtherRef.current.delete(path) })
    openingOtherRef.current.set(path, run)
    return run
  }
  // Text boxes and note links of a typed note are laid out once its sheet has its handwriting page (a PDF
  // note's marks wait for its page boxes instead, see paperPagesSized).
  const marksLayoutReady = isPdfActive || (activeTab !== null && activeTab !== undefined && inkReadPath === activeTab.path
    && (!noteDrawingSession.document || inkPagePath === activeTab.path))
  const marksWaitForInkPage = !isPdfActive && Boolean(noteDrawingSession.document)
  // A board mounts with the component itself once the module is loaded (the
  // open prepares it): the lazy wrapper suspends its first render for a turn
  // even then, and the note's first frames showed without its page. Picked
  // per board key, so a mounted board never changes its component type.
  const InkBoardComponent = useMemo(() => loadedDrawingBoard ?? DrawingBoard, [inkBoard.key])

  const saveWorksheetDocument = useCallback(async (document: WorksheetDocument) => {
    const session = vaultSessionGenerationRef.current
    const saved = await window.fanotes.saveWorksheet(document)
    if (session === vaultSessionGenerationRef.current) {
      setWorksheetSession((current) => ({ ...current, documents: current.documents.map((item) => item.id === saved.id ? saved : item) }))
    }
    return saved
  }, [])

  const handleWorksheetDirtyChange = useCallback((id: string, dirty: boolean) => {
    if (dirty) {
      worksheetDirtyIdsRef.current.add(id)
      if (activePathRef.current) keepTabOpen(activePathRef.current)
    } else worksheetDirtyIdsRef.current.delete(id)
  }, [keepTabOpen])

  const worksheetLayerRefFor = useCallback((id: string) => {
    let callback = worksheetLayerRefCallbacks.current.get(id)
    if (!callback) {
      callback = (handle) => {
        if (handle) worksheetLayerRefs.current.set(id, handle)
        else worksheetLayerRefs.current.delete(id)
      }
      worksheetLayerRefCallbacks.current.set(id, callback)
    }
    return callback
  }, [])

  const worksheetDirtyCallbackFor = useCallback((id: string) => {
    let callback = worksheetDirtyCallbacks.current.get(id)
    if (!callback) {
      callback = (dirty) => handleWorksheetDirtyChange(id, dirty)
      worksheetDirtyCallbacks.current.set(id, callback)
    }
    return callback
  }, [handleWorksheetDirtyChange])

  const closePdfPictureMenu = useCallback(() => setPdfPictureMenu(null), [])

  const openWorksheetImport = useCallback(() => {
    if (refuseOutsideNote(activePathRef.current, 'Arbeitsblätter gibt es für Notizen im Vault. Mit „In FaNotes übernehmen“ im Tab-Menü wird die Datei eine Notiz.')) return
    // A PDF note is the document itself: the tool puts a picture on the page in view instead.
    if (pdfActiveRef.current) {
      pictureInputRef.current?.click()
      return
    }
    setSearchOpen(false)
    closeMainViews()
    setWorksheetImportOpen(true)
  }, [closeMainViews])

  const importWorksheet = useCallback(async (target: 'current' | 'new') => {
    const since = ++choicesRef.current.count
    if (worksheetImportBusy) return
    if (target === 'current' && !activeTab) {
      toast('Öffne zuerst eine Notiz oder wähle „Neue Notiz“.', 'info')
      return
    }
    if (target === 'current' && activeTab && (activeTab.kind === 'pdf' || isPdfNotePath(activeTab.path))) {
      toast('Arbeitsblätter gehören in normale Notizen. Eine PDF-Notiz ist bereits das Dokument selbst.', 'info')
      return
    }
    const targetPath = target === 'current' ? activeTab!.path : null
    setWorksheetImportBusy(true)
    setWorksheetImportOpen(false)
    try {
      const document = await window.fanotes.importWorksheet()
      if (!document) return
      if (target === 'new') {
        vaultStructureRevisionRef.current += 1
        const home = defaultFolderIn(treeRef.current)
        const created = await window.fanotes.createNote(home.folder, document.title)
        tellMissingFolder(home.missing)
        const initialContent = await window.fanotes.readFile(created.relativePath)
        const nextContent = attachWorksheet(initialContent, document.id)
        await window.fanotes.writeFile(created.relativePath, nextContent)
        await refreshTree()
        if (await openMade(created.relativePath, since)) setWorksheetSession((current) => ({ key: current.key + 1, documents: [document] }))
        toast(`Arbeitsblatt „${document.title}“ wurde als neue Notiz angelegt.`, 'success')
        return
      }
      if (!targetPath) return
      if (activePathRef.current === targetPath && latestNoteContent(targetPath) !== null) {
        const currentContent = noteContentFlushed(targetPath)
        const nextContent = attachWorksheet(currentContent, document.id)
        updateContentFor(targetPath, nextContent)
        setWorksheetSession((current) => current.documents.some((item) => item.id === document.id)
          ? current
          : { key: current.key + 1, documents: [...current.documents, document] })
      } else if (tabsRef.current.some((item) => item.path === targetPath)) {
        // The user moved on to another tab while the file was imported. The note is still open and may hold text that
        // is not saved yet: put the marker into that text (its own autosave writes it) instead of into the file on disk,
        // which would overwrite the unsaved text or lose the marker.
        updateContentFor(targetPath, attachWorksheet(noteContentFlushed(targetPath), document.id))
      } else await changeNoteText(targetPath, (text) => attachWorksheet(text, document.id))
      toast(`Arbeitsblatt „${document.title}“ wurde in die Notiz eingefügt.`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Arbeitsblatt konnte nicht importiert werden.', 'error')
    } finally {
      setWorksheetImportBusy(false)
    }
  }, [activeTab, changeNoteText, latestNoteContent, noteContentFlushed, openNote, refreshTree, settings.defaultFolder, toast, updateContentFor, worksheetImportBusy])

  const attachImportedWorksheet = useCallback(async (document: WorksheetDocument) => {
    const targetPath = activePathRef.current
    if (!targetPath || latestNoteContent(targetPath) === null) {
      toast('Öffne zuerst eine Notiz, dann Bild einfügen.', 'info')
      return
    }
    const currentContent = noteContentFlushed(targetPath)
    const nextContent = attachWorksheet(currentContent, document.id)
    updateContentFor(targetPath, nextContent)
    setWorksheetSession((current) => current.documents.some((item) => item.id === document.id)
      ? current
      : { key: current.key + 1, documents: [...current.documents, document] })
    toast(/^(bild|image|eingefügt|pasted)(\s|\d|\.|$)/iu.test(document.title.trim()) ? 'Bild eingefügt.' : `„${document.title}“ eingefügt.`, 'success')
  }, [latestNoteContent, noteContentFlushed, toast, updateContentFor])

  /**
   * Where a new picture lands on the sheet: centred on the drop point, or on the middle of what the reader sees.
   * Undefined when no sheet is open or the picture's size cannot be read; it then stays a full-width block.
   */
  const placeNewSheetImage = useCallback(async (file: Blob, at?: { x: number; y: number }, besideBox?: string) => {
    const paper = unifiedPaperRef.current
    if (!paper) return null
    const natural = await createImageBitmap(file, { imageOrientation: 'from-image' }).then((bitmap) => {
      const size = { width: bitmap.width, height: bitmap.height }
      bitmap.close()
      return size
    }).catch(() => null)
    if (!natural || natural.width < 1 || natural.height < 1) return null
    if (paper.classList.contains('is-pdf-note')) {
      // A PDF note: on the page under the drop point or the last click (when that spot is still in view), else on
      // the middle of the page the reader sees.
      const view = (paper.closest<HTMLElement>('.paper-view') ?? paper).getBoundingClientRect()
      const toolbar = paper.querySelector<HTMLElement>('.pdf-note-toolbar')?.getBoundingClientRect()
      const shown = { left: view.left, right: view.right, top: Math.max(view.top, toolbar && toolbar.bottom < view.top + view.height / 3 ? toolbar.bottom : view.top), bottom: view.bottom }
      let point = at ?? null
      const spot = pdfPastePointRef.current
      if (!point && spot) {
        const node = paper.querySelector<HTMLElement>(spot.side ? `[data-pdf-side-page="${spot.page}"]` : `[data-pdf-page="${spot.page}"]`)
        const rect = node?.getBoundingClientRect()
        const candidate = rect ? { x: rect.left + spot.u * rect.width, y: rect.top + spot.v * rect.height } : null
        if (candidate && candidate.x >= shown.left && candidate.x <= shown.right && candidate.y >= shown.top && candidate.y <= shown.bottom) point = candidate
      }
      const frame = measurePaperFrame(paper)
      const rects = pdfPageRects(paper)
      if (besideBox) point = pointBesideTextBox(paper, besideBox, (centre) => newPdfImagePlacement(rects, shown, natural, frame.zoom, centre), rects) ?? point
      return newPdfImagePlacement(rects, shown, natural, frame.zoom, point)
    }
    const frame = measurePaperFrame(paper)
    const layoutPaperPx = frame.unit / Math.max(0.01, frame.zoom)
    // Pasted while a text box is edited: next to that box.
    if (besideBox) at = pointBesideTextBox(paper, besideBox, (centre) => placementAround({ x: (centre.x - frame.left) / frame.unit, y: (centre.y - frame.top) / frame.unit }, natural, layoutPaperPx)) ?? at
    if (at) {
      return placementAround({ x: (at.x - frame.left) / frame.unit, y: (at.y - frame.top) / frame.unit }, natural, layoutPaperPx)
    }
    // No drop point: the first free room, so a paste never lands on text, ink or another picture.
    const size = placementAround({ x: 0.5, y: 0 }, natural, layoutPaperPx)
    const width = size.placement.width
    const height = width * size.aspect
    const gap = 0.03
    const obstacles: Array<{ top: number; bottom: number }> = []
    const unitsOf = (rect: DOMRect) => ({ top: (rect.top - frame.top) / frame.unit, bottom: (rect.bottom - frame.top) / frame.unit })
    paper.querySelectorAll<HTMLElement>('.cm-line').forEach((line) => {
      if (line.textContent?.trim()) obstacles.push(unitsOf(line.getBoundingClientRect()))
    })
    paper.querySelectorAll<HTMLElement>('.note-text-field, .worksheet-page').forEach((node) => {
      const rect = node.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) obstacles.push(unitsOf(rect))
    })
    const inkBottom = drawingBoardRef.current?.inkBottom?.() ?? 0
    if (inkBottom > 0) obstacles.push({ top: 0, bottom: inkBottom })
    let top = gap
    const caret = globalThis.document.activeElement?.closest('.cm-editor') && paper.contains(globalThis.document.activeElement)
      ? (globalThis.getSelection()?.rangeCount ? globalThis.getSelection()?.getRangeAt(0) : null)
      : null
    if (caret) {
      const rect = caret.getClientRects()[0] ?? (caret.startContainer instanceof Element ? caret.startContainer : caret.startContainer.parentElement)?.closest('.cm-line')?.getBoundingClientRect()
      if (rect && rect.height > 0) top = unitsOf(rect).bottom + gap
    } else {
      top = Math.max(gap, ...obstacles.map((item) => item.bottom + gap))
    }
    // Slide below whatever the picture would overlap at that height.
    for (let pass = 0; pass < obstacles.length + 1; pass += 1) {
      const hit = obstacles.find((item) => item.top < top + height && item.bottom > top)
      if (!hit) break
      top = hit.bottom + gap
    }
    return { placement: clampSheetPlacement({ width, x: (1 - width) / 2, y: top }), aspect: size.aspect }
  }, [])

  const importImageBytes = useCallback(async (file: File, at?: { x: number; y: number }, besideBox?: string) => {
    // On a PDF the picture is a line of its `.famd`, which can be the note's of that name. In a note it is a line of the text.
    if (isPdfNotePath(activePathRef.current ?? '') && inkRefused(activePathRef.current)) return
    // A picture is stored in the note format; for a file outside the vault the person decides first.
    if (!await ensureNoteFormatRef.current('picture')) return
    if (!window.fanotes.importWorksheetFromData) {
      toast('Bilder auf das Blatt legen geht in dieser Version noch nicht.', 'error')
      return
    }
    const picture = await preparePicture(file)
    let document = await window.fanotes.importWorksheetFromData(picture)
    const placed = document.kind === 'image' ? await placeNewSheetImage(new Blob([picture.bytes as BlobPart], { type: picture.mimeType }), at, besideBox) : null
    if (placed) {
      document = await window.fanotes.saveWorksheet({ ...document, placement: placed.placement, aspect: placed.aspect })
      markFreshSheetImage(document.id)
    }
    await attachImportedWorksheet(document)
  }, [attachImportedWorksheet, placeNewSheetImage, toast])

  dropImageRef.current = (file) => importImageBytes(file)
  renderedActivePathRef.current = activePath

  /** Swaps the picture of a worksheet for another file, on the same spot of the sheet. */
  const replaceWorksheetImage = useCallback(async (id: string, file: File) => {
    const notePath = activePathRef.current
    const previous = worksheetSession.documents.find((item) => item.id === id)
    if (!notePath || !previous || !window.fanotes.importWorksheetFromData) return
    try {
      const picture = await preparePicture(file)
      const created = await window.fanotes.importWorksheetFromData(picture)
      if (created.kind !== 'image') {
        await window.fanotes.deleteWorksheet(created.id).catch(() => undefined)
        throw new Error('Bitte wähle eine Bilddatei.')
      }
      const natural = previous.placement
        ? await createImageBitmap(new Blob([picture.bytes as BlobPart], { type: picture.mimeType }), { imageOrientation: 'from-image' }).then((bitmap) => {
          const size = bitmap.height / Math.max(1, bitmap.width)
          bitmap.close()
          return size
        }).catch(() => null)
        : null
      // Text boxes and marks of the old picture (older builds wrote them on the picture) stay with the new one; they are
      // fractions of the picture, so they keep their relative spot.
      const carried = { textBoxes: previous.textBoxes, highlights: previous.highlights ?? [] }
      const saved = await window.fanotes.saveWorksheet(previous.placement && natural
        ? { ...created, ...carried, placement: previous.placement, aspect: natural }
        : { ...created, ...carried })
      markFreshSheetImage(saved.id)
      await changeNoteText(notePath, (text) => retargetWorksheetMarkers(text, new Map([[id, saved.id]])))
      worksheetDirtyIdsRef.current.delete(id)
      worksheetLayerRefs.current.delete(id)
      setWorksheetSession((current) => ({ key: current.key + 1, documents: current.documents.map((item) => item.id === id ? saved : item) }))
      await window.fanotes.deleteWorksheet(id).catch(() => undefined)
      toast('Bild ersetzt.', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Bild konnte nicht ersetzt werden.', 'error')
    }
  }, [changeNoteText, toast, worksheetSession.documents])

  // The second pane's handwriting, read right before the pane shows it
  // (capped), so the pane's first frame has its ink. Like the main pane's
  // prepared ink it is trusted only for PREPARED_INK_TTL_MS: the page can be
  // written elsewhere (its pen editor, the main pane) without its text changing.
  const splitInkReadsRef = useRef(new Map<string, { content: string; at: number; document: DrawingLibraryDocument | null }>())
  const readSplitInk = useCallback(async (path: string, content: string, fresh = false) => {
    const document = await readNoteInk(path, content, { fresh, unsaved: true, sure: true })
    const reads = splitInkReadsRef.current
    reads.delete(path)
    reads.set(path, { content, at: Date.now(), document })
    while (reads.size > 3) reads.delete(reads.keys().next().value as string)
    return document
  }, [])
  // The preview of the second pane, and the open board if it is that note's, take the page in.
  keptChangedRef.current = (path) => {
    splitInkReadsRef.current.delete(path)
    setKeptTurn((turn) => turn + 1)
    if (activePathRef.current === path) bringInkRef.current(path)
  }
  lateArrivedRef.current = (path) => {
    inkArrived(path)
    splitInkReadsRef.current.delete(path)
    if (activePathRef.current === path || splitPathRef.current === path) keptChangedRef.current(path)
  }
  const prepareSplitInk = useCallback(async (path: string) => {
    await lateInkSaved(path)
    const tab = tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab || tab.kind === 'pdf' || isPdfNotePath(path)) return
    let timer = 0
    await Promise.race([
      readSplitInk(path, tab.savedContent).catch(() => null),
      new Promise<void>((resolve) => { timer = window.setTimeout(resolve, DOCUMENT_OPEN_PREPARE_MS) }),
    ])
    window.clearTimeout(timer)
  }, [lateInkSaved, readSplitInk])

  const openInSplit = useCallback(async (path: string) => {
    if (/\.story$/iu.test(path)) {
      setWritingPath(path)
      return
    }
    if (activePathRef.current === path) {
      // Splitting the note you are on: keep it on the left and put the last
      // other note on the right, like duplicating a browser tab side by side.
      const other = noteHistoryRef.current.entries.slice().reverse().find((entry) => entry !== path && visibleTabs(tabsRef.current).some((tab) => tab.path === entry))
        ?? visibleTabs(tabsRef.current).find((tab) => tab.path !== path)?.path
      if (!other) {
        toast('Öffne zuerst eine zweite Notiz für die geteilte Ansicht.', 'info')
        return
      }
      await prepareSplitInk(other)
      leaveSheet(splitPathRef.current, other, { split: true })
      setSplitPath(other)
      return
    }
    if (!tabsRef.current.some((tab) => tab.path === path)) {
      // Load the tab quietly; the main pane keeps its note.
      try {
        const tab = await readNoteTab(path)
        setTagIndex((current) => ({ ...current, [path]: parseNoteTags(tab.content) }))
        setTabs((current) => current.some((item) => item.path === path) ? current : [...current, tab])
      } catch (error) {
        toast(error instanceof Error ? error.message : 'Notiz konnte nicht geöffnet werden.', 'error')
        return
      }
    }
    await prepareSplitInk(path)
    setTabs((current) => keepTab(current, path))
    leaveSheet(splitPathRef.current, path, { split: true })
    setSplitPath(path)
  }, [leaveSheet, prepareSplitInk, readNoteTab, toast])

  /** Ctrl+\ — open the second pane with the most recent other note, or close it. */
  const toggleSplit = useCallback(() => {
    if (splitPathRef.current) {
      splitEditorRef.current?.flushChanges()
      leaveSheet(splitPathRef.current, null, { split: true })
      setSplitPath(null)
      return
    }
    const active = activePathRef.current
    if (!active) return
    void openInSplit(active)
  }, [openInSplit])

  const applyTagsToNote = useCallback((tags: string[]) => {
    if (!activeTab) return
    updateContent(applyNoteTags(activeTab.content, tags))
  }, [activeTab, updateContent])

  const openHistory = useCallback(async () => {
    if (!activePath) return
    openBackupBrowser('version')
  }, [activePath, openBackupBrowser])

  /** The note's latest text and title: the active note from the editor, any other open note from its pending edits. */
  const readExportNote = useCallback((pinnedPath?: string) => {
    const path = pinnedPath ?? activePathRef.current
    if (!path) return null
    const tab = tabsRef.current.find((item) => item.path === path)
    if (path !== activePathRef.current) {
      if (!tab) return null
      return { note: noteContentFlushed(path), title: tab.title || 'FaNotes' }
    }
    editorRef.current?.flushChanges()
    const note = editorRef.current?.getText() ?? pendingWrites.current.get(path) ?? tab?.content ?? ''
    return { note, title: tab?.title || 'FaNotes' }
  }, [noteContentFlushed])

  /**
   * The note's pictures and PDF worksheets as export pictures (marks painted in). Layers save first, so a text box
   * typed a moment ago is included.
   */
  const collectWorksheetExports = useCallback(async () => {
    const ids = worksheetSession.documents.map((item) => item.id)
    if (!ids.length || !window.fanotes.readWorksheet || !window.fanotes.readAssetBytes) return []
    await Promise.all(ids.map((id) => worksheetLayerRefs.current.get(id)?.flush().catch(() => undefined)))
    const { collectWorksheetExportItems } = await import('./lib/noteExport/worksheetExport')
    return collectWorksheetExportItems(ids, {
      readWorksheet: window.fanotes.readWorksheet,
      readAssetBytes: window.fanotes.readAssetBytes,
      readWorksheetHtml: window.fanotes.readWorksheetHtml,
      renderNoteHtmlToPdf: (window.fanotes as { renderNoteHtmlToPdf?: Parameters<typeof collectWorksheetExportItems>[1]['renderNoteHtmlToPdf'] }).renderNoteHtmlToPdf,
    })
  }, [worksheetSession.documents])

  /** The pictures on a PDF note's pages, where the note shows them (a hidden side page's pictures stay out). */
  const collectPdfPictures = useCallback(async () => {
    const items = await collectWorksheetExports()
    const pictures: PdfNotePicture[] = []
    for (const item of items) {
      const page = item.pages[0]
      if (item.kind !== 'image' || !page || page.width < 1 || page.height < 1) continue
      const raw = window.document.querySelector<HTMLElement>(`[data-worksheet-id="${CSS.escape(item.id)}"]`)?.dataset.pdfPlacement
      let placement: WorksheetDocument['placement'] = undefined
      try { placement = raw ? JSON.parse(raw) as WorksheetDocument['placement'] : undefined } catch { placement = undefined }
      if (!isPagePlacement(placement)) continue
      pictures.push({ page: placement.page, side: Boolean(placement.side), x: placement.x, y: placement.y, width: placement.width, aspect: page.height / page.width, bytes: page.bytes, mime: page.mime })
    }
    return pictures
  }, [collectWorksheetExports])

  /** The text boxes of a note as they are now: of the open one with the last keys, else the stored ones. Fails when they cannot be read. */
  const readNoteBoxes = useCallback(async (path: string): Promise<readonly NoteTextField[]> => {
    const open = path === activePathRef.current && textFieldSavePathRef.current === path
    if (open) flushNoteTextFieldEditors()
    if (open && textFieldBasesRef.current.has(path)) return noteTextFieldsRef.current
    const made = open ? noteTextFieldsRef.current : []
    try {
      const stored = parseNoteTextFields((await window.fanotes.readNoteCompanion?.(path))?.textFields)
      // Not read (yet) when the note was opened: the stored boxes, and those made here since.
      return made.length ? parseNoteTextFields(mergeNoteTextFields([], made, stored)) : stored
    } catch {
      throw new Error('Die Textfelder dieser Notiz konnten nicht gelesen werden. Es wurde nichts exportiert.')
    }
  }, [])

  // ---- Non-text notes (handwriting, PDF notes) -------------------------------------------------------------
  // A handwriting note becomes a vector PDF (or a DOCX of page pictures plus its text boxes); a PDF note is its
  // original PDF with the user's ink, highlights and text boxes drawn onto the pages (or the untouched original).
  const sidePagesHidden = pdfSide.available && !pdfSide.shown
  const exportNonTextNote = useCallback(async (
    kind: 'ink' | 'pdf',
    format: 'pdf' | 'docx',
    options: NoteExportOptions,
    current: { note: string; title: string },
    notePath: string,
  ): Promise<{ filename: string; blob: Blob; message: string } | null> => {
    const { BOXES_UNREADABLE, exportNonTextNoteBytes } = await import('./lib/noteExport/nonTextNote')
    const pdfPath = notePath || undefined
    // A handwriting note is the sheet on screen, with every section open.
    const folds = kind === 'ink' ? editorRef.current?.captureFolds() ?? [] : null
    try {
      const worksheets = kind === 'ink' ? await collectWorksheetExports() : []
      const pdfPictures = kind === 'pdf' ? await collectPdfPictures() : undefined
      const boxes = options.annotations === false && kind === 'pdf' ? [] : await readNoteBoxes(notePath)
      // Stored, but not on the sheet yet (they could not be read when the note was opened): the export is made from the sheet.
      const shown = new Set(noteTextFieldsRef.current.map((box) => box.id))
      if (boxes.some((box) => box.text.trim() && !shown.has(box.id))) throw new Error(BOXES_UNREADABLE)
      // The export shows what the screen shows: with "Leere Seiten daneben" off, the boxes on them stay out, and the message says so.
      const hidden = kind === 'pdf' && sidePagesHidden ? boxes.filter((box) => box.side) : []
      const leftOut = hidden.some((box) => box.text.trim())
      const bytes = await exportNonTextNoteBytes(kind, format, options, {
        board: drawingBoardRef.current,
        boxes: hidden.length ? boxes.filter((box) => !hidden.includes(box)) : boxes,
        paper: unifiedPaperRef.current,
        worksheets,
        pdfPictures,
        pdfPath,
        note: current.note,
        title: current.title,
      })
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const docx = format === 'docx'
      const type = docx ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf'
      const original = kind === 'pdf' && format === 'pdf' && options.annotations === false
      return {
        filename: `${noteExportBaseName(current.title)}.${docx ? 'docx' : 'pdf'}`,
        blob: new Blob([copy], { type }),
        message: leftOut ? docx
          ? 'Word-Dokument gespeichert. Textfelder auf den ausgeblendeten Seiten neben dem PDF sind nicht enthalten. Schalte „Leere Seiten daneben“ ein, um sie mit zu exportieren.'
          : 'PDF mit Handschrift und Markierungen gespeichert. Textfelder auf den ausgeblendeten Seiten neben dem PDF sind nicht enthalten. Schalte „Leere Seiten daneben“ ein, um sie mit zu exportieren.'
          : docx ? 'Word-Dokument gespeichert.' : original ? 'Original-PDF gespeichert. Handschrift und Markierungen sind nicht enthalten.' : kind === 'pdf' ? 'PDF mit Handschrift und Markierungen gespeichert.' : 'PDF gespeichert.',
      }
    } finally {
      if (folds) editorRef.current?.restoreFolds(folds)
      if (kind === 'ink') drawingBoardRef.current?.finishCanvasExport()
    }
  }, [collectPdfPictures, collectWorksheetExports, readNoteBoxes, sidePagesHidden])

  const [exportDialog, setExportDialog] = useState<{ kind: NoteExportKind; title: string; path: string } | null>(null)
  const exportOpenRef = useRef(false)
  exportOpenRef.current = exportDialog !== null
  const openExportDialog = useCallback(() => {
    const current = readExportNote()
    if (!current) {
      toast('Öffne eine Notiz im Editor, um sie zu exportieren.', 'info')
      return
    }
    const pdfPath = activePathRef.current
    const kind: NoteExportKind = pdfPath && isPdfNotePath(pdfPath) ? 'pdf' : noteInkId(current.note) ? 'ink' : 'text'
    setExportDialog({ kind, title: current.title, path: pdfPath ?? '' })
  }, [readExportNote, toast])

  /** The export file of a note (the export dialog, and preview.pdf of .fanote notes). */
  const buildNoteExportFile = useCallback(async (options: NoteExportOptions, signal: AbortSignal, notePath: string, kind: NoteExportKind) => {
    const current = readExportNote(notePath)
    if (!current) throw new Error('Öffne eine Notiz im Editor, um sie zu exportieren.')
    const stillActive = notePath === activePathRef.current
    if (kind !== 'text' && !stillActive) throw new Error('Die Notiz ist nicht mehr geöffnet. Öffne sie und exportiere erneut.')
    let file: { filename: string; blob: Blob }
    let message = 'Export gespeichert.'
    if (kind === 'text') {
      // Loaded on first use: Markdown, KaTeX, OOXML and JSZip stay off the startup path.
      const { exportTextNote, createVaultImageResolver } = await import('./lib/noteExport')
      const sheetItems = stillActive && (options.format === 'pdf' || options.format === 'docx') ? await collectWorksheetExports() : []
      const boxes = await readNoteBoxes(notePath)
      let markdown = current.note
      let resolveImage = createVaultImageResolver(notePath, (relativePath) => window.fanotes.readAssetBytes(relativePath))
      if (sheetItems.length || boxes.length) {
        const { placeWorksheetPagesInMarkdown, withWorksheetImages } = await import('./lib/noteExport/worksheetExport')
        const { paperZoom } = await import('./lib/noteExport/sheetCapture')
        const paper = document.querySelector<HTMLElement>('.unified-paper')
        const zoom = paper ? paperZoom(paper) : 1
        markdown = placeWorksheetPagesInMarkdown(markdown, sheetItems, (item) => {
          const frame = document.querySelector<HTMLElement>(`[data-worksheet-id="${CSS.escape(item.id)}"] .sheet-image`)
          return frame ? editorRef.current?.lineAtClientY(frame.getBoundingClientRect().top, zoom) ?? null : null
        }, boxes.map((box) => {
          const frame = stillActive ? document.querySelector(`[data-note-text-field="${CSS.escape(box.id)}"]`)?.closest('.note-text-field') : null
          return { x: box.x, y: box.y * (box.aspect ?? 1), row: frame ? editorRef.current?.lineAtClientY(frame.getBoundingClientRect().top, zoom) ?? null : null, text: box.text }
        }))
        resolveImage = withWorksheetImages(sheetItems, resolveImage)
      }
      file = await exportTextNote({
        markdown,
        title: current.title,
        signal,
        resolveImage,
      }, options)
      message = options.format === 'pdf' ? 'PDF gespeichert.' : options.format === 'docx' ? 'Word-Dokument gespeichert.' : options.format === 'latex' ? 'LaTeX-Code exportiert.' : 'Markdown exportiert.'
    } else {
      const result = await exportNonTextNote(kind, options.format === 'docx' ? 'docx' : 'pdf', options, current, notePath)
      if (!result) throw new Error('Der Export ist fehlgeschlagen.')
      file = result
      message = result.message
    }
    return { file, message }
  }, [collectWorksheetExports, exportNonTextNote, readExportNote, readNoteBoxes])

  const runNoteExport = useCallback(async (options: NoteExportOptions, signal: AbortSignal) => {
    // The note the dialog was opened for, not whichever note is active now.
    const notePath = exportDialog?.path ?? activePathRef.current ?? ''
    const kind = exportDialog?.kind ?? 'text'
    try {
      const { file, message } = await buildNoteExportFile(options, signal, notePath, kind)
      if (signal.aborted) throw new DOMException('Der Export wurde abgebrochen.', 'AbortError')
      saveExportFile(file.filename, file.blob)
      toast(message, kind === 'pdf' ? 'info' : 'success')
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      if (signal.aborted) throw new DOMException('Der Export wurde abgebrochen.', 'AbortError')
      throw error
    }
  }, [buildNoteExportFile, exportDialog?.kind, exportDialog?.path, toast])

  // Ink and the other layers of a note, saved in any window (a book in its own window has no sync of its own).
  // The live links show the handwriting and the text boxes too: such a save alone writes no text (saveContent).
  useEffect(() => window.fanotes?.onNoteLayerSaved?.((path) => {
    syncEngine.notifyInkSaved()
    if (!popoutBookPath) refreshLinksRef.current(path)
  }), [popoutBookPath])

  // .fanote notes: packed archives wake sync, and preview.pdf is rendered with the export code (docs/FANOTE_FORMAT.md 6).
  useEffect(() => window.fanotes?.onFanoteArchiveWritten?.((change) => syncEngine.notifyArchivePacked(change.reason)), [])
  useFanotePreviewRenderer({
    activePath: () => activePathRef.current ?? null,
    renderActive: async (notePath) => {
      const current = readExportNote(notePath)
      if (!current) return null
      const kind: NoteExportKind = isPdfNotePath(notePath) ? 'pdf' : noteInkId(current.note) ? 'ink' : 'text'
      const { DEFAULT_NOTE_EXPORT_OPTIONS } = await import('./lib/noteExport/types')
      const { file } = await buildNoteExportFile({ ...DEFAULT_NOTE_EXPORT_OPTIONS, format: 'pdf' }, new AbortController().signal, notePath, kind)
      return new Uint8Array(await file.blob.arrayBuffer())
    },
  })

  /**
   * Folder context menu: every note below the folder in one ZIP. Text notes are Markdown files (with the pictures they
   * link to, and with unsaved edits), PDF notes their original PDF; handwriting notes cannot be rendered here and are
   * named in the message.
   */
  const exportFolderZip = useCallback(async (folderPath: string) => {
    try {
      const { collectFolderNotePaths, buildFolderZip, isFolderPdfPath } = await import('./lib/noteExport/folderExport')
      const { createVaultImageResolver } = await import('./lib/noteExport')
      const { noteWithTextBoxes } = await import('./lib/noteExport/worksheetExport')
      const paths = collectFolderNotePaths(treeRef.current, folderPath)
      const notes: Array<{ path: string; content: string } | { path: string; bytes: Uint8Array }> = []
      const skipped: string[] = []
      for (const path of paths) {
        if (isFolderPdfPath(path)) {
          const bytes = await window.fanotes.readAssetBytes(path).then((raw) => (raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayLike<number>)), () => null)
          if (bytes?.byteLength) notes.push({ path, bytes }); else skipped.push(path)
          continue
        }
        // An open note comes from its pending edits, not from the file on disk.
        const open = tabsRef.current.some((tab) => tab.path === path) ? noteContentFlushed(path) : null
        const content = open ?? await window.fanotes.readFile(path).catch(() => null)
        if (content == null || noteInkId(content)) { skipped.push(path); continue }
        const boxes = await readNoteBoxes(path).catch(() => null)
        if (!boxes) { skipped.push(path); continue }
        notes.push({ path, content: boxes.length ? noteWithTextBoxes(content, boxes) : content })
      }
      if (!notes.length) { toast('In diesem Ordner gibt es keine Notizen zum Exportieren.', 'info'); return }
      const bytes = await buildFolderZip(notes, folderPath, (notePath) => createVaultImageResolver(notePath, (relativePath) => window.fanotes.readAssetBytes(relativePath)))
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const name = noteExportBaseName(folderPath.split('/').pop() || 'FaNotes')
      saveExportFile(`${name}.zip`, new Blob([copy], { type: 'application/zip' }))
      const listed = skipped.slice(0, 3).map((path) => path.split('/').pop() ?? path).join(', ') + (skipped.length > 3 ? ', ...' : '')
      toast(skipped.length
        ? uiFormat('{p1} Notizen als ZIP exportiert. Übersprungen (Handschrift oder nicht lesbar): {p2}', 'Exported {p1} notes as ZIP. Skipped (handwriting or unreadable): {p2}', { p1: notes.length, p2: listed })
        : uiFormat('{p1} Notizen als ZIP exportiert.', 'Exported {p1} notes as ZIP.', { p1: notes.length }), 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Der Ordner-Export ist fehlgeschlagen.', 'error')
    }
  }, [noteContentFlushed, readNoteBoxes, toast])

  const insertSimpleLatex = useCallback((button: SimpleLatexButton, operands: SimpleLatexOperands) => {
    if (!activePathRef.current || drawingOpen || overviewOpen || homeworkOpen || calendarOpen || kantiOpen || glyphenWerkOpen) {
      toast('Öffne eine Notiz im Editor, um LaTeX einzufügen.', 'info')
      return
    }
    if (activeEntryMutating) {
      toast('Diese Notiz ist während der Dateiaktion schreibgeschützt.', 'error')
      return
    }
    const text = editorRef.current?.getText()
    const selection = editorRef.current?.getSelection()
    if (text == null) {
      toast('Die Formel konnte nicht eingefügt werden.', 'error')
      return
    }
    try {
      const cursor = selection?.to ?? text.length
      const result = applySimpleLatexButton(text, button, operands, cursor)
      const chunk = result.note.slice(cursor, cursor + (result.note.length - text.length))
      if (!editorRef.current?.insertText(chunk, 'cursor')) toast('Die Formel konnte nicht eingefügt werden.', 'error')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Nur Zahlen oder Wörter, kein LaTeX-Code.', 'error')
    }
  }, [activeEntryMutating, calendarOpen, kantiOpen, drawingOpen, glyphenWerkOpen, homeworkOpen, overviewOpen, toast])


  /**
   * A picture goes at once and comes back with one click: only the note's marker and the layer disappear, the files
   * are deleted when the undo toast is gone.
   */
  const removeSheetImageWithUndo = useCallback(async (document: WorksheetDocument, removedMessage = 'Bild entfernt') => {
    const notePath = activePathRef.current
    if (!notePath) return
    const id = document.id
    await worksheetLayerRefs.current.get(id)?.flush().catch(() => undefined)
    await changeNoteText(notePath, (text) => detachWorksheet(text, id))
    worksheetDirtyIdsRef.current.delete(id)
    worksheetLayerRefs.current.delete(id)
    setWorksheetSession((current) => ({ key: current.key + 1, documents: current.documents.filter((item) => item.id !== id) }))
    // Journaled until the files are gone: a kill or crash inside the undo window is cleaned up at the next start.
    void window.fanotes.worksheetJournal?.({ op: 'add', id, notePath }).catch(() => undefined)
    pendingWorksheetDeletes.current.set(id, window.setTimeout(() => {
      pendingWorksheetDeletes.current.delete(id)
      void window.fanotes.deleteWorksheet(id)
        .then(() => window.fanotes.worksheetJournal?.({ op: 'remove', id, notePath: '' }))
        .catch(() => undefined)
    }, UNDO_TOAST_MS + 1500))
    toast(removedMessage, 'info', {
      label: 'Rückgängig',
      run: () => {
        const timer = pendingWorksheetDeletes.current.get(id)
        if (timer === undefined) return
        window.clearTimeout(timer)
        pendingWorksheetDeletes.current.delete(id)
        void window.fanotes.worksheetJournal?.({ op: 'remove', id, notePath: '' }).catch(() => undefined)
        void (async () => {
          try {
            const restored = await window.fanotes.readWorksheet(id)
            if (activePathRef.current === notePath) {
              await changeNoteText(notePath, (text) => attachWorksheet(text, id))
              markFreshSheetImage(id)
              setWorksheetSession((current) => current.documents.some((item) => item.id === id)
                ? current
                : { key: current.key + 1, documents: [...current.documents, restored] })
            } else await changeNoteText(notePath, (text) => attachWorksheet(text, id))
          } catch {
            toast('Das Bild ließ sich nicht wiederherstellen.', 'error')
          }
        })()
      },
    })
  }, [changeNoteText, toast])

  const removeWorksheetFromNote = useCallback(async (id: string) => {
    const document = worksheetSession.documents.find((item) => item.id === id)
    const label = document?.title ?? 'Arbeitsblatt'
    if (document?.kind === 'image') {
      await removeSheetImageWithUndo(document)
      return
    }
    if (document?.kind === 'pdf') {
      // Inserted PDF pages: asked first (a stray pen tap must not take a whole PDF away), then undoable: the files stay until
      // the undo toast is gone.
      const written = document.textBoxes.length + (document.highlights?.length ?? 0)
      const question = written > 0
        ? `„${label}“ aus dieser Notiz entfernen? Darauf stehen ${written} Textfelder und Markierungen. Danach kannst du es rückgängig machen.`
        : `„${label}“ aus dieser Notiz entfernen? Danach kannst du es rückgängig machen.`
      if (!await requestConfirm(question, { title: 'PDF-Seiten entfernen' })) return
      await removeSheetImageWithUndo(document, 'PDF-Seiten entfernt')
      return
    }
    if (!await requestConfirm(`„${label}“ wirklich aus dieser Notiz entfernen? Die PDF-/Bilddatei wird aus dem Vault gelöscht.`, { title: 'Arbeitsblatt entfernen' })) {
      return
    }
    const notePath = activePathRef.current
    if (!notePath) return
    try {
      await window.fanotes.deleteWorksheet(id)
      await changeNoteText(notePath, (text) => detachWorksheet(text, id))
      worksheetDirtyIdsRef.current.delete(id)
      worksheetLayerRefs.current.delete(id)
      setWorksheetSession((current) => ({
        key: current.key + 1,
        documents: current.documents.filter((item) => item.id !== id),
      }))
      toast(`„${label}“ wurde aus der Notiz entfernt.`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das Arbeitsblatt konnte nicht entfernt werden.', 'error')
    }
  }, [changeNoteText, removeSheetImageWithUndo, requestConfirm, toast, worksheetSession.documents])

  // ---- "PDF einfügen": the pages of another PDF go into the open note (lib/pdfInsertCore.ts) ----

  /** Puts marker lines for the worksheets at the caret (or the drop point) of the open note, one after the other. */
  const placeWorksheetMarkers = useCallback((notePath: string, ids: string[], at: { x: number; y: number } | null) => {
    const editor = activePathRef.current === notePath ? editorRef.current : null
    if (!editor) return false
    editor.flushChanges()
    let text = editor.getText() ?? noteContentFlushed(notePath)
    const selection = editor.getSelection()
    let offset = (at ? editor.offsetAtPoint(at.x, at.y) : null) ?? selection?.to ?? text.length
    for (const id of ids) {
      const placed = placeWorksheetMarker(text, id, offset)
      if (placed.insertText && !editor.insertAtOffset(placed.insertText, placed.insertAt)) {
        // A read-only editor (pen mode): the note text changes through the tab instead.
        text = placed.content
        updateContentFor(notePath, text)
      }
      text = placed.content
      offset = placed.insertAt + placed.insertText.length
    }
    return true
  }, [noteContentFlushed, updateContentFor])

  /** Takes freshly inserted worksheets out of the note again and deletes their files (the "Rückgängig" of the toast). */
  const undoInsertedWorksheets = useCallback(async (notePath: string, ids: string[]) => {
    try {
      for (const id of ids) await worksheetLayerRefs.current.get(id)?.flush().catch(() => undefined)
      if (activePathRef.current === notePath) {
        await changeNoteText(notePath, (text) => ids.reduce((left, id) => detachWorksheet(left, id), text))
        for (const id of ids) { worksheetDirtyIdsRef.current.delete(id); worksheetLayerRefs.current.delete(id) }
        setWorksheetSession((session) => ({ key: session.key + 1, documents: session.documents.filter((item) => !ids.includes(item.id)) }))
      } else {
        await changeNoteText(notePath, (text) => ids.reduce((left, id) => detachWorksheet(left, id), text))
      }
      for (const id of ids) await window.fanotes.deleteWorksheet(id).catch(() => undefined)
    } catch {
      toast('Das Einfügen ließ sich nicht zurücknehmen.', 'error')
    }
  }, [changeNoteText, toast])

  /** Opens the dialog for a PDF (a picked file, a dropped or pasted one) and the open note. */
  const startInsertPdf = useCallback(async (source?: { name: string; bytes: Uint8Array }, at?: { x: number; y: number }) => {
    if (isWeb || !window.fanotes.pickPdfToInsert) {
      toast('PDF einfügen gibt es in der Linux- und Windows-App.', 'info')
      return
    }
    if (!await ensureNoteFormatRef.current('pdf')) return
    const tab = tabsRef.current.find((item) => item.path === activePathRef.current)
    if (!tab) {
      toast('Öffne zuerst eine Notiz, dann PDF einfügen.', 'info')
      return
    }
    if (tabHoldsRef.current[tab.path] || mutatingEntryPathsRef.current.has(tab.path)) {
      toast('Diese Notiz ist gerade gesperrt. Versuche es gleich noch einmal.', 'info')
      return
    }
    try {
      const picked = source ?? await window.fanotes.pickPdfToInsert()
      if (!picked) return
      if (activePathRef.current !== tab.path) return
      const bytes = picked.bytes instanceof Uint8Array ? picked.bytes : new Uint8Array(picked.bytes as ArrayBufferLike)
      if (!bytes.length) throw new Error('Das PDF ist leer.')
      const { countPdfPages } = await import('./lib/pdfInsertRender')
      let pageCount = 0
      try {
        pageCount = await countPdfPages(bytes)
      } catch (error) {
        const name = (error as { name?: string } | null)?.name
        throw new Error(name === 'PasswordException' ? ENCRYPTED_INSERT_MESSAGE : 'Diese Datei ist kein lesbares PDF.')
      }
      if (pageCount < 1) throw new Error('Das PDF hat keine Seiten.')
      setInsertPdfError(null)
      setInsertPdfProgress(null)
      setInsertPdf({ name: picked.name, bytes, pageCount, notePath: tab.path, target: tab.kind === 'pdf' || isPdfNotePath(tab.path) ? 'pdf-note' : 'note', at: at ?? null })
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Das PDF konnte nicht geöffnet werden.', 'error')
    }
  }, [isWeb, toast])
  startInsertPdfRef.current = startInsertPdf

  const closeInsertPdf = useCallback(() => {
    setInsertPdf(null)
    setInsertPdfError(null)
    setInsertPdfProgress(null)
  }, [])

  /** The pages as one PDF worksheet of the note: its own PDF, drawn by the worksheet layer, written on with pen and text boxes. */
  const insertPdfAsPages = useCallback(async (request: InsertPdfRequest, pages: number[]) => {
    const stem = request.name.replace(/\.pdf$/iu, '') || 'PDF'
    const partial = !isAllPages(pages, request.pageCount)
    let bytes = request.bytes
    if (partial) {
      const { extractPagesOffThread } = await import('./lib/pdfInsertJob')
      bytes = await extractPagesOffThread(request.bytes, pages)
    }
    setInsertPdfProgress(0.6)
    const document = await window.fanotes.importWorksheetFromData!({
      name: `${partial ? `${stem} (S. ${formatPageRange(pages)})` : stem}.pdf`,
      mimeType: 'application/pdf',
      bytes,
    })
    if (activePathRef.current !== request.notePath || !placeWorksheetMarkers(request.notePath, [document.id], request.at)) {
      await window.fanotes.deleteWorksheet(document.id).catch(() => undefined)
      throw new Error('Die Notiz wurde gewechselt. Es wurde nichts eingefügt.')
    }
    setWorksheetSession((current) => current.documents.some((item) => item.id === document.id)
      ? current
      : { key: current.key + 1, documents: [...current.documents, document] })
    return [document.id]
  }, [placeWorksheetMarkers])

  /** Every page as a picture block of the note (a raster at 1800 px wide); for people who want plain pictures. */
  const insertPdfAsImages = useCallback(async (request: InsertPdfRequest, pages: number[]) => {
    const { renderPdfPagesToPng } = await import('./lib/pdfInsertRender')
    const stem = request.name.replace(/\.pdf$/iu, '') || 'PDF'
    const created: WorksheetDocument[] = []
    try {
      const png = await renderPdfPagesToPng(request.bytes, pages, (done, total) => { setInsertPdfProgress((done / total) * 0.8) })
      for (let index = 0; index < png.length; index += 1) {
        created.push(await window.fanotes.importWorksheetFromData!({ name: `${stem} S. ${pages[index]}.png`, mimeType: 'image/png', bytes: png[index] }))
        setInsertPdfProgress(0.8 + ((index + 1) / png.length) * 0.2)
      }
      if (activePathRef.current !== request.notePath || !placeWorksheetMarkers(request.notePath, created.map((item) => item.id), request.at)) {
        throw new Error('Die Notiz wurde gewechselt. Es wurde nichts eingefügt.')
      }
    } catch (error) {
      for (const document of created) await window.fanotes.deleteWorksheet(document.id).catch(() => undefined)
      throw error
    }
    setWorksheetSession((current) => ({ key: current.key + 1, documents: [...current.documents, ...created.filter((item) => !current.documents.some((known) => known.id === item.id))] }))
    return created.map((item) => item.id)
  }, [placeWorksheetMarkers])

  /** Counts up when the PDF of the open note was rewritten but its tab could not be closed: its view reads it again. */
  /** Closes a PDF note whose PDF was rewritten and opens it again at `page` (`showRewrittenPdf`). */
  const reopenPdfNote = useCallback(async (path: string, page: number) => {
    const [{ count }, session] = [choicesRef.current, vaultSessionGenerationRef.current]
    const prepare = await import('./lib/pdfPrepare')
    const { requestPdfReveal } = await import('./lib/docSearch/reveal')
    // A stroke that began while the tab was being closed is let finish: the board that goes would cut it off.
    await closeTabNow(path, () => penLifted())
    // The closed view hands its document back to the prepared slot while it unmounts: let that happen, then drop it, so
    // the reopened note reads the file as it is now.
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())))
    prepare.discardPreparedPdfDocument()
    if (tabsRef.current.some((tab) => tab.path === path) && activePathRef.current === path) {
      // The tab would not close (a failed save keeps it): its pages and its board are made again in it.
      await refreshNoteTextFields()
      await showWrittenInk(path, latestNoteContent(path) ?? '', () => setPdfFileTurn((turn) => turn + 1))
    } else {
      // The app closed it: it comes back, behind a view the user opened (`own`). Called off by something else, it is tried again,
      // but not once another note was chosen (every way to one is counted there), is shown, or another folder of notes is open.
      const next = activePathRef.current
      const wanted = () => choicesRef.current.count === count && activePathRef.current === next && session === vaultSessionGenerationRef.current
      for (let tries = 0; wanted() && !await openNoteUntracked(path, true) && tries < 5; tries += 1) {
        await new Promise((resolve) => { window.setTimeout(resolve, 300) })
        if (!wanted()) break
      }
    }
    // Until the page is there and stands still: a stroke begun before would lose its start, or lie where the page was.
    let shown = false
    requestPdfReveal(path, page, '', () => { shown = true })
    const end = performance.now() + 5000
    for (let last = NaN, calm = 0; calm < 4 && performance.now() < end && activePathRef.current === path;) {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
      const top = unifiedPaperRef.current?.getBoundingClientRect().top ?? NaN
      calm = shown && top === last ? calm + 1 : 0
      last = top
    }
  }, [closeTabNow, latestNoteContent, openNoteUntracked, penLifted, refreshNoteTextFields, showWrittenInk])
  /** A PDF note whose PDF the app rewrote, on the screen again. Every way to `reopenPdfNote` goes through here. */
  const showRewrittenPdf = useCallback(async (path: string, page: number) => {
    // Another note is open: what is written on that one is its own.
    if (activePathRef.current !== path) return reopenPdfNote(path, page)
    // A step can write the text beside the PDF: what the tab writes while it closes is made from that one. Read before the
    // board gives way: from then on a stroke is on no board.
    await reloadCleanTab(path, false)
    await handOverBoard(path)
    // The note is closed and opened again, and the note of the next tab shows for a moment: no stroke may land in that one.
    // It is kept and drawn on the reopened note, where the pen was on the screen.
    const strokes = keepStrokesFor(path, true)
    try { await reopenPdfNote(path, page) } finally {
      // Another note was chosen meanwhile, and opens only now: until it is there, the one on the screen is the app's doing.
      const shown = activePathRef.current
      strokes?.deliver(() => shown === path || activePathRef.current !== shown || tabSnapshotShown() || !choicesRef.current.opening.size)
    }
  }, [handOverBoard, keepStrokesFor, reloadCleanTab, reopenPdfNote])
  /** `write` rewrites the PDF of a note (pages at its end, and back). Until it is shown, the note is held as for an inserted note. */
  const holdOpenNoteRef = useRef<() => Promise<(() => void) | null>>(async () => null)
  const rewritePdfNote = useCallback(<T,>(path: string, page: number, write: () => Promise<T>): Promise<T> => noteInsertRef.current.alone(async () => {
    let release: (() => void) | null = null
    try {
      if (activePathRef.current === path && !(release = await holdOpenNoteRef.current())) throw new Error('Die Notiz ließ sich nicht speichern. Es wurde nichts verändert.')
      const written = await write()
      await showRewrittenPdf(path, page)
      return written
    } finally { release?.() }
  }), [showRewrittenPdf])

  /**
   * A PDF note: the pages go behind its last page. The note's PDF is read, extended in a worker and written back only
   * when it is still the file that was read; the old bytes are kept so the toast can take the step back. Pages 1..n keep
   * their numbers, so ink, text boxes and marks stay where they are.
   */
  const appendToPdfNote = useCallback(async (request: InsertPdfRequest, pages: number[]) => {
    const api = window.fanotes
    if (!api.readAssetBytes || !api.appendPdfNoteBytes || !api.restorePdfNoteBytes) throw new Error('Das Anhängen von PDF-Seiten gibt es in dieser Version nicht.')
    const path = request.notePath
    if (!await flushDocumentLayers()) throw new Error('Die Notiz ließ sich nicht speichern. Es wurde nichts verändert.')
    const raw = await api.readAssetBytes(path)
    const current = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike)
    const expectedSha256 = await sha256Hex(current)
    setInsertPdfProgress(0.3)
    const { appendPagesOffThread } = await import('./lib/pdfInsertJob')
    const { bytes, oldCount } = await appendPagesOffThread(current, request.bytes, pages)
    setInsertPdfProgress(0.7)
    const saved = await rewritePdfNote(path, oldCount + 1, () => api.appendPdfNoteBytes!({ relativePath: path, expectedSha256, bytes }))
    toast(pages.length === 1 ? '1 Seite am Ende angehängt.' : `${pages.length} Seiten am Ende angehängt.`, 'success', {
      label: 'Rückgängig',
      run: () => {
        void (async () => {
          try {
            if (!await flushDocumentLayers()) throw new Error('Die Notiz ließ sich nicht speichern.')
            await rewritePdfNote(path, Math.max(1, oldCount), () => api.restorePdfNoteBytes!({ relativePath: path, backupId: saved.backupId, expectedSha256: saved.sha256 }))
          } catch (error) {
            toast(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : 'Das Anhängen ließ sich nicht zurücknehmen.', 'error')
          }
        })()
      },
    })
    return []
  }, [flushDocumentLayers, rewritePdfNote, toast])

  const confirmInsertPdf = useCallback(async (choice: InsertPdfChoice) => {
    const request = insertPdf
    if (!request || insertPdfBusy) return
    if (activePathRef.current !== request.notePath) {
      closeInsertPdf()
      toast('Die Notiz wurde gewechselt. Es wurde nichts eingefügt.', 'info')
      return
    }
    setInsertPdfBusy(true)
    setInsertPdfError(null)
    setInsertPdfProgress(0.05)
    try {
      const ids = request.target === 'pdf-note'
        ? await appendToPdfNote(request, choice.pages)
        : choice.mode === 'images'
          ? await insertPdfAsImages(request, choice.pages)
          : await insertPdfAsPages(request, choice.pages)
      closeInsertPdf()
      if (request.target === 'note') {
        const noteKey = request.notePath
        toast(choice.pages.length === 1 ? '1 Seite eingefügt.' : `${choice.pages.length} Seiten eingefügt.`, 'success', {
          label: 'Rückgängig',
          run: () => { void undoInsertedWorksheets(noteKey, ids) },
        })
      }
    } catch (error) {
      setInsertPdfError(readableError(error, 'Das PDF konnte nicht eingefügt werden.'))
      setInsertPdfProgress(null)
    } finally {
      setInsertPdfBusy(false)
    }
  }, [appendToPdfNote, closeInsertPdf, insertPdf, insertPdfAsImages, insertPdfAsPages, insertPdfBusy, toast, undoInsertedWorksheets])

  // ---- "Notiz einfügen": another note goes into the open one (components/useNoteInsert.tsx) ----
  const noteInsert = useNoteInsert({
    path: activePath && activeTab ? activePath : null,
    title: activeTab?.title ?? '',
    locked: activeEntryMutating || activeHeld ? 'held' : live.connecting || live.note ? 'live' : null,
    joined: Boolean(live.note),
    isLive: (path) => publicShareLive.isLive(path) || userShares.isLive(path),
    isShared: isSharedNote,
    tree, settings, toast,
    square: clampPaperSquareMm(settings.paperSquareMm) > 0 ? paperSquarePx(900, clampPaperSquareMm(settings.paperSquareMm)) : 0,
    maxBytes: syncState.info?.usage?.maxFileBytes,
    inkOpen: drawingOpen,
    paperRef: unifiedPaperRef, editorRef, boardRef: drawingBoardRef,
    ensureNoteFormat: () => ensureNoteFormatRef.current('pdf'),
    save: () => saveCurrentWork(),
    stepDone: () => insertStepDone(),
    hold: holdOpenNoteRef.current = async () => {
      // A gesture under way is let finish: that save would cut it off. With nothing to save it does not touch a pen stroke,
      // which then belongs to the time after the step.
      await penLifted(!drawingDirtyRef.current)
      if (!await saveCurrentWork(false, flushLayersNow)) return null
      // The board there now: that save can have taken long enough for another one to come.
      let board: DrawingBoardHandle | null = null
      let letLook = () => {}
      const release = () => { textFieldsWrittenPathRef.current = null; board?.release(); letLook() }
      for (let round = 0; round < 4 && drawingBoardRef.current && !drawingBoardRef.current.held(); round += 1) {
        board = drawingBoardRef.current
        try { await board.hold() } catch { return null }
      }
      // The last ink save can have taken a line out of the text (an undone conversion), or grown the sheet under the boxes.
      if (await flushPendingWrites({ keepHeld: true }) && (!textFieldDirtyRef.current || await flushNoteTextFields())) {
        textFieldsWrittenPathRef.current = activePathRef.current
        // From here to the release the step writes the note's files and shows them: whoever looks at them waits.
        if (activePathRef.current) letLook = holdLooks(activePathRef.current)
        return release
      }
      release()
      return null
    },
    text: noteContentFlushed,
    show: async (path, text) => {
      await reloadCleanTab(path, true, text, true)
      // Before the new board is there: it moves the boxes along with its sheet, and has to start from the written ones.
      await refreshNoteTextFields()
      textFieldsWrittenPathRef.current = null
      await showWrittenInk(path, text)
      if (activePathRef.current !== path) return
      setWorksheetReloadToken((token) => token + 1)
      // A change that is in no file yet would go from the screen with the list read here.
      if (noteLinkWriterRef.current?.unsaved(path)) await persistNoteLinks(path, noteLinksRef.current).catch(() => undefined)
      if (noteLinkWriterRef.current?.unsaved(path)) return
      const links = await window.fanotes.readNoteLinks?.(path)
      if (!Array.isArray(links) || activePathRef.current !== path) return
      noteLinksRef.current = links
      noteLinksPathRef.current = path
      setNoteLinks(links)
    },
    refreshTab: (path, text) => reloadCleanTab(path, true, text, true),
    reopenPdf: showRewrittenPdf,
    joinCarried: () => drawingBoardRef.current?.joinCarried(),
    worksheetsRead: () => worksheetsReadRef.current === worksheetLoadRequestRef.current,
    openFile: (file) => { void window.fanotes.openFanoteFiles?.([file]).catch(() => toast('Die Notizen konnten nicht geöffnet werden.', 'error')) },
  })
  /** Before the editor's own step: an inserted note, then a conversion the pen layer put into the text (nothing typed since). */
  const textHistoryStep = useCallback((direction: 'undo' | 'redo') => (
    boxStepRef.current(direction, 'text') || noteInsert.historyStep(direction) || (drawingBoardRef.current?.stepConversion(direction) ?? false)
  ), [noteInsert.historyStep])
  const inkHistoryStep = useCallback((direction: 'undo' | 'redo') => boxStepRef.current(direction, 'ink') || noteInsert.historyStep(direction), [noteInsert.historyStep])
  const newNoteWork = useCallback(() => {
    boxHistoryRef.current.endRedo()
    if (activePathRef.current) noteInsert.newWork(activePathRef.current)
  }, [noteInsert.newWork])
  const noteInsertRef = useRef(noteInsert)
  noteInsertRef.current = noteInsert
  insertStepRef.current = noteInsert.step
  hurryInsertStepRef.current = noteInsert.hurry

  /** Opens the OneNote page picker; the dialog asks for the file, converts it and imports the chosen pages. */
  const importOneNote = useCallback(async (): Promise<null> => {
    if (isWeb) throw new Error('Binäre OneNote-Notizbücher werden sicher in der Linux- oder Windows-App importiert.')
    setWorksheetImportOpen(false)
    setOneNoteDialogOpen(true)
    return null
  }, [isWeb])

  const oneNoteFolders = useMemo(() => oneNoteDialogOpen
    ? [...folderPaths(tree)].filter((entry) => !entry.split('/').some((segment) => hiddenEntry(segment) || /\.story$/iu.test(segment)))
    : [], [oneNoteDialogOpen, tree])

  const finishOneNoteImport = useCallback((result: OneNoteImportResult) => {
    vaultStructureRevisionRef.current += 1
    void refreshTree().then(async () => {
      if (result.imported[0]) await openNote(result.imported[0].path)
    }).catch(() => undefined)
    toast(result.imported.length === 1 ? '1 OneNote-Seite als normale Notizen importiert.' : `${result.imported.length} OneNote-Seiten als normale Notizen importiert.`, 'success')
  }, [openNote, refreshTree, toast])

  /** Commands contributed by running add-ons; each run is isolated by the runtime and can never throw here. */
  const addonPaletteActions = useMemo<PaletteAction[]>(() => addonState.commands.map((command) => {
    const addonName = addonState.installed.find((record) => record.id === command.addonId)?.manifest.name ?? command.addonId
    return {
      id: `addon:${command.addonId}:${command.id}`,
      label: command.title,
      detail: command.detail,
      shortcut: command.shortcut,
      group: `Add-on: ${addonName}`,
      keywords: `${command.keywords ?? ''} ${addonName} addon`,
      icon: <Puzzle size={15} />,
      run: () => { void addonRuntime.runCommand(command.addonId, command.id) },
    }
  }), [addonState.commands, addonState.installed])

  // The command list (about 90 entries, each with its own closure and icon element) is only built while the palette
  // is open. Built in every render it was retained once per render: the memoised callbacks of this component keep
  // the scope of the render that made them alive, and those scopes chain together, so the heap grew with every
  // keystroke and tab change (about 3.7 MB per minute of use) until the app was restarted.
  const buildPaletteActions = useCallback((): PaletteAction[] => [
    { id: 'new-note', label: 'Neue Notiz', detail: 'Leere Notiz anlegen', shortcut: 'Strg+N', group: 'Dateien', icon: <FilePlus2 size={15} />, run: () => void createNote() },
    // The id stays `import-pdf-note`: the Android command parity test and saved palette history know it.
    { id: 'import-pdf-note', label: 'Importieren', detail: 'PDF, Word, PowerPoint, Excel, Bilder, HTML, Markdown, Text und .fanote-Dateien', group: 'Dateien', keywords: 'import importieren pdf word docx doc rtf odt powerpoint pptx ppt odp excel xlsx xls ods bild html htm webseite markdown text fanote datei', icon: <FileInput size={15} />, run: () => void importFiles() },
    { id: 'new-folder', label: 'Neuer Ordner', detail: 'Fach auf oberster Ebene anlegen', group: 'Dateien', icon: <FolderPlus size={15} />, run: () => void createFolder() },
    ...(settings.storiesEnabled ? [
      { id: 'new-story', label: 'Neue Geschichte', detail: 'Schreibmodus mit Seiten, Kapiteln und Szenen', group: 'Dateien', keywords: 'geschichte roman buch schreiben story novel writing kapitel', icon: <BookOpen size={15} />, run: () => void createStory() },
      { id: 'import-story', label: 'Geschichte importieren …', detail: 'Word (.docx), Markdown oder Text als Geschichte öffnen', group: 'Dateien', keywords: 'import docx word markdown geschichte roman story', icon: <BookOpen size={15} />, run: () => setStoryImportParent('') },
    ] : []),
    { id: 'new-subfolder', label: 'Unterordner anlegen', detail: activeTab ? (parentPath(activeTab.path) ? uiFormat('In {p1}', 'In {p1}', { p1: parentPath(activeTab.path) }) : 'Auf der obersten Ebene') : 'Rechtsklick auf einen Ordner oder hier nach dem Öffnen einer Notiz', group: 'Dateien', keywords: 'unterordner ordner verschachteln fach', icon: <FolderPlus size={15} />, run: () => void createFolder(activeTab ? parentPath(activeTab.path) || undefined : undefined) },
    { id: 'save', label: 'Aktuelle Notiz speichern', detail: 'Text, Handschrift und Arbeitsblätter sichern', shortcut: 'Strg+S', group: 'Dateien', icon: <Save size={15} />, run: () => { void saveCurrentWork(true) } },
    { id: 'whats-new', label: 'Was ist neu', detail: 'Neuigkeiten dieser Version ansehen', group: 'Navigation', keywords: 'neu neuigkeiten version release changelog news', icon: <Sparkles size={15} />, run: whatsNew.openManually },
    { id: 'search', label: 'Im Vault suchen', shortcut: 'Strg+Umschalt+F', group: 'Navigation', icon: <Search size={15} />, run: () => openSearch() },
    { id: 'drawing', label: drawingOpen ? 'Zur Tastatur wechseln' : 'Mit Stift schreiben', detail: 'Eingabeart auf derselben Notizseite wechseln', shortcut: 'Strg+D', group: 'Werkzeuge', keywords: 'tablet stift erkennen mathe', icon: <PenLine size={15} />, run: toggleDrawing },
    { id: 'note-link', label: 'Verlinkung setzen', detail: 'Irgendwo auf der Seite eine neue Notiz verlinken', group: 'Werkzeuge', keywords: 'verlinkung link notiz pdf symbol text', icon: <Link2 size={15} />, run: startNoteLinkPlacement },
    { id: 'text-field', label: 'Textfeld einfügen', detail: 'Irgendwo auf der Seite mit der Tastatur schreiben', group: 'Werkzeuge', keywords: 'textfeld text tastatur pdf schreiben', icon: <TextCursorInput size={15} />, shortcut: 'Alt+Umschalt+T', run: startTextFieldPlacement },
    { id: 'subject-book', label: bookOpen ? 'Buch ausblenden' : 'Buch einblenden', detail: currentBook ? 'PDF-Buch des Fachs neben der Notiz' : 'Zuerst über das Fachmenü ein Buch hinzufügen', group: 'Werkzeuge', keywords: 'buch pdf fach links rechts oben unten auspoppen', icon: <BookOpen size={15} />, run: () => {
      if (!currentBook) {
        const subject = activePath ? parentPath(activePath) : ''
        if (subject) void attachBookToSubject(subject)
        else toast('Öffne eine Notiz in einem Fach, um ein Buch hinzuzufügen.', 'info')
        return
      }
      toggleBookView()
    } },
    { id: 'worksheet', label: 'Bild oder PDF als Arbeitsblatt', detail: 'In die aktuelle oder eine neue Notiz importieren und ausfüllen', shortcut: 'Strg+Umschalt+I', group: 'Werkzeuge', keywords: 'pdf bild import arbeitsblatt ausfüllen', icon: <FileUp size={15} />, run: openWorksheetImport },
    ...(isWeb ? [] : [{ id: 'insert-pdf', label: 'PDF in Notiz einfügen', detail: 'Seiten oder einen Seitenbereich eines PDFs in die offene Notiz einfügen', group: 'Werkzeuge', keywords: 'pdf einfügen seiten anhängen notiz ausdruck arbeitsblatt', icon: <FileUp size={15} />, run: () => void startInsertPdf() },
    { id: 'insert-note', label: 'Notiz in Notiz einfügen', detail: 'Eine andere Notiz oder eine .fanote-Datei in die offene Notiz übernehmen', group: 'Werkzeuge', keywords: 'notiz einfügen fanote importieren zusammenführen anhängen datei', icon: <FileInput size={15} />, run: () => noteInsertRef.current.start() }]),
    { id: 'onenote-import', label: 'Microsoft OneNote importieren', detail: 'Seiten und Zielordner wählen, Handschrift bleibt Handschrift', group: 'Dateien', keywords: 'one onetoc2 onepkg onedrive migration', icon: <NotebookTabs size={15} />, run: () => { void importOneNote().catch((error) => toast(error instanceof Error ? error.message : 'OneNote-Import fehlgeschlagen.', 'error')) } },
    { id: 'ai-assistant', label: 'AI-Aktionen', detail: 'Auswahl oder Notiz umschreiben, erklären, Karteikarten erstellen', shortcut: 'Strg+Umschalt+A', group: 'Werkzeuge', keywords: 'ki ai aktionen umschreiben erklären zusammenfassen übersetzen rechtschreibung lernkarten quiz', icon: <Bot size={15} />, run: () => openAiActions() },
    { id: 'ai-provider', label: 'AI-Anbieter und Modell', detail: 'LM Studio, Ollama, OpenAI, Gemini, Anthropic, Grok oder OpenCode verbinden', group: 'Werkzeuge', keywords: 'ki ai anbieter modell lm studio ollama openai gemini anthropic grok opencode', icon: <Bot size={15} />, run: openLmStudio },
    { id: 'ai-select-area', label: 'AI: Bereich auswählen', detail: 'Einen Ausschnitt der Seite als Bild fragen, erklären oder lösen lassen', group: 'Werkzeuge', keywords: 'ki ai bereich ausschnitt bild screenshot area select picture', icon: <SquareDashedMousePointer size={15} />, run: () => openAiActions(SELECT_AREA_ACTION) },
    ...AI_ACTIONS.map((action) => ({ id: `ai-action-${action.id}`, label: `AI: ${uiText(action.title[0], action.title[1])}`, detail: uiText(action.hint[0], action.hint[1]), group: 'Werkzeuge', keywords: `ki ai ${action.title[1]} ${action.hint[1]}`, icon: <Bot size={15} />, run: () => openAiActions(action.id) })),
    { id: 'glyphenwerk', label: 'GlyphenWerk öffnen', detail: 'Handschrift trainieren, live testen, korrigieren und verwalten', shortcut: 'Strg+Umschalt+G', group: 'Werkzeuge', keywords: 'training erkennung symbole test datensatz', icon: <Database size={15} />, run: openGlyphenWerk },
    { id: 'overview', label: 'Übersicht', detail: 'Ordner und offene Notizen überblicken', group: 'Navigation', icon: <Network size={15} />, run: openOverview },
    { id: 'study', label: 'Lernzeit', detail: 'Zeit, Tippen und Handschrift je Fach, nur lokal', group: 'Ansicht', keywords: 'statistik lernen heatmap', icon: <BarChart3 size={15} />, run: openStudy },
    ...(pdfSide.available ? [{ id: 'pdf-side-pages', label: pdfSide.shown ? 'Leere Seiten daneben ausblenden' : 'Leere Seiten daneben', detail: 'Neben jeder PDF-Seite eine leere Schreibseite gleicher Grösse', group: 'Ansicht', keywords: 'pdf leer seite daneben rechts notizen schreiben platz side blank page', icon: <SquareSplitHorizontal size={15} />, run: () => { if (isPdfActive) void pdfSide.toggle(); else toast('Öffne zuerst ein PDF.', 'info') } }] : []),
    ...(isWeb ? [] : [{ id: 'pdf-form-fields', label: settings.pdfFormFields ? 'Formularfelder ausschalten' : 'Formularfelder einschalten', detail: 'Linien, Kästchen und Felder im PDF erkennen und passend hineinschreiben', group: 'Ansicht', keywords: 'pdf formular feld felder ausfüllen arbeitsblatt linie kästchen tippen form fill field worksheet', icon: <RectangleEllipsis size={15} />, run: togglePdfFormFields }]),
    { id: 'flashcard-from-selection', label: 'Karteikarte aus Auswahl', detail: 'Markierter „Begriff: Definition“ wird Frage und Antwort', group: 'Lernen', keywords: 'flashcard karteikarte auswahl begriff definition', icon: <Sparkles size={15} />, run: () => addCardFromSelection('pair') },
    { id: 'flashcard-cloze', label: 'Lückenkarte aus Auswahl', detail: 'Markiertes Wort im Satz wird zur Lücke', group: 'Lernen', keywords: 'cloze lücke lückentext karteikarte', icon: <Sparkles size={15} />, run: () => addCardFromSelection('cloze') },
    { id: 'flashcards', label: 'Karteikarten', detail: activeTab && !isPdfNotePath(activeTab.path) && hasStudyCards(activeTab.content) ? `Karteikarten dieser Notiz wiederholen · ${dueCards(cardsFromMarkdown(activeTab.content)).length} fällig` : 'Karteikarten dieser Notiz wiederholen', group: 'Lernen', keywords: 'flashcards karten spaced', icon: <Sparkles size={15} />, run: () => { editorRef.current?.flushChanges(); setCardsOpen(true) } },
    ...NOTE_TEMPLATES.map((german) => {
      const template = localizeTemplate(german, getUiContentLanguage())
      return {
      id: `template-${template.id}`,
      label: `Vorlage: ${german.title}`,
      detail: 'In den aktuellen Ordner einfügen',
      group: 'Vorlagen',
      keywords: `vorlage template ${template.profile} ${template.title}`,
      icon: <FilePlus2 size={15} />,
      run: () => {
        const home = activePathRef.current ? { folder: parentPath(activePathRef.current), missing: '' } : defaultFolderIn(treeRef.current)
        const since = madeLastRef.current = ++choicesRef.current.count
        if (!drawingOpenRef.current) holdTypingForNewNote()
        void window.fanotes.createNote(home.folder || undefined, template.fileName).then(async (created) => {
          tellMissingFolder(home.missing)
          await window.fanotes.writeFile(created.relativePath, template.markdown)
          if (await openMade(created.relativePath, since)) writeInNewNote(created.relativePath)
          else if (madeLastRef.current === since) noNewNote()
        }).catch((error) => { noNewNote(); toast(error instanceof Error ? error.message : 'Vorlage konnte nicht angelegt werden.', 'error') })
      },
    }
    }),
    { id: 'homework', label: 'Hausaufgaben & Termine', detail: 'To-dos, Hausaufgaben und Termine mit Fälligkeit', group: 'Navigation', keywords: 'todo hausaufgaben schule termin fällig aufgabe checklist', icon: <ClipboardList size={15} />, run: openHomework },
    ...(schoolState.linked ? [{ id: 'kanti-plus', label: 'Kanti+', detail: 'Heute, Stundenplan, Noten und Prüfungen aus Kanti+', group: 'Navigation', keywords: 'kanti schule schulnetz noten stundenplan prüfungen heute grades timetable', icon: <GraduationCap size={15} />, run: () => openKanti() }] : []),
    { id: 'calendar', label: 'Kalender', detail: 'Tag, 3 Tage, Woche, Monat und Agenda', group: 'Navigation', keywords: 'kalender termin woche monat agenda notion calendar event', icon: <CalendarDays size={15} />, run: openCalendar },
    { id: 'duplicate-note', label: 'Notiz duplizieren', detail: 'Text, Handschrift und Verlinkungen als neue Notiz', shortcut: 'Alt+Umschalt+D', group: 'Dateien', keywords: 'duplizieren kopie copy duplicate klonen', icon: <Files size={15} />, run: () => { if (activePath) void duplicateNote(activePath) } },
    { id: 'move-note', label: 'Notiz verschieben nach …', detail: 'Zielordner suchen und die Notiz dorthin legen', group: 'Dateien', keywords: 'verschieben ordner move file ablegen', icon: <FolderInput size={15} />, run: () => { if (activePath) openMoveTo([activePath]); else toast('Öffne zuerst eine Notiz.', 'info') } },
    { id: 'quick-capture', label: 'Schnellerfassung in den Posteingang', detail: 'Gedanken als To-do an die Notiz „Inbox“ anhängen', shortcut: 'Strg+Umschalt+N', group: 'Dateien', keywords: 'inbox posteingang capture schnell notiz idee aufgabe', icon: <Inbox size={15} />, run: () => setQuickCaptureOpen(true) },
    { id: 'copy-wiki-link', label: 'Wiki-Link kopieren', detail: '[[Titel]] in die Zwischenablage', group: 'Dateien', keywords: 'wiki link kopieren verweis', icon: <Link2 size={15} />, run: () => { if (activePath) copyWikiLink(activePath) } },
    { id: 'insert-date', label: 'Datum einfügen', detail: 'Setzt das Datumsformat an der Schreibmarke ein', shortcut: 'Strg+Umschalt+D', group: 'Werkzeuge', keywords: 'datum date stempel', icon: <CalendarDays size={15} />, run: () => insertStamp(false) },
    { id: 'insert-date-time', label: 'Datum und Uhrzeit einfügen', detail: 'Datum plus Stunde und Minute', group: 'Werkzeuge', keywords: 'datum uhrzeit date time stempel', icon: <CalendarDays size={15} />, run: () => insertStamp(true) },
    { id: 'toggle-task', label: 'Aufgabe umschalten', detail: 'Die Aufgabe der aktuellen Zeile umschalten', shortcut: 'Strg+Enter', group: 'Schreiben', keywords: 'aufgabe checkbox todo erledigt task', icon: <ListChecks size={15} />, run: toggleTask },
    { id: 'export-note', label: 'Notiz exportieren …', detail: 'PDF, Word, LaTeX oder Markdown', shortcut: 'Strg+Umschalt+X', group: 'Dateien', keywords: 'pdf export drucken print formel word docx latex tex markdown md', icon: <FileDown size={15} />, run: () => openExportDialog() },
    { id: 'history', label: 'Versionsverlauf', detail: 'Frühere Stände dieser Notiz ansehen und wiederherstellen', group: 'Dateien', keywords: 'history version wiederherstellen', icon: <History size={15} />, run: () => void openHistory() },
    ...(!isWeb && window.fanotes.pickFanoteFiles ? [{ id: 'open-fanote-files', label: 'Notizdateien öffnen …', detail: 'Eine oder mehrere .fanote-Dateien wählen, jede in einem eigenen Tab', group: 'Dateien', keywords: 'fanote datei öffnen mehrere extern open file', icon: <FolderOpen size={15} />, run: () => { void window.fanotes.pickFanoteFiles?.().catch(() => toast('Die Notizen konnten nicht geöffnet werden.', 'error')) } }] : []),
    { id: 'quick-open', label: 'Notiz öffnen …', detail: 'Schnell zu einer Notiz springen', shortcut: 'Strg+O', group: 'Navigation', keywords: 'quick open switcher wechseln springen', icon: <Files size={15} />, run: () => { setPaletteMode('notes'); setPaletteOpen(true) } },
    { id: 'nav-back', label: 'Zurück', detail: 'Zur zuvor geöffneten Notiz', shortcut: 'Alt ←', group: 'Navigation', keywords: 'zurück verlauf history', icon: <ArrowLeft size={15} />, run: () => void navigateHistory(-1) },
    { id: 'nav-forward', label: 'Vorwärts', detail: 'Wieder zur nächsten Notiz im Verlauf', shortcut: 'Alt →', group: 'Navigation', keywords: 'vorwärts verlauf history', icon: <ArrowRight size={15} />, run: () => void navigateHistory(1) },
    { id: 'close-all-tabs', label: 'Alle Notizen schließen', detail: 'Schließt alle offenen Tabs außer den angehefteten', shortcut: 'Strg+Umschalt+W', group: 'Navigation', keywords: 'tabs alle zumachen schließen close all', icon: <ListX size={15} />, run: () => void closeAllTabs() },
    { id: 'reopen-tab', label: 'Geschlossenen Tab wieder öffnen', shortcut: 'Strg+Umschalt+T', group: 'Navigation', keywords: 'tab wieder öffnen geschlossen', icon: <History size={15} />, run: () => void reopenClosedTab() },
    ...(popouts.available ? [{ id: 'pop-out', label: 'In eigenem Fenster öffnen', detail: 'Die Notiz oder das PDF neben dem Hauptfenster lesen', shortcut: 'Strg+Umschalt+O', group: 'Ansicht', keywords: 'fenster popout pop out window pdf zweites abtrennen', icon: <SquareArrowOutUpRight size={15} />, run: popOutActive }] : []),
    { id: 'split', label: splitPath ? 'Geteilte Ansicht schließen' : 'Geteilte Ansicht öffnen', detail: 'Zwei Notizen nebeneinander oder untereinander', shortcut: 'Strg+\\', group: 'Ansicht', keywords: 'split teilen nebeneinander zweite spalte', icon: <Columns2 size={15} />, run: toggleSplit },
    ...(splitPath ? [
      { id: 'split-swap', label: 'Geteilte Ansicht tauschen', detail: 'Linke und rechte Notiz wechseln die Seite', shortcut: 'Strg+Umschalt+\\', group: 'Ansicht', keywords: 'split tauschen wechseln', icon: <ArrowLeftRight size={15} />, run: () => void swapSplitPanes() },
      { id: 'split-orientation', label: splitLayout.orientation === 'columns' ? 'Untereinander anordnen' : 'Nebeneinander anordnen', group: 'Ansicht', keywords: 'split zeilen spalten anordnung', icon: splitLayout.orientation === 'columns' ? <Rows2 size={15} /> : <Columns2 size={15} />, run: toggleSplitOrientation },
    ] : []),
    { id: 'sidebar', label: 'Dateileiste umschalten', group: 'Ansicht', icon: <PanelLeftClose size={15} />, run: () => setSidebarVisible((value) => !value) },
    { id: 'inspector', label: 'Gliederung umschalten', group: 'Ansicht', icon: <PanelRightClose size={15} />, run: () => setInspectorVisible((value) => !value) },
    ...(isWeb ? [] : [{ id: 'pen-buttons', label: 'Stift- und Tablett-Tasten belegen …', detail: '3D-Ansicht des Tabletts: Tasten, Ring und Stift mit Aktionen belegen', group: 'Werkzeuge', keywords: 'stift tablett wacom express taste knopf barrel huion xp-pen belegen konfigurieren pen buttons bindings', icon: <PenLine size={15} />, run: () => setPenDialogOpen(true) }]),
    { id: 'shortcuts', label: 'Tastenkürzel anzeigen', detail: 'Alle Kürzel durchsuchen', shortcut: 'Strg+/', group: 'FaNotes', keywords: 'hilfe shortcuts keyboard übersicht tasten', icon: <Keyboard size={15} />, run: () => { setPaletteMode('shortcuts'); setPaletteOpen(true) } },
    { id: 'toggle-theme', label: isLightTheme(effectiveTheme(settings, systemDark, desktopTheme), desktopTheme) ? 'Dunkles Design' : 'Helles Design', detail: 'Zwischen hell und dunkel wechseln', group: 'Ansicht', keywords: 'theme design dunkel hell dark light modus', icon: <Sun size={15} />, run: () => applySettings({ ...settingsRef.current, theme: isLightTheme(effectiveTheme(settingsRef.current, systemDark, desktopTheme), desktopTheme) ? 'dark' : 'light' }) },
    ...(window.fanotes.uiZoom ? [
      { id: 'ui-zoom-in', label: 'Oberfläche vergrößern', detail: 'Gesamte Oberfläche, wird gemerkt', group: 'Ansicht', keywords: 'zoom größer schrift oberfläche interface', icon: <ZoomIn size={15} />, run: () => { void window.fanotes.uiZoom?.('in') } },
      { id: 'ui-zoom-out', label: 'Oberfläche verkleinern', detail: 'Gesamte Oberfläche, wird gemerkt', group: 'Ansicht', keywords: 'zoom kleiner schrift oberfläche interface', icon: <ZoomOut size={15} />, run: () => { void window.fanotes.uiZoom?.('out') } },
      { id: 'ui-zoom-reset', label: 'Oberfläche auf 100 % zurücksetzen', group: 'Ansicht', keywords: 'zoom zurücksetzen standard oberfläche interface', icon: <ZoomIn size={15} />, run: () => { void window.fanotes.uiZoom?.('reset') } },
    ] : []),
    { id: 'settings', label: 'Einstellungen öffnen', shortcut: 'Strg+,', group: 'FaNotes', icon: <Settings size={15} />, run: () => openSettings() },
    ...SETTINGS_DEEP_LINKS.filter((link) => !(isWeb && (link.desktopOnly || link.section === 'addons'))).map((link) => ({ id: `settings-${link.target}`, label: link.label, detail: link.detail, group: 'Einstellungen', keywords: `einstellungen optionen ${link.keywords}`, icon: <Settings size={15} />, run: () => openSettings(link.section, link.target) })),
    ...(syncApi && syncState.account ? [{ id: 'sync-now', label: 'Jetzt synchronisieren', detail: syncStatusLabel(syncState), group: 'FaNotes', keywords: 'sync synchronisieren cloud server geräte', icon: <Cloud size={15} />, run: () => { void syncEngine.syncNow('manual') } }] : []),
    ...(syncApi ? [{ id: 'sync-settings', label: syncState.account ? 'Konto & Sync' : 'Anmelden & Sync einrichten', detail: syncState.account ? (syncState.account.username || syncState.account.email) : 'Konto erstellen oder anmelden – Notizen auf allen Geräten', group: 'FaNotes', keywords: 'sync konto anmelden cloud geräte account login profil benutzername username', icon: <Cloud size={15} />, run: () => openSettings('sync') }] : []),
    // Web build: add-ons cannot start under the /notes CSP (no blob: module imports), so the store stays desktop-only.
    ...(isWeb ? [] : [{ id: 'addon-store', label: 'Add-on-Store', detail: 'Add-ons aus GitHub entdecken, installieren und verwalten', group: 'FaNotes', keywords: 'addon add-on plugin erweiterung store extension', icon: <Puzzle size={15} />, run: () => setAddonStoreOpen(true) }]),
    ...addonPaletteActions,
    { id: 'reveal', label: isWeb ? 'Notiz herunterladen' : 'Im Dateimanager zeigen', detail: isWeb ? 'Aktuelle Notiz exportieren' : 'Speicherort der geöffneten Notiz öffnen', group: 'Dateien', keywords: 'ordner explorer finder dateimanager download export', icon: isWeb ? <Download size={15} /> : <FolderOpen size={15} />, run: () => { if (activePath) void (isExternalNotePath(activePath) ? window.fanotes.externalFile?.reveal(activePath) : window.fanotes.revealInFolder(activePath)) } },
    ...(workRequestsAllowed ? [{ id: 'work-requests', label: 'Fehler & Wünsche', detail: 'Fehler oder Funktion melden und den Fortschritt verfolgen', shortcut: 'Strg+Umschalt+B', group: 'FaNotes', keywords: 'wunsch funktion anfrage claude fehler bug request', icon: <Lightbulb size={15} />, run: () => setWorkRequestsOpen(true) }] : []),
    { id: 'bug-report', label: 'Fehler melden', detail: 'Kurz beschreiben; die letzten fünf Minuten werden angehängt', group: 'FaNotes', keywords: 'bug report fehler logs support', icon: <Bug size={15} />, run: () => setBugReportOpen(true) },
    { id: 'quit', label: isWeb ? 'Zur FaNotes-Website' : 'FaNotes beenden', shortcut: 'Strg+Q', group: 'FaNotes', icon: <X size={15} />, run: () => window.fanotes.requestClose() },
  ], [openSearch, openStudy, settings.storiesEnabled, createStory, settings.pdfFormFields, togglePdfFormFields, addCardFromSelection, whatsNew.openManually, pdfSide.available, pdfSide.shown, pdfSide.toggle, addonPaletteActions, activePath, activeTab, syncApi, syncState, attachBookToSubject, bookOpen, copyWikiLink, createFolder, createNote, currentBook, drawingOpen, duplicateNote, openExportDialog, importOneNote, importPdfNote, insertStamp, isWeb, navigateHistory, openCalendar, openKanti, schoolState.linked, openGlyphenWerk, openHistory, openBackupBrowser, workRequestsAllowed, openHomework, openLmStudio, openOverview, openSettings, openWorksheetImport, startInsertPdf, openAiActions, closeAllTabs, reopenClosedTab, saveCurrentWork, splitLayout.orientation, splitPath, startNoteLinkPlacement, startTextFieldPlacement, swapSplitPanes, toast, toggleBookView, toggleDrawing, toggleSplit, toggleTask, toggleSplitOrientation, systemDark, applySettings, settings.theme, desktopTheme])
  const paletteActions = useMemo<PaletteAction[]>(() => (paletteOpen ? buildPaletteActions() : NO_PALETTE_ACTIONS), [paletteOpen, buildPaletteActions])

  // ---- Add-ons -------------------------------------------------------------
  // Everything add-ons may touch flows through this bridge. The deps object is
  // rebuilt every render but read through a ref, so the runtime (a module
  // singleton) always sees current state without ever being re-attached.
  const addonsApi = window.fanotes?.addons ?? null
  const addonFetchText = useMemo(() => (addonsApi ? createAddonFetchText(addonsApi) : null), [addonsApi])
  const addonSource = useMemo(() => parseAddonSource(settings.addonSource), [settings.addonSource])
  const buildPaletteActionsRef = useRef(buildPaletteActions)
  buildPaletteActionsRef.current = buildPaletteActions
  // Pen and tablet bindings (desktop): app-level commands, the palette as a source of bindable actions, the runtime.
  const [penDialogOpen, setPenDialogOpen] = useState(false)
  const penAppCommandsRef = useRef<Record<string, () => void>>({})
  penAppCommandsRef.current = {
    'edit.penKeyboard': toggleDrawing,
    'tool.textField': startTextFieldPlacement,
    'tab.next': () => cycleTabs(1),
    'tab.prev': () => cycleTabs(-1),
    'app.palette': () => { setPaletteMode('commands'); setPaletteOpen(true) },
    'app.save': () => { void saveCurrentWork(true) },
    'app.ai': () => openAiActions(),
    'app.search': () => openSearch(),
    'app.shortcuts': () => { setPaletteMode('shortcuts'); setPaletteOpen(true) },
    'app.settings': () => openSettings(),
    'app.sidebar': () => setSidebarVisible((value) => !value),
    'app.snip': () => {
      const capture = window.fanotes.captureWindow
      if (!capture) { toast('Bildschirmfotos sind in dieser Version nicht verfügbar.', 'info'); return }
      void capture().then(async (dataUrl) => {
        const blob = await (await fetch(dataUrl)).blob()
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
        toast('Bildschirmfoto in die Zwischenablage kopiert.', 'success')
      }).catch(() => toast('Das Bildschirmfoto konnte nicht kopiert werden.', 'error'))
    },
  }
  useEffect(() => {
    if (isWeb) return undefined
    const ids = Object.keys(penAppCommandsRef.current)
    const offCommands = registerPenCommands(Object.fromEntries(ids.map((id) => [id, () => penAppCommandsRef.current[id]?.()])))
    const offPalette = registerPenPaletteProvider(() => buildPaletteActionsRef.current().map((action) => ({ id: action.id, label: action.label, group: action.group, run: action.run })))
    onPenCommandUnavailable(() => toast('Diese Aktion ist hier gerade nicht verfügbar.', 'info'))
    const offRuntime = installPenBindingsRuntime(() => ({ tabletButtons: settingsRef.current.tabletButtons, penBindings: settingsRef.current.penBindings }))
    const open = () => setPenDialogOpen(true)
    window.addEventListener('fanotes:open-pen-bindings', open)
    // Which tablet is connected: looked up once the app is idle, and only when a per-tablet profile could use it.
    const timer = window.setTimeout(() => {
      const bindings = settingsRef.current.penBindings
      if (bindings?.device === 'auto' && Object.keys(bindings.profiles).length > 0) void detectConnectedTablet()
    }, 4000)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('fanotes:open-pen-bindings', open)
      offRuntime()
      offPalette()
      offCommands()
      onPenCommandUnavailable(null)
    }
  }, [])
  const addonNoteChangeTimers = useRef(new Map<string, number>())
  const addonDeps: AppAddonDeps = {
    appVersion: APP_VERSION,
    platform: window.fanotes?.platform ?? 'web',
    web: isWeb,
    language: () => getUiLanguage(),
    tree: () => treeRef.current,
    activePath: () => activePathRef.current,
    activeKind: () => {
      const path = activePathRef.current
      if (!path) return 'none'
      if (isPdfNotePath(path)) return 'pdf'
      return drawingOpen ? 'ink' : 'markdown'
    },
    noteContent: (path) => {
      const pending = pendingWrites.current.get(path)
      if (typeof pending === 'string') return pending
      const tab = tabsRef.current.find((candidate) => candidate.path === path)
      return tab ? tab.content : null
    },
    openText: (path) => (tabsRef.current.some((tab) => tab.path === path) ? noteContentFlushed(path) : null),
    updateOpenNote: (path, content) => {
      if (!tabsRef.current.some((tab) => tab.path === path)) return false
      updateContentFor(path, content)
      return true
    },
    readFile: (path) => window.fanotes.readFile(path),
    writeFile: async (path, content, version) => {
      await window.fanotes.writeFile(path, content, { expect: [version] })
      await refreshTree().catch(() => undefined)
    },
    createNote: async (folder, name) => {
      const created = await window.fanotes.createNote(folder, name)
      await refreshTree().catch(() => undefined)
      addonRuntime.emit('note:created', { path: created.relativePath })
      return created.relativePath
    },
    openNote: (path) => openNote(path),
    search: (query) => window.fanotes.search(query),
    createFolder: async (parent, name) => {
      const created = await window.fanotes.createFolder(parent, name)
      await refreshTree().catch(() => undefined)
      return created.relativePath
    },
    renameEntry: async (path, name) => {
      await renameEntry(path, name)
      const parent = parentPath(path)
      return parent ? `${parent}/${name}` : name
    },
    moveEntry: async (path, folder) => {
      await moveEntry(path, folder)
      return folder ? `${folder}/${fileName(path)}` : fileName(path)
    },
    trashEntry: async (path) => {
      await trashEntry(path)
      addonRuntime.emit('note:deleted', { path })
    },
    refreshTree: () => refreshTree(),
    editor: {
      getText: () => editorRef.current?.getText() ?? (activePathRef.current ? (pendingWrites.current.get(activePathRef.current) ?? tabsRef.current.find((tab) => tab.path === activePathRef.current)?.content ?? null) : null),
      getSelection: () => editorRef.current?.getSelection() ?? null,
      insert: (text, where) => editorRef.current?.insertText(text, where) ?? false,
      replaceSelection: (text) => editorRef.current?.replaceSelection(text) ?? false,
      setText: (text) => editorRef.current?.setText(text) ?? false,
      format: (action) => editorRef.current?.format(action as MarkdownFormatAction) ?? false,
    },
    readInk: async (path) => {
      const document = await window.fanotes.readFamdInk(path)
      if (!document) return null
      try {
        return JSON.parse(document.drawingJson)
      } catch {
        return null
      }
    },
    writeInk: async (path, strokes, mode) => {
      const clean = sanitizeAddonStrokes(strokes)
      if (!clean) return false
      // A failed read rejects: only a note without ink (null) starts a new drawing, never a damaged one.
      const current = await window.fanotes.readFamdInk(path)
      const drawingJson = inkDocumentWithStrokes(current?.drawingJson ?? null, clean, mode)
      await window.fanotes.saveDrawing({
        id: current?.id,
        title: current?.title || 'Handschrift',
        drawingJson,
        inkBase: current ? current.inkVersion : '',
        noteRelativePath: path,
      })
      return true
    },
    runRecognition: async (request) => {
      const language = request.language === 'en' || request.language === 'fr' || request.language === 'de' ? request.language : settingsRef.current.recognitionLanguage
      const text = typeof request.text === 'string' ? request.text : ''
      return { text: polishRecognizedText(text, language), language, source: 'lexicon' }
    },
    readCalendar: async () => {
      try {
        const loaded = loadCalendarMarkdown(await window.fanotes.readFile(CALENDAR_NOTE_PATH))
        if (!loaded.ok) throw new Error('Der Kalender konnte nicht gelesen werden.')
        return loaded.document
      } catch (error) {
        if (isMissingNoteError(error)) return emptyCalendarDocument()
        throw error
      }
    },
    writeCalendar: async (document, mayReplace) => {
      const clean = sanitizeCalendarDocument(document)
      let stored = ''
      await rewriteManagedNote(CALENDAR_NOTE_PATH, CALENDAR_NOTE_TITLE, (text) => {
        const held = text === null ? null : loadCalendarMarkdown(text)
        mayReplace(held?.ok ? held.document : text === null ? emptyCalendarDocument() : null)
        stored = serializeCalendarMarkdown(clean, text)
        return stored
      })
      setCalendarReloadToken((value) => value + 1)
      const loaded = loadCalendarMarkdown(stored)
      return loaded.ok ? loaded.document : clean
    },
    readHomework: async () => {
      try {
        const loaded = loadHomeworkMarkdown(await window.fanotes.readFile(HOMEWORK_NOTE_PATH))
        if (!loaded.ok) throw new Error('Die Hausaufgaben konnten nicht gelesen werden.')
        return loaded.document
      } catch (error) {
        if (isMissingNoteError(error)) return { version: 1 as const, tasks: [] }
        throw error
      }
    },
    writeHomework: async (document, mayReplace) => {
      if (!document || typeof document !== 'object') return null
      let stored = ''
      await rewriteManagedNote(HOMEWORK_NOTE_PATH, HOMEWORK_NOTE_TITLE, (text) => {
        const held = text === null ? null : loadHomeworkMarkdown(text)
        mayReplace(held?.ok ? held.document : text === null ? { version: 1 as const, tasks: [] } : null)
        stored = serializeHomeworkMarkdown(document as HomeworkDocument, text)
        return stored
      })
      const loaded = loadHomeworkMarkdown(stored)
      return loaded.ok ? loaded.document : document
    },
    pageStats: (path) => {
      const session = pageStatsRef.current.get(path)
      return session ? snapshotPageStats(session) : null
    },
    settings: () => settingsRef.current,
    writeClipboard: (text) => navigator.clipboard.writeText(text),
    fetch: async (url, init) => {
      if (!addonsApi?.netFetch) throw new Error('Netzwerkzugriff für Add-ons ist in der Web-Version nicht verfügbar.')
      return addonsApi.netFetch(url, init)
    },
    toast: (message, kind) => toast(message, kind),
    confirm: (message, options) => requestConfirm(message, options),
    prompt: (message, options) => new Promise<string | null>((resolve) => {
      setAddonPrompt({
        title: options.title ?? 'Add-on',
        message,
        placeholder: options.placeholder,
        value: options.value,
        multiline: options.multiline,
        resolve: (value) => {
          setAddonPrompt(null)
          resolve(value)
        },
      })
    }),
    openExternal: (url) => window.fanotes.openExternal(url),
    paletteActions: () => buildPaletteActionsRef.current(),
  }
  const addonDepsRef = useRef(addonDeps)
  addonDepsRef.current = addonDeps

  useEffect(() => {
    if (!addonsApi) return
    const live = new Proxy({} as AppAddonDeps, { get: (_target, key) => addonDepsRef.current[key as keyof AppAddonDeps] })
    addonRuntime.attach(createAppAddonBridge(live), createAddonStoragePort(addonsApi))
    // Add-ons never delay startup: they load after the first idle moment.
    let cancelled = false
    const begin = () => {
      if (cancelled) return
      void addonRuntime.start().then(async () => {
        if (cancelled || !settingsRef.current.addonsAutoUpdate || !addonFetchText) return
        if (!addonRuntime.getState().installed.some((record) => record.origin === 'store')) return
        const index = await addonIndexCache.load(parseAddonSource(settingsRef.current.addonSource), addonFetchText)
        const updates = addonRuntime.updatesFor(index)
        let updated = 0
        let held = 0
        for (const update of updates) {
          try {
            await addonRuntime.install(update.entry, addonFetchText, { holdIfAccessGrows: true })
            updated += 1
          } catch (error) {
            if (error instanceof AddonUpdateHeldError) held += 1
            else console.warn(`Add-on ${update.record.id} konnte nicht aktualisiert werden:`, error)
          }
        }
        if (updated && !cancelled) toast(updated === 1 ? 'Ein Add-on wurde aktualisiert.' : `${updated} Add-ons wurden aktualisiert.`, 'info')
        if (held && !cancelled) toast(held === 1 ? 'Ein Add-on-Update braucht neue Berechtigungen und wartet im Add-on-Store auf dich.' : `${held} Add-on-Updates brauchen neue Berechtigungen und warten im Add-on-Store auf dich.`, 'info')
      })
    }
    const useIdle = typeof window.requestIdleCallback === 'function'
    const idle = useIdle ? window.requestIdleCallback(begin, { timeout: 4000 }) : window.setTimeout(begin, 1500)
    return () => {
      cancelled = true
      if (useIdle) window.cancelIdleCallback(idle)
      else window.clearTimeout(idle)
    }
  }, [addonFetchText, addonsApi, toast])

  useEffect(() => {
    if (!activePath) return
    addonRuntime.emit('note:opened', { path: activePath, title: stripExtension(fileName(activePath)), kind: isPdfNotePath(activePath) ? 'pdf' : 'markdown' })
  }, [activePath])

  useEffect(() => {
    addonRuntime.emit('mode:changed', { mode: drawingOpen ? 'ink' : 'keyboard', path: activePath })
  }, [activePath, drawingOpen])

  useEffect(() => {
    addonRuntime.emit('vault:changed', { notes: collectNotePaths(tree).length })
  }, [tree])

  useEffect(() => {
    addonRuntime.emit('settings:changed', safeSettingsView(settings))
  }, [settings])

  const addonNoteChanged = useCallback((path: string, content: string) => {
    if (!addonRuntime.hasSubscribers('note:changed')) return
    const timers = addonNoteChangeTimers.current
    const existing = timers.get(path)
    if (existing) window.clearTimeout(existing)
    timers.set(path, window.setTimeout(() => {
      timers.delete(path)
      addonRuntime.emit('note:changed', { path, length: content.length })
    }, 400))
  }, [])
  addonNoteChangedRef.current = addonNoteChanged

  const openAddonStore = useCallback(() => setAddonStoreOpen(true), [])

  /** Notes for the quick switcher: the whole vault, most recently visited first. */
  const switcherNotes = useMemo(() => {
    const paths = collectNotePaths(tree).filter((path) => isNoteFileName(fileName(path)) || isPdfNotePath(path))
    const recent = [...noteHistory.entries].reverse()
    return { paths, recent }
  }, [noteHistory.entries, tree])

  const recentClosedNotes = useMemo(() => {
    const existing = new Set(collectNotePaths(tree))
    return recentNotePaths(noteHistory.entries, (path) => existing.has(path), 5, activePath)
      .map((path) => ({ path, title: noteTitleFromPath(path) }))
  }, [activePath, noteHistory.entries, tree])

  const quickAccess = useMemo(() => {
    const existing = new Set(collectNotePaths(tree))
    const pinned = pinnedNotes.filter((path) => existing.has(path))
    const pinnedSet = new Set(pinned)
    const recent = recentNotePaths(noteHistory.entries, (path) => existing.has(path) && !pinnedSet.has(path), 5, null)
    const note = (path: string) => ({ path, title: noteTitleFromPath(path) })
    return { pinned: pinned.map(note), recent: recent.map(note), pinnedSet, existing }
  }, [noteHistory.entries, pinnedNotes, tree])

  const rankNotesForPalette = useCallback((query: string, limit: number) => (
    rankSwitcherNotes(switcherNotes.paths, query, switcherNotes.recent, limit)
  ), [switcherNotes])

  const shortcutOverviewActions = useMemo<PaletteAction[]>(() => [
    ...paletteActions.filter((action) => action.shortcut),
    ...EXTRA_SHORTCUTS.map((entry) => ({ id: `extra:${entry.shortcut}`, label: entry.label, shortcut: entry.shortcut, group: entry.group, keywords: entry.keywords, icon: <Keyboard size={15} />, run: () => {} })),
  ].sort((left, right) => left.group.localeCompare(right.group, 'de')), [paletteActions])

  const closePalette = useCallback(() => {
    setPaletteOpen(false)
    setPaletteMode('commands')
  }, [])

  const closeTabMenu = useCallback(() => setTabMenu(null), [])

  // A note dragged from a tab or the tree onto an edge of the editor opens beside the current one.
  const dropNoteIntoSplit = useCallback(async (path: string, zone: SplitDropZone) => {
    const { orientation, first } = splitPlacementForZone(zone)
    const active = activePathRef.current
    const split = splitPathRef.current
    if (!active || /\.story$/iu.test(path)) return
    if (path === active && !split) {
      toast('Ziehe eine andere Notiz an den Rand, um die Ansicht zu teilen.', 'info')
      return
    }
    setSplitLayout((current) => current.orientation === orientation ? current : { ...current, orientation })
    if (path === active || path === split) {
      // A note that is already open moves to the side it was dropped on.
      if ((path === active) !== first) await swapSplitPanes()
      return
    }
    if (!first) {
      await openInSplit(path)
      return
    }
    // Dropped on the left or top edge: the note takes the main pane, the former main pane moves over.
    if (await openNote(path)) setSplitPath(active)
  }, [openInSplit, openNote, swapSplitPanes, toast])

  const noteDragPath = useCallback((transfer: DataTransfer): string | null => {
    const tabPath = transfer.getData(NOTE_TAB_DRAG_TYPE)
    if (tabPath) return tabPath
    const entry = transfer.getData('application/x-fanotes-entry')
    if (!entry) return null
    try {
      const parsed = JSON.parse(entry) as { path?: unknown; kind?: unknown }
      return typeof parsed.path === 'string' && parsed.kind === 'file' ? parsed.path : null
    } catch {
      return null
    }
  }, [])

  const dragIsNote = (transfer: DataTransfer) => transfer.types.includes(NOTE_TAB_DRAG_TYPE) || transfer.types.includes('application/x-fanotes-entry')

  // A sheet wider than its pane would open with its text cut off at the left edge:
  // the second pane starts at a zoom that shows the whole column (unless the note has its own remembered view).
  // A layout effect runs after the pane's own view setup and before the first paint, so the zoom never visibly jumps.
  useLayoutEffect(() => {
    if (!splitPath || !splitTab || splitTab.kind === 'pdf' || isPdfNotePath(splitPath)) return
    const path = splitPath
    const scrollerOf = () => splitContainerRef.current?.querySelector<HTMLElement>('.split-pane .unified-note-view') ?? null
    let interacted = false
    let done = false
    const fit = () => {
      const scroller = scrollerOf()
      if (done || interacted || !scroller || recallPaperViewForWidth(loadPaperViewMemory(), paperViewMemoryKey(`split:${path}`), scroller.clientWidth)) return
      const view = splitPaperViewStore.read()
      if (view.zoom !== 1) { done = true; return }
      const zoom = splitFitZoom(scroller.clientWidth)
      if (zoom < 1) {
        splitPaperViewStore.write({ ...view, zoom })
        done = true
      }
    }
    fit()
    // Fallback only: if the pane was not measurable yet. It never fires after the user touched the pane.
    const scroller = scrollerOf()
    const markInteracted = () => { interacted = true }
    const events = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const
    events.forEach((name) => scroller?.addEventListener(name, markInteracted, { capture: true, passive: true }))
    const observer = scroller && typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
    if (scroller) observer?.observe(scroller)
    const stop = window.setTimeout(() => { done = true }, 1500)
    return () => {
      done = true
      window.clearTimeout(stop)
      observer?.disconnect()
      events.forEach((name) => scroller?.removeEventListener(name, markInteracted, { capture: true }))
    }
  }, [splitPath && noteName(splitPath), splitPaperViewStore])

  // Divider drag of the split view; pointer capture keeps it smooth over iframes and canvases.
  const beginSplitDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const container = splitContainerRef.current
    if (!container || event.button !== 0) return
    event.preventDefault()
    const divider = event.currentTarget
    divider.setPointerCapture(event.pointerId)
    setSplitDragging(true)
    const orientation = splitLayout.orientation
    // The drag moves the grid track directly, once per frame. React state (and so a
    // re-render of both panes, the tab bar and a storage write) follows once on release.
    let latest = splitLayout.ratio
    let frame = 0
    const apply = () => {
      frame = 0
      const size = orientation === 'columns' ? container.clientWidth : container.clientHeight
      const dpr = window.devicePixelRatio || 1
      const track = snapToDevicePixels(SPLIT_DIVIDER_PX, dpr)
      container.style.setProperty('--split-first', `${splitFirstPaneSize(size, track, latest, dpr)}px`)
      divider.setAttribute('aria-valuenow', String(Math.round(latest * 100)))
    }
    const move = (moveEvent: PointerEvent) => {
      const rect = container.getBoundingClientRect()
      latest = splitRatioFromPointer(rect, { x: moveEvent.clientX, y: moveEvent.clientY }, orientation)
      if (!frame) frame = window.requestAnimationFrame(apply)
    }
    const finish = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      if (frame) window.cancelAnimationFrame(frame)
      apply()
      setSplitLayout((current) => current.ratio === latest ? current : { ...current, ratio: latest })
      setSplitDragging(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }, [splitLayout.orientation, splitLayout.ratio])

  const splitDividerKey = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    const horizontal = splitLayout.orientation === 'columns'
    const shrink = horizontal ? 'ArrowLeft' : 'ArrowUp'
    const grow = horizontal ? 'ArrowRight' : 'ArrowDown'
    if (event.key === shrink || event.key === grow) {
      event.preventDefault()
      setSplitLayout((current) => ({ ...current, ratio: nudgeSplitRatio(current.ratio, event.key === shrink ? -1 : 1) }))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setSplitLayout((current) => ({ ...current, ratio: clampSplitRatio(event.key === 'Home' ? 0 : 1) }))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      setSplitLayout((current) => ({ ...current, ratio: DEFAULT_SPLIT_LAYOUT.ratio }))
    }
  }, [splitLayout.orientation])

  const loadSplitInk = useMemo(() => {
    if (!splitTab || splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path)) return null
    // The saved text carries the ink marker; keystrokes in the pane must not re-read the page.
    const { path, savedContent } = splitTab
    // `splitInkSeq`: another device changed the page, also when the text is the same.
    return (fresh = false) => readSplitInk(path, savedContent, fresh || splitInkSeq > 0)
  }, [readSplitInk, splitInkSeq, splitTab?.path, splitTab?.kind, splitTab?.savedContent])
  const splitInkRead = splitTab ? splitInkReadsRef.current.get(splitTab.path) : undefined
  const splitInkInitial = splitTab && splitInkRead?.content === splitTab.savedContent && Date.now() - splitInkRead.at <= PREPARED_INK_TTL_MS
    ? splitInkRead.document
    : undefined

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      // AltGr (Ctrl+Alt on Windows) types a character; it is never a shortcut.
      const mod = isPrimaryModifier(event)
      // Letters match the physical key on non-Latin layouts (Russian, Greek), where event.key is not a-z.
      const letterKey = shortcutLetter(event)
      // Behind a dialog (the palette switches its own modes), or in a plain text field, these shortcuts must not act on the note underneath.
      if (mod && !event.altKey && (event.key === 'Tab' || event.key === ',' || letterKey === 'n' || letterKey === 'o' || letterKey === 'p' || letterKey === 'd')) {
        const behindDialog = isModalOpen() && !document.querySelector('.palette-backdrop')
        if (behindDialog || (!event.shiftKey && (letterKey === 'd' || letterKey === 'n') && isPlainTextField(event.target))) {
          if (event.key === 'Tab') event.preventDefault()
          return
        }
      }
      if (whatsNewOpenRef.current && mod && letterKey !== 'q') return
      // The export dialog is pinned to its note: no tab or history switch while it is open.
      if (mod && event.key === 'Tab') { event.preventDefault(); if (!exportOpenRef.current) cycleTabs(event.shiftKey ? -1 : 1); return }
      if (event.altKey && !mod && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        // Already used, such as a PDF going back to the page a jump started on.
        if (event.defaultPrevented) return
        const target = event.target as HTMLElement | null
        // Alt+←/→ inside a text field is word navigation on macOS; the history takes it everywhere else.
        if (target?.closest('textarea, input, [contenteditable="true"], .cm-editor') && window.fanotes.platform === 'darwin') return
        event.preventDefault()
        if (!exportOpenRef.current) void navigateHistory(event.key === 'ArrowLeft' ? -1 : 1)
        return
      }
      if (mod && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key) && !isModalOpen()) {
        event.preventDefault()
        openTabByDigit(Number(event.key))
        return
      }
      if (mod && event.shiftKey && letterKey === 't') {
        event.preventDefault()
        void reopenClosedTab()
        return
      }
      if (mod && event.shiftKey && !event.altKey && letterKey === 'o') {
        event.preventDefault()
        if (!isModalOpen()) popOutActiveRef.current()
        return
      }
      if (mod && !event.shiftKey && letterKey === 'o') {
        event.preventDefault()
        setPaletteMode('notes')
        setPaletteOpen(true)
        return
      }
      if (mod && !event.altKey && (event.key === '\\' || event.code === 'Backslash' || event.code === 'IntlBackslash')) {
        event.preventDefault()
        if (event.shiftKey) void swapSplitPanes()
        else toggleSplit()
        return
      }
      // Closing tabs never acts behind an open dialog or from a field inside one.
      if (mod && letterKey === 'w' && !event.altKey && isModalOpen()) return
      if (mod && event.shiftKey && !event.altKey && letterKey === 'w') {
        event.preventDefault()
        void closeAllTabs()
        return
      }
      if (mod && !event.shiftKey && letterKey === 'w') {
        event.preventDefault()
        const active = activePathRef.current
        if (!active) return
        if (tabsRef.current.find((tab) => tab.path === active)?.pinned) {
          toast('Diese Notiz ist angeheftet. Löse sie zuerst über das Tab-Menü.', 'info')
          return
        }
        void closeTab(active)
        return
      }
      if (mod && !event.shiftKey && letterKey === 's' && !event.defaultPrevented) {
        event.preventDefault()
        void saveCurrentWork()
        return
      }
      if (mod && letterKey === 'p') { event.preventDefault(); setPaletteMode('commands'); setPaletteOpen(true) }
      if (mod && event.shiftKey && letterKey === 'f') { event.preventDefault(); openSearch() }
      if (mod && event.shiftKey && !event.altKey && event.code === 'Digit8' && !isModalOpen()) { event.preventDefault(); toggleFormattingMarks() }
      if (mod && event.shiftKey && letterKey === 'a') { event.preventDefault(); openAiActions() }
      if (mod && event.shiftKey && letterKey === 'g') { event.preventDefault(); openGlyphenWerk() }
      if (mod && event.shiftKey && !event.altKey && letterKey === 'b') { event.preventDefault(); openWorkRequestsOrBugReport() }
      if (mod && event.shiftKey && letterKey === 'i') { event.preventDefault(); openWorksheetImport() }
      if (mod && !event.shiftKey && letterKey === 'n') { event.preventDefault(); void createNote() }
      if (mod && event.shiftKey && !event.altKey && letterKey === 'n') { event.preventDefault(); setQuickCaptureOpen(true) }
      if (mod && event.key === ',') { event.preventDefault(); openSettings() }
      if (mod && !event.shiftKey && !event.altKey && letterKey === 'z' && !event.defaultPrevented && trashUndoRef.current && !drawingOpenRef.current && !isModalOpen() && !window.document.querySelector('section.cal')) {
        const target = event.target as HTMLElement | null
        // Editors, text fields, the ink canvas and the calendar (own undo history) keep their own undo; only a neutral focus restores the trash.
        if (!isTextEntryTarget(target) && !target?.closest('canvas, .lw-drawing-board, .worksheet-textbox, .note-text-field')) {
          event.preventDefault()
          trashUndoRef.current.run()
          return
        }
      }
      if (mod && !event.altKey && (letterKey === 'z' || letterKey === 'y') && !event.defaultPrevented && !drawingOpenRef.current && !isModalOpen()) {
        const target = event.target instanceof Element ? event.target : null
        // Same places as above: whoever has the keyboard keeps its own undo.
        if (unifiedPaperRef.current?.getClientRects().length && !isTextEntryTarget(target) && !target?.closest('canvas, .lw-drawing-board, .worksheet-textbox, .note-text-field, .worksheet-page') && boxStep(letterKey === 'y' || event.shiftKey ? 'redo' : 'undo', 'page')) {
          event.preventDefault()
          return
        }
      }
      if (mod && !event.altKey && event.key === '/' && !event.defaultPrevented) { event.preventDefault(); setPaletteMode('shortcuts'); setPaletteOpen(true) }
      if (mod && event.shiftKey && !event.altKey && letterKey === 'x') { event.preventDefault(); if (!exportOpenRef.current && !isModalOpen()) openExportDialog() }
      if (mod && event.shiftKey && !event.altKey && letterKey === 'd') {
        const target = event.target as HTMLElement | null
        if (target?.closest('textarea, input, [contenteditable="true"]') && !target.closest('.cm-editor, .markdown-editor')) return
        event.preventDefault()
        insertStamp(false)
        return
      }
      if (event.altKey && event.shiftKey && !mod && event.code === 'KeyT') {
        const target = event.target as HTMLElement | null
        if (target?.closest('input, textarea, select')) return
        event.preventDefault()
        startTextFieldPlacement()
        return
      }
      if (event.altKey && event.shiftKey && !mod && event.code === 'KeyD') {
        const target = event.target as HTMLElement | null
        if (target?.closest('input, textarea, select')) return
        event.preventDefault()
        const path = activePathRef.current
        if (path) void duplicateNote(path)
        else toast('Öffne zuerst eine Notiz.', 'info')
        return
      }
      if (mod && !event.shiftKey && letterKey === 'd' && !event.defaultPrevented) { event.preventDefault(); toggleDrawing() }
      if (mod && letterKey === 'q') { event.preventDefault(); window.fanotes.requestClose() }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedNoteLinkId) {
        const target = event.target as HTMLElement | null
        if (target?.closest('textarea, input, [contenteditable="true"], .cm-editor, .markdown-editor, .worksheet-textbox, .note-text-field')) return
        event.preventDefault()
        void removeSelectedNoteLink()
        return
      }
      if (event.key === 'Escape') {
        if (textFieldPlacing) setTextFieldPlacing(false)
        else if (noteLinkPlacing) setNoteLinkPlacing(false)
        else if (selectedNoteLinkId) setSelectedNoteLinkId(null)
        else if (worksheetImportOpen) setWorksheetImportOpen(false)
        else if (paletteOpen) setPaletteOpen(false)
        else if (searchOpen) closeSearch()
        else if (settingsOpen) setSettingsOpen(false)
        else if (lmStudioOpen) setLmStudioOpen(false)
        else if (kantiOpen) setKantiOpen(false)
        else if (studyOpen) setStudyOpen(false)
        // A dialog above the page answers Escape itself: the page and pen mode under it stay.
        else if (event.defaultPrevented || window.document.querySelector('[aria-modal="true"]')) return
        else if (htmlActivePath) setHtmlActivePath(null)
        else if (calendarOpen) setCalendarOpen(false)
        else if (homeworkOpen) setHomeworkOpen(false)
        else if (overviewOpen) setOverviewOpen(false)
        else if (glyphenWerkOpen) setGlyphenWerkOpen(false)
        else if (drawingOpenRef.current) {
          // A panel or tool of pen mode closes first; the board may have done that already.
          if (!event.defaultPrevented && !drawingBoardRef.current?.closeTopPanel()) closeDrawing()
        }
        else if (toolbarFullscreen) setToolbarFullscreenMode(false)
      }
    }
    // Mouse back/forward buttons walk the note history like a browser.
    const mouseNav = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      if (!exportOpenRef.current) void navigateHistory(event.button === 3 ? -1 : 1)
    }
    window.addEventListener('keydown', handler)
    window.addEventListener('mouseup', mouseNav)
    return () => {
      window.removeEventListener('keydown', handler)
      window.removeEventListener('mouseup', mouseNav)
    }
  }, [calendarOpen, kantiOpen, studyOpen, htmlActivePath, closeAllTabs, closeDrawing, closeSearch, closeTab, createNote, cycleTabs, duplicateNote, toolbarFullscreen, setToolbarFullscreenMode, glyphenWerkOpen, homeworkOpen, insertStamp, lmStudioOpen, navigateHistory, noteLinkPlacing, openExportDialog, openGlyphenWerk, openAiActions, openSearch, openSettings, openTabByDigit, openWorkRequestsOrBugReport, openWorksheetImport, overviewOpen, paletteOpen, removeSelectedNoteLink, reopenClosedTab, saveCurrentWork, searchOpen, selectedNoteLinkId, settingsOpen, startTextFieldPlacement, swapSplitPanes, textFieldPlacing, toast, toggleDrawing, toggleFormattingMarks, toggleSplit, boxStep, worksheetImportOpen])

  useEffect(() => {
    const placeImage = (data: DataTransfer | null, event: Event, failure: string, at?: { x: number; y: number }) => {
      const file = clipboardImageFile(data)
      if (!file) return
      event.preventDefault()
      event.stopPropagation()
      // Read now: the box may be left while the picture is read.
      const besideBox = at ? undefined : textBoxOfEvent(event)
      void importImageBytes(file, at, besideBox).catch((error) => toast(error instanceof Error ? error.message : failure, 'error'))
    }
    // A dialog or a plain text field gets its own paste; the picture import only serves the note itself.
    const takePdf = (data: DataTransfer | null, event: Event, at?: { x: number; y: number }) => {
      if (isWeb || !activePathRef.current) return false
      const pdf = clipboardPdfFile(data)
      if (!pdf) return false
      event.preventDefault()
      event.stopPropagation()
      void pdf.arrayBuffer()
        .then((buffer) => startInsertPdfRef.current?.({ name: pdf.name || 'PDF.pdf', bytes: new Uint8Array(buffer) }, at))
        .catch(() => toast('Das PDF konnte nicht gelesen werden.', 'error'))
      return true
    }
    // A copied or dropped web page file: imported as a copy beside the open note (or the vault root), then opened.
    const takeHtmlFiles = (data: DataTransfer | null, event: Event) => {
      const pages = [...(data?.files ?? [])].filter((file) => /\.html?$/iu.test(file.name))
      if (!pages.length || !window.fanotes.htmlFile || !window.fanotes.importDroppedFile) return false
      // Pictures, PDFs and other files in the same drop carry on to the normal handlers below.
      const hasOthers = [...(data?.files ?? [])].length > pages.length
      event.preventDefault()
      if (!hasOthers) event.stopPropagation()
      const active = activePathRef.current
      void importDroppedFilesRef.current(pages, active && !active.startsWith('external:') && active.includes('/') ? active.slice(0, active.lastIndexOf('/')) : '')
      return !hasOthers
    }
    const onPaste = (event: ClipboardEvent) => {
      if (isModalOpen() || isPlainTextField(event.target)) return
      // Copied handwriting: the pen's page takes it.
      if (event.clipboardData?.types.includes(INK_CLIP_TYPE)) return
      if (takeHtmlFiles(event.clipboardData, event)) return
      // A copied PDF file: its pages go into the open note.
      if (takePdf(event.clipboardData, event)) return
      const asked = Date.now() - pictureMenuPasteRef.current < 3000
      pictureMenuPasteRef.current = 0
      // A PDF page takes only pictures: say so instead of doing nothing.
      if (pdfActiveRef.current && !clipboardImageFile(event.clipboardData) && (asked || !(event.target instanceof Element && event.target.closest('.cm-editor, .note-text-field')))) {
        toast('In der Zwischenablage ist kein Bild.', 'info')
        return
      }
      placeImage(event.clipboardData, event, 'Bild konnte nicht eingefügt werden.')
    }
    const inTree = (event: Event) => event.target instanceof Element && Boolean(event.target.closest('.file-tree'))
    const onDrop = (event: DragEvent) => {
      // The tree turns dropped pictures into notes itself.
      if (inTree(event)) return
      // A note dragged from the tree into an open note becomes a wiki link at the drop point.
      const raw = event.dataTransfer?.getData(FANOTES_DRAG_TYPE)
      if (raw && event.target instanceof Element && event.target.closest('.cm-editor')) {
        let links: string[] = []
        try { links = (JSON.parse(raw) as { links?: unknown }).links as string[] ?? [] } catch { links = [] }
        links = links.filter((link) => typeof link === 'string' && (isNoteFileName(fileName(link)) || isPdfNotePath(link)))
        event.preventDefault()
        event.stopPropagation()
        if (!links.length) return
        const text = links.map(wikiLinkForNote).join(' ')
        const done = (editorRef.current?.insertTextAtPoint(text, event.clientX, event.clientY) ?? false) || (splitEditorRef.current?.insertTextAtPoint(text, event.clientX, event.clientY) ?? false)
        if (!done) toast('Der Link konnte nicht eingefügt werden.', 'error')
        return
      }
      if (isModalOpen()) return
      if (takeHtmlFiles(event.dataTransfer, event)) return
      // .fanote and Markdown files dropped on the window (not on the tree, which imports them): each opens in its own tab.
      // Other files in the same drop carry on to the handlers below, so that nothing is dropped silently.
      const dropped = [...(event.dataTransfer?.files ?? [])]
      const droppedFanotes = dropped.filter((file) => /\.(?:fanote|md|markdown)$/iu.test(file.name))
      if (droppedFanotes.length && window.fanotes.openFanoteFiles) {
        event.preventDefault()
        if (dropped.length === droppedFanotes.length) event.stopPropagation()
        // One note file on the page of the open note: insert it there or open it.
        if (dropped.length === 1 && /\.fanote$/iu.test(dropped[0].name) && event.target instanceof Element && event.target.closest('.unified-note-view') === unifiedPaperRef.current?.closest('.unified-note-view') && noteInsertRef.current.drop(dropped[0])) return
        void window.fanotes.openFanoteFiles(droppedFanotes).catch(() => toast('Die Notizen konnten nicht geöffnet werden.', 'error'))
        if (dropped.length === droppedFanotes.length) return
      }
      if (takePdf(event.dataTransfer, event, { x: event.clientX, y: event.clientY })) return
      if (event.dataTransfer?.files?.length && !clipboardImageFile(event.dataTransfer)) {
        // Not a picture: the drop must not navigate the window, and the tree is the place that imports files.
        event.preventDefault()
        event.stopPropagation()
        toast('Zum Importieren zieh die Datei in den Dateibaum.', 'info')
        return
      }
      placeImage(event.dataTransfer, event, 'Bild konnte nicht abgelegt werden.', { x: event.clientX, y: event.clientY })
    }
    const onDragOver = (event: DragEvent) => {
      const types = [...(event.dataTransfer?.types ?? [])]
      if (types.includes('Files')) {
        if (inTree(event)) { event.preventDefault(); return }
        // Only pictures can land in the note: show the no-drop cursor for everything else.
        const items = [...(event.dataTransfer?.items ?? [])].filter((item) => item.kind === 'file')
        // A Markdown or .fanote file (the system often gives no type for it) opens in its own tab.
        if (items.length > 0 && !items.some((item) => item.type.startsWith('image/') || (item.type === 'text/html' && !isWeb) || (item.type === 'application/pdf' && !isWeb && activePathRef.current) || (!isWeb && (item.type === '' || /markdown/u.test(item.type))))) {
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
          event.preventDefault()
          return
        }
        event.preventDefault()
      }
      else if (types.includes(FANOTES_DRAG_TYPE) && event.target instanceof Element && event.target.closest('.cm-editor')) event.preventDefault()
    }
    window.addEventListener('paste', onPaste, true)
    window.addEventListener('drop', onDrop, true)
    window.addEventListener('dragover', onDragOver)
    return () => {
      window.removeEventListener('paste', onPaste, true)
      window.removeEventListener('drop', onDrop, true)
      window.removeEventListener('dragover', onDragOver)
    }
  }, [importImageBytes, isWeb, toast])

  const theme = effectiveTheme(settings, systemDark, desktopTheme)
  const desktopVars = theme === 'hyprland' ? desktopTheme?.vars ?? null : null
  // The settings object is a new one after every note switch (the last open note is part of it): the same colours keep
  // the same object, so the effect below does not take every variable off <body> and set it again (FN-10).
  const cssVars = useSameContent(useMemo(() => appCssVars(settings, theme, desktopVars, sidebarVisible), [settings, sidebarVisible, theme, desktopVars]))

  // Remembered for public/boot-theme.js so the next start paints the right background before React mounts.
  useEffect(() => {
    try { localStorage.setItem('fanotes.theme', settings.theme) } catch { /* private mode */ }
  }, [settings.theme])

  // The reduce-motion setting zeroes the shared motion tokens on <html>, which also covers portaled overlays.
  useEffect(() => {
    document.documentElement.classList.toggle('motion-off', settings.reduceMotion)
    return () => document.documentElement.classList.remove('motion-off')
  }, [settings.reduceMotion])

  // Portaled popovers, menus and dialogs render under document.body, outside .app-shell,
  // so mirror the theme class and tokens there to keep them themed.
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
    return () => {
      body.classList.remove(themeClass)
      for (const name of names) body.style.removeProperty(name)
      document.documentElement.style.colorScheme = ''
    }
  }, [theme, cssVars])

  // The file tree is memoised: with the same functions and lists it is drawn again only when the tree itself changes.
  const localOnlyPaths = useMemo(() => syncPrefixesFromSetting(settings.syncExcludedFolders), [settings.syncExcludedFolders])
  const bookFolderPaths = useMemo(() => subjectBooks.map((book) => book.subjectPath), [subjectBooks])
  const treePinnedPaths = useMemo(() => new Set(pinnedNotes), [pinnedNotes])
  const treeHandlers = useStableHandlers({
    onToolbarForFolder: toolbarProfiles.available ? (folder) => setToolbarDialog({ kind: 'folder', folder }) : undefined,
    onOpen: openNoteFromSidebar,
    onError: (message: string) => toast(message, 'error'),
    onKeepOpen: keepTabOpen,
    onOpenInSplit: openInSplit,
    onPopOut: popouts.available ? popouts.popOut : undefined,
    onCreateNote: (parent) => createNote(parent, true),
    onCreateFolder: (parent) => createFolder(parent, true),
    onImportPdf: importFiles,
    onCreateStory: settings.storiesEnabled ? (parent) => void createStory(parent) : undefined,
    onImportStory: settings.storiesEnabled && window.fanotes?.storyCreate ? (parent) => setStoryImportParent(parent ?? '') : undefined,
    onAttachBook: attachBookToSubject,
    onDetachBook: detachBookFromSubject,
    onToggleLocalOnly: (folder) => applySettings({ ...settingsRef.current, syncExcludedFolders: toggleSyncPrefix(settingsRef.current.syncExcludedFolders, folder) }),
    onSetFolderColor: setFolderColor,
    onSetFileColor: window.fanotes?.setFileColor ? setFileColor : undefined,
    onEditFolderPath: openFolderPath,
    onRename: renameEntry,
    onNewNoteNaming: () => { if (!drawingOpenRef.current) holdTypingForNewNote() },
    onNewNoteNamed: writeInNewNote,
    onMove: moveEntry,
    onMoveMany: moveEntries,
    onTrash: trashEntry,
    onTrashMany: trashEntries,
    onSetFolderPins: window.fanotes?.sync ? pinStore.set : undefined,
    onTogglePin: isDesktopShell ? togglePinnedNote : undefined,
    onDropFiles: window.fanotes?.importDroppedFile ? importDroppedFiles : undefined,
    onOfficeReconvert: window.fanotes?.importOfficeDocument ? (path) => void reconvertOffice(path) : undefined,
    onOfficeShowPdf: window.fanotes?.importOfficeDocument ? (path) => void showOfficePdf(path) : undefined,
    onDuplicate: (path) => void duplicateNote(path),
    onMoveTo: openMoveTo,
    onExportLegacy: window.fanotes?.fanoteConvert ? (archivePath) => void exportNoteLegacy(archivePath).then((result) => { if (result.message) toast(result.message, 'error'); else if (!result.canceled) toast(`Alte Dateien exportiert: ${result.directory}`, 'success') }) : undefined,
    onDuplicateFolder: window.fanotes?.duplicateFolder ? (path) => void duplicateFolder(path) : undefined,
    onExportFolder: isWeb ? undefined : exportFolderZip,
    onCopyWikiLink: copyWikiLink,
    onCopyPath: (path) => { void copyPlainText(path, 'Pfad kopiert.') },
    onShowContents: isWeb || !window.fanotes?.showFanoteContents ? undefined : (path) => { void window.fanotes.showFanoteContents?.(path).catch((error) => toast(error instanceof Error ? error.message : 'Der Inhalt der Notiz ließ sich nicht anzeigen.', 'error')) },
    onShare: shareVaultEntry,
    onShareWithUser: syncApi && window.fanotes?.platform !== 'web' && window.fanotes?.platform !== 'browser-preview' ? openShareWithUser : undefined,
    confirmTrash: (message) => requestConfirm(message, { title: 'In den Papierkorb', confirmLabel: 'Verschieben' }),
  } satisfies Partial<FileTreeProps>)

  if (fatalError) return <div className="fatal-screen"><section className="fatal-card" role="alert"><div className="startup-mark is-error"><CircleAlert size={22} /></div><h1>FaNotes konnte nicht starten</h1><p>Deine Daten wurden nicht verändert. Prüfe den Vault und versuche es erneut.</p><FatalDetails raw={fatalError} /><button className="primary-button" type="button" onClick={() => window.location.reload()}>Erneut versuchen</button></section></div>
  if (!bootstrap) return <div className="fatal-screen startup-screen"><section className="fatal-card startup-card" aria-live="polite"><div className="startup-mark"><PenLine size={22} /></div><h1>FaNotes öffnet deinen Schreibtisch</h1><p>Deine letzte Notiz erscheint gleich. Handschrift und weitere Werkzeuge werden danach im Hintergrund bereitgestellt.</p><div className="startup-progress" aria-hidden="true"><span /></div><small><LoaderCircle className="spin" size={12} /> Lokal und privat</small></section></div>
  if (popoutBookPath) {
    if (!currentBook) {
      return (
        <div className="subject-book-popout-root">
          <div className="subject-book-loading"><LoaderCircle className="spin" size={18} /> Buchseite wird geladen …</div>
        </div>
      )
    }
    return (
      <div className="subject-book-popout-root">
        <Suspense fallback={<div className="subject-book-loading"><LoaderCircle className="spin" size={18} /> Buch wird geladen …</div>}>
          <SubjectBookPane book={currentBook} settings={settings} ink={bookInk} inkRef={bookInkRef} popout onPageChange={handleBookPage} />
        </Suspense>
      </div>
    )
  }
  if (bootstrap.onboardingRequired) return (
    <div className={`app-shell first-run-shell theme-${theme}${theme === 'hyprland' && desktopTheme && !desktopTheme.dark ? ' theme-hyprland-light' : ''} background-${settings.workspaceBackground} ${settings.reduceMotion ? 'no-motion' : ''}`} style={cssVars}>
      {snowLayerActive(theme) ? <SnowLayer reduceMotion={settings.reduceMotion} /> : null}
      {sanitizeCustomCss(settings.customCss) && <style>{sanitizeCustomCss(settings.customCss)}</style>}
      <Suspense fallback={<div className="fatal-screen"><section className="fatal-card"><LoaderCircle className="spin" color="var(--accent)" /><h1>Fächerauswahl wird geladen …</h1></section></div>}>
        <FirstRunOnboarding subjects={bootstrap.starterSubjects} onComplete={completeOnboarding} />
      </Suspense>
    </div>
  )
  const editorToolbarVisible = !calendarOpen && !kantiOpen && !homeworkOpen && !overviewOpen && !glyphenWerkOpen && !studyOpen && !htmlActivePath
  const sideToolbar = editorToolbarVisible && settings.toolbarPosition === 'side'

  return (
    <ToolbarLayoutProvider value={toolbarLayoutValue}>
    <div className={`app-shell theme-${theme}${theme === 'hyprland' && desktopTheme && !desktopTheme.dark ? ' theme-hyprland-light' : ''} background-${settings.workspaceBackground} ${toolbarFullscreen ? 'toolbar-fullscreen' : ''} ${settings.compactMode ? 'compact' : ''} ${settings.reduceMotion ? 'no-motion' : ''} ${settings.glassEffects ? 'with-glass' : 'no-glass'}`} style={cssVars}>
      {snowLayerActive(theme) ? <SnowLayer reduceMotion={settings.reduceMotion} /> : null}
      {sanitizeCustomCss(settings.customCss) && <style>{sanitizeCustomCss(settings.customCss)}</style>}
      <nav className="ribbon" aria-label="Hauptnavigation">
        <button type="button" title={sidebarVisible ? 'Seitenleiste einklappen' : 'Seitenleiste einblenden'} aria-label={sidebarVisible ? 'Seitenleiste einklappen' : 'Seitenleiste einblenden'} onClick={() => setSidebarVisible((value) => !value)}>{sidebarVisible ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}</button>
        <button type="button" className={!searchOpen && !overviewOpen && !homeworkOpen && !calendarOpen && !kantiOpen && !studyOpen && !lmStudioOpen && !glyphenWerkOpen ? 'active' : ''} title="Dateien" data-tooltip="Notizen" aria-label="Notizen" onClick={showFiles}><Files size={14} /><span className="ribbon-label">Notizen</span></button>
        <button type="button" className={searchOpen ? 'active' : ''} title="Im Vault suchen (Strg+Umschalt+F)" data-tooltip="Suchen · Strg+Umschalt+F" aria-label="Im gesamten Vault suchen" onClick={() => { openSearch(); setSidebarVisible(true) }}><Search size={14} /><span className="ribbon-label">Suchen</span></button>
        <button type="button" className={homeworkOpen ? 'active' : ''} title="Hausaufgaben & Termine" data-tooltip="Aufgaben" aria-label="Aufgaben: Hausaufgaben und Termine öffnen" onClick={openHomework}><ClipboardList size={14} /><span className="ribbon-label">Aufgaben</span></button>
        <button type="button" className={calendarOpen ? 'active' : ''} title="Kalender" data-tooltip="Kalender" aria-label="Kalender öffnen" onClick={openCalendar}><CalendarDays size={14} /><span className="ribbon-label">Kalender</span></button>
        {schoolState.linked && <button type="button" className={kantiOpen ? 'active' : ''} title="Kanti+" data-tooltip="Kanti+" aria-label="Kanti+ öffnen" onClick={() => openKanti()}><GraduationCap size={14} /><span className="ribbon-label">Kanti+</span></button>}
        <div className="ribbon-spacer" />
        <button
          type="button"
          className={sidebarToolsOpen ? 'active' : ''}
          title={sidebarToolsOpen ? 'Zusätzliche Werkzeuge einklappen' : 'Zusätzliche Werkzeuge ausklappen'}
          data-tooltip={sidebarToolsOpen ? 'Weniger' : 'Weitere Werkzeuge'}
          aria-label={sidebarToolsOpen ? 'Zusätzliche Werkzeuge einklappen' : 'Zusätzliche Werkzeuge ausklappen'}
          aria-expanded={sidebarToolsOpen}
          onClick={() => setSidebarToolsOpen((open) => !open)}
        >
          <MoreVertical size={14} /><span className="ribbon-label">Werkzeuge</span>
        </button>
        {sidebarToolsOpen && (
          <div className="ribbon-extras" role="group" aria-label="Weitere Werkzeuge">
            <button type="button" className={overviewOpen ? 'active' : ''} title="Übersicht" data-tooltip="Übersicht" aria-label="Übersicht öffnen" onClick={openOverview}><Network size={14} /><span className="ribbon-label">Übersicht</span></button>
            <button type="button" className={glyphenWerkOpen ? 'active' : ''} title="GlyphenWerk" data-tooltip="GlyphenWerk" aria-label="GlyphenWerk öffnen" onClick={openGlyphenWerk}><Database size={14} /><span className="ribbon-label">GlyphenWerk</span></button>
            <button type="button" title="Befehlspalette (Strg+P)" data-tooltip="Befehle · Strg+P" aria-label="Befehle: Befehlspalette öffnen" onClick={() => setPaletteOpen(true)}><Command size={14} /><span className="ribbon-label">Befehle</span></button>
          </div>
        )}
        <div className="ribbon-status">
          {updateState.status === 'downloaded' && <button type="button" className="update-ready-button" title={`FaNotes ${updateState.latestVersion} installieren und neu starten`} onClick={() => void installUpdate()}><ShieldCheck size={12} /> Update bereit</button>}
          {updateState.status === 'downloading' && <span title={updateState.totalBytes > 0 ? `Update ${updateState.latestVersion ?? ''}: ${Math.round(updateState.downloadedBytes / 1048576)} von ${Math.round(updateState.totalBytes / 1048576)} MB` : undefined}><LoaderCircle className="spin" size={12} /> Update {Math.round(updateState.progress * 100)} %</span>}
          {updateState.status === 'error' && updateState.failedPhase === 'download' && <button type="button" className="update-ready-button is-failed" title="Update-Download fehlgeschlagen. Details und erneut versuchen" onClick={() => openSettings('updates', 'settings-update-automation')}><CircleAlert size={12} /> Update fehlgeschlagen</button>}
          {addonState.statusItems.map((item) => item.clickable ? <button key={`${item.addonId}/${item.id}`} type="button" className="addon-status-item" title={item.title ?? undefined} data-i18n-ignore onClick={() => addonRuntime.clickStatusItem(item.addonId, item.id)}>{item.text}</button> : <span key={`${item.addonId}/${item.id}`} className="addon-status-item" title={item.title ?? undefined} data-i18n-ignore>{item.text}</span>)}
          {addonState.panels.length > 0 && !addonState.dockOpen && <button type="button" className="addon-status-item addon-status-item--dock" title="Add-on-Panels einblenden" onClick={() => addonRuntime.setDockOpen(true)}><Puzzle size={12} /> {addonState.panels.length}</button>}
          {syncApi && syncState.account && <button type="button" className={`sync-status-item is-${syncState.status} ${syncNeedsAttention ? 'is-alert' : 'is-calm'}`} title={syncState.status === 'offline' ? 'Offline: Keine Verbindung zum Sync-Server. Deine Änderungen bleiben auf diesem Gerät und werden automatisch übertragen, sobald die Verbindung wieder steht. Klicken, um es jetzt erneut zu versuchen.' : syncState.status === 'error' ? `Sync-Fehler${syncState.error ? `: ${syncState.error}` : ''}. Klicken, um es erneut zu versuchen; Details in den Sync-Einstellungen.` : `Sync · ${syncState.account.email} · ${syncStatusLabel(syncState)}${syncState.error ? ` · ${syncState.error}` : ''}`} aria-live="polite" onClick={() => { if (syncState.status === 'offline' || syncState.status === 'error') void syncEngine.syncNow('manual'); else openSettings(syncState.openConflicts > 0 ? 'conflicts' : 'sync') }}>{syncState.status === 'offline' ? <CloudOff size={12} /> : syncState.status === 'error' || syncState.failed.length > 0 ? <CircleAlert size={12} /> : syncState.status === 'paused' ? <Clock size={12} /> : <Cloud size={12} />}{syncNeedsAttention && <>{syncState.status === 'syncing' ? 'Sync …' : syncState.status === 'stopping' ? 'Sync angehalten …' : syncState.status === 'offline' ? 'Offline' : syncState.status === 'error' ? 'Sync-Fehler' : syncState.status === 'idle' && syncState.vaultSync === false ? 'Cloud-Sync aus' : syncState.status === 'paused' ? 'Sync pausiert' : (syncState.openConflicts > 0 ? 'Konflikte' : 'Nicht alles synchronisiert')}</>}{syncState.openConflicts > 0 && <em title={`${syncState.openConflicts} Konflikt(e)`}>{syncState.openConflicts}</em>}{syncState.failed.length > 0 && <em className="sync-failed-badge" title={failedLabel(syncState.failed.length)}>{syncState.failed.length}</em>}</button>}
          {(() => {
            const saveText = shownSaveState === 'saved' ? (liveEnabled && live.connecting ? 'Verbinden…' : 'Gespeichert') : shownSaveState === 'saving' ? 'Speichert …' : (activeHeld ? 'Nicht gespeichert' : 'Speicherfehler')
            // Routine saving stays a calm, static check; only a failed or held save is called out (icon, colour and text).
            const saveFailed = shownSaveState === 'error'
            return (
              <>
                <button type="button" className={`save-status ${saveFailed ? 'save-pending is-alert' : 'save-ok is-calm'}`} aria-label={saveText} data-tooltip={saveText} title={shownSaveState === 'saved' ? (liveEnabled && live.connecting ? 'Die geteilte Notiz wird verbunden.' : isDesktopShell ? 'Gespeichert. Die Notizdatei im Ordner folgt nach wenigen Sekunden. Jetzt speichern (Strg+S)' : 'Gespeichert. Jetzt speichern (Strg+S)') : shownSaveState === 'saving' ? 'Speichert … Jetzt speichern (Strg+S)' : activeHeld ? 'Nicht gespeichert. Jetzt speichern (Strg+S)' : 'Speicherfehler. Jetzt speichern (Strg+S)'} onClick={() => void saveCurrentWork()}>{saveFailed ? <CircleAlert aria-hidden="true" size={12} /> : <CheckCircle2 aria-hidden="true" size={12} />}{saveFailed && <span>{saveText}</span>}</button>
                <span className="sr-only" role="status">{saveText}</span>
              </>
            )
          })()}
        </div>
        <button type="button" title="Einstellungen (Strg+,)" data-tooltip="Einstellungen · Strg+," aria-label="Einstellungen öffnen" onClick={() => openSettings()}><Settings size={14} /><span className="ribbon-label">Einstellungen</span></button>
      </nav>

      <div className="app-body" style={{ gridTemplateColumns: `${sidebarVisible ? 'var(--sidebar-width)' : '0px'} minmax(420px, 1fr) auto` }}>
        <aside aria-label="Seitenleiste" className={`sidebar ${sidebarVisible ? '' : 'is-hidden'} ${glyphenWerkOpen ? 'is-glyphenwerk' : ''}`}>
          {glyphenWerkOpen ? <>
            <div className="sidebar-header glyphenwerk-sidebar-header">
              <button type="button" className="glyphenwerk-sidebar-brand" onClick={() => openGlyphenWerkView('teach')}>
                <span aria-hidden="true">∫</span><div><small>In FaNotes integriert</small><strong>GlyphenWerk</strong></div>
              </button>
            </div>
            <nav className="glyphenwerk-sidebar-nav" aria-label="GlyphenWerk Bereiche">
              <button type="button" className={glyphenWerkView === 'teach' ? 'active' : ''} aria-current={glyphenWerkView === 'teach' ? 'page' : undefined} onClick={() => openGlyphenWerkView('teach')}><PenLine size={16} /><span><strong>Handschrift lehren</strong><small>Zeilen abschreiben</small></span></button>
              <span>Einzelne Zeichen</span>
              <button type="button" className={glyphenWerkView === 'capture' ? 'active' : ''} aria-current={glyphenWerkView === 'capture' ? 'page' : undefined} onClick={() => openGlyphenWerkView('capture')}><Shapes size={16} /><span><strong>Training</strong><small>Zeichen &amp; Varianten erfassen</small></span></button>
              <button type="button" className={glyphenWerkView === 'test' ? 'active' : ''} aria-current={glyphenWerkView === 'test' ? 'page' : undefined} onClick={() => openGlyphenWerkView('test')}><ScanLine size={16} /><span><strong>Erkennung testen</strong><small>Text &amp; Mathematik live prüfen</small></span></button>
              <button type="button" className={glyphenWerkView === 'collection' ? 'active' : ''} aria-current={glyphenWerkView === 'collection' ? 'page' : undefined} onClick={() => openGlyphenWerkView('collection')}><LayoutGrid size={16} /><span><strong>Sammlung</strong><small>Trainingsbeispiele verwalten</small></span>{glyphenWerkSampleCount !== null && <em>{glyphenWerkSampleCount}</em>}</button>
              <button type="button" className={glyphenWerkView === 'export' ? 'active' : ''} aria-current={glyphenWerkView === 'export' ? 'page' : undefined} onClick={() => openGlyphenWerkView('export')}><Download size={16} /><span><strong>Exportieren</strong><small>Datensatz als ZIP sichern</small></span></button>
            </nav>
            <div className="glyphenwerk-sidebar-spacer" />
            <button type="button" className="glyphenwerk-sidebar-back" onClick={showFiles}><ArrowLeft size={14} /> Zurück zu Fächern &amp; Notizen</button>
            <div className="sidebar-footer glyphenwerk-sidebar-footer"><span><ShieldCheck size={11} /> Nur lokal gespeichert</span></div>
          </> : <>
            <div className="sidebar-header">
              <div className="sidebar-vault" data-i18n-ignore="" title={bootstrap.vaultPath}>
                <strong>{bootstrap.vaultName}</strong>
              </div>
              <div className="sidebar-actions">
                <button className="icon-button" type="button" title="Neue Notiz" aria-label="Neue Notiz" onClick={() => void createNote(undefined, true)}><FilePlus2 size={16} /></button>
                <button className="icon-button" type="button" title="Neuer Ordner" aria-label="Neuer Ordner" onClick={() => void createFolder(undefined, true)}><FolderPlus size={16} /></button>
                {window.fanotes.importFiles
                  ? <button className="icon-button pdf-import-button" type="button" title="Importieren" aria-label="Importieren" onClick={() => void importFiles()}><FileInput size={16} /></button>
                  : <button className="icon-button pdf-import-button" type="button" title="PDF importieren" aria-label="PDF importieren" onClick={() => void importPdfNote()}>PDF</button>}
              </div>
            </div>
            <div className="sidebar-search" role="search" title="Notizen und Handschrift durchsuchen">
              <Search aria-hidden="true" size={14} />
              <input value={searchQuery} placeholder="Im Vault suchen …" aria-label="Im ganzen Vault suchen" onChange={(event) => { setSearchQuery(event.target.value); if (!searchOpen) setSearchFocus((current) => ({ token: current.token + 1, words: '' })); setSearchOpen(!asTagFilter(event.target.value)) }} onFocus={(event) => { if (tagFilter) setSearchOpen(false); else if (!searchOpen) openSearch(event.relatedTarget) }} />
              {searchQuery ? <button className="search-clear" type="button" aria-label="Suche leeren" title="Suche leeren" onMouseDown={(event) => event.preventDefault()} onClick={() => { setSearchQuery(''); setSearchHits([]); setSearchFailed(false) }}><X size={13} /></button> : null}
              <span className="sidebar-fold-slot" ref={setFoldSlot} />
            </div>
            <SharedWithMePanel onReveal={setRevealPath} onOpen={(path) => { void openNote(logicalPathOfArchive(treeRef.current, path)) }} toast={toast} />
            {isDesktopShell && (
              <SidebarQuickAccess
                pinned={quickAccess.pinned}
                recent={quickAccess.recent}
                activePath={activePath}
                exists={(path) => quickAccess.existing.has(path)}
                trashed={(path) => [...trashedPathsRef.current].some((gone) => path === gone || path.startsWith(`${gone}/`))}
                storageKey={`fanotes.quickAccessFolded.v1:${bootstrap?.vaultPath || 'default'}`}
                onOpen={(path) => { markNoteOpenOrigin('sidebar', path); void openNoteFromSidebar(path) }}
                onUnpin={togglePinnedNote}
              />
            )}
            <div className="file-tree-wrap">
              <FileTree
                {...treeHandlers}
                entries={visibleTree}
                activePath={activePath}
                splitPath={splitPath}
                newPaths={newMarkedPaths}
                revealPath={revealPath}
                expansionStorageKey={`fanotes.treeExpanded.v1:${bootstrap?.vaultPath || 'default'}`}
                rootLabel="Notizen"
                showHeader={false}
                foldSlot={foldSlot}
                renameRequest={renameRequest}
                importAnyFile={Boolean(window.fanotes.importFiles)}
                localOnlyPaths={localOnlyPaths}
                bookFolderPaths={bookFolderPaths}
                multiSelect={isDesktopShell}
                folderPins={folderPins}
                pinnedPaths={treePinnedPaths}
              />
            </div>
            <div className="sidebar-footer"><span>{`${counts.files} ${counts.files === 1 ? 'Notiz' : 'Notizen'}`}</span></div>
          </>}
        </aside>

        <main className={`workspace ${sideToolbar ? 'has-side-toolbar' : ''}`}>
          <h1 className="sr-only" data-i18n-ignore>{activeTab ? activeTab.title : 'FaNotes'}</h1>
          <div className="tabs-bar">
            <div className="note-nav" role="group" aria-label="Verlauf">
              <button
                type="button"
                className="note-nav-back"
                title="Zurück (Alt+←)"
                aria-label="Zurück"
                disabled={!canGoBack(noteHistory)}
                onClick={() => void navigateHistory(-1)}
              >
                <ArrowLeft size={14} />
              </button>
              <button
                type="button"
                className="note-nav-forward"
                title="Vorwärts (Alt+→)"
                aria-label="Vorwärts"
                disabled={!canGoForward(noteHistory)}
                onClick={() => void navigateHistory(1)}
              >
                <ArrowRight size={14} />
              </button>
            </div>
            <div
              className="tabs-scroll"
              role="group"
              aria-label="Offene Notizen"
              onKeyDown={(event) => {
                // Left / Right (and Home / End) move between the open notes' tabs; Enter opens the focused one.
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                const current = (event.target as HTMLElement).closest('.note-tab-main')
                if (!current) return
                const all = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.note-tab-main'))
                const at = all.indexOf(current as HTMLButtonElement)
                if (at < 0 || !all.length) return
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 : (at + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length
                event.preventDefault()
                all[next].focus()
                all[next].scrollIntoView({ block: 'nearest', inline: 'nearest' })
              }}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(NOTE_TAB_DRAG_TYPE)) return
                event.preventDefault()
                if (event.target === event.currentTarget) setTabDrag((current) => current ? { ...current, over: null, side: 'after' } : current)
              }}
              onDrop={(event) => {
                if (!event.dataTransfer.types.includes(NOTE_TAB_DRAG_TYPE) || event.target !== event.currentTarget) return
                event.preventDefault()
                const from = event.dataTransfer.getData(NOTE_TAB_DRAG_TYPE)
                if (from) moveTab(from, null, 'after')
                setTabDrag(null)
              }}
            >
              {visibleTabs(tabs).map((tab, index) => (
                <NoteTabButton
                  key={tab.path}
                  active={tab.path === activePath && !htmlActivePath}
                  inSplit={tab.path === splitPath}
                  dirty={tab.content !== tab.savedContent}
                  pinned={Boolean(tab.pinned)}
                  preview={Boolean(tab.preview)}
                  hold={(() => { const kind = tabHolds[tab.path]?.kind; return kind === 'archive' || kind === 'resolving' ? undefined : kind })()}
                  path={tab.path}
                  title={tab.title}
                  index={index}
                  dropSide={tabDrag && tabDrag.over === tab.path && tabDrag.path !== tab.path ? tabDrag.side : null}
                  onOpen={openNote}
                  onKeep={keepTabOpen}
                  onSplit={openInSplit}
                  onClose={closeTab}
                  onContextMenu={(path, x, y) => setTabMenu({ path, x, y })}
                  onDragStart={(path) => setTabDrag({ path, over: null, side: 'after' })}
                  onDragOver={(path, side) => setTabDrag((current) => current && (current.over !== path || current.side !== side) ? { ...current, over: path, side } : current)}
                  onDrop={(path, side) => {
                    if (tabDrag) moveTab(tabDrag.path, path, side)
                    setTabDrag(null)
                  }}
                  onDragEnd={(path) => { setTabDrag(null); popouts.dropTab(path) }}
                />
              ))}
              {htmlTabs.map((tab) => (
                <div key={`html:${tab.path}`} className={`note-tab is-html ${tab.path === htmlActivePath ? 'active' : ''}`} title={tab.path} role="presentation" data-html-tab={tab.path}>
                  <button type="button" className="note-tab-main" aria-current={tab.path === htmlActivePath ? 'true' : undefined} aria-label={uiFormat('{p1}, Webseite, nur lesen', '{p1}, web page, read-only', { p1: tab.title })} onClick={() => void openNote(tab.path)} onAuxClick={(event) => { if (event.button === 1) closeHtmlTab(tab.path) }}>
                    <Globe aria-hidden="true" size={13} />
                    <span>{tab.title}</span>
                  </button>
                  <button className="tab-close" type="button" aria-label={`${tab.title} ${uiText('schließen', 'close')}`} title={uiText('Tab schließen', 'Close tab')} onClick={() => closeHtmlTab(tab.path)}><X aria-hidden="true" size={12} /></button>
                </div>
              ))}
            </div>
            <SharePresence people={sharePeople} />
            {visibleTabs(tabs).length >= 2 && visibleTabs(tabs).some((tab) => !tab.pinned) && <button type="button" className="tabs-menu tabs-close-all" title={uiText('Alle Notizen schließen (Strg+Umschalt+W)', 'Close all notes (Ctrl+Shift+W)')} aria-label={uiText('Alle Notizen schließen', 'Close all notes')} onClick={() => void closeAllTabs()}><ListX aria-hidden="true" size={14} /></button>}
            <button type="button" className="tabs-menu" title="Neue Notiz (Strg+N)" aria-label="Neue Notiz" onClick={() => void createNote()}><Plus size={14} /></button>
          </div>
          <input
            ref={pictureInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/bmp,image/avif"
            hidden
            tabIndex={-1}
            aria-hidden="true"
            data-pdf-picture-file=""
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void importImageBytes(file).catch((error) => toast(error instanceof Error ? error.message : 'Bild konnte nicht eingefügt werden.', 'error'))
            }}
          />
          {pdfPictureMenu && (
            <PdfPictureMenu
              x={pdfPictureMenu.x}
              y={pdfPictureMenu.y}
              canCopy={pdfPictureMenu.canCopy}
              onClose={closePdfPictureMenu}
              onCopy={() => { void (window.fanotes.editCommand?.('copy') ?? Promise.resolve(document.execCommand('copy'))) }}
              onPaste={pdfPictureMenu.kind === 'pdf' ? () => {
                pictureMenuPasteRef.current = Date.now()
                if (window.fanotes.editCommand) void window.fanotes.editCommand('paste').catch(() => toast('Mit Strg+V einfügen.', 'info'))
                else toast('Mit Strg+V einfügen.', 'info')
              } : undefined}
              onPickFile={pdfPictureMenu.kind === 'pdf' ? () => pictureInputRef.current?.click() : undefined}
              onInsertPdf={isWeb ? undefined : () => { void startInsertPdf(undefined, pdfPictureMenu.kind === 'note' ? pdfInsertPointRef.current ?? undefined : undefined) }}
            />
          )}
          {tabMenu && (() => {
            const menuTab = tabs.find((tab) => tab.path === tabMenu.path)
            if (!menuTab) return null
            return (
              <TabContextMenu
                menu={tabMenu}
                title={menuTab.title}
                pinned={Boolean(menuTab.pinned)}
                inSplit={menuTab.path === splitPath}
                isWeb={isWeb}
                canCloseOthers={tabsToClose(visibleTabs(tabs), menuTab.path, 'others').length > 0}
                canCloseRight={tabsToClose(visibleTabs(tabs), menuTab.path, 'right').length > 0}
                canCloseAll={visibleTabs(tabs).some((tab) => !tab.pinned)}
                onClose={closeTabMenu}
                onOpenInSplit={() => void openInSplit(menuTab.path)}
                onPopOut={popouts.available && canPopOut(menuTab.path) ? () => void popouts.popOut(menuTab.path) : undefined}
                onTogglePin={() => togglePinTab(menuTab.path)}
                onCloseTab={() => void closeTab(menuTab.path)}
                onCloseOthers={() => void closeTabsOf(menuTab.path, 'others')}
                onCloseRight={() => void closeTabsOf(menuTab.path, 'right')}
                onCloseAll={() => void closeAllTabs()}
                external={isExternalNotePath(menuTab.path)}
                onAdopt={() => void adoptExternalNote(menuTab.path)}
                onCopyPath={() => { void copyPlainText(externalNoteTooltip(menuTab.path) || menuTab.path, 'Pfad kopiert.') }}
                onCopyWikiLink={() => copyWikiLink(menuTab.path)}
                onDuplicate={() => void duplicateNote(menuTab.path)}
                onMoveTo={() => openMoveTo([menuTab.path])}
                onReveal={() => void (isExternalNotePath(menuTab.path) ? window.fanotes.externalFile?.reveal(menuTab.path) : window.fanotes.revealInFolder(menuTab.path))}
                onRevealInTree={() => revealInTree(menuTab.path)}
              />
            )
          })()}
          {editorToolbarVisible && <div className={`editor-toolbar ${drawingOpen ? 'is-ink' : 'is-type'} ${sideToolbar ? 'is-vertical' : ''}`}>
            <div className="mode-switch" role="group" aria-label="Eingabemodus">
              <button
                type="button"
                className={!drawingOpen ? 'is-active' : ''}
                aria-pressed={!drawingOpen}
                aria-label="Tastatur"
                title="Mit der Tastatur schreiben (Strg+D)"
                onClick={() => { if (drawingOpen) toggleDrawing() }}
              >
                <Keyboard size={14} />
                <span>Tastatur</span>
              </button>
              <button
                type="button"
                className={drawingOpen ? 'is-active' : ''}
                aria-pressed={drawingOpen}
                data-pen-mode
                aria-label="Stift"
                title="Mit dem Stift schreiben (Strg+D)"
                onClick={() => { if (!drawingOpen) toggleDrawing() }}
              >
                <PenLine size={14} />
                <span>Stift</span>
              </button>
            </div>
            <div className="toolbar-context">
              {(() => {
                const selectedTextField = selectedTextFieldId ? noteTextFields.find((field) => field.id === selectedTextFieldId) : undefined
                const slot = penModeToolbarSlot(drawingOpen, isPdfActive)
                // The PDF slot element must outlive every swap (text box selected, pen mode): PdfNoteView portals
                // its bar into it once, and a re-created slot left the bar attached to a detached node (empty top bar).
                const pdfSlot = isPdfActive ? <div key="pdf-slot" id={PDF_TOOLBAR_SLOT_ID} className="pdf-toolbar-slot" hidden={Boolean(selectedTextField && !textFieldsReadOnly) || slot !== 'pdf'} /> : null
                if (selectedTextField && !textFieldsReadOnly) return <>{pdfSlot}<NoteTextFieldToolbar key="field-bar" field={selectedTextField} hideTypeable={Boolean(settings.hideMarkdownKeyButtons)} onStyle={changeTextFieldStyle} onText={changeTextFieldText} onRemove={removePlacedTextField} onLatexError={(message) => toast(message, 'error')} /></>
                if (slot === 'ink') return <>{pdfSlot}<div id={INK_TOOLBAR_SLOT_ID} className="ink-toolbar-slot" /></>
                if (slot === 'pdf') return <>{pdfSlot}</>
                return <>{pdfSlot}<FormattingToolbar customizable hideTypeable={Boolean(settings.hideMarkdownKeyButtons)} disabled={!activeTab || overviewOpen || homeworkOpen || calendarOpen || kantiOpen || glyphenWerkOpen || activeEntryMutating || activeHeld} onFormat={formatMarkdown} onInsertLatex={insertSimpleLatex} onLatexError={(message) => toast(message, 'error')} trackActive showMarks={Boolean(settings.showFormattingMarks)} onToggleMarks={toggleFormattingMarks} /></>
              })()}
            </div>
            <div className="toolbar-group toolbar-end">
              {liveEnabled && activeTab && <LivePeople people={live.people} status={live.status} connecting={live.connecting} />}
              {selectedNoteLinkId && (
                <button
                  type="button"
                  className="toolbar-button note-link-remove"
                  title="Verlinkung entfernen"
                  aria-label="Verlinkung entfernen"
                  onClick={() => void removeSelectedNoteLink()}
                >
                  <Trash2 size={14} /><span>Entfernen</span>
                </button>
              )}
              {(() => {
                const customNodes: Record<string, ReactNode> = {
                  paper: activeTab && !isPdfActive && !drawingOpen && (
                <PaperStylePicker
                  value={activePaper}
                  disabled={activeEntryMutating || activeHeld}
                  onChange={(style) => { if (activeTab) void applyNotePaper(activeTab.path, style) }}
                />
              ),
                  tags: activeTab && !isSystemNote(activeTagSource) && (
                <div className="note-tags-menu" ref={tagMenuRef}>
                  <button type="button" className={`toolbar-button ${tagMenuOpen ? 'active' : ''}`} aria-expanded={tagMenuOpen} title="Schlagwörter" onClick={() => setTagMenuOpen((open) => !open)}><Tag aria-hidden="true" size={14} /><span className="sr-only">Schlagwörter</span>{activeTags.length > 0 && <span>{activeTags.length}</span>}</button>
                  {tagMenuOpen && (
                    <div className="note-tags-popover" role="dialog" aria-label="Schlagwörter" ref={tagPopoverRef} onKeyDown={onTagMenuKeyDown}>
                      <div className="note-tags">
                        {activeTags.map((tag) => (
                          <button key={tag} type="button" className="note-tag" onClick={() => applyTagsToNote(activeTags.filter((item) => item !== tag))} title="Schlagwort entfernen"><span data-i18n-ignore="">#{tag}</span><X size={10} /></button>
                        ))}
                        <form onSubmit={(event) => { event.preventDefault(); const next = tagDraft.trim(); if (!next) return; applyTagsToNote([...activeTags, next]); setTagDraft('') }}>
                          <input value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} placeholder="Schlagwort hinzufügen" maxLength={40} aria-label="Neues Schlagwort" />
                        </form>
                      </div>
                    </div>
                  )}
                </div>
              ),
                  book: bookPolicy.controlVisible && (
                <div className="subject-book-control">
                  <button
                    type="button"
                    className={`toolbar-button ${bookOpen ? 'active' : ''}`}
                    title="Buchansicht"
                    aria-label="Buch"
                    aria-pressed={bookOpen}
                    onClick={toggleBookView}
                  >
                    <BookOpen size={14} /><span>Buch</span>
                  </button>
                  {bookOpen && (
                    <div className="subject-book-placements" role="group" aria-label="Buchplatzierung">
                      {SUBJECT_BOOK_PLACEMENT_OPTIONS.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          className={bookPlacement === option.id ? 'is-active' : ''}
                          aria-pressed={bookPlacement === option.id}
                          title={option.label}
                          onClick={() => placeBookView(option.id)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ),
                  backup: backupPolicy.visible && (
                <div className="note-backup-control">
                  <button
                    type="button"
                    className={`toolbar-button ${backupMenuOpen ? 'active' : ''}`}
                    title={backupPolicy.restore ? 'Backup: weiteres Backup oder wiederherstellen' : 'Backup der aktuellen Notiz'}
                    aria-label="Backup"
                    aria-haspopup={backupPolicy.restore ? 'menu' : undefined}
                    aria-expanded={backupPolicy.restore ? backupMenuOpen : undefined}
                    disabled={!activeTab}
                    onClick={(event) => {
                      event.stopPropagation()
                      if (!backupPolicy.restore) {
                        void snapshotCurrentNote()
                        return
                      }
                      setEditorMenuOpen(false)
                      setBackupMenuOpen((open) => !open)
                    }}
                  >
                    <Archive size={14} /><span>Backup</span>
                  </button>
                  {backupPolicy.restore && backupMenuOpen && (
                    <div ref={backupMenuRef} className="note-backup-menu" role="menu" aria-label="Backup" onKeyDown={onBackupMenuKeyDown} onPointerDown={(event) => event.stopPropagation()}>
                      <button type="button" role="menuitem" onClick={() => { setBackupMenuOpen(false); void snapshotCurrentNote() }}>
                        <strong>Weiteres Backup</strong>
                        <small>Aktuelle Notiz so sichern, wie sie ist</small>
                      </button>
                      <button type="button" role="menuitem" onClick={() => { setBackupMenuOpen(false); openBackupBrowser('all') }}>
                        <strong>Backups ansehen…</strong>
                        <small>Stände vergleichen und wiederherstellen</small>
                      </button>
                    </div>
                  )}
                </div>
              ),
                  // The link style only matters while placing or editing a link, so it shows then and not all the time.
                  linkStyles: activeTab && (noteLinkPlacing || selectedNoteLinkId) && (
                <div className="note-link-styles" role="group" aria-label="Verlinkungsstil">
                  {NOTE_LINK_STYLES.map((style) => (
                    <button
                      key={style.id}
                      type="button"
                      className={`is-${style.id}${noteLinkStyle === style.id ? ' is-active' : ''}`}
                      aria-pressed={noteLinkStyle === style.id}
                      aria-label={style.label}
                      title={style.label}
                      onClick={() => void applyNoteLinkStyle(style.id)}
                    >
                      {style.appearance !== 'text' ? <Link2 size={13} aria-hidden="true" /> : null}
                      {style.appearance !== 'symbol' ? <span aria-hidden="true">Aa</span> : null}
                    </button>
                  ))}
                </div>
              ),
                }
                const closeMenu = () => setEditorMenuOpen(false)
                const actions: Record<string, ToolbarAction | null> = {
                  linkPlace: { icon: Link2, title: 'Verlinkung setzen', short: 'Verlinkung', hint: 'Einen Bereich mit einer anderen Notiz verbinden', pressed: noteLinkPlacing, disabled: !activeTab, onClick: startNoteLinkPlacement },
                  textField: { icon: TextCursorInput, title: textFieldPlacing ? 'Textfeld einfügen beenden (Esc)' : 'Textfeld einfügen (Alt+Umschalt+T)', aria: 'Textfeld einfügen', short: 'Textfeld', hint: 'Klicken zum Setzen, Ziehen für die Breite', kbd: 'Alt+Umschalt+T', className: 'tool-text-field', pressed: textFieldPlacing, disabled: !activeTab, onClick: startTextFieldPlacement },
                  importSheet: isPdfActive ? null : { icon: FileUp, title: 'Bild oder PDF als Arbeitsblatt importieren', aria: 'Arbeitsblatt importieren', short: 'Blatt', hint: 'Bild oder PDF als Arbeitsblatt', onClick: openWorksheetImport },
                  ai: hasConnectedAiProvider(settings) ? { icon: Bot, title: 'AI-Aktionen für Auswahl oder Notiz (Strg+Umschalt+A)', aria: 'AI-Aktionen öffnen', short: 'AI', className: 'ai', hint: 'AI-Aktionen', pressed: lmStudioOpen, onClick: () => openAiActions() } : null,
                  fullscreen: window.fanotes?.setFullscreen ? { icon: toolbarFullscreen ? Minimize : Maximize, title: toolbarFullscreen ? 'Vollbild beenden (Esc)' : 'Vollbild: nur Werkzeugleiste und Dokument', aria: toolbarFullscreen ? 'Vollbild beenden' : 'Vollbild', hint: 'Nur Werkzeugleiste und Dokument', pressed: toolbarFullscreen, onClick: () => setToolbarFullscreenMode(!toolbarFullscreen) } : null,
                  outline: { icon: inspectorVisible ? PanelRightClose : PanelRightOpen, title: inspectorVisible ? 'Gliederung ausblenden' : 'Gliederung anzeigen', hint: 'Überschriften und Dokumentinfo', checked: inspectorVisible, switchOn: inspectorVisible, onClick: () => setInspectorVisible((value) => !value) },
                  insertDate: { icon: CalendarDays, title: 'Datum einfügen', hint: 'Setzt das Datumsformat an der Schreibmarke ein', kbd: 'Strg+Umschalt+D', disabled: !activeTab || isPdfActive, onClick: () => insertStamp(false) },
                  insertDateTime: { icon: Clock, title: 'Datum und Uhrzeit einfügen', hint: 'Datum plus Stunde und Minute', disabled: !activeTab || isPdfActive, onClick: () => insertStamp(true) },
                  insertPdf: isWeb ? null : { icon: FileUp, title: 'PDF einfügen', hint: isPdfActive ? 'Seiten eines PDFs hinter die letzte Seite anhängen' : 'Seiten eines PDFs an der Schreibmarke einfügen', disabled: !activeTab, onClick: () => { void startInsertPdf() } },
                  insertNote: window.fanotes.noteInsert ? { icon: FileInput, title: 'Notiz einfügen', hint: 'Inhalt einer anderen Notiz oder .fanote-Datei übernehmen', disabled: !activeTab, onClick: noteInsert.start } : null,
                  toggleTask: { icon: ListChecks, title: 'Aufgabe umschalten', hint: 'Erledigt oder offen', kbd: 'Strg+Enter', disabled: !activeTab || isPdfActive, onClick: toggleTask },
                  duplicate: { icon: Files, title: 'Notiz duplizieren', hint: 'Text, Handschrift, Verlinkungen und Textfelder als neue Notiz', kbd: 'Alt+Umschalt+D', disabled: !activePath || isPdfActive, onClick: () => { if (activePath) void duplicateNote(activePath) } },
                  wikiLink: { icon: Link2, title: 'Wiki-Link kopieren', hint: '[[Titel]] in die Zwischenablage', disabled: !activePath, onClick: () => { if (activePath) copyWikiLink(activePath) } },
                  export: { icon: Download, title: 'Exportieren', menuRow: <EditorExportControls disabled={!activeTab} onExport={() => { setEditorMenuOpen(false); openExportDialog() }} />, onClick: openExportDialog },
                  history: { icon: History, title: 'Versionsverlauf', hint: 'Frühere Stände wiederherstellen', disabled: !activePath, onClick: () => { void openHistory() } },
                  split: { icon: Columns2, title: splitPath ? 'Teilung schließen' : 'Geteilte Ansicht', hint: 'Zwei Notizen nebeneinander oder untereinander', onClick: toggleSplit },
                  popOut: popouts.available ? { icon: SquareArrowOutUpRight, title: 'In eigenem Fenster öffnen', hint: 'Liest sich neben dem Hauptfenster weiter', kbd: 'Strg+Umschalt+O', disabled: !canPopOut(activePath), onClick: popOutActive } : null,
                  reveal: { icon: isWeb ? Download : FolderOpen, title: isWeb ? (isPdfActive ? 'PDF herunterladen' : 'Markdown herunterladen') : 'Im Dateimanager zeigen', hint: isWeb ? 'Aktuelle Notiz exportieren' : 'Speicherort der Notiz öffnen', disabled: !activePath, onClick: () => { if (activePath) void (isExternalNotePath(activePath) ? window.fanotes.externalFile?.reveal(activePath) : window.fanotes.revealInFolder(activePath)) } },
                }
                const menuGroups: Array<{ section: string; ids: string[] }> = []
                for (const id of mainLayout.more) {
                  if (!actions[id]) continue
                  const section = MAIN_SECTION[id] ?? 'tools'
                  const last = menuGroups[menuGroups.length - 1]
                  if (last && last.section === section) last.ids.push(id)
                  else menuGroups.push({ section, ids: [id] })
                }
                return <>
                  {mainLayout.bar.map((id) => {
                    if (customNodes[id]) return <Fragment key={id}>{customNodes[id]}</Fragment>
                    const action = actions[id]
                    return action && !action.menuRow ? <ToolbarActionButton key={id} action={action} /> : null
                  })}
                  <div className="editor-more">
                    <button type="button" className={`toolbar-button menu-trigger ${editorMenuOpen ? 'active' : ''}`} title="Weitere Notizaktionen" aria-label="Weitere Notizaktionen" aria-haspopup="menu" aria-expanded={editorMenuOpen} onClick={(event) => { event.stopPropagation(); if (!editorMenuOpen && window.matchMedia(NARROW_WINDOW).matches) setSidebarVisible(false); setEditorMenuOpen((open) => !open) }}><MoreHorizontal size={16} /></button>
                    {editorMenuOpen && <div ref={editorMenuRef} className="editor-more-menu" role="menu" aria-label="Weitere Notizaktionen" onKeyDown={onEditorMenuKeyDown} onPointerDown={(event) => event.stopPropagation()}>
                      {menuGroups.map((group, index) => (
                        <Fragment key={`${group.section}-${index}`}>
                          {index > 0 ? <span className="editor-menu-separator" role="separator" /> : null}
                          <span className="editor-menu-label">{MAIN_SECTION_LABEL[group.section] ?? 'Werkzeuge'}</span>
                          {group.ids.map((id) => <ToolbarActionRow key={id} action={actions[id]!} onDone={closeMenu} />)}
                        </Fragment>
                      ))}
                      {toolbarProfilesAvailable() && <>
                        {menuGroups.length > 0 ? <span className="editor-menu-separator" role="separator" /> : null}
                        <button type="button" role="menuitem" title="Symbole ein- und ausblenden, ordnen, Profile pro Ordner" onClick={() => { setEditorMenuOpen(false); setToolbarDialog({ kind: 'customize' }) }}><SlidersHorizontal size={15} aria-hidden="true" /><span>Werkzeugleiste anpassen …</span></button>
                      </>}
                    </div>}
                  </div>
                </>
              })()}
            </div>
          </div>}
          <div className={`editor-stage ${bookPolicy.paneVisible && bookPolicy.placement && bookPolicy.placement !== 'popout' ? `has-subject-book is-${bookPolicy.placement}` : ''}`}>
            {bookPolicy.paneVisible && bookPolicy.placement && bookPolicy.placement !== 'popout' && (
              currentBook ? (
              <Suspense fallback={<div className="subject-book-loading"><LoaderCircle className="spin" size={18} /> Buch wird geladen …</div>}>
                <SubjectBookPane
                  book={currentBook}
                  settings={settings}
                  ink={bookInk}
                  inkRef={bookInkRef}
                  onPageChange={handleBookPage}
                  onClose={() => setBookOpen(false)}
                />
              </Suspense>
              ) : (
                <div className="subject-book-loading"><LoaderCircle className="spin" size={18} /> Buchseite wird geladen …</div>
              )
            )}
            <div className="editor-stage-main">
            {!(glyphenWerkOpen || calendarOpen || kantiOpen || homeworkOpen || studyOpen || overviewOpen || htmlActivePath) && [activeTab, splitTab].map((tab, position) => {
              const hold = tab ? tabHolds[tab.path] : undefined
              if (!tab || !hold || (position === 1 && tab.path === activeTab?.path)) return null
              return (
                <ExternalChangeBanner
                  key={tab.path}
                  kind={hold.kind}
                  title={tab.title}
                  canRestore={!isPdfNotePath(tab.path) && !(hold.kind === 'archive' && /\.famd$/iu.test(tab.path))}
                  busy={externalTabs.busyPath === tab.path}
                  onRestore={() => void externalTabs.restoreTab(tab.path)}
                  onSaveAs={(name) => void externalTabs.saveTabAs(tab.path, name)}
                  onKeepMine={() => void externalTabs.keepMine(tab.path)}
                  onLoadExternal={() => void externalTabs.loadExternal(tab.path)}
                  onCloseTab={() => void closeTab(tab.path)}
                  external={isExternalNotePath(tab.path)}
                />
              )
            })}
            {!(glyphenWerkOpen || calendarOpen || kantiOpen || homeworkOpen || studyOpen || overviewOpen || htmlActivePath) && syncApi && syncState.account && [...new Set([activeTab?.path, splitTab?.path])].map((path) => (
              path ? <SharePausedBanner key={path} path={path} onShareAgain={() => openShareWithUser(path, 'note')} /> : null
            ))}
            <Suspense fallback={<div className="editor-module-loading"><LoaderCircle className="spin" size={20} /><span>Ansicht wird geladen …</span></div>}>
              {glyphenWerkOpen ? (
              <SafeBoundary name="GlyphenWerk" fallbackTitle="GlyphenWerk ist abgestürzt">
                <GlyphenWerkWorkspace recognitionLanguage={settings.recognitionLanguage} appearance={{ theme, reduceMotion: settings.reduceMotion }} activeView={glyphenWerkView} onViewChange={setGlyphenWerkView} onClose={() => setGlyphenWerkOpen(false)} onTrainingChanged={handleGlyphenWerkTrainingChanged} onImportTraining={importTrainingFromSettings} onLineNotKept={() => toast('Die letzte Zeile wurde nicht gemerkt. Du kannst sie nochmals schreiben.')} />
              </SafeBoundary>
            ) : calendarOpen ? (
              <SafeBoundary name="Kalender" fallbackTitle="Der Kalender ist abgestürzt">
                <CalendarView
                  reloadToken={calendarReloadToken}
                  onClose={() => setCalendarOpen(false)}
                  onOpenNote={(path) => openNote(path)}
                  onOpenLesson={(subject, when, courseId) => openLessonNote(subject, when, courseId)}
                  onOpenExam={(exam) => openSchoolNote({ kind: 'exam', ...exam })}
                  focusDay={calendarFocus}
                  onTasksPersisted={(document) => { void syncPublishedHomework(settingsRef.current, document) }}
                />
              </SafeBoundary>
            ) : kantiOpen ? (
              <SafeBoundary name="Kanti+" fallbackTitle="Kanti+ ist abgestürzt">
                <KantiView
                  showGrades={settings.schoolNotifyShowGrade === true}
                  focus={kantiFocus}
                  onOpenLesson={(subject, when, courseId) => openLessonNote(subject, when, courseId)}
                  onOpenExam={(exam) => openSchoolNote({ kind: 'exam', subject: exam.subject, when: exam.start, courseId: exam.courseId, room: exam.room })}
                  onOpenSettings={() => openSettings('sync', 'settings-school')}
                  onOpenInKanti={(url) => { void window.fanotes.openExternal(url).catch(() => undefined) }}
                  folders={kantiFolders.all}
                  topLevelFolders={kantiFolders.top}
                />
              </SafeBoundary>
            ) : homeworkOpen ? (
              <SafeBoundary name="Hausaufgaben" fallbackTitle="Hausaufgaben sind abgestürzt">
                <HomeworkBoard
                  subjects={tree.filter((entry) => entry.kind === 'folder').map((entry) => entry.name)}
                  reloadToken={homeworkReloadToken}
                  onClose={() => setHomeworkOpen(false)}
                  onOpenNote={(path) => { setHomeworkOpen(false); return openNote(path) }}
                  onDocumentPersisted={(document) => { void syncPublishedHomework(settingsRef.current, document) }}
                />
              </SafeBoundary>
            ) : htmlActivePath ? (
              <SafeBoundary name="Webseite" fallbackTitle="Die Webseitenansicht ist abgestürzt">
                <HtmlFileView
                  path={htmlActivePath}
                  title={htmlTabs.find((tab) => tab.path === htmlActivePath)?.title ?? fileName(htmlActivePath)}
                  onClose={() => closeHtmlTab(htmlActivePath)}
                  onConvert={convertHtmlToNote}
                />
              </SafeBoundary>
            ) : studyOpen ? (
              <SafeBoundary name="Lernzeit" fallbackTitle="Die Lernzeit ist abgestürzt">
                <StudyOverview entries={tree} onClose={() => setStudyOpen(false)} />
              </SafeBoundary>
            ) : overviewOpen ? (
              <VaultOverview entries={tree} openTabs={visibleTabs(tabs)} onOpen={(path) => { setOverviewOpen(false); return openNote(path) }} onCreateNote={(folder) => createNote(folder)} onClose={() => setOverviewOpen(false)} />
            ) : activeTab ? (
              <>
              <div
                ref={splitContainerRef}
                className={`editor-split ${splitTab ? 'is-split' : ''} ${splitTab ? `is-${splitLayout.orientation}` : ''} ${splitDragging ? 'is-resizing' : ''} ${splitTab ? `focus-${focusedPane}` : ''}`}
                onDragOverCapture={(event) => {
                  if (!dragIsNote(event.dataTransfer)) return
                  const zone = splitDropZone(event.currentTarget.getBoundingClientRect(), { x: event.clientX, y: event.clientY })
                  setSplitDrop((current) => current === zone ? current : zone)
                  if (!zone) return
                  event.preventDefault()
                  event.stopPropagation()
                  event.dataTransfer.dropEffect = 'move'
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSplitDrop(null)
                }}
                onDropCapture={(event) => {
                  if (!dragIsNote(event.dataTransfer)) return
                  const zone = splitDropZone(event.currentTarget.getBoundingClientRect(), { x: event.clientX, y: event.clientY })
                  setSplitDrop(null)
                  if (!zone) return
                  event.preventDefault()
                  event.stopPropagation()
                  const path = noteDragPath(event.dataTransfer)
                  if (path) void dropNoteIntoSplit(path, zone)
                }}
                style={splitTab ? { '--split-ratio': splitLayout.ratio, ...(splitTracks ? { '--split-first': `${splitTracks.first}px`, '--split-divider': `${splitTracks.divider}px` } : {}) } as React.CSSProperties : undefined}
              >
              {splitDrop && (
                <div className={`split-drop-overlay is-${splitDrop}`} aria-hidden="true">
                  <span>{splitDrop === 'left' ? 'Links öffnen' : splitDrop === 'right' ? 'Rechts öffnen' : splitDrop === 'top' ? 'Oben öffnen' : 'Unten öffnen'}</span>
                </div>
              )}
              <PaperView
                className={`unified-note-view ${splitTab ? 'is-main-pane' : ''} paper-${isPdfActive ? 'blank' : activePaper} ${drawingOpen ? 'is-inking' : ''} ${isPdfActive ? 'is-pdf-note' : ''}`}
                viewKey={activeTab.path}
                noteName={noteName(activeTab.path)}
                showHud={!drawingOpen}
                hudTurnsOnly={isPdfActive}
                globalShortcuts={!splitTab || focusedPane === 'main'}
                onEdgeSwipe={(direction) => void navigateHistory(direction === 'back' ? -1 : 1)}
                onPointerDownCapture={() => setFocusedPane('main')}
                onFocusCapture={() => setFocusedPane('main')}
              >
                <article ref={unifiedPaperRef} className={`unified-paper ${isPdfActive ? 'is-pdf-note' : ''}`} data-i18n-ignore-attrs="aria-label" aria-label={`${activeTab.title} · ${isPdfActive ? uiText('PDF-Notiz mit Handschrift', 'PDF note with handwriting') : uiText('gemeinsame Tastatur- und Handschriftseite', 'shared keyboard and handwriting page')}`}>
                  {isPdfActive ? (
                    <Suspense fallback={<div className="pdf-note-status"><LoaderCircle className="spin" size={20} /> PDF wird geladen …</div>}>
                      <SafeBoundary name="PDF-Notiz" fallbackTitle="Der PDF-Viewer ist abgestürzt">
                        <PdfNoteView
                          key={pdfFileTurn}
                          path={activeTab.path}
                          noteName={noteName(activeTab.path)}
                          title={activeTab.title}
                          inputDisabled={drawingOpen || activeEntryMutating || activeHeld}
                          quotes={readPdfMarks(activeTab.content)}
                          onEditMarks={(edit) => {
                            if (edit.kind !== 'undo' && edit.kind !== 'redo' && inkRefused(activeTab.path)) return true
                            const note = noteName(activeTab.path)
                            const apply = () => {
                              const path = pathOfNote(note)
                              if (activePathRef.current !== path || tabHoldsRef.current[path]) return true
                              const content = latestNoteContent(path) ?? activeTab.content
                              // Marks and text boxes in the order they were made: back from the newest, forward from the oldest.
                              if (edit.kind !== 'undo' && edit.kind !== 'redo') boxHistoryRef.current.endRedo()
                              else if (boxStep(edit.kind, 'page', { than: pdfMarkHistory.nextAt(path, edit.kind) })) return true
                              const next = pdfMarkHistory.apply(path, content, edit)
                              if (next !== null) updateContentFor(path, next)
                              return next !== null
                            }
                            const checked = pdfMarkHistory.checked(activeTab.path, edit.kind)
                            if (!checked) return apply()
                            void checked.then(apply)
                            return true
                          }}
                          sidePages={pdfSide.shown}
                          onPagesOrganized={isWeb ? undefined : (created) => { void (async () => { try { await refreshTree() } catch { /* tree refresh is best effort */ } await openNote(created); toast('Neue PDF-Notiz mit den gewählten Seiten angelegt.', 'success') })() }}
                          onToggleSidePages={pdfSide.available ? () => { void pdfSide.toggle() } : undefined}
                          onSideLayout={pdfSide.onSideLayout}
                          beforeSideRelayout={pdfSide.beforeSideRelayout}
                          canSideRelayout={pdfSide.canSideRelayout}
                          sidePaper={activePaper}
                          sidePaperMm={clampPaperSquareMm(settings.paperSquareMm)}
                          textFields={noteTextFields}
                          onReplaceTextField={changeTextFieldText}
                          onOpenUrl={isWeb ? undefined : (url) => { void openHyperlink(url, activeTab.path) }}
                          onCopyPageLink={isWeb ? undefined : (page) => copyPdfPageLink(activeTab.path, page)}
                          formFields={!isWeb && Boolean(settings.pdfFormFields)}
                          onToggleFormFields={isWeb ? undefined : togglePdfFormFields}
                          onFormField={isWeb ? undefined : fillFormField}
                          formFieldPlacing={textFieldPlacing}
                        />
                      </SafeBoundary>
                    </Suspense>
                  ) : (
                  <div className="editor-pane">
                    <SafeBoundary name="Editor" fallbackTitle="Der Editor ist abgestürzt">
                      {/* While a story is open in the writing mode the note editor behind it never takes the keyboard: a note opened meanwhile (e.g. the
                          startup scan's "Erste Notiz") focused itself and swallowed the typing. Closing the story hands the focus back to the note. */}
                      <MarkdownEditor ref={editorRef} key={noteName(activeTab.path)} content={activeTab.content} onChange={(content) => updateContentFor(activeTab.path, content)} onSave={async (content) => { await saveContent(activeTab.path, content) }} settings={settings} focusToken={writingPath || quietNoteRef.current === activeTab.path ? undefined : focusToken} readOnly={activeEntryMutating || activeHeld || (drawingOpen && focusedPane === 'main') || live.connecting || (live.note !== null && !live.note.canWrite)} joining={(live.joining || noteLockHoldsKeys(activeEntryMutating, tabHolds[activeTab.path])) && !(drawingOpen && focusedPane === 'main')} mayWrite={live.mayWrite} paperMode onEditActivity={(activity) => recordEditActivityFor(activeTab.path, activity)} foldKey={headingFoldKey(headingFoldScopeRef.current, activeTab.path)} liveNote={live.note} onLiveTypedAside={keepTypedAside} onTypingHeld={typingHeld} notePath={activeTab.path} onOpenLink={(href) => { void openHyperlink(href, activeTab.path) }} onHistoryStep={textHistoryStep} onNewStep={newNoteWork} />
                    </SafeBoundary>
                  </div>
                  )}
                  {/* On a PDF note only pictures go on the pages (a pasted picture is a picture worksheet). */}
                  {worksheetSession.documents.filter((document) => !isPdfActive || document.kind === 'image').map((document) => <Suspense key={document.id} fallback={isPdfActive ? null : <div className="worksheet-skeleton" aria-busy="true" aria-label="Arbeitsblatt wird geladen" />}>
                    <SafeBoundary name={`Arbeitsblatt ${document.title}`} fallbackTitle="Das Arbeitsblatt ist abgestürzt">
                      <StableWorksheetLayer
                        ref={worksheetLayerRefFor(document.id)}
                        document={document}
                        inputDisabled={drawingOpen || activeEntryMutating}
                        onSave={saveWorksheetDocument}
                        onDirtyChange={worksheetDirtyCallbackFor(document.id)}
                        onRemove={() => void removeWorksheetFromNote(document.id)}
                        onReplace={(file) => replaceWorksheetImage(document.id, file)}
                        onNotify={toast}
                        pdfPages={isPdfActive}
                      />
                    </SafeBoundary>
                  </Suspense>)}
                  {inkBoard.key > 0 && <Suspense fallback={drawingOpen ? <div className="inline-ink-loading"><LoaderCircle className="spin" size={18} /> Stiftebene wird geladen …</div> : null}>
                    <SafeBoundary
                      key={`stiftebene:${noteName(activeTab.path)}:${inkBoard.key}`}
                      name="Handschrift"
                      fallbackTitle={INK_OVERLAY_CRASH_TITLE}
                    >
                      <InkBoardComponent
                        ref={drawingBoardRef}
                        key={inkBoard.key}
                        settings={settings}
                        aiSettings={settings}
                        drawingId={inkBoard.document?.id}
                        initialDrawingJson={inkBoard.document?.drawingJson}
                        packedInk={inkBoard.document?.packedInk}
                        inkPageKey={inkBoard.document?.pageKey}
                        inkVersion={pdfSide.board ? undefined : inkBoard.document ? inkBoard.document.inkVersion : null}
                        externalInkSeq={externalInkSeq}
                        boardKey={pdfSide.board ? undefined : inkBoard.key}
                        notePath={inkBoard.path}
                        onExternalInkRefused={reloadOpenBoardInk}
                        takeCarriedInk={() => {
                          if (noteInsert.step()) return null
                          const waiting = takeWaitingInk(activeTab.path, inkBoard.document)
                          if (waiting) window.setTimeout(() => { if (!drawingBoardRef.current?.penDown()) void flushDrawing() }, 0)
                          const carried = carriedInkRef.current
                          // During the step the sheet still moves: the strokes join at its end (`joinCarried`).
                          if (carried?.path !== activeTab.path) return waiting
                          carriedInkRef.current = null
                          return [...waiting ?? [], ...carried.ink]
                        }}
                        inkPending={!pdfSide.board && noteDrawingPending}
                        title={`Handschrift · ${activeTab.title}`}
                        inline
                        inputActive={drawingOpen}
                        paneActive={focusedPane === 'main' || !loadSplitInk}
                        onClose={closeDrawing}
                        onSaveDrawing={pdfSide.board?.onSaveDrawing ?? saveDrawingAsset}
                        onUnsavedInk={pdfSide.board?.onUnsavedInk ?? keepUnsavedInk}
                        onInsertMarkdown={insertIntoNote}
                        pagePaperStyle={activePaper}
                        sectionsEnabled={!isPdfActive}
                        onPagePaperChange={(style) => { if (activeTab) void applyNotePaper(activeTab.path, style) }}
                        onSettingsChange={handleDrawingSettingsChange}
                        onDirtyChange={handleDrawingDirtyChange}
                        noteLinks={noteLinks}
                        onNoteLinksExtent={remapPlacedNoteLinks}
                        textFields={noteTextFields}
                        onTextFieldsExtent={remapPlacedTextFields}
                        onBoxStepsExtent={isPdfActive ? undefined : growBoxSteps}
                        onSectionTitleOut={sectionTitleToTextBox}
                        onPlacesOfFile={placesOfFile}
                        onPageBoxApplied={() => setInkPagePath(activeTab.path)}
                        onInkActivity={handleInkActivity}
                        onTrainingChanged={handleTrainingChanged}
                        foreignErase={isPdfActive ? pdfMarkEraseHost : undefined}
                        onHistoryStep={inkHistoryStep}
                        onNewStep={newNoteWork}
                        liveNote={live.kind === 'user' || (live.kind === 'link' && live.note?.inkLive && !pdfSide.board) ? live.note : null}
                        onOpenGlyphenWerk={openGlyphenWerk}
                        onSectionFold={(index, collapsed) => {
                          const line = headingLineForSection(activeTab.content, index)
                          if (line) editorRef.current?.foldHeading(line, collapsed)
                        }}
                        confirmDestructive={(message) => requestConfirm(message, { title: 'Training löschen', confirmLabel: 'Löschen' })}
                      />
                    </SafeBoundary>
                  </Suspense>}
                  {drawingOpen && inkBoard.key === 0 && <div className="inline-ink-loading"><LoaderCircle className="spin" size={18} /> Gespeicherte Stiftebene wird geladen …</div>}
                  <NoteLinkLayer
                    links={noteLinks}
                    placing={noteLinkPlacing}
                    selectedId={selectedNoteLinkId}
                    pdf={isPdfActive}
                    sidePages={pdfSide.available ? pdfSide.shown : undefined}
                    layoutReady={marksLayoutReady}
                    inkPage={marksWaitForInkPage}
                    noteKey={noteName(activeTab.path)}
                    onPlace={(point) => void placeNoteLinkAt(point)}
                    onBasis={remapPlacedNoteLinks}
                    onActivate={(link) => void followPlacedNoteLink(link)}
                    onSelect={(link) => {
                      setSelectedNoteLinkId(link.id)
                      setNoteLinkStyle(link.style)
                    }}
                    onRemove={(link) => void removePlacedNoteLink(link)}
                  />
                  <NoteTextFieldLayer
                    fields={noteTextFields}
                    placing={textFieldPlacing}
                    pdf={isPdfActive}
                    sidePages={pdfSide.available ? pdfSide.shown : undefined}
                    layoutReady={marksLayoutReady}
                    inkPage={marksWaitForInkPage}
                    noteKey={noteName(activeTab.path)}
                    notePath={activeTab.path}
                    foldKey={headingFoldKey(headingFoldScopeRef.current, activeTab.path)}
                    focusId={textFieldFocusId}
                    settings={settings}
                    readOnly={textFieldsReadOnly}
                    onPlace={placeTextFieldAt}
                    onText={changeTextFieldText}
                    onGeometry={changeTextFieldGeometry}
                    onStyle={changeTextFieldStyle}
                    onFinish={finishTextFieldEdit}
                    onRemove={removePlacedTextField}
                    onMoved={rememberTextFieldMove}
                    onStepMove={stepMoveOfTextField}
                    onFocusHandled={clearTextFieldFocus}
                    onRemap={remapPlacedTextFields}
                    onSelectedChange={setSelectedTextFieldId}
                    onOpenLink={(href) => { void openHyperlink(href, activeTab.path) }}
                    onFormStep={isPdfActive && !isWeb ? stepFormField : undefined}
                  />
                  <StudyAnnotationLayer
                    path={activeTab.path}
                    pdf={isPdfActive}
                    open={false}
                    onClose={() => undefined}
                  />
                </article>
              </PaperView>
              {splitTab && (
                <div
                  className="split-divider"
                  role="separator"
                  aria-label="Teilung anpassen"
                  aria-orientation={splitLayout.orientation === 'columns' ? 'vertical' : 'horizontal'}
                  aria-valuenow={Math.round(splitLayout.ratio * 100)}
                  aria-valuemin={20}
                  aria-valuemax={80}
                  tabIndex={0}
                  title="Ziehen zum Anpassen · Doppelklick für 50/50"
                  onPointerDown={beginSplitDrag}
                  onDoubleClick={() => setSplitLayout((current) => ({ ...current, ratio: DEFAULT_SPLIT_LAYOUT.ratio }))}
                  onKeyDown={splitDividerKey}
                >
                  <span className="split-divider__grip" aria-hidden="true" />
                </div>
              )}
              {splitTab && (
                <section
                  className="split-pane is-split-pane"
                  data-i18n-ignore-attrs="aria-label" aria-label={`${splitTab.title} · ${uiText('zweite Notiz', 'second note')}`}
                  onPointerDownCapture={() => setFocusedPane('split')}
                  onFocusCapture={() => setFocusedPane('split')}
                >
                <header className="split-pane-head">
                  {splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path) ? <File aria-hidden="true" size={13} /> : <Files aria-hidden="true" size={13} />}
                  <strong data-i18n-ignore="" title={originalPath(splitTab.path)}>{splitTab.title}</strong>
                  {splitTab.content !== splitTab.savedContent && <i className="dirty-dot" title={uiText('Noch nicht gespeichert', 'Not saved yet')} />}
                  <button type="button" title="Notizen tauschen (Strg+Umschalt+\)" aria-label="Notizen tauschen" onClick={() => void swapSplitPanes()}><ArrowLeftRight size={14} /></button>
                  <button type="button" title={splitLayout.orientation === 'columns' ? 'Untereinander anordnen' : 'Nebeneinander anordnen'} aria-label={splitLayout.orientation === 'columns' ? 'Untereinander anordnen' : 'Nebeneinander anordnen'} onClick={toggleSplitOrientation}>{splitLayout.orientation === 'columns' ? <Rows2 size={14} /> : <Columns2 size={14} />}</button>
                  <button type="button" title="Als einzige Notiz öffnen" aria-label="Als einzige Notiz öffnen" onClick={() => { const target = splitTab.path; splitEditorRef.current?.flushChanges(); leaveSheet(target, null, { split: true }); setSplitPath(null); void openNote(target) }}><Maximize2 size={14} /></button>
                  <button type="button" aria-label="Teilung schließen" title="Teilung schließen (Strg+\)" onClick={() => { splitEditorRef.current?.flushChanges(); leaveSheet(splitTab.path, null, { split: true }); setSplitPath(null) }}><X size={14} /></button>
                </header>
                {(splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path)) && <div id={SPLIT_PDF_TOOLBAR_SLOT_ID} className="split-pdf-toolbar subject-book-pdf-toolbar" />}
                <PaperView
                  className={`unified-note-view paper-${splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path) ? 'blank' : normalizePaperStyle(notePaperByPath[splitTab.path] ?? settings.paperStyle)} ${splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path) ? 'is-pdf-note' : ''}`}
                  viewKey={`split:${splitTab.path}`}
                  noteName={`split:${noteName(splitTab.path)}`}
                  showHud={false}
                  store={splitPaperViewStore}
                  globalShortcuts={focusedPane === 'split'}
                  onEdgeSwipe={(direction) => void navigateHistory(direction === 'back' ? -1 : 1)}
                  openZoom={splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path) ? undefined : splitFitZoom}
                >
                  <article className={`unified-paper ${splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path) ? 'is-pdf-note' : ''}`} data-i18n-ignore-attrs="aria-label" aria-label={`${splitTab.title} · ${uiText('zweite Spalte', 'second pane')}`}>
                    {splitTab.kind === 'pdf' || isPdfNotePath(splitTab.path) ? (
                      <Suspense fallback={<div className="pdf-note-status"><LoaderCircle className="spin" size={18} /> PDF wird geladen …</div>}>
                        <SafeBoundary name="Zweite PDF-Notiz" fallbackTitle="Der PDF-Viewer ist abgestürzt">
                          <PdfNoteView
                            path={splitTab.path}
                            noteName={noteName(splitTab.path)}
                            title={splitTab.title}
                            inputDisabled={Boolean(tabHolds[splitTab.path])}
                            toolbarSlotId={SPLIT_PDF_TOOLBAR_SLOT_ID}
                            onOpenUrl={isWeb ? undefined : (url) => { void openHyperlink(url, splitTab.path) }}
                            onCopyPageLink={isWeb ? undefined : (page) => copyPdfPageLink(splitTab.path, page)}
                            quotes={readPdfMarks(splitTab.content)}
                            onEditMarks={(edit) => {
                              if (edit.kind !== 'undo' && edit.kind !== 'redo' && inkRefused(splitTab.path)) return true
                              const note = noteName(splitTab.path)
                              const apply = () => {
                                const path = pathOfNote(note)
                                if (splitPathRef.current !== path || tabHoldsRef.current[path]) return true
                                const next = pdfMarkHistory.apply(path, latestNoteContent(path) ?? splitTab.content, edit)
                                if (next !== null) updateContentFor(path, next)
                                return next !== null
                              }
                              const checked = pdfMarkHistory.checked(splitTab.path, edit.kind)
                              if (!checked) return apply()
                              void checked.then(apply)
                              return true
                            }}
                          />
                        </SafeBoundary>
                      </Suspense>
                    ) : (
                    <div className="editor-pane">
                      <SafeBoundary name="Zweite Notiz" fallbackTitle="Die zweite Notiz ist abgestürzt">
                        <MarkdownEditor
                          ref={splitEditorRef}
                          key={`split-${noteName(splitTab.path)}`}
                          content={splitTab.content}
                          onChange={(content) => updateContentFor(splitTab.path, content)}
                          onSave={async (content) => { await saveContent(splitTab.path, content) }}
                          onEditActivity={(activity) => recordEditActivityFor(splitTab.path, activity)}
                          foldKey={headingFoldKey(headingFoldScopeRef.current, splitTab.path)}
                          notePath={splitTab.path}
                          onOpenLink={(href) => { void openHyperlink(href, splitTab.path) }}
                          settings={settings}
                          paperMode
                          readOnly={(drawingOpen && focusedPane === 'split') || Boolean(tabHolds[splitTab.path]) || mutatingEntryPaths.some((entry) => splitTab.path === entry || splitTab.path.startsWith(`${entry}/`))}
                          onTypingHeld={typingHeld}
                          joining={noteLockHoldsKeys(false, tabHolds[splitTab.path]) && !(drawingOpen && focusedPane === 'split')}
                        />
                      </SafeBoundary>
                    </div>
                    )}
                    {drawingOpen && focusedPane === 'split' && loadSplitInk ? (
                      <SafeBoundary name="Handschrift (zweite Spalte)" fallbackTitle="Die zweite Stiftebene ist abgestürzt">
                        <SplitInkEditor path={splitTab.path} noteName={noteName(splitTab.path)} title={`Handschrift · ${splitTab.title}`} load={loadSplitInk} settings={settings} paper={normalizePaperStyle(notePaperByPath[splitTab.path] ?? settings.paperStyle)} onSaveDrawing={saveDrawingAsset} onUnsavedInk={keepUnsavedInk} onOtherNote={() => openOtherNoteRef.current(splitTab.path)} takeCarriedInk={() => {
                          const waiting = takeWaitingInk(splitTab.path, null)
                          if (waiting) window.setTimeout(() => { if (!splitInkFlushRef.current?.board()?.penDown()) void flushSplitInk() }, 0)
                          return waiting
                        }} flushRef={splitInkFlushRef} />
                      </SafeBoundary>
                    ) : loadSplitInk && (
                      <SafeBoundary name="Handschrift (zweite Spalte)" fallbackTitle="Die Handschrift-Vorschau ist abgestürzt">
                        <InkPreviewLayer load={loadSplitInk} key={noteName(splitTab.path)} initial={splitInkInitial} smoothing={settings.smoothing} reloadKey={`${drawingSession.key}:${keptTurn}`} />
                      </SafeBoundary>
                    )}
                  </article>
                </PaperView>
                </section>
              )}
              </div>
              </>
            ) : (
              <div className={`editor-placeholder ${recentClosedNotes.length ? 'has-recent' : ''}`}>
                <div className="placeholder-glyph"><BookOpen size={28} /></div>
                <span className="eyebrow">Bereit für deine nächste Idee</span>
                <h2>Dein Wissen, in deiner Hand</h2>
                <p>Schreibe mit Tastatur und Stift auf derselben Seite, importiere ein PDF als eigene Notiz oder starte mit einem Arbeitsblatt.</p>
                <div className="placeholder-actions">
                  <button className="primary-button" type="button" onClick={() => void createNote()}><FilePlus2 size={14} /> Neue Notiz</button>
                  <button className="secondary-button" type="button" onClick={() => void importFiles()}>{window.fanotes.importFiles ? <><FileInput size={14} /> Importieren</> : <><FileText size={14} /> PDF</>}</button>
                  <button className="secondary-button" type="button" onClick={openWorksheetImport}><FileUp size={14} /> Arbeitsblatt</button>
                </div>
                {recentClosedNotes.length > 0 && (
                  <div className="placeholder-recent">
                    <h3>Zuletzt geöffnete Notizen</h3>
                    {recentClosedNotes.map((note) => (
                      <button key={note.path} type="button" onClick={() => void openNote(note.path)}>
                        <FileText aria-hidden="true" size={14} />
                        <span data-i18n-ignore="">{note.title}</span>
                      </button>
                    ))}
                  </div>
                )}
                <button className="placeholder-command" type="button" onClick={() => setPaletteOpen(true)}><Command size={13} /> Alle Aktionen mit <kbd>Strg+P</kbd></button>
              </div>
              )}
            </Suspense>
            </div>
          </div>
        </main>

        {inspectorVisible && !overviewOpen && !studyOpen && !htmlActivePath && !homeworkOpen && !calendarOpen && !kantiOpen && !glyphenWerkOpen && !(inspectorTab && (inspectorTab.kind === 'pdf' || isPdfNotePath(inspectorTab.path))) && <Suspense fallback={null}><RightInspector content={inspectorTab?.content ?? ''} path={inspectorTab?.path} notes={inspectorNotes} onShowHistory={() => { void openHistory() }} onJumpToLine={(line) => { commandEditor()?.revealLine(line) }} onOpenNote={(path) => { void openNote(path) }} /></Suspense>}
        {addonState.dockOpen && addonState.panels.length > 0 && !glyphenWerkOpen && <Suspense fallback={null}><SafeBoundary name="Add-on-Dock" fallbackTitle="Das Add-on-Dock ist abgestürzt"><AddonPanelDock panels={addonState.panels} activeKey={addonState.activePanel} runtime={addonRuntime} onClose={() => addonRuntime.setDockOpen(false)} /></SafeBoundary></Suspense>}
        {searchOpen && <SearchPanel query={searchQuery} hits={searchHits} loading={searchLoading} failed={searchFailed} focus={searchFocus} onQueryChange={(value) => { if (!value) lastSearchRef.current = ''; setSearchQuery(value) }} onOpen={(hit) => { void openSearchHit(hit) }} onClose={closeSearch} />}
      </div>

      {exportDialog && <Suspense fallback={null}><NoteExportDialog title={exportDialog.title} kind={exportDialog.kind} sidePages={pdfSide.shown} onExport={runNoteExport} onClose={() => setExportDialog(null)} /></Suspense>}

      {moveToPaths && (
        <MoveToDialog
          label={moveToPaths.length === 1 ? stripExtension(fileName(moveToPaths[0])) : uiFormat('{p1} Einträge', '{p1} entries', { p1: moveToPaths.length })}
          targets={moveTargets(tree, moveToPaths)}
          last={lastMoveFolderRef.current}
          onPick={(folder) => void moveEntriesTo(moveToPaths, folder)}
          onClose={() => setMoveToPaths(null)}
        />
      )}
      {quickCaptureOpen && <QuickCaptureDialog onSave={captureToInbox} onClose={() => setQuickCaptureOpen(false)} />}

      {folderPathTarget && (
        <FolderPathDialog
          folderName={folderPathTarget.split('/').pop() || folderPathTarget}
          folderPath={folderPathTarget}
          initialPaths={folderPathInitial}
          folderChoices={[...folderPaths(tree)].filter((path) => path !== folderPathTarget && !path.startsWith(`${folderPathTarget}/`) && !folderPathTarget.startsWith(`${path}/`)).sort((left, right) => left.localeCompare(right, 'de'))}
          usesVaultFolders={window.fanotes.platform === 'web' || window.fanotes.platform === 'browser-preview'}
          busy={folderPathBusy}
          error={folderPathError}
          moved={folderPathMoved}
          conflicts={folderPathConflicts}
          onBrowse={() => window.fanotes.pickFolderLocation()}
          onClose={() => { if (!folderPathBusy) setFolderPathTarget(null) }}
          onSave={(paths, moveContents) => { void saveFolderPath(paths, moveContents) }}
        />
      )}
      {cardsOpen && activeTab && <Suspense fallback={null}><FlashcardReview markdown={activeTab.content} title={activeTab.title} onSave={(markdown) => updateContentFor(activeTab.path, markdown)} onClose={() => setCardsOpen(false)} /></Suspense>}
      {backupBrowser && (
        <Suspense fallback={null}>
          <SafeBoundary name="Backups" fallbackTitle="Die Backups sind abgestürzt">
            <BackupBrowser
              notePaths={backupBrowser.notePaths}
              activePath={activePath || null}
              initialFilter={backupBrowser.filter}
              onClose={() => setBackupBrowser(null)}
              readCurrent={readLiveNoteText}
              onSnapshotActive={snapshotActiveNote}
              isShared={(path) => userShares.isAccepted(path)}
              onRestore={restoreBackupEntry}
              onDeleteBackup={deleteBackupEntry}
              onCopyAsNote={copyBackupAsNote}
              onCopyVersion={window.fanotes.copyNoteHistory ? copyVersionAsNote : undefined}
            />
          </SafeBoundary>
        </Suspense>
      )}
      {whatsNew.openVersion && <Suspense fallback={null}><SafeBoundary name="Neuigkeiten"><WhatsNewCard version={whatsNew.openVersion} onClose={whatsNew.close} /></SafeBoundary></Suspense>}
      {paletteOpen && <Suspense fallback={null}><SafeBoundary name="Befehlspalette"><CommandPalette actions={paletteMode === 'shortcuts' ? shortcutOverviewActions : paletteActions} mode={paletteMode} rankNotes={rankNotesForPalette} activePath={activePath} onOpenNote={(path) => void openNote(path)} onOpenNoteInSplit={(path) => void openInSplit(path)} onClose={closePalette} /></SafeBoundary></Suspense>}
      <ProfileOverviewPublisher settings={settings} account={syncState.account} authHeaders={() => syncEngine.authHeaders()} />
      {settings.storiesEnabled && storyImportParent !== undefined && <Suspense fallback={null}><SafeBoundary name="Import" fallbackTitle="Der Import ist abgestürzt"><StoryImportDialog onImport={(story) => importStoryFile(story)} onClose={() => setStoryImportParent(undefined)} /></SafeBoundary></Suspense>}
      {writingPath && (
        <Suspense fallback={<div className="editor-module-loading"><LoaderCircle className="spin" size={20} /><span>Schreibmodus wird geladen …</span></div>}>
          <SafeBoundary name="Schreiben" fallbackTitle="Der Schreibmodus ist abgestürzt">
            <WritingMode
              key={writingPath}
              path={writingPath}
              onClose={() => { setWritingPath(null); void refreshTree(); syncEngine.notifyLocalChange() }}
              onSaved={() => { syncEngine.notifyLocalChange(); void import('./lib/docSearch/service').then(({ docSearch }) => docSearch.notifyStoryChanged(writingPath)) }}
            />
          </SafeBoundary>
        </Suspense>
      )}
      {oneNoteDialogOpen && <Suspense fallback={null}><SafeBoundary name="OneNote-Import" fallbackTitle="Der OneNote-Import ist abgestürzt"><OneNoteImportDialog folders={oneNoteFolders} onClose={() => setOneNoteDialogOpen(false)} onImported={finishOneNoteImport} /></SafeBoundary></Suspense>}
      {penDialogOpen && <Suspense fallback={null}><SafeBoundary name="Stift- und Tablett-Tasten"><PenBindingsDialog settings={settings} onChange={applySettings} onClose={() => setPenDialogOpen(false)} /></SafeBoundary></Suspense>}
      {settingsOpen && <Suspense fallback={null}><SafeBoundary name="Einstellungen" fallbackTitle="Die Einstellungen sind abgestürzt"><SettingsModal syncEngine={syncApi ? syncEngine : undefined} syncState={syncState} initialSection={settingsSection} initialTarget={settingsTarget} platform={window.fanotes.platform} settings={settings} vaultPath={bootstrap.vaultPath} updateState={updateState} onChange={applySettings} onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); setSettingsTarget(undefined) }} onSelectVault={() => void selectVault()} onOpenGlyphenWerk={() => { setSettingsOpen(false); openGlyphenWerk() }} onOpenBackups={() => { setSettingsOpen(false); openBackupBrowser('all') }} onOpenAddonStore={() => { setSettingsOpen(false); openAddonStore() }} onConfigurePen={isWeb ? undefined : () => { setSettingsOpen(false); setPenDialogOpen(true) }} onCustomizeToolbar={toolbarProfiles.available ? () => { setSettingsOpen(false); setToolbarDialog({ kind: 'customize' }) } : undefined} addonSummary={{ installed: addonState.installed.length, running: addonState.installed.filter((record) => addonState.statuses[record.id]?.state === 'running').length }} onImportTraining={importTrainingFromSettings} onImportOneNote={importOneNote} onCheckUpdate={checkForUpdates} onDownloadUpdate={downloadUpdate} onInstallUpdate={installUpdate} onInstallUpdateOnQuit={installUpdateOnQuit} onResetSettings={resetSettings} onResetAppData={resetAppData} onOpenWhatsNew={whatsNew.openManually} onOpenBugReport={() => { setSettingsOpen(false); setBugReportOpen(true) }} onConvertNotes={convertAllNotesToCurrentStandard} onConvertFamd={convertAllFamdNotes} remoteSupportSession={remoteSupportSession} onRemoteSupportStart={startRemoteSupport} onRemoteSupportStop={stopRemoteSupport} /></SafeBoundary></Suspense>}
      {addonStoreOpen && <Suspense fallback={null}><SafeBoundary name="Add-on-Store" fallbackTitle="Der Add-on-Store ist abgestürzt"><AddonStoreModal open onClose={() => setAddonStoreOpen(false)} runtime={addonRuntime} runtimeState={addonState} source={addonSource} fetchText={addonFetchText} onOpenExternal={(url) => { void window.fanotes.openExternal(url).catch(() => toast('Der Link konnte nicht geöffnet werden.', 'error')) }} toast={toast} sourceText={settings.addonSource} onChangeSource={(value) => { addonIndexCache.reset(); applySettings({ ...settingsRef.current, addonSource: value }) }} autoUpdate={settings.addonsAutoUpdate} onChangeAutoUpdate={(value) => applySettings({ ...settingsRef.current, addonsAutoUpdate: value })} /></SafeBoundary></Suspense>}
      {addonPrompt && <Suspense fallback={null}><SafeBoundary name="Add-on-Eingabe" fallbackTitle="Der Add-on-Dialog ist abgestürzt"><AddonPromptDialog request={addonPrompt} /></SafeBoundary></Suspense>}
      {shareJoin && (
        <div className="modal-backdrop confirm-backdrop" role="presentation">
          <section ref={shareJoinDialogRef} className="confirm-dialog share-link-dialog" role="dialog" aria-modal="true" aria-labelledby="fanotes-share-join-title">
            <header className="confirm-dialog-header">
              <span className="confirm-dialog-icon"><FolderOpen size={16} /></span>
              <div><h3 id="fanotes-share-join-title">In welchem Ordner soll die geteilte Datei liegen?</h3></div>
            </header>
            <div className="confirm-dialog-body">
              <b className="share-link-title" data-i18n-ignore>{shareJoin.share.title}</b>
              {shareJoin.step === 'folder' && shareJoin.folders.map((folder) => (
                <button
                  key={folder || 'root'}
                  type="button"
                  className="secondary-button"
                  onClick={() => { void finishShareJoin(chooseShareFolder(shareJoin, folder)) }}
                >
                  {folder ? <span data-i18n-ignore="">{folder}</span> : 'Oberste Ebene'}
                </button>
              ))}
            </div>
            <div className="confirm-dialog-actions">
              <button type="button" className="secondary-button" onClick={() => setShareJoin(null)}>Abbrechen</button>
            </div>
          </section>
        </div>
      )}
      {shareUsernameAsk && (
        <ShareUsernameDialog
          purpose={shareUsernameAsk.purpose}
          initial={deviceUsernameOf(settings)}
          signedIn={Boolean(syncState.account)}
          onClaim={claimShareUsername}
          onDone={(identity) => {
            const ask = shareUsernameAsk
            setShareUsernameAsk(null)
            ask.resolve(identity)
          }}
        />
      )}
      {shareWithUser && (
        <ShareWithUserDialog
          target={shareWithUser}
          signedIn={Boolean(syncState.account)}
          onClose={() => setShareWithUser(null)}
          onFound={(pick) => setShareWithUser((target) => (target && target === shareWithUser ? { ...target, path: pick.path, name: fileName(pick.path), ...(target.kind === 'note' ? { pick: Promise.resolve(pick) } : {}) } : target))}
          onOpenAccountSettings={() => { setShareWithUser(null); openSettings('sync') }}
          onClaimUsername={async (name) => { await claimShareUsername(name) }}
          toast={toast}
        />
      )}
      {shareLinkDialog && (
        <ShareLinkDialog
          ref={shareLinkDialogRef}
          state={shareLinkDialog}
          onClose={() => setShareLinkDialog(null)}
          onCopied={(copied) => { if (!copied) toast('Kopieren wurde vom Browser blockiert.', 'error') }}
        />
      )}
      {unsavedRecovery.offer && !whatsNew.openVersion && !closeGuard.summary && <UnsavedRecoveryDialog recovery={unsavedRecovery} />}
      <UnsavedAtCloseDialog guard={closeGuard} />
      <ConfirmDialog
        open={Boolean(confirmRequest)}
        title={confirmRequest?.title}
        message={confirmRequest?.message ?? ''}
        confirmLabel={confirmRequest?.confirmLabel}
        danger={confirmRequest?.danger}
        onCancel={() => {
          confirmRequest?.resolve(false)
          setConfirmRequest(null)
        }}
        onConfirm={() => {
          confirmRequest?.resolve(true)
          setConfirmRequest(null)
        }}
      />
      {workRequestsOpen && <Suspense fallback={null}><SafeBoundary name="Fehler & Wünsche"><WorkRequestsPanel client={workRequestsClient} version={updateState.currentVersion} platform={window.fanotes.platform} onClose={() => setWorkRequestsOpen(false)} onSent={() => toast('Anfrage wurde gesendet.', 'success')} /></SafeBoundary></Suspense>}
      {bugReportOpen && <Suspense fallback={null}><SafeBoundary name="Fehlerbericht"><BugReportModal version={updateState.currentVersion} platform={window.fanotes.platform} onClose={() => setBugReportOpen(false)} onSent={() => toast('Fehlerbericht wurde an fanotes.fasrv.ch gesendet.', 'success')} /></SafeBoundary></Suspense>}
      {aiActionsAvailable && <AiActions settings={settings} connected={aiAskConnected} title={activeTab?.title ?? ''} notePath={activeTab?.path ?? null} isPdf={isPdfActive} pdfPath={isPdfActive && activeTab ? activeTab.path : null} readOnly={activeEntryMutating}
        request={aiActionsRequest} getDocumentContext={aiAskDocumentContext} getEditor={() => commandEditor()} transformNote={transformActiveNote} insertTextBox={insertAiTextBox} textBoxesReadOnly={textFieldsReadOnly}
        getVaultNotes={() => [...filePaths(tree)].filter((path) => path !== activePath && /\.md$/iu.test(path)).map((path) => ({ title: stripExtension(fileName(path)), relativePath: path }))}
        onSettingsChange={(changes) => applySettings({ ...settingsRef.current, ...changes })} onOpenProvider={openLmStudio}
        onApplyPdfMarks={(found) => {
          if (!activeTab || !isPdfActive) return
          if (activeEntryMutating) { toast('Diese Notiz ist während der Dateiaktion schreibgeschützt.', 'error'); return }
          const current = pendingWrites.current.get(activeTab.path) ?? activeTab.content
          updateContentFor(activeTab.path, highlightPdfImportantMarks(current, found))
          toast('Wichtige Stellen wurden mit dem Textmarker markiert.', 'success')
        }} toast={toast} />}
      {lmStudioOpen && <Suspense fallback={null}><AiPanel settings={settings} onSettingsChange={(changes) => applySettings({ ...settingsRef.current, ...changes })} onClose={() => setLmStudioOpen(false)} /></Suspense>}
      {noteInsert.element}
      {insertPdf && <Suspense fallback={null}>
        <InsertPdfDialog
          name={insertPdf.name}
          pageCount={insertPdf.pageCount}
          target={insertPdf.target}
          busy={insertPdfBusy}
          progress={insertPdfProgress}
          error={insertPdfError}
          onConfirm={(choice) => void confirmInsertPdf(choice)}
          onCancel={closeInsertPdf}
        />
      </Suspense>}
      {worksheetImportOpen && <div className="modal-backdrop worksheet-import-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) setWorksheetImportOpen(false) }}>
        <section ref={worksheetDialogRef} className="worksheet-import-dialog" role="dialog" aria-modal="true" aria-labelledby="worksheet-import-title">
          <header><div><span><FileUp size={19} /></span><div><small>Bild oder PDF</small><h2 id="worksheet-import-title">Arbeitsblatt importieren</h2></div></div><button type="button" aria-label="Schließen" onClick={() => setWorksheetImportOpen(false)}><X size={17} /></button></header>
          <p>Das Arbeitsblatt bleibt Teil deines Vaults. Anschließend kannst du direkt darauf Textfelder platzieren oder mit dem Grafiktablett schreiben.</p>
          <div className="worksheet-import-options">
            <button type="button" disabled={!activeTab || worksheetImportBusy} onClick={() => void importWorksheet('current')}><span><Files size={22} /></span><strong>In aktuelle Notiz</strong><small>{activeTab ? <span data-i18n-ignore="">{activeTab.title}</span> : 'Keine Notiz geöffnet'}</small></button>
            <button type="button" disabled={worksheetImportBusy} onClick={() => void importWorksheet('new')}><span><FilePlus2 size={22} /></span><strong>Als neue Notiz</strong><small>Dateiname wird zum Notiztitel</small></button>
            <button type="button" className="onenote-import-option" disabled={isWeb} onClick={() => void importOneNote().catch((error) => toast(error instanceof Error ? error.message : 'OneNote-Import fehlgeschlagen.', 'error'))}><span><NotebookTabs size={22} /></span><strong>Microsoft OneNote</strong><small>{isWeb ? 'In der Linux- oder Windows-App' : 'Seiten und Zielordner wählen, Handschrift bleibt Handschrift'}</small></button>
          </div>
          <footer><small>PDF · Bilder · ONE · ONETOC2 · ONEPKG · ZIP</small><button type="button" className="secondary-button" onClick={() => setWorksheetImportOpen(false)}>Abbrechen</button></footer>
        </section>
      </div>}
      {Boolean(window.fanotes.diagnostics) && settings.diagnosticsEnabled && !settings.diagnosticsNoticeSeen && !settingsOpen && (
        <SendDataNotice
          onDismiss={() => applySettings({ ...settingsRef.current, diagnosticsNoticeSeen: true })}
          onTurnOff={() => applySettings({ ...settingsRef.current, diagnosticsEnabled: false, diagnosticsNoticeSeen: true })}
          onOpenSettings={() => { applySettings({ ...settingsRef.current, diagnosticsNoticeSeen: true }); openSettings('senddata') }}
        />
      )}
      {officeBusy && (
        <div className="office-busy" role="status" aria-live="polite">
          <LoaderCircle className="spin" size={16} aria-hidden="true" />
          <span>{officeBusy.reconvert ? 'Original wird neu umgewandelt …' : isImageDocumentPath(officeBusy.path) ? 'Bild wird geöffnet …' : 'Dokument wird in ein PDF umgewandelt …'}</span>
        </div>
      )}
      {!isWeb && isPdfActive && activeTab && window.fanotes.readOfficeSource && <OfficeSourceNotice path={activeTab.path} onReconvert={(source) => void reconvertOffice(source)} />}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions">{toasts.filter((item) => item.kind !== 'error' || !closeGuard.active).map((item) => <div className={`toast ${item.kind}${item.brief ? ' is-brief' : ''}${item.notice ? ' is-notice' : ''}${item.notice === 'why' ? ' is-why' : ''}`} role={item.kind === 'error' ? 'alert' : 'status'} key={item.id}>{item.kind === 'success' ? <CheckCircle2 size={16} /> : item.kind === 'error' ? <CircleAlert size={16} /> : <Info size={16} />}<span>{item.message}</span>{item.action && <button type="button" className="toast-action" onClick={() => { const run = item.action?.run; dismissToast(item.id); run?.() }}>{item.action.label}</button>}{!item.brief && <button type="button" aria-label="Meldung schließen" onClick={() => dismissToast(item.id)}><X size={13} /></button>}</div>)}</div>
      {toolbarDialog?.kind === 'customize' && (
        <Suspense fallback={null}>
          <ToolbarCustomizeDialog
            doc={toolbarProfiles.doc}
            active={toolbarProfiles.active}
            activePath={activePath ?? null}
            initialSurface={toolbarDialog.surface}
            onChange={toolbarProfiles.update}
            onClose={() => setToolbarDialog(null)}
          />
        </Suspense>
      )}
      {toolbarDialog?.kind === 'folder' && (
        <Suspense fallback={null}>
          <ToolbarFolderDialog
            folder={toolbarDialog.folder}
            doc={toolbarProfiles.doc}
            active={toolbarProfiles.active}
            onChange={toolbarProfiles.update}
            onClose={() => setToolbarDialog(null)}
            onCustomize={() => setToolbarDialog({ kind: 'customize' })}
          />
        </Suspense>
      )}
    </div>
    </ToolbarLayoutProvider>
  )
}
