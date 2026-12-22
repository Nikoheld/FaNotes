'use strict'

// While an agent may look, every window says so in its title too: there it shows in the task bar, and no page can hide it.

/** `prefix()`: what stands before every title now, or ''. */
function createTitles(prefix) {
  /** window -> the title without the words before it */
  const windows = new Map()
  const alive = (win) => Boolean(win) && !win.isDestroyed()
  const set = (win, title) => {
    if (!alive(win)) return
    if (windows.has(win)) windows.set(win, title)
    win.setTitle(`${prefix()}${title}`)
  }
  return {
    set,
    /** `page`: the title follows the one of the page. */
    follow(win, { page = false } = {}) {
      if (windows.has(win)) return
      windows.set(win, win.getTitle())
      win.on('closed', () => windows.delete(win))
      if (page) win.on('page-title-updated', (event, title) => { event.preventDefault(); set(win, title) })
      if (prefix()) set(win, windows.get(win))
    },
    refresh() { for (const [win, title] of windows) set(win, title) },
  }
}

module.exports = { createTitles }
