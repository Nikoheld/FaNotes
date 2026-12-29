/**
 * Waits until the page a tab was opened with (`/json/new?<url>`) is there. The debugger answers earlier: until then it speaks to the
 * empty document every tab starts with, and what runs there is cut off ("Execution context was destroyed") when the page comes.
 * `evaluate` runs an expression in the tab, `there` is one that only the page itself makes true.
 */
export const fixtureLoaded = async (evaluate, there, most = 10_000) => {
  const until = Date.now() + most
  for (;;) {
    const loaded = await evaluate(`document.readyState === 'complete' && Boolean(${there})`).catch((error) => {
      // The empty document has just gone: that is what is waited for.
      if (/Execution context was destroyed|Cannot find default execution context/u.test(error.message)) return false
      throw error
    })
    if (loaded) return
    if (Date.now() > until) throw new Error(`the test page did not load within ${most / 1000} s`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
