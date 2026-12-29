/**
 * A very small WebGL renderer for the tablet configurator: one lit shader with a fake studio environment, an orbit
 * camera, ray picking and render-on-demand. The meshes come from lib/tabletShapes.ts. No dependencies and no assets; it
 * is only ever imported by the lazily loaded configurator dialog.
 */

export type Vec3 = [number, number, number]
export type Mat4 = Float32Array

// ---- Math -----------------------------------------------------------------------------------------------------

export const mat4Identity = (): Mat4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

export const mat4Multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float32Array(16)
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[col * 4 + k]
      out[col * 4 + row] = sum
    }
  }
  return out
}

export const mat4Translate = (x: number, y: number, z: number): Mat4 => {
  const m = mat4Identity()
  m[12] = x; m[13] = y; m[14] = z
  return m
}

export const mat4Scale = (x: number, y: number, z: number): Mat4 => {
  const m = mat4Identity()
  m[0] = x; m[5] = y; m[10] = z
  return m
}

export const mat4RotateX = (angle: number): Mat4 => {
  const m = mat4Identity()
  const c = Math.cos(angle); const s = Math.sin(angle)
  m[5] = c; m[6] = s; m[9] = -s; m[10] = c
  return m
}

export const mat4RotateY = (angle: number): Mat4 => {
  const m = mat4Identity()
  const c = Math.cos(angle); const s = Math.sin(angle)
  m[0] = c; m[2] = -s; m[8] = s; m[10] = c
  return m
}

export const mat4RotateZ = (angle: number): Mat4 => {
  const m = mat4Identity()
  const c = Math.cos(angle); const s = Math.sin(angle)
  m[0] = c; m[1] = s; m[4] = -s; m[5] = c
  return m
}

export const mat4Perspective = (fovY: number, aspect: number, near: number, far: number): Mat4 => {
  const f = 1 / Math.tan(fovY / 2)
  const m = new Float32Array(16)
  m[0] = f / aspect; m[5] = f
  m[10] = (far + near) / (near - far); m[11] = -1
  m[14] = (2 * far * near) / (near - far)
  return m
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const normalize = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / length, a[1] / length, a[2] / length]
}

export const mat4LookAt = (eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Mat4 => {
  const z = normalize(sub(eye, target))
  const x = normalize(cross(up, z))
  const y = cross(z, x)
  const m = new Float32Array(16)
  m[0] = x[0]; m[1] = y[0]; m[2] = z[0]
  m[4] = x[1]; m[5] = y[1]; m[6] = z[1]
  m[8] = x[2]; m[9] = y[2]; m[10] = z[2]
  m[12] = -dot(x, eye); m[13] = -dot(y, eye); m[14] = -dot(z, eye)
  m[15] = 1
  return m
}

export const mat4Invert = (m: Mat4): Mat4 | null => {
  const inv = new Float32Array(16)
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10]
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10]
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9]
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9]
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10]
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10]
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9]
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9]
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6]
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6]
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5]
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5]
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6]
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6]
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5]
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5]
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12]
  if (!det) return null
  for (let i = 0; i < 16; i += 1) inv[i] /= det
  return inv
}

const transformPoint = (m: Mat4, p: Vec3): [number, number, number, number] => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15],
]

// ---- Scene ----------------------------------------------------------------------------------------------------

export type Geometry = { positions: number[]; normals: number[]; indices: number[] }

/** How a surface takes the light: highlight (exponent, strength), clear reflections of glass, metal, fine grain. */
export type Material = { shine: number; spec: number; gloss?: number; metal?: number; grain?: number }

export type ScenePart = {
  id: string
  geometry: Geometry
  transform: Mat4
  color: Vec3
  material: Material
  emissive?: Vec3
  /** Half width and height of a lit screen: its light falls off softly towards the lower edge. */
  screen?: [number, number]
  opacity?: number
  /** Soft shadow of a rounded rectangle on the desk instead of a lit surface. */
  shadow?: { half: [number, number]; radius: number; blur: number }
  /**
   * What a click or hover hits: half extents of the oriented box in the part's own space, narrowed by `inside` on its
   * upper face for shapes that are no box. Omit to make the part unpickable.
   */
  pick?: { center?: Vec3; half: Vec3; inside?: (x: number, z: number) => boolean }
}

export type RenderPalette = {
  sky: Vec3
  ground: Vec3
  keyColor: Vec3
  accent: Vec3
}

type GpuPart = {
  part: ScenePart
  position: WebGLBuffer
  normal: WebGLBuffer
  index: WebGLBuffer
  count: number
  inverse: Mat4 | null
}

