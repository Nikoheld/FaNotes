// The Android section parity fixture must match what the desktop section code does now. When this fails after a
// change to src/lib/inkSections.ts or the DrawingBoard section handlers, run
// `node scripts/generate-android-section-fixtures.mjs` and port the change to android/core (InkSections*.kt) until
// InkSectionsParityTest passes again.
process.argv.push('--check')
await import('./generate-android-section-fixtures.mjs')
