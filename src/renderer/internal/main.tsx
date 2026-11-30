import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../ui/styles/theme.css'

const container = document.getElementById('root')
if (container === null) throw new Error('Internal page root element #root is missing')

/** M0 placeholder. Internal pages (new tab, settings, …) are routed here from M1 onwards. */
createRoot(container).render(
  <StrictMode>
    <main className="flex h-full items-center justify-center text-text-muted">Dainamo</main>
  </StrictMode>,
)
