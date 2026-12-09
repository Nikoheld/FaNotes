'use strict'

const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'src', 'components', 'DrawingBoard.tsx'), 'utf8')
const paperView = fs.readFileSync(path.join(root, 'src', 'lib', 'paperView.ts'), 'utf8')
const markdownEditor = fs.readFileSync(path.join(root, 'src', 'components', 'MarkdownEditor.tsx'), 'utf8')
const paperCaret = fs.readFileSync(path.join(root, 'src', 'lib', 'paperCaretScroll.ts'), 'utf8')
const inkMap = fs.readFileSync(path.join(root, 'src', 'lib', 'inkSampleMap.ts'), 'utf8')
const toolErase = fs.readFileSync(path.join(root, 'src', 'lib', 'toolErase.ts'), 'utf8')
const inkPolicy = fs.readFileSync(path.join(root, 'src', 'lib', 'inkPointerPolicy.ts'), 'utf8')
const paperGrow = fs.readFileSync(path.join(root, 'src', 'lib', 'paperGrow.ts'), 'utf8')
const inkPaint = fs.readFileSync(path.join(root, 'src', 'lib', 'inkStrokePaint.ts'), 'utf8')
const paperCanvas = fs.readFileSync(path.join(root, 'src', 'lib', 'paperCanvas.ts'), 'utf8')
const defaults = fs.readFileSync(path.join(root, 'src', 'defaults.ts'), 'utf8')
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
const drafting = fs.readFileSync(path.join(root, 'src', 'lib', 'draftingTools.ts'), 'utf8')
const bugReport = fs.readFileSync(path.join(root, 'src', 'lib', 'bugReport.ts'), 'utf8')
const settingsModal = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsModal.tsx'), 'utf8')
const pdfInk = fs.readFileSync(path.join(root, 'src', 'lib', 'pdfInkHit.ts'), 'utf8')
const overlayInteract = fs.readFileSync(path.join(root, 'src', 'lib', 'overlayInteract.ts'), 'utf8')
const penPointer = fs.readFileSync(path.join(root, 'src', 'lib', 'penPointer.ts'), 'utf8')
// The saved-ink open parser moved out of DrawingBoard into inkDocument.ts (f0cd2d63).
const inkDocument = fs.readFileSync(path.join(root, 'src', 'lib', 'inkDocument.ts'), 'utf8')
// The stamp stroke (figure, graph, pictogram) is built by stampStrokeBase in inkBoardMath.ts.
const inkBoardMath = fs.readFileSync(path.join(root, 'src', 'lib', 'inkBoardMath.ts'), 'utf8')
const lockSource = [source, markdownEditor, paperCaret, inkMap, toolErase, inkPolicy, paperGrow, inkPaint, paperCanvas, defaults, appSource, drafting, bugReport, settingsModal, pdfInk, overlayInteract, penPointer, inkDocument, inkBoardMath].join('\n')

const requiredBrushes = ['fineliner', 'pencil', 'marker', 'paintbrush', 'calligraphy', 'highlighter', 'watercolor', 'spray']
const requiredEffects = ['solid', 'rainbow', 'aurora', 'sunset', 'ocean', 'gold', 'silver', 'neon']
const requiredSymbols = ['book', 'calculator', 'flask', 'atom', 'globe', 'lightbulb', 'pencil', 'laptop', 'star', 'heart', 'check', 'warning', 'info', 'question', 'flag', 'arrow', 'home', 'user', 'users', 'clock', 'calendar', 'camera', 'music', 'smile', 'chat']

for (const brush of requiredBrushes) {
  if (!source.includes(`'${brush}'`)) throw new Error(`Der Zeichenpinsel „${brush}“ fehlt.`)
}
for (const effect of requiredEffects) {
  if (!source.includes(`'${effect}'`)) throw new Error(`Die Spezialfarbe „${effect}“ fehlt.`)
}
for (const symbol of requiredSymbols) {
  if (!source.includes(`id: '${symbol}'`)) throw new Error(`Das Piktogramm „${symbol}“ fehlt.`)
}

