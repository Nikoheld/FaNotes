// One drawn page: a base canvas (paper or PDF raster), a layer of DOM marks in layout pixels, and an ink canvas on top.
// The layer is scaled with a CSS transform, the canvases are repainted at the display size, so text stays crisp and
// ink keeps its pen shape at every zoom.
export type PageItem = {
  el: HTMLElement
  /** Short name for the page indicator ("Seite 3", "Blatt"). */
  label: string
  /** Layout width of the widest box of this item (px at zoom 1). */
  naturalWidth: number
  naturalHeight: () => number
  setScale: (scale: number) => void
  /** Paints what is stale. Called when the item is near the viewport and after a zoom change. */
  paint: () => Promise<void>
  /** Frees canvases while the item is far away from the viewport. */
  release: () => void
  dispose: () => void
}

export class Box {
  readonly el = document.createElement('div')
  readonly base = document.createElement('canvas')
  readonly layer = document.createElement('div')
  readonly ink = document.createElement('canvas')
  width: number
  height: number
  scale = 1

  constructor(width: number, height: number, className = '') {
    this.width = width
    this.height = height
    this.el.className = `vw-page ${className}`.trim()
    this.base.className = 'vw-base'
    this.layer.className = 'vw-layer'
    this.ink.className = 'vw-ink'
    this.base.setAttribute('aria-hidden', 'true')
    this.ink.setAttribute('aria-hidden', 'true')
    this.el.append(this.base, this.layer, this.ink)
    this.apply()
  }

  resize(width: number, height: number) {
    this.width = width
    this.height = height
    this.apply()
  }

  setScale(scale: number) {
    this.scale = scale
    this.apply()
  }

  private apply() {
    this.el.style.width = `${this.width * this.scale}px`
    this.el.style.height = `${this.height * this.scale}px`
    this.layer.style.width = `${this.width}px`
    this.layer.style.transform = `scale(${this.scale})`
  }

  /** Display size of the box in CSS px. */
  get cssWidth() { return this.width * this.scale }
  get cssHeight() { return this.height * this.scale }
}

export const dpr = () => Math.min(window.devicePixelRatio || 1, 3)
