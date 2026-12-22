// The bar that says an agent may look (src/components/AuditBar.tsx). Its code is only loaded when there is something to say.
import { getUiDateLocale } from '../../i18n'
import type { AuditAccessState } from '../../types'

export const clockText = (time: number) => new Date(time).toLocaleTimeString(getUiDateLocale(), { hour: '2-digit', minute: '2-digit' })

/** For every window of the desktop app, once the language is known. */
export const installAccessBar = () => {
  const access = window.fanotes?.audit?.access
  if (!access) return
  // The newest state wins, also when the bar's code arrives after it.
  let latest: AuditAccessState = { on: false }
  let shown = false
  const show = async (state: AuditAccessState) => {
    latest = state
    if (!state.on && !shown) return
    const { hideAuditBar, showAuditBar } = await import('../../components/AuditBar')
    shown = latest.on
    if (latest.on) showAuditBar(latest.until, access.stop)
    else hideAuditBar()
  }
  let told = false
  access.onChange((state) => { told = true; void show(state) })
  void access.state().then((state) => { if (!told) void show(state) }).catch(() => undefined)
}
