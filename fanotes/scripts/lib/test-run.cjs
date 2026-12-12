'use strict'
// Every script that starts FaNotes loads this first: the app and everything it starts inherit the flag and never send
// diagnostics, whatever the settings in the test profile say (electron/diagnostics.cjs, isTestRun).
// scripts/check-test-run-flag.mjs fails when a script starts Electron without it.
process.env.FANOTES_TEST_RUN = '1'
