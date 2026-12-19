// What the sync engine expects from a browser window, for plain Node. Imported before every other module.
// Other people's files may take long on a share that stops answering: more file threads than Node's four, so a few
// calls that hang do not stop everything else. Read when the first file call is made.
process.env.UV_THREADPOOL_SIZE ||= '16'

globalThis.window ??= Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  setInterval: (...args) => setInterval(...args),
  clearInterval: (...args) => clearInterval(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  // Not 'web': the public server by default, server messages in one language.
  fanotes: { platform: 'folder-sync' },
  location: { origin: 'http://127.0.0.1' },
})
