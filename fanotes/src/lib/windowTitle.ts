const APP_NAME = 'FaNotes'
const MAX_NAME = 120

/**
 * The window title: the note in view first, because the task bar cuts titles at the end. Hyprland rules match the
 * pop-outs by their whole title ("^Buch$"), so the app's name always follows. The title goes to the window only,
 * never into a log.
 */
export const windowTitleFor = (noteName?: string | null): string => {
  // eslint-disable-next-line no-control-regex -- a file name may hold any character, a title bar shows one line
  const name = (noteName ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/gu, ' ').trim()
  if (!name) return APP_NAME
  const letters = [...name]
  return `${letters.length > MAX_NAME ? `${letters.slice(0, MAX_NAME - 1).join('').trimEnd()}…` : name} – ${APP_NAME}`
}