const safeguards = [
  ['purpose?: \'handwriting\' | \'art\'', 'rückwärtskompatible Trennung von Handschrift und Kunst'],
  ["const isHandwritingStroke = (stroke: InkStroke) => stroke.purpose !== 'art'", 'Abschirmung der Erkennung'],
  ["purpose: raw.purpose === 'art' ? 'art' as const : 'handwriting' as const", 'sichere Dokumentmigration'],
  ["const brush = typeof raw.brush === 'string' && catalogs.brushIds.has(raw.brush) ? raw.brush : undefined", 'Pinsel-Validierung beim Laden'],
  ["const colorEffect = typeof raw.colorEffect === 'string' && catalogs.effectIds.has(raw.colorEffect) ? raw.colorEffect : 'solid'", 'Farb-Validierung beim Laden'],
  ['brushIds: savedInkBrushIds', 'Pinselkatalog geht an den Lade-Parser'],
  ['effectIds: inkEffectIds as ReadonlySet<string>', 'Farbkatalog geht an den Lade-Parser'],
  ["textureSeed: Math.round(clamp(Math.abs(Number(raw.textureSeed)", 'stabile Textur beim erneuten Öffnen'],
  ['symbolId?: ArtSymbolId', 'rückwärtskompatibles Piktogrammformat'],
  ["typeof raw.symbolId === 'string' && catalogs.symbolIds.has(raw.symbolId)", 'Piktogramm-Validierung beim Laden'],
  ['symbolIds: artSymbolIds as ReadonlySet<string>', 'Piktogrammkatalog geht an den Lade-Parser'],
  ['context.stroke(new Path2D(path))', 'auflösungsunabhängige Vektordarstellung'],
  ["purpose: 'art' as const,\n  brush: 'fineliner' as const", 'direkte Piktogramm-Platzierung: Stempel sind Kunst-Striche mit Fineliner'],
  ["...stampStrokeBase(firstPoint, artSymbolSize, stampInk(), strokeTextureSeed(performance.now(), event.pointerId)),\n        symbolId: activeArtSymbol.id", 'direkte Piktogramm-Platzierung: ein Tipp setzt das gewählte Piktogramm'],
  ["updateTranscript: gestureToolRef.current !== 'pen' || activeStroke?.purpose !== 'art'", 'kein unnötiger Erkennungsdurchlauf für Zeichnungen'],
  ['@media(max-width:640px){.lw-art-studio-body{grid-template-columns:1fr}', 'mobile Zeichenpalette'],
  ['@media(prefers-reduced-motion:reduce)', 'reduzierte Bewegung'],
  ['const releasePointerCaptureSafe', 'sichere Pointer-Capture-Freigabe nach Stift (Hyprland/Wayland)'],
  ['const releaseStuckInputFocus', 'Fokusfreigabe nach Stiftnutzung'],
  ["window.addEventListener('pointerup', onWindowPointerEnd, true)", 'globale Pointer-Ende-Absicherung'],
  ["window.addEventListener('pointerdown', onWindowPointerDown, true)", 'Cross-Device-Freigabe bei Trackpad/Maus'],
  ['const forceEndActivePointer', 'harte Beendigung hängender Stift-Capture'],
  ['shouldRejectNonPenInk', 'Nur-Stift-Modus ignoriert Finger und Maus'],
  ['const SHAPE_DWELL_MS = 700', 'Form-Snap nach kurzem Stillhalten'],
  ['const armShapeDwell', 'Form-Timer läuft auch ohne neue Stiftpunkte'],
  ["event.pointerType === 'mouse'", 'kein setPointerCapture für Stift (Hyprland-Freeze)'],
  ['!inline && event.pointerType === \'mouse\'', 'kein Pointer-Capture auf dem Notizblatt'],
  ['const releaseInkPointerCaptures', 'Capture wird auf Fläche, Canvas und Board gelöst'],
  ['const isInkSurfaceTarget', 'Klick auf Leiste/Tabs beendet hängenden Stift'],
  ['const hitTestChrome', 'Klicks treffen die echte Schaltfläche, nicht eine hängende Stift-Capture'],
  ['document.elementFromPoint', 'Treffer unter dem Cursor unabhängig von Pointer-Capture'],
  ["const DRAWING_INK_SURFACE_SELECTOR = '.lw-canvas-surface, .lw-tablet-canvas, .lw-drawing-board.is-inline.is-input-active'", 'Inline-Overlay und Tintenfläche zählen als Stiftziel'],
  ['lw-canvas-surface ${paintToolClass}', 'Stiftfläche trägt dieselbe Werkzeugklasse wie die Leinwand'],
  ['lw-canvas-surface.tool-pen,.lw-canvas-surface.tool-art', 'Mal-Cursor ist ein kleiner Punkt auf der Fläche, die den Zeiger empfängt'],
  ['cursor:none}.lw-pen-pointer', 'Punktcursor ist ein Vektor, kein skaliertes Bitmap'],
  ['mountPenPointer', 'Punktcursor folgt dem Zeiger in der Seite'],
  ['shape-rendering="geometricPrecision"', 'Punktcursor wird in Gerätepixeln scharf gezeichnet'],
  ['DRAWING_MODAL_CHROME_SELECTOR', 'Text-zu-Handschrift-Dialog bleibt Chrome auf dem Inline-Blatt'],
  ['drawingChromeFromHit', 'Chrome-Hit-Test für Dialoge auf dem Inline-Blatt'],
  ['position:fixed;z-index:80;top:78px;right:16px', 'Konvertierungs-Panel bleibt im Viewport'],
  ["addEventListener('wheel', onWheel", 'Trackpad-Zoom löst Stift-Capture sofort'],
  ["from '../lib/inkPointerSession'", 'Wacom-Lift-Regeln liegen im gelieferten Session-Helper'],
  ['shouldHardEndInkPointerSession', 'hängende Stift-Session endet bei Tipp-oben oder Idle'],
  ['Linux Wacom sent pressure 0 while the tip button is still down', 'Druck-Flicker beendet den Strich nicht lokal'],
  ['resolveInkFinishSample(native)', 'Hard-End hängt keinen Punkt in die Blattmitte'],
  ['shouldAllowNewInkPointer', 'Trackpad/Maus darf nach Stift-Lift wieder Tint'],
  ['inkSessionRef.current', 'letzte Stift-Kontaktzeit steuert den Watchdog'],
  ['const paintActiveStrokeNow', 'Tinte erscheint sofort, nicht erst im nächsten Frame'],
  ['getPredictedEvents', 'Stift-Vorhersage verkürzt die sichtbare Verzögerung'],
  ['const wipeLiveInkCanvas', 'Live-Tinte wird nach dem Abheben vollständig geleert'],
  ['replaceLive', 'Vorhersagepunkte ersetzen die Live-Tinte statt sie zu übermalen'],
  ['const applyViewTransform', 'Blatt-Zoom und -Rotation während Handschrift'],
  ['snapToDraftingTools', 'Lineal und Geodreieck fangen die Tinte an der Kante'],
  ["icon: Ruler, label: 'Lineal'", 'Lineal in der Stiftleiste'],
  ['defaultCompassPose', 'Zirkel mit Nadel, Radius und Drehpunkt'],
  ["icon: Compass, label: 'Zirkel'", 'Zirkel im Menü „…“ der Stiftleiste'],
  ['sampleCompassCircle', 'Zirkel zeichnet Kreis und Bogen als Tinte'],
  ['INK_MAX_CANVAS_PIXELS_TALL', 'Tintenbudget auf langen PDF-Seiten bleibt lesbar'],
  ['inkOverlayPixelSize', 'Tinten-Bitmap folgt HiDPI und Zoom'],
  ['layoutInkWindow', 'PDF-Tintenfenster folgt Layout-Scroll, nicht der Compositor-Rect'],
  ['inkWindowLayoutStyle', 'Tintenfenster sitzt auf dem Overlay, nicht im Kamerapolster'],
  ['inkWindowCanvasBox', 'gemaltes Tintenfenster ist das Blatt, Board minus Kamerapolster'],
  ['pdfOverlayShiftedBy', 'Pan verschiebt Overlay und Seiten gemeinsam'],
  // Page boxes are no longer measured per pen sample (3689c641); x/y come from the overlay box alone.
  ['pdfOverlayPointFromClient(event.clientX, event.clientY, surface)', 'PDF-Stift mappt über den gelieferten Overlay-Helper'],
  ['const measureInkWindow', 'Tinten-Bitmap nur für den sichtbaren Blattausschnitt'],
  ['const applyInkWindowToCanvases', 'sichtbares Tintenfenster auf den Canvases'],
  ['planInkWindowNow(true)', 'Tintenfenster wird nach dem Zoom um das sichtbare Blatt geplant'],
  ['inkWindowGuardHit(', 'Tintenfenster folgt Scroll und Stiftkante im selben Ereignis'],
  ['const shiftInkWindowBitmap', 'Fensterwechsel kopiert die Bitmap statt alles neu zu malen'],
  ['const handleWheel = useCallback', 'Strg/Alt-Mausrad für Zoom und Rotation'],
  ["aria-label=\"Blattansicht\"", 'Toolbar-Steuerung für Zoom und Drehung'],
  ['// Use layout size (offset*), not getBoundingClientRect: CSS zoom/rotation of the', 'Bitmap-Größe unabhängig vom Ansichtszoom'],
  ['WRITE_SLACK_HEIGHT', 'Papier wächst nur mit Tinte plus Absatz-Puffer, nicht durch Scrollen'],
  ['growPageFromMark', 'Wachstumsschwelle kommt aus dem OneNote-Canvas-Helper'],
  ['inkExtentStyleValues', 'gemalte Blatthöhe kommt aus dem Spalten-Helper, nicht aus der gewachsenen Breite'],
  ['growLiveInkAndMapNext', 'nächster Stiftpunkt nach Grow kommt aus dem gelieferten Helper'],
  ['pendingGrowScale', 'Remap wartet auf die gemalte Box, nicht auf die Source-Höhe'],
  ['INK_WIDTH_ANCHOR_CLASS', 'A4-Tinte ändert den linken Rand nicht'],
  ['mapClientToPage', 'Stift trifft die Schreibseite, nicht eine innere Karte'],
  ['inkStrokePaintScale', 'Stiftbreite in CSS-Pixeln, nicht an der Source-Weite'],
  ["from '../lib/inkStrokePaint'", 'eine gelieferte Paint-Funktion für sichtbare Tinte'],
  ['export const paintVisibleInkSample', 'Check malt den echten Stiftpfad und liest Pixel'],
  ['export const paintMarkdownNoteStiftStroke', 'Notiz-Stift geht über Hit, Overlay-Größe und Paint'],
  ['markdownNoteInkOverlaySize', '0×0 Overlay nimmt die Blattgröße'],
  ['INK_MIN_BITMAP_PX', 'ein normaler Stift bleibt mindestens ein Pixel breit'],
  ['.lw-drawing-board.is-inline.is-input-active{pointer-events:auto}', 'aktives Overlay nimmt den Stift, nicht nur die innere Fläche'],
  ['markdownNoteInkOverlaySize(', 'Inline-Overlay wird nicht auf A4-Seitenverhältnis geklemmt'],
  ['inkPointOnWriteSurface', 'Fenster-Bitmap ist kein zweites Koordinatensystem'],
  ['pdfOverlaySourceHeight', 'PDF-Overlay-Höhe steuert den Source-Raum, nicht A4'],
  ['shouldSyncPdfOverlaySource', 'Mehrseitige PDFs wachsen im Source mit den Seiten'],
  ['absorbPaintedOneCanvas', 'Erste Messung bleibt auf der einen Schreibseite'],
  ['.lw-drawing-board.is-inline{position:absolute;z-index:4;inset:calc(-1 * var(--paper-scroll-room', 'Inline-Tinte deckt Seite und extra Papier'],
  ['mapClientToSheet', 'Stift auf der Schreibseite, auch nah am Rand zum Wachsen'],
  ['export const paperCanvasLayout', 'Eine Schreibseite plus extra Papier, keine dunkle Bühne'],
  ['flushPaintedLayoutGrow', 'PDF-Seitenwachstum remappt Tinte, damit sie nicht rutscht'],
  ['const commitPendingGrowRemap = useCallback', 'Grow-Flush ist ein gemeinsamer Helper'],
  ['activeRenderedPointCountRef.current = 0\n    wipeLiveInk()\n    redraw(true)', 'Flush nach Grow zeichnet die Live-Tinte vollständig neu'],
  ['fanotes-ink-toolbar-slot', 'Handschrift-Werkzeuge sitzen in der oberen Leiste'],
  ['drawingSessionFromLoad', 'Leere Tinte bekommt trotzdem eine Live-Stiftebene'],
  ['penModeToolbarSlot', 'PDF im Stiftmodus dockt die Tintenleiste, nicht den PDF-Pager'],
  ['resolveInkToolbarHost', 'Piktogramme und Werkzeuge finden den Leisten-Slot'],
  ['liveInkToolbarHost', 'Nur ein verbundenes Leisten-Ziel darf die Portal-Leiste aufnehmen'],
  ['inkToolbarPortalHost', 'Abgehängte Leisten-Knoten werden nicht an createPortal gegeben'],
  ['portalInkToolbar', 'Die gelieferte Portal-Hilfe skippt getrennte Hosts statt zu werfen'],
  ['overlayAfterNoteSwitch', 'Notizwechsel hält eine bereite Stiftebene, nicht key 0'],
  ['inkNoticeAutoClearDelayMs', 'vorübergehende Hinweise verschwinden von selbst'],
  ['decodeInkHistory(', 'Strg+Z und Strg+Y laden die gespeicherte Tinten-Historie'],
  ['encodePersistedInkHistory(', 'Strg+Z und Strg+Y werden mit der Seite gespeichert'],
  ['Piktogramme', 'Piktogramme bleiben im Stiftmodus erreichbar'],
  ['is-docked-chrome', 'Stiftleiste dockt in das normale Menü, statt zu schweben'],
  ['is-viewport-chrome', 'Hinweise und Studio liegen außerhalb des Blatt-Zooms'],
]

