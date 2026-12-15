// What the graphics stack does, as a few fixed words for the opt-in performance data: whether canvas, compositing,
// rasterization and WebGL run on the GPU or in software, and which window system (ozone platform) is used. Words
// from fixed lists only; nothing about the machine (no vendor, driver, model or version) leaves this module.

const FEATURES = Object.freeze({ canvas2d: '2d_canvas', compositing: 'gpu_compositing', rasterization: 'rasterization', webgl: 'webgl' })
/** The values Chromium's GPU feature status takes. */
const STATUS_WORDS = Object.freeze(['enabled', 'enabled_on', 'enabled_force', 'enabled_force_on', 'enabled_readback', 'disabled_software', 'disabled_off', 'disabled_off_ok', 'unavailable_software', 'unavailable_off', 'unavailable_off_ok'])
const OZONE_WORDS = Object.freeze(['x11', 'wayland', 'headless', 'drm', 'other', 'none'])

const statusWord = (value) => (STATUS_WORDS.includes(value) ? value : 'unknown')

/** `x11`, `wayland`, ... from the command line (`--ozone-platform=` wins over the hint) and the session; `none` off Linux. */
const ozoneWord = (argv = [], platform = process.platform, env = process.env) => {
  if (platform !== 'linux') return 'none'
  let hint = null
  for (const item of argv) {
    const match = typeof item === 'string' ? /^--ozone-platform(-hint)?=(.*)$/u.exec(item) : null
    if (!match) continue
    const value = match[2].trim().toLocaleLowerCase('en-US')
    if (!match[1]) { hint = value; break }
    hint = hint ?? value
  }
  const word = hint || (env.WAYLAND_DISPLAY ? 'wayland' : env.DISPLAY ? 'x11' : '')
  if (!word) return 'other'
  return OZONE_WORDS.includes(word) ? word : 'other'
}

/** `status` is what `app.getGPUFeatureStatus()` returned. Null when it is not available. */
const gpuSummary = (status, argv, platform, env) => {
  if (!status || typeof status !== 'object') return null
  const features = Object.fromEntries(Object.entries(FEATURES).map(([key, name]) => [key, statusWord(status[name])]))
  return { ...features, ozone: ozoneWord(argv, platform, env) }
}

module.exports = { FEATURES, OZONE_WORDS, STATUS_WORDS, gpuSummary, ozoneWord }
