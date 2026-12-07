import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  applyPaperViewToElements,
  capturePaperAnchor,
  clampViewZoom,
  clampViewZoomMaxPercent,
  defaultPaperView,
  writeSharedZoomMaxPercent,
  readUsedSheetZoom,
  restorePaperAnchor,
  paperZoomPreviewStyle,
  stepPaperZoomGesture,
  PAPER_ZOOM_GESTURE_SETTLE_MS,
  zoomAroundPoint,
  zoomFactorFromWheel,
  isSheetZoomWheel,
  sheetZoomStepFromDirection,
} = await server.ssrLoadModule('/src/lib/paperView.ts')

const makeClassList = (initial = '') => {
  const values = new Set(initial.split(/\s+/u).filter(Boolean))
  return {
    contains: (name) => values.has(name),
    add: (...names) => { names.forEach((name) => values.add(name)) },
    remove: (...names) => { names.forEach((name) => values.delete(name)) },
    toggle: (name, force) => {
      const next = force ?? !values.has(name)
      if (next) values.add(name)
      else values.delete(name)
      return next
    },
    toString: () => [...values].join(' '),
  }
}

const makeStyle = () => {
  const props = new Map()
  const style = {
    get zoom() { return props.get('zoom') ?? '' },
    set zoom(value) {
      if (value === '' || value == null) props.delete('zoom')
      else props.set('zoom', String(value))
    },
    get transform() { return props.get('transform') ?? '' },
    set transform(value) {
      if (value === '' || value == null) props.delete('transform')
      else props.set('transform', String(value))
    },
    get transformOrigin() { return props.get('transform-origin') ?? '' },
    set transformOrigin(value) {
      if (value === '' || value == null) props.delete('transform-origin')
      else props.set('transform-origin', String(value))
    },
    get willChange() { return props.get('will-change') ?? '' },
    set willChange(value) {
      if (value === '' || value == null) props.delete('will-change')
      else props.set('will-change', String(value))
    },
    setProperty(name, value) {
      if (value === '' || value == null) props.delete(name)
      else props.set(name, String(value))
    },
    removeProperty(name) {
      props.delete(name)
      return ''
    },
    getPropertyValue(name) {
      return props.get(name) ?? ''
    },
  }
  return style
}

const tokenSet = (selector) => new Set(
  String(selector)
    .split(',')
    .map((part) => part.trim().replace(/^\./u, ''))
    .filter(Boolean),
)

const makeNode = (className, extras = {}) => {
  const node = {
    className,
    classList: makeClassList(className),
    style: makeStyle(),
    parentElement: extras.parentElement ?? null,
    children: [],
    layoutWidth: extras.layoutWidth ?? 200,
    layoutHeight: extras.layoutHeight ?? 200,
    contentLeft: extras.contentLeft ?? 0,
    contentTop: extras.contentTop ?? 0,
    scrollLeft: 0,
    scrollTop: 0,
    clientWidth: extras.clientWidth ?? extras.layoutWidth ?? 200,
    clientHeight: extras.clientHeight ?? extras.layoutHeight ?? 200,
    matches(selector) {
      return [...tokenSet(selector)].some((name) => this.classList.contains(name))
    },
    closest(selector) {
      let current = this
      while (current) {
        if (current.matches(selector)) return current
        current = current.parentElement
      }
      return null
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null
    },
    querySelectorAll(selector) {
      const wanted = tokenSet(selector)
      const found = []
      const visit = (item) => {
        if ([...wanted].some((name) => item.classList.contains(name))) found.push(item)
        item.children.forEach(visit)
      }
      this.children.forEach(visit)
      return found
    },
    getBoundingClientRect() {
      const zoom = this.classList.contains('paper-view') ? 1 : readUsedSheetZoom(this)
      const scroller = this.closest('.paper-view') ?? this
      // CSS zoom grows width/height from the unzoomed top-left.
      const left = this.contentLeft - (scroller.scrollLeft ?? 0)
      const top = this.contentTop - (scroller.scrollTop ?? 0)
      const width = this.layoutWidth * zoom
      const height = this.layoutHeight * zoom
      return { left, top, width, height, right: left + width, bottom: top + height }
    },
    get offsetWidth() { return this.layoutWidth },
    get scrollWidth() {
      return Math.max(this.clientWidth, this.children[0] ? this.children[0].layoutWidth * readUsedSheetZoom(this.children[0]) : this.layoutWidth)
    },
    get scrollHeight() {
      return Math.max(this.clientHeight, this.children[0] ? this.children[0].layoutHeight * readUsedSheetZoom(this.children[0]) : this.layoutHeight)
    },
  }
  return node
}

