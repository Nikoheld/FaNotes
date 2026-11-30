// What an API may tell a client about a failed request. An error that carries an HTTP status was raised on
// purpose with a user-facing German message (validation, limits, auth): that message is returned as is.
// Anything else is a server fault (a failed disk write, a bug): its text can hold paths and errnos, so the
// client gets a generic message with status 500 and the details go to the log only.
export const GENERIC_SERVER_ERROR = 'Der Server hat einen Fehler gemacht. Bitte später erneut versuchen.'

export const publicFailure = (error, label = 'request') => {
  const status = Number(error?.status ?? error?.statusCode)
  if (Number.isInteger(status) && status >= 400 && status <= 599 && typeof error?.message === 'string' && error.message) {
    return { status, message: error.message }
  }
  console.error(`[${label}] server fault:`, error)
  return { status: 500, message: GENERIC_SERVER_ERROR }
}
