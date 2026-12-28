// A text field of the writing mode (titles, synopsis, sheets). The browser's own field keeps every key; the story gets
// its text at most once per frame, and at once when the field is left, the story is saved or closed. A redraw of the
// whole window for every key lost letters after about 50 keys without a pause (see ../editor/viewFeed.ts).
import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react'
import { FrameQueue } from '../editor/viewFeed'

const behind = new Set<() => void>()
/** What is typed in the fields goes into the story now. */
export const flushStoryFields = () => { for (const flush of [...behind]) flush() }

const useStoryField = <E extends HTMLInputElement | HTMLTextAreaElement>(value: string, onText: (text: string) => void, atBlur = false) => {
  const element = useRef<E>(null)
  const first = useRef(value)
  const report = useRef(onText)
  const latest = useRef(value)
  const queue = useRef<FrameQueue | null>(null)
  const typed = useRef<string | null>(null)
  const flush = useRef(() => {
    queue.current?.cancel()
    behind.delete(flush.current)
    const text = typed.current
    typed.current = null
    if (text !== null) report.current(text)
  })
  // The story's text changed (another scene, an undo, another device); the field's own text comes back the same.
  const show = useRef(() => { if (typed.current === null && element.current && element.current.value !== latest.current) element.current.value = latest.current })
  useLayoutEffect(() => {
    latest.current = value
    // `atBlur`: the story writes such a text in its own way ("a," becomes "a"); not under the typing hand.
    if (!atBlur || document.activeElement !== element.current) show.current()
  }, [value, atBlur])
  // After the lines above, so that a text still waiting is reported to where it was typed.
  useLayoutEffect(() => { report.current = onText })
  useLayoutEffect(() => { const now = flush.current; return () => now() }, [])
  return {
    ref: element,
    defaultValue: first.current,
    onChange: (event: { currentTarget: E }) => {
      typed.current = event.currentTarget.value
      behind.add(flush.current)
      if (atBlur) return
      queue.current ??= new FrameQueue()
      queue.current.ask(flush.current)
    },
    // Then the field shows the text as the story has it.
    onBlur: () => { flush.current(); window.setTimeout(show.current, 0) },
  }
}

type FieldProps<T extends 'input' | 'textarea'> = Omit<ComponentPropsWithoutRef<T>, 'value' | 'defaultValue' | 'onChange' | 'onBlur'> & {
  value: string
  onText: (text: string) => void
  /** The story gets the text only when the field is left, or on saving and closing. */
  atBlur?: boolean
}

export function StoryInput({ value, onText, atBlur, ...rest }: FieldProps<'input'>) {
  return <input {...rest} {...useStoryField<HTMLInputElement>(value, onText, atBlur)} />
}

export function StoryTextarea({ value, onText, atBlur, ...rest }: FieldProps<'textarea'>) {
  return <textarea {...rest} {...useStoryField<HTMLTextAreaElement>(value, onText, atBlur)} />
}
