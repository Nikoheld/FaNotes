// Source of electron/fanote-core.bundle.cjs (built by scripts/build-fanote-core.mjs): the .fanote format core for the
// Electron main process, which ships without TypeScript or node_modules. Keep it to src/lib/fanote: the main process
// only packs, verifies and unpacks archives (note merges run in the renderer's sync engine).
export * from '../src/lib/fanote'
