/**
 * Hand-over of the typing focus from one note's text editor to the next one's.
 *
 * The editor is rebuilt for every note. When a note switch is under way (a tab click, a note opened), the old editor's
 * teardown drops the focus to the page body; keys typed before the next editor mounts would be lost. The switch announces
 * that a text editor will follow (`expectTextEditor(true)`); only then may the old editor catch keys until the next one
 * mounts. A switch to a PDF announces the opposite, and an editor that goes away for any other reason (tab closed, view
 * replaced) never catches anything, so single-key shortcuts of the view that follows keep working.
 */
/** How long after the announcement an unmounting editor may still count as part of the switch (performance.now()). */
const ANNOUNCEMENT_MS = 2500
/** Longest time keys are held after the old editor went away; the window ends earlier when the next editor mounts. */
export const HANDOFF_CATCH_MS = 1200

let announcedAt = -Infinity

/** A switch to another note began: `willMountEditor` is false when the note has no text editor (a PDF). */
export const expectTextEditor = (willMountEditor: boolean) => {
  announcedAt = willMountEditor ? performance.now() : -Infinity
}
export const textEditorExpected = () => performance.now() - announcedAt < ANNOUNCEMENT_MS
/** The expected editor mounted (or the switch is known to end without one). */
export const textEditorArrived = () => { announcedAt = -Infinity }

/** Lets the held-note-typing check follow a key through the hand-over: it sets `window.__handoffTrace` to an array. */
export const traceHandoff = (what: string) => {
  const sink = (window as unknown as { __handoffTrace?: string[] }).__handoffTrace
  if (Array.isArray(sink)) sink.push(`${Math.round(performance.now())}ms ${what}`)
}
