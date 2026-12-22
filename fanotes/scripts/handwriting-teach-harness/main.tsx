// Test-only page: the teaching view of GlyphenWerk with its real store and decoder, for check-handwriting-teach-browser.mjs.
// The model runs outside the page; the check provides `__infer`.
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { HandwritingTeach } from '../../src/components/HandwritingTeach'
import * as personal from '../../src/lib/inkPersonalization'
import * as recognition from '../../src/lib/inkRecognition'
import * as store from '../../src/lib/inkPersonalStore'
import { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from '../../src/lib/spellingResources'

type Infer = (input: string, width: number, height: number) => Promise<{ logits: string; dims: number[] }>
const w = window as unknown as Record<string, unknown> & { __infer: Infer }
const encode = (bytes: Uint8Array) => {
  let text = ''
  for (let at = 0; at < bytes.length; at += 32_768) text += String.fromCharCode(...bytes.subarray(at, at + 32_768))
  return btoa(text)
}
const decode = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

w.fanotes = {
  platform: 'web',
  loadSpellingResources: loadBrowserSpellingResources,
  loadSpellingWordCandidates: loadBrowserSpellingWordCandidates,
  recognizeInkLine: async (request: { input: ArrayBufferView; width: number; height: number }) => {
    const { input, width, height } = request
    const result = await w.__infer(encode(new Uint8Array(input.buffer, input.byteOffset, input.byteLength)), width, height)
    return { logits: new Float32Array(decode(result.logits).buffer), dims: result.dims, engine: 'fanotes-ink' }
  },
}
w.__teach = { personal, recognition, store }

const theme = new URLSearchParams(location.search).get('theme') ?? 'light'
document.body.classList.add(`app-theme-${theme}`)
createRoot(document.getElementById('root')!).render(
  <div className={`app-shell theme-${theme}`} style={{ display: 'block', height: '100vh' }}><HandwritingTeach initialLanguage="de" themeKey={theme} /></div>,
)
