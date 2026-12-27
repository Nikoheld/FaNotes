// The page of a Chromium that a check has started itself with --remote-debugging-port=0 and stderr on a pipe.
const LISTENING = /DevTools listening on ws:\/\/[^/]*:(\d+)\//

/** Waits until Chromium says on which port it listens and shows the page. Says why when it ends before or takes too long. */
export const headlessPage = async (child, part, waitMs = 60_000) => {
  const started = Date.now()
  let said = ''
  let ended = ''
  child.stderr.on('data', (chunk) => { said += chunk })
  child.once('error', (error) => { ended = String(error) })
  child.once('exit', (code, signal) => { ended = `ended with ${signal ?? code}` })
  while (!ended && Date.now() - started < waitMs) {
    const port = LISTENING.exec(said)?.[1]
    if (port) {
      const pages = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5_000) }).then((response) => response.json()).catch(() => [])
      const page = pages.find((entry) => entry.type === 'page' && entry.url.includes(part) && entry.webSocketDebuggerUrl)
      if (page) {
        console.log(`Chromium: page there after ${Date.now() - started} ms`)
        return page
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Chromium shows no page (${part}) after ${Date.now() - started} ms: ${ended || 'still running'}, ${LISTENING.test(said) ? 'port open' : 'no port opened'}\n${said.trim().slice(-2_000)}`)
}