const worksheetLayer = fs.readFileSync(path.join(root, 'src', 'components', 'WorksheetLayer.tsx'), 'utf8')
const pdfPagePainter = fs.readFileSync(path.join(root, 'src', 'lib', 'pdfPagePainter.ts'), 'utf8')
const pdfDocument = fs.readFileSync(path.join(root, 'src', 'lib', 'pdfDocument.ts'), 'utf8')
const styles = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8')
// Worksheet pages paint through the shared double-buffered painter, which in turn
// takes its turn in the one render queue: pages still render one after another.
if (!pdfDocument.includes('export const enqueuePdfRender') || !pdfPagePainter.includes('enqueuePdfRender(')) {
  throw new Error('Zeichenmodus-Prüfung fehlgeschlagen: PDF-Seiten werden nacheinander gerendert, nicht parallel.')
}
// The painter plans every bitmap through paintBoxForPage, so worksheet pages and PDF
// notes share one HiDPI raster.
if (!pdfPagePainter.includes('planPdfPagePaint(') || !pdfDocument.includes('paintBoxForPage(cssWidth, cssHeight')) {
  throw new Error('Zeichenmodus-Prüfung fehlgeschlagen: PDF-Seite teilt das HiDPI-Raster mit der PDF-Notiz.')
}
const worksheetSafeguards = [
  ['createPdfPagePainter(', 'PDF-Seiten werden nacheinander gerendert, nicht parallel'],
  ['const loadVaultPdfBytes', 'PDF-Bytes ohne riesige Data-URL'],
  ['const HIDE_DEBOUNCE_MS', 'Off-Screen-Seiten werden nicht sofort zerstört'],
  ['disableAutoFetch: true', 'PDF.js lädt keine Extra-Requests'],
  ['{mounted && <PdfPageCanvas', 'getPage nur für sichtbare Seiten'],
]
const worksheetStyleSafeguards = [
  ['width: min(calc(100% - 36px), 900px)', 'PDF-Leiste bleibt auf der A4-Spalte, nicht am rechten Infinite-Rand'],
  ['left: 18px', 'Entfernen-Button klebt im sichtbaren Viewport'],
  ['margin-left: 0', 'gewachsenes Blatt zentriert den Text nicht neu'],
  ['--text-origin-x', 'Textspalte bleibt unabhängig vom Schreibrand'],
  ['margin-left: var(--text-origin-x, 18px)', 'Arbeitsblatt-Entfernen bleibt auf der Textspalte, nicht im linken Kameraraum'],
  ['.unified-paper.has-ink-width', 'A4-Tinte ändert den linken Rand nicht'],
  ['width: min(100%, var(--paper-width, 900px))', 'Text umbricht auf der A4-Spalte'],
  ['.worksheet-layer.is-disabled .sheet-doc-bar button { pointer-events: auto; }', 'PDF-Entfernen bleibt im Stiftmodus klickbar'],
  ['.pdf-note-view.is-inking .pdf-note-page canvas', 'PDF-Canvas nimmt den Stift nicht, wenn Tinte an ist'],
  ['.unified-paper.is-pdf-note.has-ink-extent', 'PDF-Notiz wächst mit den Seiten, Overlay deckt das Blatt'],
  ['content-visibility: visible', 'PDF-Seiten rasterisieren nicht als 1×-Platzhalter'],
  ['contain: none', 'kein contain:strict auf PDF-Seiten (sonst springt und verpixelt die Schrift)'],
]

