import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * One action of the note toolbar that can sit on the bar or in the "Weitere Notizaktionen" menu. The user's toolbar
 * profile decides where; this describes both forms (see lib/toolbar/registry.ts).
 */
export type ToolbarAction = {
  icon: LucideIcon
  /** Tooltip of the bar button and heading of the menu row. */
  title: string
  aria?: string
  /** Text next to the icon on the bar; icon only when absent. */
  short?: string
  /** Second line of the menu row. */
  hint?: string
  kbd?: string
  pressed?: boolean
  /** Menu row is a check item. */
  checked?: boolean
  /** Menu row shows the on/off slider. */
  switchOn?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
  /** Replaces the whole menu row (the export row). */
  menuRow?: ReactNode
}

export function ToolbarActionButton({ action }: { action: ToolbarAction }) {
  const Icon = action.icon
  const pressed = action.pressed ?? action.checked
  return (
    <button
      type="button"
      className={`toolbar-button ${action.className ?? ''} ${pressed ? 'active' : ''}`}
      title={action.title}
      aria-label={action.aria ?? action.title}
      aria-pressed={pressed}
      disabled={action.disabled}
      onClick={action.onClick}
    >
      <Icon size={14} />{action.short ? <span>{action.short}</span> : null}
    </button>
  )
}

export function ToolbarActionRow({ action, onDone }: { action: ToolbarAction; onDone: () => void }) {
  if (action.menuRow) return <>{action.menuRow}</>
  const Icon = action.icon
  return (
    <button
      type="button"
      role={action.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={action.checked}
      title={action.hint}
      disabled={action.disabled}
      onClick={() => { onDone(); action.onClick() }}
    >
      <Icon size={15} aria-hidden="true" />
      <span>{action.kbd ? action.aria ?? action.title : action.title}</span>
      {action.kbd ? <kbd>{action.kbd}</kbd> : null}
      {action.switchOn !== undefined ? <i className={`ftb-switch${action.switchOn ? ' is-on' : ''}`} /> : null}
    </button>
  )
}
