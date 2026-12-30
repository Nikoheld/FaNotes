'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

const CHANNELS = Object.freeze({
  diagnosticsRecord: 'fanotes:diagnostics-record',
  diagnosticsStatus: 'fanotes:diagnostics-status',
  diagnosticsPreview: 'fanotes:diagnostics-preview',
  diagnosticsResetId: 'fanotes:diagnostics-reset-id',
  diagnosticsDeleteRemote: 'fanotes:diagnostics-delete-remote',
  auditRecord: 'fanotes:audit-record',
  auditJournal: 'fanotes:audit-journal',
  auditAccess: 'fanotes:audit-access',
  auditAccessChanged: 'fanotes:audit-access-changed',
  auditAsk: 'fanotes:audit-ask',
  auditAnswer: 'fanotes:audit-answer',
  handwritingLearning: 'fanotes:handwriting-learning',
  bootstrap: 'fanotes:bootstrap',
  rendererReady: 'fanotes:renderer-ready',
  completeOnboarding: 'fanotes:complete-onboarding',
  getCachedTree: 'fanotes:get-cached-tree',
  getFastTree: 'fanotes:get-fast-tree',
  selectVault: 'fanotes:select-vault',
  getTree: 'fanotes:get-tree',
  entryMissing: 'fanotes:entry-missing',
  vaultChanged: 'fanotes:vault-changed',
  readFile: 'fanotes:read-file',
  readNoteTagSources: 'fanotes:read-note-tag-sources',
  rememberNoteTags: 'fanotes:remember-note-tags',
  shareSource: 'fanotes:share-source',
  writeFile: 'fanotes:write-file',
  readRecognitionModel: 'fanotes:read-recognition-model',
  writeRecognitionModel: 'fanotes:write-recognition-model',
  readPdfOcr: 'fanotes:read-pdf-ocr',
  writePdfOcr: 'fanotes:write-pdf-ocr',
  readPageText: 'fanotes:read-page-text',
  writePageText: 'fanotes:write-page-text',
  recognizeIndexLine: 'fanotes:recognize-index-line',
  getOcrIndexInfo: 'fanotes:get-ocr-index-info',
  createNote: 'fanotes:create-note',
  convertFamdNotes: 'fanotes:convert-famd-notes',
  createFolder: 'fanotes:create-folder',
  setFolderColor: 'fanotes:set-folder-color',
  storyRead: 'fanotes:story-read',
  storyWrite: 'fanotes:story-write',
  storyList: 'fanotes:story-list',
  storyCreate: 'fanotes:story-create',
  setFileColor: 'fanotes:set-file-color',
  getFolderLocations: 'fanotes:get-folder-locations',
  pickFolderLocation: 'fanotes:pick-folder-location',
  setFolderLocations: 'fanotes:set-folder-locations',
  renameEntry: 'fanotes:rename-entry',
  duplicateFolder: 'fanotes:duplicate-folder',
  moveEntry: 'fanotes:move-entry',
  trashEntry: 'fanotes:trash-entry',
  filesGoneWith: 'fanotes:files-gone-with',
  famdOwner: 'fanotes:whose-famd',
  pdfOwnName: 'fanotes:pdf-own-name',
  restoreTrashed: 'fanotes:restore-trashed',
  search: 'fanotes:search',
  saveDrawing: 'fanotes:save-drawing',
  listDrawings: 'fanotes:list-drawings',
  readDrawing: 'fanotes:read-drawing',
  readFamdInk: 'fanotes:read-famd-ink',
  readBareInk: 'fanotes:read-bare-ink',
  readInkJudgement: 'fanotes:read-ink-judgement',
  inkNoteTaken: 'fanotes:ink-note-taken',
  hasInkReading: 'fanotes:has-ink-reading',
  nextUnreadInk: 'fanotes:next-unread-ink',
  saveInkReading: 'fanotes:save-ink-reading',
  readPdfSidePages: 'fanotes:read-pdf-side-pages',
  writePdfSidePages: 'fanotes:write-pdf-side-pages',
  resolvePdfFrame: 'fanotes:resolve-pdf-frame',
  readNotePageStats: 'fanotes:read-note-page-stats',
  notePdfFile: 'fanotes:note-pdf-file',
  readAccountStats: 'fanotes:read-account-stats',
  writeAccountStats: 'fanotes:write-account-stats',
  readNotePaperStyle: 'fanotes:read-note-paper-style',
  setNotePaperStyle: 'fanotes:set-note-paper-style',
  readNoteLinks: 'fanotes:read-note-links',
  writeNoteLinks: 'fanotes:write-note-links',
  readNoteBackups: 'fanotes:read-note-backups',
  readNoteBackupSummary: 'fanotes:read-note-backup-summary',
  writeNoteBackups: 'fanotes:write-note-backups',
  writeNoteTextFields: 'fanotes:write-note-text-fields',
  mergeNoteTextFields: 'fanotes:merge-note-text-fields',
  writeNoteAnnotations: 'fanotes:write-note-annotations',
  readNoteCompanion: 'fanotes:read-note-companion',
  readSubjectBooks: 'fanotes:read-subject-books',
  writeSubjectBooks: 'fanotes:write-subject-books',
  readToolbarProfiles: 'fanotes:read-toolbar-profiles',
  readSchoolSubjects: 'fanotes:read-school-subjects',
  writeSchoolSubjects: 'fanotes:write-school-subjects',
  writeToolbarProfiles: 'fanotes:write-toolbar-profiles',
  importSubjectBook: 'fanotes:import-subject-book',
  openSubjectBookPopout: 'fanotes:open-subject-book-popout',
  closeSubjectBookPopout: 'fanotes:close-subject-book-popout',
  subjectBookPopoutClosed: 'fanotes:subject-book-popout-closed',
  importWorksheet: 'fanotes:import-worksheet',
  importWorksheetFromData: 'fanotes:import-worksheet-from-data',
  importPdfNote: 'fanotes:import-pdf-note',
  importFiles: 'fanotes:import-files',
  importOfficeDocument: 'fanotes:import-office-document',
  readOfficeSource: 'fanotes:read-office-source',
  createPdfNoteFromBytes: 'fanotes:create-pdf-note-from-bytes',
  pickPdfToInsert: 'fanotes:pick-pdf-to-insert',
  appendPdfNoteBytes: 'fanotes:append-pdf-note-bytes',
  restorePdfNoteBytes: 'fanotes:restore-pdf-note-bytes',
  importDroppedFile: 'fanotes:import-dropped-file',
  importOneNote: 'fanotes:import-onenote',
  importOneNotePages: 'fanotes:import-onenote-pages',
  cancelOneNoteImport: 'fanotes:cancel-onenote-import',
  closeOneNote: 'fanotes:close-onenote',
  oneNoteProgress: 'fanotes:onenote-progress',
  noteInsertPick: 'fanotes:note-insert-pick',
  noteInsertOpen: 'fanotes:note-insert-open',
  noteInsertSourcePdf: 'fanotes:note-insert-source-pdf',
  noteInsertBlankPages: 'fanotes:note-insert-blank-pages',
  noteInsertSourcePictures: 'fanotes:note-insert-source-pictures',
  noteInsertSourceBlocks: 'fanotes:note-insert-source-blocks',
  noteInsertApply: 'fanotes:note-insert-apply',
  noteInsertAdjust: 'fanotes:note-insert-adjust',
  noteInsertUndo: 'fanotes:note-insert-undo',
  noteInsertRedo: 'fanotes:note-insert-redo',
  noteInsertClose: 'fanotes:note-insert-close',
  noteInsertForget: 'fanotes:note-insert-forget',
  noteInsertProgress: 'fanotes:note-insert-progress',
  readWorksheet: 'fanotes:read-worksheet',
  readWorksheetHtml: 'fanotes:read-worksheet-html',
  saveWorksheet: 'fanotes:save-worksheet',
  deleteWorksheet: 'fanotes:delete-worksheet',
  worksheetJournal: 'fanotes:worksheet-journal',
  listNoteHistory: 'fanotes:list-note-history',
  readNoteHistory: 'fanotes:read-note-history',
  managedNoteVersions: 'fanotes:managed-note-versions',
  keepNoteHistoryPoint: 'fanotes:keep-note-history-point',
  listOtherNoteHistories: 'fanotes:list-other-note-histories',
  copyNoteHistory: 'fanotes:copy-note-history',
  storageUse: 'fanotes:storage-use',
  freeStorage: 'fanotes:free-storage',
  restoreNoteHistoryFiles: 'fanotes:restore-note-history-files',
  exportNotePdf: 'fanotes:export-note-pdf',
  renderNoteHtmlPdf: 'fanotes:render-note-html-pdf',
  cancelNoteHtmlPdf: 'fanotes:render-note-html-pdf-cancel',
  readAssetDataUrl: 'fanotes:read-asset-data-url',
  readAssetBytes: 'fanotes:read-asset-bytes',
  readHtmlFile: 'fanotes:read-html-file',
  storeHtmlImage: 'fanotes:store-html-image',
  loadSpellingResources: 'fanotes:load-spelling-resources',
  loadSpellingWordCandidates: 'fanotes:load-spelling-word-candidates',
  loadHandwritingRecognitionResources: 'fanotes:load-handwriting-recognition-resources',
  recognizeNativeHandwritingLine: 'fanotes:recognize-native-handwriting-line',
  recognizeInkLine: 'fanotes:recognize-ink-line',
  inkPersonalModel: 'fanotes:ink-personal-model',
  enhancedMathGetState: 'fanotes:enhanced-math-get-state',
  enhancedMathInstall: 'fanotes:enhanced-math-install',
  enhancedMathRecognize: 'fanotes:enhanced-math-recognize',
  qwenVisionGetState: 'fanotes:qwen-vision-get-state',
  qwenVisionInstall: 'fanotes:qwen-vision-install',
  qwenVisionRecognize: 'fanotes:qwen-vision-recognize',
  lmStudioListModels: 'fanotes:lm-studio-list-models',
  lmStudioTransform: 'fanotes:lm-studio-transform',
  aiListModels: 'fanotes:ai-list-models',
  aiTransform: 'fanotes:ai-transform',
  aiAsk: 'fanotes:ai-ask',
  aiTest: 'fanotes:ai-test',
  aiChat: 'fanotes:ai-chat',
  aiCancel: 'fanotes:ai-cancel',
  aiStream: 'fanotes:ai-stream',
  aiCapabilities: 'fanotes:ai-capabilities',
  aiCli: 'fanotes:ai-cli',
  grokBuild: 'fanotes:grok-build',
  mcpLocal: 'fanotes:mcp-local',
  loadSecureSettings: 'fanotes:load-secure-settings',
  secretsEncrypted: 'fanotes:secrets-encrypted',
  saveSettings: 'fanotes:save-settings',
  resetAppData: 'fanotes:reset-app-data',
  updateGetState: 'fanotes:update-get-state',
  updateCheck: 'fanotes:update-check',
  updateDownload: 'fanotes:update-download',
  updateInstall: 'fanotes:update-install',
  updateInstallLater: 'fanotes:update-install-later',
  updateState: 'fanotes:update-state',
  revealInFolder: 'fanotes:reveal-in-folder',
  openOutside: 'fanotes:open-outside',
  showFanoteContents: 'fanotes:fanote-show-contents',
  fanoteFlushArchive: 'fanotes:fanote-flush-archive',
  windowNotes: 'fanotes:read-window-notes',
  noteReplaced: 'fanotes:note-replaced',
  takeReplacedNote: 'fanotes:take-replaced-note',
  showsReplacedNote: 'fanotes:read-replaced-note-shown',
  openExternal: 'fanotes:open-external',
  schoolFetch: 'fanotes:school-fetch',
  schoolNotify: 'fanotes:school-notify',
  schoolOpen: 'fanotes:school-open',
  addonsFetch: 'fanotes:addons-fetch',
  addonsList: 'fanotes:addons-list',
  addonsSave: 'fanotes:addons-save',
  addonsRemove: 'fanotes:addons-remove',
  addonsReadFile: 'fanotes:addons-read-file',
  addonsWriteFiles: 'fanotes:addons-write-files',
  addonsReadData: 'fanotes:addons-read-data',
  addonsWriteData: 'fanotes:addons-write-data',
  addonsNetFetch: 'fanotes:addons-net-fetch',
  fanoteConvertStatus: 'fanotes:fanote-convert-status',
  fanoteConvertBatch: 'fanotes:fanote-convert-batch',
  fanoteConvertStragglers: 'fanotes:fanote-convert-stragglers',
  fanoteConvertRevert: 'fanotes:fanote-convert-revert',
  fanoteConvertBackups: 'fanotes:fanote-convert-backups',
  fanoteConvertDeleteBackup: 'fanotes:fanote-convert-delete-backup',
  fanoteConvertExport: 'fanotes:fanote-convert-export',
  fanoteConvertPreflight: 'fanotes:fanote-convert-preflight',
  fanoteConvertRemoved: 'fanotes:fanote-convert-removed',
  fanoteConvertSetAsideList: 'fanotes:fanote-convert-set-aside-list',
  fanoteConvertArchives: 'fanotes:fanote-convert-archives',
  fanoteNewNotePolicy: 'fanotes:fanote-new-note-policy',
  fanoteImportPending: 'fanotes:fanote-import-pending',
  fanoteImportRun: 'fanotes:fanote-import-run',
  fanoteImportRemoved: 'fanotes:fanote-import-removed',
  syncVaultId: 'fanotes:sync-vault-id',
  syncScan: 'fanotes:sync-scan',
  syncRead: 'fanotes:sync-read',
  syncWrite: 'fanotes:sync-write',
  syncRemove: 'fanotes:sync-remove',
  syncUnavailable: 'fanotes:sync-unavailable',
  syncVaultMark: 'fanotes:sync-vault-mark',
  syncOtherStateNames: 'fanotes:sync-other-state-names',
  syncArriving: 'fanotes:sync-arriving',
  syncStat: 'fanotes:sync-stat',
  syncReadState: 'fanotes:sync-read-state',
  syncWriteState: 'fanotes:sync-write-state',
  syncReadSecrets: 'fanotes:sync-read-secrets',
  syncWriteSecrets: 'fanotes:sync-write-secrets',
  beforeClose: 'fanotes:before-close',
  shareOpen: 'fanotes:share-open',
  shareOpenPending: 'fanotes:share-open-pending',
  noteOpen: 'fanotes:note-open',
  noteOpenPending: 'fanotes:note-open-pending',
  externalFile: 'fanotes:external-file',
  markdownDefault: 'fanotes:markdown-default',
  pickFanoteFiles: 'fanotes:pick-fanote-files',
  openFanotePaths: 'fanotes:open-fanote-paths',
  osSearchSync: 'fanotes:os-search-sync',
  osSearchSetup: 'fanotes:os-search-setup',
  getOsSearchStatus: 'fanotes:get-os-search-status',
  confirmClose: 'fanotes:confirm-close',
  cancelClose: 'fanotes:cancel-close',
  requestClose: 'fanotes:request-close',
  rememberedWritten: 'fanotes:remembered-written',
  closeCheck: 'fanotes:close-check',
  unsavedReport: 'fanotes:unsaved-report',
  unsavedKeep: 'fanotes:unsaved-keep',
  unsavedExport: 'fanotes:unsaved-export',
  unsavedList: 'fanotes:unsaved-list',
  unsavedRestore: 'fanotes:unsaved-restore',
  unsavedDiscard: 'fanotes:unsaved-discard',
  editCommand: 'fanotes:edit-command',
  uiZoom: 'fanotes:ui-zoom',
  tabletDetect: 'fanotes:tablet-detect',
  displayModeGet: 'fanotes:display-mode-get',
  displayModeSet: 'fanotes:display-mode-set',
  sheetZoom: 'fanotes:sheet-zoom',
  captureWindow: 'fanotes:capture-window',
  captureRect: 'fanotes:capture-rect',
  desktopThemeGet: 'fanotes:desktop-theme-get',
  desktopThemeChanged: 'fanotes:desktop-theme-changed',
  setFullscreen: 'fanotes:window-fullscreen',
  fullscreenChanged: 'fanotes:window-fullscreen-changed',
  renderPdfPage: 'fanotes:render-pdf-page',
  fanoteArchiveWritten: 'fanotes:fanote-archive-written',
  noteLayerSaved: 'fanotes:note-layer-saved',
  notePopoutOpen: 'fanotes:note-popout-open',
  notePopoutPublish: 'fanotes:note-popout-publish',
  notePopoutFocus: 'fanotes:note-popout-focus',
  notePopoutTell: 'fanotes:note-popout-tell',
  notePopoutDropPoint: 'fanotes:note-popout-drop-point',
  notePopoutRead: 'fanotes:note-popout-read',
  notePopoutAsk: 'fanotes:note-popout-ask',
  notePopoutOnTop: 'fanotes:note-popout-on-top',
  notePopoutRequest: 'fanotes:note-popout-request',
  notePopoutView: 'fanotes:note-popout-view',
  notePopoutMessage: 'fanotes:note-popout-message',
  fanotePreviewRequest: 'fanotes:fanote-preview-request',
  fanotePreviewAck: 'fanotes:fanote-preview-ack',
  fanotePreviewResult: 'fanotes:fanote-preview-result',
})

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args)
let secretsDelivered = false