const VERTEX = `
attribute vec3 aPos; attribute vec3 aNormal;
uniform mat4 uModel; uniform mat4 uViewProj;
varying vec3 vN; varying vec3 vW; varying vec3 vL;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vW = world.xyz; vL = aPos;
  vN = mat3(uModel) * aNormal;
  gl_Position = uViewProj * world;
}`

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vN; varying vec3 vW; varying vec3 vL;
uniform vec3 uCam; uniform vec3 uColor; uniform vec3 uEmissive; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uKeyCol; uniform vec3 uAccent;
uniform vec4 uMaterial; uniform vec4 uShadow; uniform vec2 uScreen;
uniform float uGrain; uniform float uHover; uniform float uOpacity;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  if (uShadow.w > 0.0) {
    vec2 q = abs(vL.xz) - uShadow.xy + uShadow.z;
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uShadow.z;
    float soft = 1.0 - smoothstep(-uShadow.w * 0.6, uShadow.w, d);
    gl_FragColor = vec4(0.0, 0.0, 0.0, soft * soft * uOpacity);
    return;
  }
  vec3 N = normalize(vN);
  vec3 V = normalize(uCam - vW);
  float shade = 1.0;
  if (uGrain > 0.0) shade += (hash(floor(vL.xz * 3.0) + floor(vL.y * 3.0) * 17.0) - 0.5) * uGrain;
  // One big soft light from the upper right, a weak one from the left, and a room that is bright above and dark below.
  vec3 L = vec3(0.4392, 0.8784, -0.1882);
  float key = max(dot(N, L), 0.0);
  float fill = max(dot(N, vec3(-0.7557, 0.2519, 0.6046)), 0.0);
  vec3 room = mix(uGround, uSky, N.y * 0.5 + 0.5);
  vec3 diffuse = uColor * shade * (room * 0.7 + uKeyCol * key * 0.62 + uSky * fill * 0.3);
  float shine = uMaterial.x; float spec = uMaterial.y; float gloss = uMaterial.z; float metal = uMaterial.w;
  vec3 R = reflect(-V, N);
  float facing = 1.0 - max(dot(N, V), 0.0);
  float fresnel = facing * facing * facing;
  float spot = pow(max(dot(N, normalize(L + V)), 0.0), shine) * spec;
  vec3 around = mix(uGround * 0.5, uSky, smoothstep(-0.35, 0.95, R.y));
  // The soft box over the desk: a clear edge in glass, a wide glow on everything else.
  float edge = mix(0.4, 0.02, gloss);
  float box = smoothstep(0.62 - edge, 0.62 + edge, dot(R, vec3(0.6143, 0.4954, -0.6143)));
  vec3 col = mix(diffuse, uColor * shade * (around * 1.1 + uKeyCol * (key * 0.35 + box * 0.35)), metal);
  col += uKeyCol * spot + uSky * box * spec * mix(0.12, 0.05, gloss) + around * fresnel * mix(0.13, 0.4, gloss);
  if (uScreen.x > 0.0) col += uEmissive * (1.0 - 0.32 * vL.z / uScreen.y + 0.12 * vL.x / uScreen.x);
  else col += uEmissive;
  vec3 glow = clamp(uAccent * 1.5 + vec3(0.18), 0.0, 1.0);
  col = mix(col, glow * (0.72 + 0.4 * key), uHover * 0.72);
  // Bright bodies keep their shape: highlights roll off instead of clipping to plain white.
  vec3 over = max(col - 0.72, 0.0);
  gl_FragColor = vec4(min(col, 0.72) + 0.28 * (1.0 - exp(-over / 0.28)), uOpacity);
}`

export type Camera = { yaw: number; pitch: number; distance: number; target: Vec3 }

export class TabletRenderer {
  readonly canvas: HTMLCanvasElement
  readonly gl: WebGLRenderingContext
  camera: Camera = { yaw: -0.5, pitch: 0.62, distance: 600, target: [0, 0, 0] }
  palette: RenderPalette = { sky: [0.8, 0.84, 0.9], ground: [0.28, 0.3, 0.34], keyColor: [1, 0.97, 0.92], accent: [0.2, 0.55, 1] }
  hover: string | null = null
  selected: string | null = null
  private program!: WebGLProgram
  private parts: GpuPart[] = []
  private viewProj: Mat4 = mat4Identity()
  private eye: Vec3 = [0, 0, 0]
  private width = 1
  private height = 1
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private attributes = { pos: 0, normal: 1 }
  lost = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: false, powerPreference: 'low-power', preserveDrawingBuffer: false })
    if (!gl) throw new Error('WebGL is not available')
    this.gl = gl
    this.program = gl.createProgram()!
  }

  /** Compiles the shader; separate from the constructor so the two heavy steps run in different tasks. */
  init() {
    const gl = this.gl
    const canvas = this.canvas
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader error: ${gl.getShaderInfoLog(shader)}`)
      return shader
    }
    const program = this.program
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT))
    gl.bindAttribLocation(program, this.attributes.pos, 'aPos')
    gl.bindAttribLocation(program, this.attributes.normal, 'aNormal')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Program error: ${gl.getProgramInfoLog(program)}`)
    for (const name of ['uModel', 'uViewProj', 'uCam', 'uColor', 'uEmissive', 'uSky', 'uGround', 'uKeyCol', 'uAccent', 'uMaterial', 'uShadow', 'uScreen', 'uGrain', 'uHover', 'uOpacity']) {
      this.uniforms[name] = gl.getUniformLocation(program, name)
    }
    canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); this.lost = true })
  }

  setScene(parts: ScenePart[]) {
    const gl = this.gl
    this.disposeParts()
    this.parts = parts.map((part) => {
      const upload = (target: number, data: ArrayBufferView) => {
        const buffer = gl.createBuffer()!
        gl.bindBuffer(target, buffer)
        gl.bufferData(target, data, gl.STATIC_DRAW)
        return buffer
      }
      return {
        part,
        position: upload(gl.ARRAY_BUFFER, new Float32Array(part.geometry.positions)),
        normal: upload(gl.ARRAY_BUFFER, new Float32Array(part.geometry.normals)),
        index: upload(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(part.geometry.indices)),
        count: part.geometry.indices.length,
        inverse: part.pick ? mat4Invert(part.transform) : null,
      }
    })
  }

  private disposeParts() {
    const gl = this.gl
    for (const gpu of this.parts) { gl.deleteBuffer(gpu.position); gl.deleteBuffer(gpu.normal); gl.deleteBuffer(gpu.index) }
    this.parts = []
  }

  resize(cssWidth: number, cssHeight: number, dpr: number) {
    this.width = Math.max(1, Math.round(cssWidth))
    this.height = Math.max(1, Math.round(cssHeight))
    const pixelRatio = Math.max(1, Math.min(dpr, 2))
    this.canvas.width = Math.round(this.width * pixelRatio)
    this.canvas.height = Math.round(this.height * pixelRatio)
  }

  private updateMatrices() {
    const { yaw, pitch, distance, target } = this.camera
    const eye: Vec3 = [
      target[0] + distance * Math.cos(pitch) * Math.sin(yaw),
      target[1] + distance * Math.sin(pitch),
      target[2] + distance * Math.cos(pitch) * Math.cos(yaw),
    ]
    this.eye = eye
    const view = mat4LookAt(eye, target)
    const projection = mat4Perspective((30 * Math.PI) / 180, this.width / this.height, distance * 0.1, distance * 6)
    this.viewProj = mat4Multiply(projection, view)
  }

  render() {
    if (this.lost) return
    const gl = this.gl
    this.updateMatrices()
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.CULL_FACE)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(this.program)
    const u = this.uniforms
    gl.uniformMatrix4fv(u.uViewProj, false, this.viewProj)
    gl.uniform3fv(u.uCam, this.eye)
    gl.uniform3fv(u.uSky, this.palette.sky)
    gl.uniform3fv(u.uGround, this.palette.ground)
    gl.uniform3fv(u.uKeyCol, this.palette.keyColor)
    gl.uniform3fv(u.uAccent, this.palette.accent)
    gl.enableVertexAttribArray(this.attributes.pos)
    gl.enableVertexAttribArray(this.attributes.normal)
    // Grain is finer than a pixel from afar and would only flicker there; it fades in as the camera comes close.
    const pixel = (2 * Math.tan((15 * Math.PI) / 180) * this.camera.distance) / this.canvas.height
    const closeness = Math.max(0, Math.min(1, (0.3 - pixel) / 0.18))
    // The solid parts first (nearest layers first, as the scene lists them), then the shadows where the desk shows.
    for (const gpu of [...this.parts.filter((entry) => !entry.part.shadow), ...this.parts.filter((entry) => entry.part.shadow)]) {
      const { id, transform, color, material, emissive, screen, opacity, shadow } = gpu.part
      gl.depthMask(!shadow)
      gl.uniformMatrix4fv(u.uModel, false, transform)
      gl.uniform3fv(u.uColor, color)
      gl.uniform3fv(u.uEmissive, emissive ?? [0, 0, 0])
      gl.uniform4f(u.uMaterial, material.shine, material.spec, material.gloss ?? 0, material.metal ?? 0)
      gl.uniform4f(u.uShadow, shadow?.half[0] ?? 0, shadow?.half[1] ?? 0, shadow?.radius ?? 0, shadow?.blur ?? 0)
      gl.uniform2f(u.uScreen, screen?.[0] ?? 0, screen?.[1] ?? 0)
      gl.uniform1f(u.uGrain, (material.grain ?? 0) * 0.16 * closeness)
      gl.uniform1f(u.uOpacity, opacity ?? 1)
      gl.uniform1f(u.uHover, id === this.selected ? 0.75 : id === this.hover ? 1 : 0)
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.position)
      gl.vertexAttribPointer(this.attributes.pos, 3, gl.FLOAT, false, 0, 0)
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.normal)
      gl.vertexAttribPointer(this.attributes.normal, 3, gl.FLOAT, false, 0, 0)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.index)
      gl.drawElements(gl.TRIANGLES, gpu.count, gl.UNSIGNED_SHORT, 0)
    }
    gl.depthMask(true)
  }

  /** The id of the pickable part under a point (CSS pixels, relative to the canvas), nearest first. */
  pick(x: number, y: number): string | null {
    this.updateMatrices()
    const inverse = mat4Invert(this.viewProj)
    if (!inverse) return null
    const ndcX = (x / this.width) * 2 - 1
    const ndcY = 1 - (y / this.height) * 2
    const near = transformPoint(inverse, [ndcX, ndcY, -1])
    const far = transformPoint(inverse, [ndcX, ndcY, 1])
    const origin: Vec3 = [near[0] / near[3], near[1] / near[3], near[2] / near[3]]
    const end: Vec3 = [far[0] / far[3], far[1] / far[3], far[2] / far[3]]
    const direction = sub(end, origin)
    let best: string | null = null
    let bestT = Infinity
    for (const gpu of this.parts) {
      const pick = gpu.part.pick
      if (!pick || !gpu.inverse) continue
      const o = transformPoint(gpu.inverse, origin)
      const e = transformPoint(gpu.inverse, [origin[0] + direction[0], origin[1] + direction[1], origin[2] + direction[2]])
      const d: Vec3 = [e[0] - o[0], e[1] - o[1], e[2] - o[2]]
      const c = pick.center ?? [0, 0, 0]
      let tMin = 0
      let tMax = Infinity
      let hit = true
      for (let axis = 0; axis < 3; axis += 1) {
        const lo = c[axis] - pick.half[axis] - o[axis]
        const hi = c[axis] + pick.half[axis] - o[axis]
        if (Math.abs(d[axis]) < 1e-9) {
          if (lo > 0 || hi < 0) { hit = false; break }
        } else {
          let t1 = lo / d[axis]; let t2 = hi / d[axis]
          if (t1 > t2) [t1, t2] = [t2, t1]
          tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2)
          if (tMin > tMax) { hit = false; break }
        }
      }
      if (hit && pick.inside) {
        const along = (c[1] + pick.half[1] - o[1]) / (d[1] || 1e-9)
        hit = pick.inside(o[0] + d[0] * along, o[2] + d[2] * along)
      }
      if (hit && tMin < bestT) { bestT = tMin; best = gpu.part.id }
    }
    return best
  }

  /** Screen position (CSS pixels) of a world point. */
  project(point: Vec3): { x: number; y: number } {
    this.updateMatrices()
    const clip = transformPoint(this.viewProj, point)
    const w = clip[3] || 1
    return { x: ((clip[0] / w) * 0.5 + 0.5) * this.width, y: (1 - ((clip[1] / w) * 0.5 + 0.5)) * this.height }
  }

  dispose() {
    this.disposeParts()
    this.gl.deleteProgram(this.program)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

/**
 * The first WebGL context of a process makes the GPU process (or software rasterizer) start up, which can block the
 * calling thread for a few hundred milliseconds. Creating a throwaway context in a worker takes that hit off the UI
 * thread; the real context afterwards is cheap. Resolves when done, or after `timeoutMs`; never rejects.
 */
export const warmGpu = (timeoutMs = 2500): Promise<void> => new Promise((resolve) => {
  let finished = false
  const done = () => { if (!finished) { finished = true; resolve() } }
  try {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') { done(); return }
    const source = "try{const c=new OffscreenCanvas(1,1);const gl=c.getContext('webgl');if(gl){const s=gl.createShader(gl.VERTEX_SHADER);gl.shaderSource(s,'void main(){gl_Position=vec4(0.0);}');gl.compileShader(s);const f=gl.createShader(gl.FRAGMENT_SHADER);gl.shaderSource(f,'void main(){gl_FragColor=vec4(1.0);}');gl.compileShader(f);const p=gl.createProgram();gl.attachShader(p,s);gl.attachShader(p,f);gl.linkProgram(p);gl.useProgram(p);gl.drawArrays(gl.TRIANGLES,0,3);gl.finish()}}catch(e){}postMessage(1)"
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const worker = new Worker(url)
    const end = () => { worker.terminate(); URL.revokeObjectURL(url); done() }
    worker.onmessage = end
    worker.onerror = end
    window.setTimeout(end, timeoutMs)
  } catch {
    done()
  }
})
