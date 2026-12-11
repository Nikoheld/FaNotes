// Check scripts that start a Vite dev server never need its file watcher, and the watcher can keep the script from
// ever exiting: Vite adds every module it transforms from outside `root` (the shared ../src sources) to chokidar one
// by one, asynchronously. When such an add is still in flight while `server.close()` closes the watcher, chokidar
// opens its fs.watch handle afterwards and nobody closes it. The script prints its last line and then sits until CI
// cancels the job (word-editor job, three times on 2026-12-11; about 1 run in 5 locally).
//
// `server: { watch: null }` in the inline config does not help: Vite merges the inline config over vite.config.ts with
// mergeConfig, which skips null values, so the watcher stays on. A plugin's `config` hook may change the resolved
// object in place, and `watch: null` there gives Vite's no-op watcher (no fs.watch at all; it also saves watching
// about 2000 directories on every start).

/** Vite plugin: turn the dev server's file watcher off. Use as `plugins: [noFileWatcher()]` in createServer. */
export const noFileWatcher = () => ({
  name: 'fanotes-check-no-file-watcher',
  config(config) {
    config.server ??= {}
    config.server.watch = null
  },
})
