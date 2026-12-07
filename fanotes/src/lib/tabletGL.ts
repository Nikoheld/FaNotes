/**
 * A very small WebGL renderer for the tablet configurator: procedural meshes, one lit shader with a fake studio
 * environment, an orbit camera, ray picking against oriented boxes and render-on-demand. No dependencies and no assets;
 * it is only ever imported by the lazily loaded configurator dialog.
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

// ---- Geometry -------------------------------------------------------------------------------------------------

export type Geometry = { positions: number[]; normals: number[]; indices: number[] }

const axisCoords = (half: number, radius: number, segments: number): number[] => {
  const inner = Math.max(0, half - radius)
  const arc = Array.from({ length: segments + 1 }, (_, k) => inner + radius * Math.tan((k / segments) * (Math.PI / 4)))
  const negative = arc.slice().reverse().map((value) => -value)
  return inner < 1e-6 ? [...negative, ...arc.slice(1)] : [...negative, ...arc]
}

/** A box with rounded edges and corners, centred on the origin. `radius` is clamped to half the smallest side. */
export const roundedBox = (w: number, h: number, d: number, radius: number, segments = 3): Geometry => {
  const half: Vec3 = [w / 2, h / 2, d / 2]
  const r = Math.max(0, Math.min(radius, half[0], half[1], half[2]))
  const inner: Vec3 = [half[0] - r, half[1] - r, half[2] - r]
  const coords = half.map((value) => axisCoords(value, r, r > 0 ? segments : 1)) as [number[], number[], number[]]
  const geometry: Geometry = { positions: [], normals: [], indices: [] }
  for (let axis = 0; axis < 3; axis += 1) {
    for (const sign of [1, -1]) {
      const u = (axis + 1) % 3
      const v = (axis + 2) % 3
      const base = geometry.positions.length / 3
      const cu = coords[u]; const cv = coords[v]
      for (let j = 0; j < cv.length; j += 1) {
        for (let i = 0; i < cu.length; i += 1) {
          const q: Vec3 = [0, 0, 0]
          q[axis] = sign * half[axis]; q[u] = cu[i]; q[v] = cv[j]
          const c: Vec3 = [Math.max(-inner[0], Math.min(inner[0], q[0])), Math.max(-inner[1], Math.min(inner[1], q[1])), Math.max(-inner[2], Math.min(inner[2], q[2]))]
          let n = normalize(sub(q, c))
          if (r === 0) { n = [0, 0, 0]; n[axis] = sign }
          geometry.positions.push(c[0] + n[0] * r, c[1] + n[1] * r, c[2] + n[2] * r)
          geometry.normals.push(n[0], n[1], n[2])
        }
      }
      const columns = cu.length
      const first: Vec3 = [geometry.positions[base * 3], geometry.positions[base * 3 + 1], geometry.positions[base * 3 + 2]]
      const second = base + 1; const third = base + columns
      const e1 = sub([geometry.positions[second * 3], geometry.positions[second * 3 + 1], geometry.positions[second * 3 + 2]], first)
      const e2 = sub([geometry.positions[third * 3], geometry.positions[third * 3 + 1], geometry.positions[third * 3 + 2]], first)
      const faceNormal: Vec3 = [0, 0, 0]; faceNormal[axis] = sign
      const flip = dot(cross(e1, e2), faceNormal) < 0
      for (let j = 0; j < cv.length - 1; j += 1) {
        for (let i = 0; i < cu.length - 1; i += 1) {
          const a = base + j * columns + i; const b = a + 1; const c2 = a + columns; const d2 = c2 + 1
          if (flip) geometry.indices.push(a, c2, b, b, c2, d2)
          else geometry.indices.push(a, b, c2, b, d2, c2)
        }
      }
    }
  }
  return geometry
}

/**
 * Surface of revolution around the y axis. `profile` is a list of [radius, y] points; repeat a point to keep a sharp
 * edge there. `from`/`to` limit the sweep (radians), for half rings.
 */
export const lathe = (profile: Array<[number, number]>, segments = 40, from = 0, to = Math.PI * 2): Geometry => {
  const geometry: Geometry = { positions: [], normals: [], indices: [] }
  const count = profile.length
  const segNormal = (i: number): [number, number] | null => {
    if (i < 0 || i >= count - 1) return null
    const dr = profile[i + 1][0] - profile[i][0]
    const dy = profile[i + 1][1] - profile[i][1]
    const length = Math.hypot(dr, dy)
    return length < 1e-6 ? null : [dy / length, -dr / length]
  }
  const vertexNormals = profile.map((_, i) => {
    const a = segNormal(i - 1); const b = segNormal(i)
    const nr = (a?.[0] ?? 0) + (b?.[0] ?? 0); const ny = (a?.[1] ?? 0) + (b?.[1] ?? 0)
    const length = Math.hypot(nr, ny) || 1
    return [nr / length, ny / length] as [number, number]
  })
  for (let s = 0; s <= segments; s += 1) {
    const angle = from + ((to - from) * s) / segments
    const cos = Math.cos(angle); const sin = Math.sin(angle)
    for (let i = 0; i < count; i += 1) {
      geometry.positions.push(profile[i][0] * cos, profile[i][1], profile[i][0] * sin)
      geometry.normals.push(vertexNormals[i][0] * cos, vertexNormals[i][1], vertexNormals[i][0] * sin)
    }
  }
  for (let s = 0; s < segments; s += 1) {
    for (let i = 0; i < count - 1; i += 1) {
      const a = s * count + i; const b = a + 1; const c = a + count; const d = c + 1
      geometry.indices.push(a, c, b, b, c, d)
    }
  }
  return geometry
}

