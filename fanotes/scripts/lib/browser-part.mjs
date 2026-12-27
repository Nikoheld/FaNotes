// The part of a check that runs in Chromium: run it, leave it out on request, or say that it could not run.
import { existsSync } from 'node:fs'

export const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
export const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'

const asked = process.env.FANOTES_SKIP_BROWSER === '1'
const missing = [!existsSync(chromium) && 'Chromium (FANOTES_CHROMIUM)', !existsSync(playwrightEntry) && 'playwright-core (PLAYWRIGHT_CORE)'].filter(Boolean).join(' and ')

export const runsBrowser = !asked && !missing
/** Left out on request is fine: check-checks-run.mjs sees to it that the same check runs whole in a workflow. Something missing is not: 77, not passed. */
export const leftOutCode = asked ? 0 : 77
/** Says why the browser part does not run; the code to end with, once the rest has passed. */
export const leaveOutBrowser = () => {
  console.log(asked ? 'browser part left out on request (FANOTES_SKIP_BROWSER=1)' : `NOT RUN  browser part: no ${missing}`)
  return leftOutCode
}
