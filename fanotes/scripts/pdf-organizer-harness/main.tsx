// Test-only page: renders the real PdfPageOrganizer with a fake 4-page document (StrictMode, like the app).
// Used by check-pdf-organizer-browser.mjs.
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { PdfPageOrganizer } from '../../src/components/PdfPageOrganizer'

const w = window as unknown as { fanotes?: Record<string, unknown>; __closed?: number; __created?: string[] }
w.fanotes = { platform: 'web' }
w.__closed = 0
w.__created = []
const fakePdf = { numPages: 4, getPage: () => Promise.reject(new Error('no rendering in the harness')) } as never

function Host() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button id="opener" type="button" onClick={() => setOpen(true)}>Seiten verwalten</button>
      {open && <PdfPageOrganizer pdf={fakePdf} path="a.pdf" title="Test" onClose={() => { w.__closed = (w.__closed ?? 0) + 1; setOpen(false) }} onCreated={(path) => w.__created?.push(path)} />}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>)
