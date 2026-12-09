import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { initializeGlyphenWerkLocalization } from './i18n'
import 'katex/dist/katex.min.css'
import './styles.css'

const render = () => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

// A failed catalog chunk (stale hash after a redeploy, dropped request) must not leave a blank page:
// the app renders in German instead.
void initializeGlyphenWerkLocalization().then(render, render)