const paperViewSafeguards = [
  ['target.style.zoom = String(zoom)', 'Zoom über CSS zoom statt transform:scale (scharfer Text)'],
  ["classList.toggle('is-view-transformed', active)", 'Inline-Papier markiert Zoom/Drehung'],
  ["'.editor-pane'", 'Zoom trifft das ganze Blatt, nicht die Toolbar'],
  ['willChange = \'auto\'', 'kein 1×-Compositor-Layer für Text'],
  ["setProperty('--view-zoom', String(zoom))", 'Zoom-Faktor als CSS-Variable auf dem Blatt'],
  ["closest('.paper-sheet-plane')", 'eine Zoom-Ebene für Text, Tinte und Lineatur'],
  ["removeProperty('zoom')", 'kein Zoom-1 auf Kindschichten (Text bleibt sonst 1×)'],
  ['export const stripSheetLayerZooms', 'Lineatur und Text verlieren denselben Kind-Zoom'],
  ["'.unified-paper'", 'das Blatt selbst darf keinen zweiten Zoom tragen'],
  ['export const watchSheetZoom', 'PDF-Raster folgt dem Blattzoom, nicht nur ResizeObserver'],
]
const paperStyleSafeguards = [
  ['.paper-sheet-plane > .paper-ruling', 'Lineatur liegt auf der Kamera-Ebene und zoomt mit Tinte'],
  ['background-repeat: repeat;', 'Kästchen nicht per round neu kacheln'],
  ['.paper-sheet-plane', 'Text, Tinte und Lineatur liegen in einer Zoom-Hülle'],
  ['Padding is extra paper you can pan into, not a second surface.', 'Kamera-Polster ist extra Papier, keine dunkle Bühne'],
  ['.paper-sheet-plane > .unified-paper', 'Schreibfläche füllt die Plane — ein Canvas'],
  ['.unified-note-view.is-inking .unified-paper { box-shadow: none', 'keine zweite Blattkarte um die Tinte'],
]
const lockSafeguards = [
  ['acceptCommittedInkSample', 'Ghost-Samples werden vor dem Commit verworfen'],
  ['collectPreviewInkPoints', 'Vorhersage-Samples dürfen keine Linie nach oben ziehen'],
  ['acceptUsableInkClient', '0,0/unbrauchbar vor dem Remap, Sprungfilter danach'],
  ['mapClientToPaperPoint', 'fehlende Fläche fällt nicht auf die Blattmitte'],
  ['applyPaperArrowNavigation', 'Pfeiltasten scrollen das Blatt, nicht den Text'],
  ['lockPaperEditorLayerScroll', 'Editor-Layer bleibt am Lineal fest'],
  ['handlePaperEditorScroll', 'scrollIntoView wird vor dem cm-scroller abgefangen'],
  ['ensureWriteRoom(latest.y, latest.x)', 'Schreiben am Rand wächst vor dem Sprungfilter'],
  ['continueStrokeAfterExtentGrow', 'Nach dem Wachsen wird der aktuelle Punkt mit keepMarkOnPage neu gemappt'],
  ['lastSnapshot', 'Letzter Stiftpunkt wird vor dem Wachsen kopiert, nicht zweimal remappt'],
  ['.lw-drawing-board.is-inline .lw-canvas-surface{position:absolute;inset:0', 'Stiftfläche deckt extra Papier ab'],
  ['markdownInkPageBox', 'Stift-Map und Paint teilen dieselbe Schreibseite'],
  ['inkWindowLayoutStyle', 'Ink-Canvas sitzt auf dem Overlay 0–1, nicht im Kamerapolster'],
  ['lockPaperEditorScrollIfNeeded', 'Snapshot-Scroll auf dem Editor-Layer wird zurückgesetzt'],
  ['lockPaperViewportEditorScroll', 'Papier-Scroll setzt den Editor-Layer auf den Ursprung'],
  ['lockPaperViewportScrollStayPut', 'schnelles Paper-Scroll setzt den Editor-Layer auf jeder Tick auf 0'],
  ['applyPaperZoomStayPut', 'Reinzoomen hält den Schreibpunkt unter dem Zoom-Ursprung'],
  ['resolvePaperZoomScroller', 'Stift-Zoom scrollt den Papier-Scroller, nicht die Tintenfläche'],
  ['lockPaperEditorScrollBurst', 'schneller Fling-Burst wird nach jedem Pulse genullt'],
  ['PAPER_EDITOR_FLING_HOLD_FRAMES', 'Nachlauf-Frames halten den Ursprung nach einem Fling'],
  ['onPaperScroll', 'Paper-Scroller-Ticks nullen den Editor-Layer ohne Caret-Nachzug'],
  ['EditorView.scrollHandler', 'CodeMirror scrollHandler sitzt auf dem ausgelieferten Pfad'],
  ["key: 'fanotes-paper-caret'", 'Caret-Sperre liest Layout erst nach der ViewUpdate'],
  ['requestMeasure', 'CodeMirror-Layout wird nicht während des Updates gelesen'],
  ['applyToolErase', 'Werkzeug-Radierer trifft nur schneidende Tinte'],
  ['strokeTouchesEraser', 'Ein-Punkt-Piktogramm und Pfad nutzen dieselbe Hit-Fläche'],
  ['radius + visibleHalfWidth(stroke)', 'Radierer berücksichtigt die sichtbare Piktogrammgröße'],
  ['applyWheelInkPolicy', 'Trackpad-Wheel beendet den Stift-Status'],
  ['classifyInkJumpAppend', 'Sprungfilter unabhängig von der Seitenhöhe'],
  ['shouldIgnorePointerAfterPen', 'Maus nach Stift wird kurz ignoriert'],
  ['shouldRejectNonPenInk', 'Windows-Handfläche startet keine Tinte'],
  ['defaultPenOnlyForPlatform', 'Windows-Standard ist Nur-Stift'],
  ['defaultSettingsForPlatform', 'Windows-Reset kommt aus dem Plattform-Default'],
  ['defaultSettingsForPlatform(window.fanotes.platform)', 'Reset speichert den Windows-Pen-only-Default'],
  ['liveGrowScale', 'Wachstum remappt nur wenn das Blatt wirklich höher wird'],
  ['applyLiveHandwritingGrow', 'Papierpixel bleiben beim Wachsen'],
  ['resolveInkPointerDown', '0,0-Down öffnet den Strich ohne Geisterpunkt'],
  ['millimetresAlongEdge', 'Kantenmaß in echten A4-Millimetern'],
  ['SET_SQUARE_PROTRACTOR_DEGREES', 'Geodreieck-Winkelmesser 0–180°'],
  ['rulerDrawingEdges', 'Lineal hat zwei lange Zeichenkanten'],
  ['createBugReportLog', '5-Minuten-Diagnosefenster für Fehlerberichte'],
  ['BUG_REPORT_MAX_BODY_BYTES', 'Fehlerbericht bleibt unter dem fasrv-256k-Limit'],
  ['BUG_REPORT_PEN_SAMPLE_MS', 'Stift-Samples passen in das 5-Minuten-Fenster'],
  ['bugReportSubmitTarget', 'Fehlerberichte gehen nur an fanotes.fasrv.ch'],
  ['Fehler melden', 'Bug-Report-Schalter in den Einstellungen'],
]