const append = (parent, child) => {
  child.parentElement = parent
  parent.children.push(child)
  return child
}

const math = () => {
  const zoomIn = zoomFactorFromWheel(-120, 0, 5)
  const zoomOut = zoomFactorFromWheel(120, 0, 5)
  assert.ok(zoomIn > 1, `Ctrl+wheel up must zoom in, got ${zoomIn}`)
  assert.ok(zoomOut < 1, `Ctrl+wheel down must zoom out, got ${zoomOut}`)
  assert.equal(isSheetZoomWheel({ ctrlKey: true }), true)
  assert.equal(isSheetZoomWheel({ metaKey: true }), true)
  assert.equal(isSheetZoomWheel({ ctrlKey: false }), false)
  assert.ok(sheetZoomStepFromDirection('in') > 0, 'Electron pinch-in must enlarge the sheet')
  assert.ok(sheetZoomStepFromDirection('out') < 0)
  const paperView = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src/components/PaperView.tsx'), 'utf8')
  assert.match(paperView, /if \(firstTick\) onInterceptWheel\(event\)/)
  assert.match(paperView, /onSheetZoom/)
  assert.match(paperView, /sheetZoomStepFromDirection/)
  assert.match(paperView, /pushZoomGestureRef\.current\(factor, origin\)/)
  assert.match(paperView, /applyPaperZoomGestureFrame/)
  assert.match(paperView, /zoomGestureActiveRef/)
  assert.match(paperView, /cancelZoomGestureRef\.current\(\)/)
  assert.match(paperView, /liveZoom/)
  assert.ok(
    PAPER_ZOOM_GESTURE_SETTLE_MS >= 200,
    `a zoom burst must stay on the compositor across a wheel notch, settle is ${PAPER_ZOOM_GESTURE_SETTLE_MS}`,
  )
  const zoomByStart = paperView.indexOf('const zoomBy = useCallback')
  const zoomByBody = paperView.slice(zoomByStart, paperView.indexOf('}, [])', zoomByStart))
  assert.match(zoomByBody, /pushZoomGestureRef\.current/)
  assert.doesNotMatch(zoomByBody, /applyPaperZoomStayPut/)
  let gesture = {
    baseZoom: 1,
    zoom: 1,
    rotation: 0,
    origin: { x: 10, y: 20 },
    anchorLocalX: 40,
    anchorLocalY: 80,
  }
  gesture = stepPaperZoomGesture(gesture, zoomIn)
  const preview = paperZoomPreviewStyle(gesture)
  assert.equal(preview.transform, `scale(${gesture.zoom})`)
  assert.equal(preview.transformOrigin, '40px 80px')
  assert.equal(gesture.anchorLocalX, 40)
  const stepped = stepPaperZoomGesture(gesture, zoomIn)
  assert.ok(stepped.zoom > gesture.zoom)
  assert.equal(paperZoomPreviewStyle({ ...gesture, zoom: gesture.baseZoom }).scale, 1)
  const first = clampViewZoom(1 * zoomIn)
  const second = clampViewZoom(1 * zoomIn)
  assert.equal(first, second, 'the same wheel input must yield the same next zoom')
  const view = defaultPaperView()
  const around = zoomAroundPoint(view, first)
  const aroundAgain = zoomAroundPoint(view, first)
  assert.equal(around.zoom, first)
  assert.deepEqual(around, aroundAgain)
  assert.ok(around.zoom > 1)

  assert.equal(clampViewZoomMaxPercent(49), 50)
  assert.equal(clampViewZoomMaxPercent(1601), 1600)
  assert.equal(clampViewZoomMaxPercent(327.4), 327)
  writeSharedZoomMaxPercent(50)
  assert.equal(clampViewZoom(3.25), 0.5)
  writeSharedZoomMaxPercent(600)
  assert.equal(clampViewZoom(6), 6)
  writeSharedZoomMaxPercent(325)
  assert.equal(clampViewZoom(4), 3.25)

  const scroller = makeNode('paper-view', { layoutWidth: 400, layoutHeight: 400, clientWidth: 400, clientHeight: 400 })
  const plane = append(scroller, makeNode('paper-sheet-plane', {
    layoutWidth: 200,
    layoutHeight: 200,
    contentLeft: 100,
    contentTop: 100,
  }))
  const origin = { x: 200, y: 200 }
  const before = defaultPaperView()
  const anchor = capturePaperAnchor(scroller, plane, origin)
  assert.ok(Math.abs(anchor.relX - 0.5) < 0.02, `anchor relX should be paper center, got ${anchor.relX}`)
  assert.ok(Math.abs(anchor.relY - 0.5) < 0.02, `anchor relY should be paper center, got ${anchor.relY}`)
  applyPaperViewToElements(plane, scroller, zoomAroundPoint(before, 2))
  restorePaperAnchor(scroller, plane, anchor)
  const after = plane.getBoundingClientRect()
  const mappedX = after.left + anchor.relX * after.width
  const mappedY = after.top + anchor.relY * after.height
  assert.ok(Math.abs(mappedX - origin.x) <= 1, `restored X ${mappedX} should stay on cursor ${origin.x}`)
  assert.ok(Math.abs(mappedY - origin.y) <= 1, `restored Y ${mappedY} should stay on cursor ${origin.y}`)
  return {
    zoomIn,
    first,
    second,
    mappedX,
    mappedY,
    origin,
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
  }
}

