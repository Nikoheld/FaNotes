// Test-only page: the optional AI reading of one line, for check-conversion-ai-browser.mjs. Nothing is sent anywhere:
// `aiChat` only records what it would send.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { ConversionAiLine } from '../../src/components/ConversionAiLine'
import { putInkPersonalProfile } from '../../src/lib/inkPersonalStore'
import type { AppSettings } from '../../src/types'

const w = window as unknown as Record<string, unknown> & { __page: never; __answer: string; __hold?: Promise<void>; __sent: unknown[]; __cancelled: number; __told: number; __show: (value: boolean) => void; __again: () => void; __provider: (id: string) => void }
const params = new URLSearchParams(location.search)
const theme = params.get('theme') ?? 'light'
w.__sent = []
w.__cancelled = 0
w.__told = 0
w.fanotes = {
  platform: params.get('platform') ?? 'linux',
  onAiStream: () => () => undefined,
  // The login of Grok Build is renewed before a request goes out.
  grokBuild: async () => { await w.__hold; return { accessToken: 'not-a-token' } },
  aiCancel: async () => { w.__cancelled += 1 },
  aiChat: async (request: unknown) => {
    w.__sent.push(request)
    await w.__hold
    if (w.__answer === 'error') throw new Error('Das gewählte Modell kann keine Bilder lesen.')
    return { text: w.__answer, model: 'test', provider: 'openai', truncated: Boolean(w.__truncated), stats: {} }
  },
}
// Two providers are set up: only the first may ever get a request.
const connected = (params.get('connected') === '0' ? {} : { aiProvider: 'openai', openAiModel: 'test-model', openAiApiKey: 'not-a-key', anthropicModel: 'other-model', anthropicApiKey: 'not-a-key', grokModel: 'third-model', grokUsage: 'build', grokBuildRefreshToken: 'not-a-token' }) as AppSettings
const { strokes, lines, width, height } = w.__page as { strokes: never[]; lines: Array<{ text: string; confidence: number; strokeIndexes: number[] }>; width: number; height: number }
const reading = () => ({
  result: { lines: lines.map((line) => ({ ...line, language: params.get('language') ?? 'de', characters: [...line.text].map((char) => ({ char, confidence: line.confidence })) })) },
  strokes,
}) as never

function Harness() {
  const [text, setText] = useState(lines.map((line) => line.text).join('\n'))
  const [shown, setShown] = useState(true)
  const [conversion, setConversion] = useState(reading)
  const [settings, setSettings] = useState(connected)
  w.__provider = (id) => setSettings((now) => ({ ...now, aiProvider: id }) as AppSettings)
  w.__show = setShown
  w.__again = () => setConversion(reading())
  return (
    <aside className="lw-conversion-panel is-viewport-chrome" style={{ width: '100%', maxWidth: 370, boxSizing: 'border-box' }}>
      <textarea value={text} rows={4} onChange={(event) => setText(event.target.value)} />
      {shown && <ConversionAiLine conversion={conversion} settings={settings} sourceWidth={width} sourceHeight={height} text={text} onText={setText} onSettingsChange={() => undefined} onSent={() => { w.__told += 1 }} />}
    </aside>
  )
}
document.body.classList.add(`app-theme-${theme}`)
const words = params.get('taught')?.split(',') ?? []
void putInkPersonalProfile({ key: 'profile', modelVersion: 'test', enabled: true, style: null, vocabulary: { de: words, en: [] }, fittedOn: 0, fittedAt: '', errorBefore: null, errorAfter: null })
  .then(() => createRoot(document.getElementById('root')!).render(<div className={`app-shell theme-${theme}`}><Harness /></div>))