for (const [needle, label] of safeguards) {
  if (!lockSource.includes(needle)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: ${label}.`)
}
const removedToolPopups = [
  'FORM_DETECT_NOTICE_TEXT',
  'Form erkannt — halte still',
  'Form übernommen.',
  'erkannt · Stift heben',
  'Nadel ziehen zum Setzen',
  'Geodreieck: Körper verschieben',
  'Lineal: Körper verschieben',
  'Rahmen um die Tinte ziehen',
  'Bereich auf der Seite aufziehen',
  'Auf das Blatt tippen, wo der Abschnitt beginnen soll',
  'Mathematik-Löser aktiv',
  'Mathematik-Korrigierer ausgeschaltet.',
  'Ziehe auf der Seite einen Rahmen',
  'Ziehe einen Rahmen um mindestens zwei',
  'Ziehe einen Rahmen um die Handschrift',
  'Im gewählten Bereich wurde keine Handschrift gefunden.',
  'Auswahl aufgehoben.',
  'Bereichsauswahl abgebrochen.',
  'Abschnitt nicht eingefügt.',
  'Hier ist bereits ein Abschnittstitel.',
  'Abschnitt eingefügt',
  'ausgewählt · tippe',
  'eingefügt · tippe erneut',
  'Doppeltippe direkt',
  'Mathematik-Löser ausgeschaltet.',
  'Rechenweg mit mehreren Zeilen auswählen',
  'Rahmen um die Handschrift ziehen',
  'SCRIBBLE_ERASE_NOTICE_TEXT',
  'Durchkritzeln erkannt',
  'Konvertierung eingefügt.',
  'Einige Zeichen sind noch unsicher',
  'Qwen3-VL hat den Text gelesen',
  'FaNotes verwendet vorübergehend die klassische Erkennung',
  'FaNotes verwendet für diese Eingabe die klassische lokale Mathematikerkennung',
  'FaNotes bleibt bei der klassischen lokalen Texterkennung',
  'Der lokale Wortkontext hat',
  'Korrektur sofort gelernt',
  'Die Auswahl wurde übernommen',
]
for (const text of removedToolPopups) {
  if (source.includes(text)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: Hinweis „${text}“ darf nicht mehr aufgehen.`)
}
for (const [needle, label] of paperViewSafeguards) {
  if (!paperView.includes(needle)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: ${label}.`)
}
for (const [needle, label] of worksheetSafeguards) {
  if (!worksheetLayer.includes(needle)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: ${label}.`)
}
for (const [needle, label] of worksheetStyleSafeguards) {
  if (!styles.includes(needle)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: ${label}.`)
}
for (const [needle, label] of paperStyleSafeguards) {
  if (!styles.includes(needle)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: ${label}.`)
}
for (const [needle, label] of lockSafeguards) {
  if (!lockSource.includes(needle)) throw new Error(`Zeichenmodus-Prüfung fehlgeschlagen: ${label}.`)
}

