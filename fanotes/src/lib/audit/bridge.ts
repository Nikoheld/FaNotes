// Questions of the main process for the audit access (electron/audit/live-answers.cjs). There are none while it is off, and
// the code that answers is only loaded with the first one.

export const installAuditBridge = () => {
  const requests = window.fanotes?.audit?.requests
  if (!requests) return
  const running = new Map<number, AbortController>()
  requests.onAsk(({ id, what, wish }) => {
    if (what === 'cancel') { running.get(id)?.abort(); return }
    const control = new AbortController()
    running.set(id, control)
    void import('./answers')
      .then(({ answer }) => answer(what, wish ?? {}, control.signal))
      .then((value) => ({ ok: true, value }), () => ({ ok: false }))
      .then((result) => { running.delete(id); if (!control.signal.aborted) requests.answer(id, JSON.stringify(result)) })
      .catch(() => undefined)
  })
}
