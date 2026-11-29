'use strict'

// Plain-Node entry of the system search, started by the launcher scripts and the D-Bus activation files
// as `ELECTRON_RUN_AS_NODE=1 <FaNotes> <copy of this file> --search "<query>" ...` or `... --os-search-service`.
// No window, no GPU, no display needed. The app copies this file and its helpers to
// `<userData>/os-search/runtime` (an AppImage mount does not survive the process).

const argv = process.argv.slice(2)

if (argv.includes('--os-search-service')) {
  require('./os-search-service.cjs').runService().catch(() => process.exit(1))
} else {
  const cli = require('./os-search-cli.cjs')
  cli.exitAfterDrain(cli.runSearch(argv))
}