const brushCatalog = source.slice(source.indexOf('const ART_BRUSHES'), source.indexOf('type ArtSymbolDefinition'))
const brushDefinitions = brushCatalog.match(/\{ id: '(fineliner|pencil|marker|paintbrush|calligraphy|highlighter|watercolor|spray)', label:/gu) ?? []
const effectDefinitions = source.match(/\{ id: '(rainbow|aurora|sunset|ocean|gold|silver|neon)', label:/gu) ?? []
const symbolCatalog = source.slice(source.indexOf('const ART_SYMBOLS'), source.indexOf('const artSymbolIds'))
const symbolDefinitions = symbolCatalog.match(/\{ id: '(book|calculator|flask|atom|globe|lightbulb|pencil|laptop|star|heart|check|warning|info|question|flag|arrow|home|user|users|clock|calendar|camera|music|smile|chat)', label:/gu) ?? []
if (brushDefinitions.length !== requiredBrushes.length || effectDefinitions.length !== requiredEffects.length - 1) {
  throw new Error(`Unerwartete Werkzeugdefinitionen: ${brushDefinitions.length} Pinsel, ${effectDefinitions.length} Spezialfarben.`)
}
if (symbolDefinitions.length !== requiredSymbols.length) {
  throw new Error(`Unerwartete Piktogrammbibliothek: ${symbolDefinitions.length} statt ${requiredSymbols.length} Symbole.`)
}

console.log(`Zeichenmodus-Prüfung erfolgreich: ${brushDefinitions.length} Pinsel, 14 Vollfarben, ${effectDefinitions.length} Spezialfarben, ${symbolDefinitions.length} Icons/Piktogramme, sichere Speicherung und Erkennungstrennung, Zoom/Rotation + Hyprland-Pointer-Freigabe.`)