const layers = () => {
  const noteView = makeNode('paper-view unified-note-view')
  const plane = append(noteView, makeNode('paper-sheet-plane', { layoutWidth: 900, layoutHeight: 1273 }))
  const ruling = append(plane, makeNode('paper-ruling', { layoutWidth: 900, layoutHeight: 1273 }))
  ruling.style.setProperty('background-size', '28px 28px')
  ruling.style.zoom = '1'
  const paper = append(plane, makeNode('unified-paper', { layoutWidth: 900, layoutHeight: 1273 }))
  const editor = append(paper, makeNode('editor-pane', { layoutWidth: 900, layoutHeight: 400 }))
  editor.style.zoom = '1'
  const ink = append(paper, makeNode('lw-drawing-board lw-canvas-surface', { layoutWidth: 900, layoutHeight: 1273 }))
  ink.style.zoom = '1'

  applyPaperViewToElements(paper, noteView, defaultPaperView())
  const atOne = {
    plane: readUsedSheetZoom(plane),
    ruling: readUsedSheetZoom(ruling),
    editor: readUsedSheetZoom(editor),
    ink: readUsedSheetZoom(ink),
    planeInline: plane.style.zoom,
    editorInline: editor.style.zoom,
    rulingInline: ruling.style.zoom,
    inkInline: ink.style.zoom,
  }
  assert.equal(atOne.plane, 1)
  assert.equal(atOne.ruling, 1)
  assert.equal(atOne.editor, 1)
  assert.equal(atOne.ink, 1)
  assert.equal(atOne.editorInline, '', 'leftover editor zoom:1 must be stripped at 1×')
  assert.equal(atOne.inkInline, '', 'leftover ink zoom:1 must be stripped at 1×')

  applyPaperViewToElements(paper, noteView, { zoom: 2, rotation: 0, pan: { x: 0, y: 0 } })
  const atTwo = {
    plane: readUsedSheetZoom(plane),
    ruling: readUsedSheetZoom(ruling),
    editor: readUsedSheetZoom(editor),
    ink: readUsedSheetZoom(ink),
    planeInline: plane.style.zoom,
    editorInline: editor.style.zoom,
    rulingInline: ruling.style.zoom,
    inkInline: ink.style.zoom,
    rulingBackground: ruling.style.getPropertyValue('background-size'),
  }
  assert.equal(atTwo.planeInline, '2')
  assert.equal(atTwo.editorInline, '', 'editor must inherit the camera, not specify its own zoom')
  assert.equal(atTwo.rulingInline, '', 'ruling must inherit the camera, not specify its own zoom')
  assert.equal(atTwo.inkInline, '', 'ink must inherit the camera, not specify its own zoom')
  assert.equal(plane.classList.contains('is-view-rotated'), false, 'zoom alone must not mark the sheet rotated')
  assert.equal(plane.style.transform, '', 'zoom alone must not leave a transform')

  applyPaperViewToElements(paper, noteView, { zoom: 2, rotation: 15, pan: { x: 0, y: 0 } })
  assert.equal(plane.style.zoom, '2', 'rotation must keep the single camera zoom')
  assert.equal(plane.style.transform, 'rotate(15deg)', 'rotation stays a rotate, not a scale')
  assert.equal(plane.style.transformOrigin, 'center center')
  assert.equal(plane.classList.contains('is-view-rotated'), true)
  assert.equal(editor.style.zoom, '', 'rotated text must still inherit zoom')
  assert.equal(ruling.style.zoom, '', 'rotated ruling must still inherit zoom')
  assert.equal(ink.style.zoom, '')
  assert.equal(editor.classList.contains('is-view-rotated'), false, 'text inherits rotation from the plane')
  assert.equal(ruling.classList.contains('is-view-rotated'), false, 'ruling is not a second rotated layer')

  applyPaperViewToElements(paper, noteView, { zoom: 2, rotation: 0, pan: { x: 0, y: 0 } })
  assert.equal(plane.style.transform, '', 'clearing rotation must drop the transform')
  assert.equal(plane.classList.contains('is-view-rotated'), false)
  assert.equal(atTwo.plane, 2)
  assert.equal(atTwo.ruling, atTwo.plane)
  assert.equal(atTwo.editor, atTwo.plane)
  assert.equal(atTwo.ink, atTwo.plane)
  assert.notEqual(atTwo.ruling, 1, 'ruling must not stay at 1× while the plane is 2×')
  assert.notEqual(atTwo.editor, 1, 'text must not stay at 1× while the plane is 2×')
  const relative = Math.max(
    Math.abs(atTwo.ruling - atTwo.editor) / atTwo.plane,
    Math.abs(atTwo.ink - atTwo.editor) / atTwo.plane,
  )
  assert.ok(relative < 0.01, `layer zooms must match, relative error ${relative}`)

  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/styles.css'), 'utf8')
  const paperView = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/lib/paperView.ts'), 'utf8')
  assert.match(css, /\.paper-sheet-plane\.is-view-rotated \.markdown-editor \.cm-content[\s\S]*?filter:\s*contrast\(1\.25\)/)
  assert.match(css, /\.paper-sheet-plane\.is-view-rotated \.pdf-note-text-layer[\s\S]*?filter:\s*contrast\(1\.25\)/)
  assert.doesNotMatch(css, /\.paper-sheet-plane\.is-view-rotated\s*\{[^}]*\bfilter\s*:/)
  assert.match(paperView, /classList\.toggle\('is-view-rotated', view\.rotation !== 0\)/)
  assert.match(paperView, /rotate\(\$\{view\.rotation\}deg\)/)
  return { atOne, atTwo, relative }
}

try {
  const mathResult = math()
  const layerResult = layers()
  console.log('paper-zoom math', JSON.stringify(mathResult))
  console.log('paper-zoom layers', JSON.stringify(layerResult))
  console.log('paper-zoom ok')
} finally {
  await server.close()
}