/** A flat cylinder (a round key), with a small bevel. */
export const roundKey = (radius: number, height: number, segments = 28): Geometry => {
  const bevel = Math.min(height * 0.35, radius * 0.25)
  return lathe([[0, 0], [radius, 0], [radius, height - bevel], [radius - bevel, height], [0, height]], segments)
}

/** A flat annulus; with `from`/`to` only a part of it. */
export const ringBand = (outer: number, inner: number, height: number, from = 0, to = Math.PI * 2, segments = 40): Geometry => {
  const bevel = Math.min(height * 0.4, (outer - inner) * 0.2)
  return lathe([
    [outer, 0], [outer, height - bevel], [outer - bevel, height], [inner + bevel, height], [inner, height - bevel], [inner, 0],
  ], segments, from, to)
}

/** A flat quad in the xz plane spanning [-1, 1], for the soft ground shadow. */
export const unitPlane = (): Geometry => ({
  positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1],
  normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  indices: [0, 2, 1, 0, 3, 2],
})

// ---- Scene ----------------------------------------------------------------------------------------------------

export type ScenePart = {
  id: string
  geometry: Geometry
  transform: Mat4
  color: Vec3
  /** Specular exponent and strength. */
  shine?: number
  spec?: number
  emissive?: Vec3
  opacity?: number
  /** Soft ground shadow instead of a lit surface. */
  shadow?: boolean
  /** Half extents of the oriented box (in the part's own space) a click or hover hits; omit to make it unpickable. */
  pick?: { center?: Vec3; half: Vec3 }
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
precision mediump float;
varying vec3 vN; varying vec3 vW; varying vec3 vL;
uniform vec3 uCam; uniform vec3 uColor; uniform vec3 uEmissive; uniform vec3 uSky; uniform vec3 uGround; uniform vec3 uKeyCol; uniform vec3 uAccent;
uniform float uShine; uniform float uSpec; uniform float uHover; uniform float uMode; uniform float uOpacity;
void main() {
  if (uMode > 0.5) {
    float d = length(vL.xz);
    float a = clamp(1.0 - d, 0.0, 1.0);
    gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * uOpacity);
    return;
  }
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCam - vW);
  vec3 amb = mix(uGround, uSky, N.y * 0.5 + 0.5);
  vec3 L = normalize(vec3(0.45, 0.85, 0.35));
  float nl = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float sp = pow(max(dot(N, H), 0.0), uShine) * uSpec;
  vec3 F = normalize(vec3(-0.7, 0.25, 0.55));
  float nf = max(dot(N, F), 0.0) * 0.22;
  vec3 R = reflect(-V, N);
  float box = smoothstep(0.35, 0.95, dot(R, normalize(vec3(0.25, 0.92, 0.3))));
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 col = uColor * (amb * 0.95 + uKeyCol * nl * 0.75 + nf);
  col += uKeyCol * sp + uSky * box * uSpec * 0.45 * (0.35 + fres) + uSky * fres * 0.16;
  vec3 glow = clamp(uAccent * 1.5 + vec3(0.18), 0.0, 1.0);
  col = mix(col, glow, uHover * 0.62);
  col += uEmissive + glow * uHover * 0.14;
  gl_FragColor = vec4(col, uOpacity);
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
    for (const name of ['uModel', 'uViewProj', 'uCam', 'uColor', 'uEmissive', 'uSky', 'uGround', 'uKeyCol', 'uAccent', 'uShine', 'uSpec', 'uHover', 'uMode', 'uOpacity']) {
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
    const projection = mat4Perspective((30 * Math.PI) / 180, this.width / this.height, distance * 0.05, distance * 6)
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
    gl.disable(gl.CULL_FACE)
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
    const ordered = [...this.parts.filter((gpu) => gpu.part.shadow), ...this.parts.filter((gpu) => !gpu.part.shadow)]
    for (const gpu of ordered) {
      const part = gpu.part
      gl.depthMask(!part.shadow)
      gl.uniformMatrix4fv(u.uModel, false, part.transform)
      gl.uniform3fv(u.uColor, part.color)
      gl.uniform3fv(u.uEmissive, part.emissive ?? [0, 0, 0])
      gl.uniform1f(u.uShine, part.shine ?? 40)
      gl.uniform1f(u.uSpec, part.spec ?? 0.25)
      gl.uniform1f(u.uOpacity, part.opacity ?? 1)
      gl.uniform1f(u.uMode, part.shadow ? 1 : 0)
      gl.uniform1f(u.uHover, part.id === this.selected ? 0.75 : part.id === this.hover ? 1 : 0)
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