const api = Object.freeze({
  bootstrap: () => invoke(CHANNELS.bootstrap),
  reportRendererReady: () => ipcRenderer.send(CHANNELS.rendererReady),
  diagnostics: Object.freeze({
    record: (event) => ipcRenderer.send(CHANNELS.diagnosticsRecord, event),
    status: () => invoke(CHANNELS.diagnosticsStatus),
    preview: () => invoke(CHANNELS.diagnosticsPreview),
    resetInstallId: () => invoke(CHANNELS.diagnosticsResetId),
    deleteRemote: () => invoke(CHANNELS.diagnosticsDeleteRemote),
  }),
  audit: Object.freeze({
    record: (event) => ipcRenderer.send(CHANNELS.auditRecord, event),
    journal: (action) => invoke(CHANNELS.auditJournal, action),
    // The main process asks, the window answers. Nothing here begins an access or reaches a tool by itself.
    requests: Object.freeze({
      onAsk: (callback) => {
        if (typeof callback !== 'function') return () => {}
        const listener = (_event, question) => callback(question)
        ipcRenderer.on(CHANNELS.auditAsk, listener)
        return () => ipcRenderer.removeListener(CHANNELS.auditAsk, listener)
      },
      answer: (id, text) => ipcRenderer.send(CHANNELS.auditAnswer, id, text),
    }),
    // `ask` only asks: the answer is the owner's, in a dialog of the system.
    access: Object.freeze({
      state: () => invoke(CHANNELS.auditAccess, 'state'),
      status: () => invoke(CHANNELS.auditAccess, 'status'),
      ask: (minutes) => invoke(CHANNELS.auditAccess, 'ask', minutes),
      stop: () => invoke(CHANNELS.auditAccess, 'stop'),
      openFiles: () => invoke(CHANNELS.auditAccess, 'open-files'),
      clearFiles: () => invoke(CHANNELS.auditAccess, 'clear-files'),
      onChange: (callback) => {
        if (typeof callback !== 'function') return () => {}
        const listener = (_event, state) => callback(state)
        ipcRenderer.on(CHANNELS.auditAccessChanged, listener)
        return () => ipcRenderer.removeListener(CHANNELS.auditAccessChanged, listener)
      },
    }),
  }),
  completeOnboarding: (subjects) => invoke(CHANNELS.completeOnboarding, subjects),
  selectVault: () => invoke(CHANNELS.selectVault),
  getCachedTree: () => invoke(CHANNELS.getCachedTree),
  getFastTree: () => invoke(CHANNELS.getFastTree),
  entryMissing: (relativePath) => invoke(CHANNELS.entryMissing, relativePath),
  getTree: (options) => invoke(CHANNELS.getTree, options?.fromWatcher === true ? { fromWatcher: true } : options?.fresh === true ? { shown: true, fresh: true } : options?.shown === true ? { shown: true } : undefined),
  readFile: (relativePath) => invoke(CHANNELS.readFile, relativePath),
  readNoteTagSources: (paths) => invoke(CHANNELS.readNoteTagSources, paths),
  rememberNoteTags: (records) => invoke(CHANNELS.rememberNoteTags, records),
  shareSource: (relativePath, archivePath, held, files, wanted) => invoke(CHANNELS.shareSource, relativePath, archivePath, held, files, wanted),
  writeFile: (relativePath, content, guard) => (guard ? invoke(CHANNELS.writeFile, relativePath, content, guard) : invoke(CHANNELS.writeFile, relativePath, content)),
  handwritingLearning: (op, value) => invoke(CHANNELS.handwritingLearning, op, value),
  readRecognitionModel: () => invoke(CHANNELS.readRecognitionModel),
  writeRecognitionModel: (content) => invoke(CHANNELS.writeRecognitionModel, content),
  readPdfOcr: (relativePath) => invoke(CHANNELS.readPdfOcr, relativePath),
  writePdfOcr: (payload) => invoke(CHANNELS.writePdfOcr, payload),
  readPageText: (relativePath) => invoke(CHANNELS.readPageText, relativePath),
  writePageText: (record) => invoke(CHANNELS.writePageText, record),
  recognizeIndexLine: (request) => invoke(CHANNELS.recognizeIndexLine, request),
  getOcrIndexInfo: () => invoke(CHANNELS.getOcrIndexInfo),
  createNote: (parentPath, preferredName, options) => invoke(CHANNELS.createNote, parentPath, preferredName, options),
  convertFamdNotes: () => invoke(CHANNELS.convertFamdNotes),
  createFolder: (parentPath, preferredName) => invoke(CHANNELS.createFolder, parentPath, preferredName),
  setFolderColor: (relativePath, color) => invoke(CHANNELS.setFolderColor, relativePath, color),
  storyRead: (relativePath) => invoke(CHANNELS.storyRead, relativePath),
  storyWrite: (relativePath, content, guard) => invoke(CHANNELS.storyWrite, relativePath, content, guard),
  storyList: (storyPath) => invoke(CHANNELS.storyList, storyPath),
  storyCreate: (parent, name, files) => invoke(CHANNELS.storyCreate, parent, name, files),
  setFileColor: (relativePath, color) => invoke(CHANNELS.setFileColor, relativePath, color),
  getFolderLocations: (relativePath) => invoke(CHANNELS.getFolderLocations, relativePath),
  pickFolderLocation: () => invoke(CHANNELS.pickFolderLocation),
  setFolderLocations: (relativePath, paths, moveContents) => invoke(CHANNELS.setFolderLocations, relativePath, paths, moveContents),
  renameEntry: (relativePath, nextName, vaultId) => invoke(CHANNELS.renameEntry, relativePath, nextName, vaultId),
  duplicateFolder: (relativePath) => invoke(CHANNELS.duplicateFolder, relativePath),
  moveEntry: (relativePath, destFolder, vaultId, restoreName) => invoke(CHANNELS.moveEntry, relativePath, destFolder, vaultId, restoreName),
  trashEntry: (relativePath, vaultId) => invoke(CHANNELS.trashEntry, relativePath, vaultId),
  filesGoneWith: (relativePath) => invoke(CHANNELS.filesGoneWith, relativePath),
  famdOwner: (relativePath, operation, copyTo) => invoke(CHANNELS.famdOwner, relativePath, operation, copyTo),
  pdfOwnName: (relativePath) => invoke(CHANNELS.pdfOwnName, relativePath),
  restoreTrashed: (token) => invoke(CHANNELS.restoreTrashed, token),
  search: (query, options) => invoke(CHANNELS.search, query, options?.supersede || options?.quick ? { ...(options.supersede ? { supersede: String(options.supersede).slice(0, 40) } : {}), ...(options.quick ? { quick: true } : {}) } : undefined),
  saveDrawing: (payload) => invoke(CHANNELS.saveDrawing, payload),
  listDrawings: () => invoke(CHANNELS.listDrawings),
  readDrawing: (id) => invoke(CHANNELS.readDrawing, id),
  readFamdInk: (relativePath) => invoke(CHANNELS.readFamdInk, relativePath),
  readBareInk: (relativePath, unread) => invoke(CHANNELS.readBareInk, relativePath, unread),
  readInkJudgement: (relativePath, base) => invoke(CHANNELS.readInkJudgement, relativePath, base),
  inkNoteTaken: (relativePath, shown, seen) => invoke(CHANNELS.inkNoteTaken, relativePath, shown, seen),
  hasInkReading: (key) => invoke(CHANNELS.hasInkReading, key),
  nextUnreadInk: (failed) => invoke(CHANNELS.nextUnreadInk, failed),
  saveInkReading: (key, text) => invoke(CHANNELS.saveInkReading, key, text),
  readPdfSidePages: (relativePath) => invoke(CHANNELS.readPdfSidePages, relativePath),
  writePdfSidePages: (relativePath, source, known, of) => invoke(CHANNELS.writePdfSidePages, relativePath, source, known, of),
  resolvePdfFrame: (relativePath, record, later) => invoke(CHANNELS.resolvePdfFrame, relativePath, record, later),
  readNotePageStats: (relativePath) => invoke(CHANNELS.readNotePageStats, relativePath),
  notePdfFile: (relativePath) => invoke(CHANNELS.notePdfFile, relativePath),
  readAccountStats: () => invoke(CHANNELS.readAccountStats),
  writeAccountStats: (device, text) => invoke(CHANNELS.writeAccountStats, device, text),
  readNotePaperStyle: (relativePath) => invoke(CHANNELS.readNotePaperStyle, relativePath),
  setNotePaperStyle: (relativePath, paperStyle) => invoke(CHANNELS.setNotePaperStyle, relativePath, paperStyle),
  readNoteLinks: (relativePath) => invoke(CHANNELS.readNoteLinks, relativePath),
  writeNoteLinks: (relativePath, links, base) => invoke(CHANNELS.writeNoteLinks, relativePath, links, base),
  readNoteBackups: (relativePath) => invoke(CHANNELS.readNoteBackups, relativePath),
  readNoteBackupSummary: (relativePath) => invoke(CHANNELS.readNoteBackupSummary, relativePath),
  writeNoteBackups: (relativePath, backups, base) => invoke(CHANNELS.writeNoteBackups, relativePath, backups, base),
  writeNoteTextFields: (relativePath, fields) => invoke(CHANNELS.writeNoteTextFields, relativePath, fields),
  mergeNoteTextFields: (relativePath, ops) => invoke(CHANNELS.mergeNoteTextFields, relativePath, ops),
  writeNoteAnnotations: (relativePath, list, base) => invoke(CHANNELS.writeNoteAnnotations, relativePath, list, base),
  readNoteCompanion: (relativePath, whole) => invoke(CHANNELS.readNoteCompanion, relativePath, whole === true),
  readSubjectBooks: () => invoke(CHANNELS.readSubjectBooks),
  writeSubjectBooks: (books) => invoke(CHANNELS.writeSubjectBooks, books),
  readToolbarProfiles: () => invoke(CHANNELS.readToolbarProfiles),
  readSchoolSubjects: () => invoke(CHANNELS.readSchoolSubjects),
  writeSchoolSubjects: (entries) => invoke(CHANNELS.writeSchoolSubjects, entries),
  writeToolbarProfiles: (document) => invoke(CHANNELS.writeToolbarProfiles, document),
  importSubjectBook: (subjectPath) => invoke(CHANNELS.importSubjectBook, subjectPath),
  openSubjectBookPopout: (relativePath) => invoke(CHANNELS.openSubjectBookPopout, relativePath),
  closeSubjectBookPopout: () => invoke(CHANNELS.closeSubjectBookPopout),
  onSubjectBookPopoutClosed: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = () => callback()
    ipcRenderer.on(CHANNELS.subjectBookPopoutClosed, listener)
    return () => ipcRenderer.removeListener(CHANNELS.subjectBookPopoutClosed, listener)
  },
  importWorksheet: () => invoke(CHANNELS.importWorksheet),
  importWorksheetFromData: (payload) => invoke(CHANNELS.importWorksheetFromData, payload),
  importPdfNote: (parentPath) => invoke(CHANNELS.importPdfNote, parentPath),
  importFiles: (parentPath) => invoke(CHANNELS.importFiles, parentPath),
  importOfficeDocument: (relativePath, options) => invoke(CHANNELS.importOfficeDocument, relativePath, options),
  readOfficeSource: (relativePath) => invoke(CHANNELS.readOfficeSource, relativePath),
  createPdfNoteFromBytes: (payload) => invoke(CHANNELS.createPdfNoteFromBytes, payload),
  pickPdfToInsert: () => invoke(CHANNELS.pickPdfToInsert),
  appendPdfNoteBytes: (payload) => invoke(CHANNELS.appendPdfNoteBytes, payload),
  restorePdfNoteBytes: (payload) => invoke(CHANNELS.restorePdfNoteBytes, payload),
  importDroppedFile: (payload) => invoke(CHANNELS.importDroppedFile, payload),
  importOneNote: () => invoke(CHANNELS.importOneNote),
  importOneNotePages: (request) => invoke(CHANNELS.importOneNotePages, request),
  cancelOneNoteImport: (sessionId) => invoke(CHANNELS.cancelOneNoteImport, sessionId),
  closeOneNote: (sessionId) => invoke(CHANNELS.closeOneNote, sessionId),
  onOneNoteProgress: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on(CHANNELS.oneNoteProgress, listener)
    return () => ipcRenderer.removeListener(CHANNELS.oneNoteProgress, listener)
  },
  // "Notiz einfügen" (electron/note-insert/host.cjs). Every answer is { ok, value } or { ok, code, detail }.
  noteInsert: {
    pick: () => invoke(CHANNELS.noteInsertPick),
    pathOf: (file) => { try { return webUtils.getPathForFile(file) || null } catch { return null } },
    open: (request) => invoke(CHANNELS.noteInsertOpen, request),
    sourcePdf: (sessionId) => invoke(CHANNELS.noteInsertSourcePdf, sessionId),
    blankPages: (sessionId, options) => invoke(CHANNELS.noteInsertBlankPages, sessionId, options),
    sourcePictures: (sessionId) => invoke(CHANNELS.noteInsertSourcePictures, sessionId),
    sourceBlocks: (sessionId) => invoke(CHANNELS.noteInsertSourceBlocks, sessionId),
    apply: (request) => invoke(CHANNELS.noteInsertApply, request),
    adjust: (stepId, dy, sheet) => invoke(CHANNELS.noteInsertAdjust, stepId, dy, sheet),
    undo: (stepId, sheet) => invoke(CHANNELS.noteInsertUndo, stepId, sheet),
    redo: (stepId, sheet) => invoke(CHANNELS.noteInsertRedo, stepId, sheet),
    close: (sessionId) => invoke(CHANNELS.noteInsertClose, sessionId),
    forget: (stepIds) => invoke(CHANNELS.noteInsertForget, stepIds),
    onProgress: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, progress) => callback(progress)
      ipcRenderer.on(CHANNELS.noteInsertProgress, listener)
      return () => ipcRenderer.removeListener(CHANNELS.noteInsertProgress, listener)
    },
  },
  readWorksheet: (id) => invoke(CHANNELS.readWorksheet, id),
  readWorksheetHtml: (id) => invoke(CHANNELS.readWorksheetHtml, id),
  saveWorksheet: (document) => invoke(CHANNELS.saveWorksheet, document),
  deleteWorksheet: (id) => invoke(CHANNELS.deleteWorksheet, id),
  worksheetJournal: (request) => invoke(CHANNELS.worksheetJournal, request),
  listNoteHistory: (relativePath, options) => invoke(CHANNELS.listNoteHistory, relativePath, options),
  managedNoteVersions: (relativePath) => invoke(CHANNELS.managedNoteVersions, relativePath),
  readNoteHistory: (relativePath, snapshotId) => invoke(CHANNELS.readNoteHistory, relativePath, snapshotId),
  keepNoteHistoryPoint: (relativePath) => invoke(CHANNELS.keepNoteHistoryPoint, relativePath),
  listOtherNoteHistories: () => invoke(CHANNELS.listOtherNoteHistories),
  copyNoteHistory: (relativePath, snapshotId, createdAt) => invoke(CHANNELS.copyNoteHistory, relativePath, snapshotId, createdAt),
  storageUse: () => invoke(CHANNELS.storageUse),
  freeStorage: (id, before) => invoke(CHANNELS.freeStorage, id, before),
  restoreNoteHistoryFiles: (relativePath, snapshotId) => invoke(CHANNELS.restoreNoteHistoryFiles, relativePath, snapshotId),
  exportNotePdf: () => invoke(CHANNELS.exportNotePdf),
  renderNoteHtmlToPdf: (payload) => invoke(CHANNELS.renderNoteHtmlPdf, payload),
  cancelNoteHtmlToPdf: (id) => invoke(CHANNELS.cancelNoteHtmlPdf, id),
  readAssetDataUrl: (relativePath) => invoke(CHANNELS.readAssetDataUrl, relativePath),
  readAssetBytes: (relativePath) => invoke(CHANNELS.readAssetBytes, relativePath),
  // Markdown files outside the vault, edited in place (electron/external-md.cjs). `path` is the virtual path of the tab.
  externalFile: Object.freeze({
    describe: (path) => invoke(CHANNELS.externalFile, { op: 'describe', path }),
    changed: (path) => invoke(CHANNELS.externalFile, { op: 'changed', path }),
    reveal: (path) => invoke(CHANNELS.externalFile, { op: 'reveal', path }),
    write: (path, content, options) => invoke(CHANNELS.externalFile, { op: 'write', path, content, overwrite: options?.overwrite === true, recreate: options?.recreate === true }),
    readAsset: (path, source) => invoke(CHANNELS.externalFile, { op: 'asset', path, source }),
    resolveLink: (path, href) => invoke(CHANNELS.externalFile, { op: 'link', path, href }),
    keepCopy: (path, content) => invoke(CHANNELS.externalFile, { op: 'keep-copy', path, content }),
  }),
  markdownDefault: Object.freeze({
    status: () => invoke(CHANNELS.markdownDefault, { op: 'status' }),
    set: () => invoke(CHANNELS.markdownDefault, { op: 'set' }),
  }),
  htmlFile: Object.freeze({
    read: (relativePath) => invoke(CHANNELS.readHtmlFile, { op: 'read', path: relativePath }),
    readStylesheet: (relativePath) => invoke(CHANNELS.readHtmlFile, { op: 'css', path: relativePath }),
    fetchRemote: (items) => invoke(CHANNELS.readHtmlFile, { op: 'remote', items }),
    storeImage: (source) => invoke(CHANNELS.storeHtmlImage, source),
  }),
  loadSpellingResources: () => invoke(CHANNELS.loadSpellingResources),
  loadSpellingWordCandidates: (language) => invoke(CHANNELS.loadSpellingWordCandidates, language),
  loadHandwritingRecognitionResources: () => invoke(CHANNELS.loadHandwritingRecognitionResources),
  recognizeNativeHandwritingLine: (request) => invoke(CHANNELS.recognizeNativeHandwritingLine, request),
  recognizeInkLine: (request) => invoke(CHANNELS.recognizeInkLine, request),
  inkPersonalModel: (request) => invoke(CHANNELS.inkPersonalModel, request),
  getEnhancedMathRecognitionState: () => invoke(CHANNELS.enhancedMathGetState),
  installEnhancedMathRecognitionModel: (request) => invoke(CHANNELS.enhancedMathInstall, request),
  recognizeEnhancedMath: (request) => invoke(CHANNELS.enhancedMathRecognize, request),
  getQwenVisionState: () => invoke(CHANNELS.qwenVisionGetState),
  installQwenVisionModel: (request) => invoke(CHANNELS.qwenVisionInstall, request),
  recognizeQwenVision: (request) => invoke(CHANNELS.qwenVisionRecognize, request),
  lmStudioListModels: (baseUrl, apiToken) => invoke(CHANNELS.lmStudioListModels, baseUrl, apiToken),
  lmStudioTransform: (payload) => invoke(CHANNELS.lmStudioTransform, payload),
  aiListModels: (connection) => invoke(CHANNELS.aiListModels, connection),
  aiTransform: (payload) => invoke(CHANNELS.aiTransform, payload),
  aiAsk: (payload) => invoke(CHANNELS.aiAsk, payload),
  aiTest: (connection) => invoke(CHANNELS.aiTest, connection),
  aiChat: (request) => invoke(CHANNELS.aiChat, request),
  aiCancel: (requestId) => invoke(CHANNELS.aiCancel, requestId),
  aiCapabilities: (provider) => invoke(CHANNELS.aiCapabilities, provider),
  aiCli: (request) => invoke(CHANNELS.aiCli, request),
  onAiStream: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, message) => callback(message)
    ipcRenderer.on(CHANNELS.aiStream, listener)
    return () => ipcRenderer.removeListener(CHANNELS.aiStream, listener)
  },
  grokBuild: (request) => invoke(CHANNELS.grokBuild, request),
  mcpLocal: (request) => invoke(CHANNELS.mcpLocal, request),
  loadSecureSettings: () => invoke(CHANNELS.loadSecureSettings).then((secrets) => { secretsDelivered = true; return secrets }),
  secretsEncrypted: () => invoke(CHANNELS.secretsEncrypted),
  // Once the protected secrets reached this renderer, its copy is complete and a blank key means "deleted".
  saveSettings: (settings, options) => invoke(CHANNELS.saveSettings, settings, secretsDelivered ? { ...options, secretsLoaded: true } : options),
  resetAppData: () => invoke(CHANNELS.resetAppData),
  getUpdateState: () => invoke(CHANNELS.updateGetState),
  checkForUpdates: () => invoke(CHANNELS.updateCheck),
  downloadUpdate: () => invoke(CHANNELS.updateDownload),
  installUpdate: () => invoke(CHANNELS.updateInstall),
  installUpdateOnQuit: (requested = true) => invoke(CHANNELS.updateInstallLater, requested !== false),
  onUpdateState: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, state) => callback(state)
    ipcRenderer.on(CHANNELS.updateState, listener)
    return () => ipcRenderer.removeListener(CHANNELS.updateState, listener)
  },
  revealInFolder: (relativePath) => invoke(CHANNELS.revealInFolder, relativePath),
  openOutside: (relativePath) => invoke(CHANNELS.openOutside, relativePath),
  showFanoteContents: (relativePath) => invoke(CHANNELS.showFanoteContents, relativePath),
  flushFanoteArchive: (archivePath) => invoke(CHANNELS.fanoteFlushArchive, archivePath),
  reportWindowNotes: (notes) => invoke(CHANNELS.windowNotes, notes),
  takeReplacedNote: (archivePath) => invoke(CHANNELS.takeReplacedNote, archivePath),
  showsReplacedNote: (archivePath) => invoke(CHANNELS.showsReplacedNote, archivePath),
  onNoteReplaced: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, note) => callback(note)
    ipcRenderer.on(CHANNELS.noteReplaced, listener)
    return () => ipcRenderer.removeListener(CHANNELS.noteReplaced, listener)
  },
  openExternal: (url) => invoke(CHANNELS.openExternal, url),
  schoolFetch: (route, headers) => invoke(CHANNELS.schoolFetch, route, headers),
  schoolNotify: (payload) => invoke(CHANNELS.schoolNotify, payload),
  onSchoolOpen: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, target) => callback(target)
    ipcRenderer.on(CHANNELS.schoolOpen, listener)
    return () => ipcRenderer.removeListener(CHANNELS.schoolOpen, listener)
  },
  onShareOpen: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, id) => callback(id)
    ipcRenderer.on(CHANNELS.shareOpen, listener)
    return () => ipcRenderer.removeListener(CHANNELS.shareOpen, listener)
  },
  takePendingShareOpen: () => invoke(CHANNELS.shareOpenPending),
  onNoteOpen: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, notePath) => callback(notePath)
    ipcRenderer.on(CHANNELS.noteOpen, listener)
    return () => ipcRenderer.removeListener(CHANNELS.noteOpen, listener)
  },
  takePendingNoteOpen: () => invoke(CHANNELS.noteOpenPending),
  pickFanoteFiles: () => invoke(CHANNELS.pickFanoteFiles),
  openFanoteFiles: (files) => {
    const paths = (Array.isArray(files) ? files : []).flatMap((file) => {
      try { const value = webUtils.getPathForFile(file); return typeof value === 'string' && value ? [value] : [] } catch { return [] }
    })
    return paths.length ? invoke(CHANNELS.openFanotePaths, paths) : Promise.resolve(0)
  },
  syncOsSearch: (payload) => invoke(CHANNELS.osSearchSync, payload),
  setupOsSearch: () => invoke(CHANNELS.osSearchSetup),
  getOsSearchStatus: () => invoke(CHANNELS.getOsSearchStatus),
  onVaultChanged: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, change) => callback(change)
    ipcRenderer.on(CHANNELS.vaultChanged, listener)
    return () => ipcRenderer.removeListener(CHANNELS.vaultChanged, listener)
  },
  // .fanote notes (docs/FANOTE_FORMAT.md 6, 7): an archive was written (sync should look), and preview renders.
  onFanoteArchiveWritten: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, change) => callback(change)
    ipcRenderer.on(CHANNELS.fanoteArchiveWritten, listener)
    return () => ipcRenderer.removeListener(CHANNELS.fanoteArchiveWritten, listener)
  },
  onNoteLayerSaved: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, notePath) => callback(typeof notePath === 'string' ? notePath : undefined)
    ipcRenderer.on(CHANNELS.noteLayerSaved, listener)
    return () => ipcRenderer.removeListener(CHANNELS.noteLayerSaved, listener)
  },
  // A note in its own window (electron/note-popouts.cjs): the first five and onRequest are for the main window, the rest for the pop-out.
  notePopout: Object.freeze({
    open: (request) => invoke(CHANNELS.notePopoutOpen, request),
    publish: (update) => invoke(CHANNELS.notePopoutPublish, update),
    focus: (id) => invoke(CHANNELS.notePopoutFocus, id),
    tell: (id, message) => invoke(CHANNELS.notePopoutTell, id, message),
    dropPoint: () => invoke(CHANNELS.notePopoutDropPoint),
    onRequest: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, request) => callback(request)
      ipcRenderer.on(CHANNELS.notePopoutRequest, listener)
      return () => ipcRenderer.removeListener(CHANNELS.notePopoutRequest, listener)
    },
    read: () => invoke(CHANNELS.notePopoutRead),
    ask: (request) => invoke(CHANNELS.notePopoutAsk, request),
    setOnTop: (on) => invoke(CHANNELS.notePopoutOnTop, Boolean(on)),
    onView: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, view) => callback(view)
      ipcRenderer.on(CHANNELS.notePopoutView, listener)
      return () => ipcRenderer.removeListener(CHANNELS.notePopoutView, listener)
    },
    onMessage: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, message) => callback(message)
      ipcRenderer.on(CHANNELS.notePopoutMessage, listener)
      return () => ipcRenderer.removeListener(CHANNELS.notePopoutMessage, listener)
    },
  }),
  onFanotePreviewRequest: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, request) => callback(request)
    ipcRenderer.on(CHANNELS.fanotePreviewRequest, listener)
    return () => ipcRenderer.removeListener(CHANNELS.fanotePreviewRequest, listener)
  },
  fanotePreviewAck: (requestId) => invoke(CHANNELS.fanotePreviewAck, requestId),
  fanotePreviewResult: (requestId, bytes) => invoke(CHANNELS.fanotePreviewResult, requestId, bytes ?? null),
  onBeforeClose: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, request) => callback(request)
    ipcRenderer.on(CHANNELS.beforeClose, listener)
    return () => ipcRenderer.removeListener(CHANNELS.beforeClose, listener)
  },
  confirmClose: (options) => ipcRenderer.send(CHANNELS.confirmClose, ...(options?.kept === true ? [{ kept: true }] : [])),
  cancelClose: () => ipcRenderer.send(CHANNELS.cancelClose),
  requestClose: () => ipcRenderer.send(CHANNELS.requestClose),
  rememberedWritten: () => ipcRenderer.send(CHANNELS.rememberedWritten),
  // Work that could not be saved at a close (electron/unsaved-work.cjs).
  unsaved: Object.freeze({
    check: () => invoke(CHANNELS.closeCheck),
    report: (report) => invoke(CHANNELS.unsavedReport, report),
    keep: (key, page) => invoke(CHANNELS.unsavedKeep, key, page),
    exportCopy: (ids) => invoke(CHANNELS.unsavedExport, ids),
    list: () => invoke(CHANNELS.unsavedList),
    restore: (ids) => invoke(CHANNELS.unsavedRestore, ids),
    discard: (request) => invoke(CHANNELS.unsavedDiscard, request),
  }),
  editCommand: (command) => invoke(CHANNELS.editCommand, command),
  uiZoom: (action) => invoke(CHANNELS.uiZoom, action),
  tabletDetect: () => invoke(CHANNELS.tabletDetect),
  getDisplayMode: () => invoke(CHANNELS.displayModeGet),
  setDisplayMode: (mode) => invoke(CHANNELS.displayModeSet, mode),
  onSheetZoom: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, direction) => callback(direction)
    ipcRenderer.on(CHANNELS.sheetZoom, listener)
    return () => ipcRenderer.removeListener(CHANNELS.sheetZoom, listener)
  },
  captureWindow: () => invoke(CHANNELS.captureWindow),
  captureRect: (rect) => invoke(CHANNELS.captureRect, rect),
  desktopTheme: process.platform === 'linux' ? {
    get: () => invoke(CHANNELS.desktopThemeGet),
    onChange: (callback) => {
      if (typeof callback !== 'function') return () => {}
      const listener = (_event, state) => callback(state)
      ipcRenderer.on(CHANNELS.desktopThemeChanged, listener)
      return () => ipcRenderer.removeListener(CHANNELS.desktopThemeChanged, listener)
    },
  } : undefined,
  setFullscreen: (on) => invoke(CHANNELS.setFullscreen, Boolean(on)),
  onFullscreenChange: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, on) => callback(Boolean(on))
    ipcRenderer.on(CHANNELS.fullscreenChanged, listener)
    return () => ipcRenderer.removeListener(CHANNELS.fullscreenChanged, listener)
  },
  renderPdfPage: (request) => invoke(CHANNELS.renderPdfPage, request),
  addons: {
    fetchText: (url) => invoke(CHANNELS.addonsFetch, url),
    list: () => invoke(CHANNELS.addonsList),
    save: (record) => invoke(CHANNELS.addonsSave, record),
    remove: (id) => invoke(CHANNELS.addonsRemove, id),
    readFile: (id, name) => invoke(CHANNELS.addonsReadFile, id, name),
    writeFiles: (id, files) => invoke(CHANNELS.addonsWriteFiles, id, files),
    readData: (id) => invoke(CHANNELS.addonsReadData, id),
    writeData: (id, value) => invoke(CHANNELS.addonsWriteData, id, value),
    netFetch: (url, init) => invoke(CHANNELS.addonsNetFetch, url, init),
  },
  fanoteConvert: {
    status: () => invoke(CHANNELS.fanoteConvertStatus),
    batch: (options) => invoke(CHANNELS.fanoteConvertBatch, options),
    stragglers: (options) => invoke(CHANNELS.fanoteConvertStragglers, options),
    preflight: (options) => invoke(CHANNELS.fanoteConvertPreflight, options),
    removed: (paths) => invoke(CHANNELS.fanoteConvertRemoved, paths),
    setAsideList: (path, sha256) => invoke(CHANNELS.fanoteConvertSetAsideList, path, sha256),
    archives: () => invoke(CHANNELS.fanoteConvertArchives),
    setNewNotePolicy: (policy) => invoke(CHANNELS.fanoteNewNotePolicy, policy),
    revert: (migrationId, options) => invoke(CHANNELS.fanoteConvertRevert, migrationId, options),
    backups: () => invoke(CHANNELS.fanoteConvertBackups),
    deleteBackup: (id) => invoke(CHANNELS.fanoteConvertDeleteBackup, id),
    exportLegacy: (archivePath) => invoke(CHANNELS.fanoteConvertExport, archivePath),
  },
  fanoteImport: {
    pending: (options) => invoke(CHANNELS.fanoteImportPending, options),
    run: (options) => invoke(CHANNELS.fanoteImportRun, options),
    removed: (paths, vault) => invoke(CHANNELS.fanoteImportRemoved, paths, vault),
  },
  sync: {
    vaultId: () => invoke(CHANNELS.syncVaultId),
    scan: (expectedVaultId, complete) => invoke(CHANNELS.syncScan, expectedVaultId, complete),
    read: (relativePath, expectedVaultId) => invoke(CHANNELS.syncRead, relativePath, expectedVaultId),
    write: (relativePath, bytes, mtimeMs, expectedVaultId, expect) => invoke(CHANNELS.syncWrite, relativePath, bytes, mtimeMs, expectedVaultId, expect),
    remove: (relativePath, expectedVaultId, expect) => invoke(CHANNELS.syncRemove, relativePath, expectedVaultId, expect),
    unavailable: (expectedVaultId) => invoke(CHANNELS.syncUnavailable, expectedVaultId),
    vaultMark: (expectedVaultId) => invoke(CHANNELS.syncVaultMark, expectedVaultId),
    otherStateNames: (name, exceptId) => invoke(CHANNELS.syncOtherStateNames, name, exceptId),
    arriving: (paths, vaultId) => invoke(CHANNELS.syncArriving, paths, vaultId),
    stat: (relativePath, expectedVaultId) => invoke(CHANNELS.syncStat, relativePath, expectedVaultId),
    readState: (vaultId) => invoke(CHANNELS.syncReadState, vaultId),
    writeState: (vaultId, json) => invoke(CHANNELS.syncWriteState, vaultId, json),
    readSecrets: (slot) => invoke(CHANNELS.syncReadSecrets, slot),
    writeSecrets: (json, slot) => invoke(CHANNELS.syncWriteSecrets, json, slot),
    secretsProtected: true,
  },
  platform: process.env.FANOTES_TEST_WINDOWS_NAMES === '1' && process.env.FANOTES_TEST_DIALOGS ? 'win32' : process.platform,
  /** FANOTES_FANOTE_FORMAT=1 (tests, early testers): the .fanote format is on without the setting. */
  fanoteFormatForced: process.env.FANOTES_FANOTE_FORMAT === '1',
})

contextBridge.exposeInMainWorld('fanotes', api)
