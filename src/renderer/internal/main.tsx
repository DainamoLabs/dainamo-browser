import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { isInternalHost } from '@shared/internal-url'
import { App } from './App'
import './internal.css'
import { PAGE_TITLES } from './page-titles'

const container = document.getElementById('root')
if (container === null) throw new Error('Internal page root element #root is missing')

// Chromium lowercases hosts of standard schemes.
const hostname = location.hostname.toLowerCase()
const host = isInternalHost(hostname) ? hostname : null
if (host !== null) document.title = PAGE_TITLES[host]

createRoot(container).render(
  <StrictMode>
    <App host={host} />
  </StrictMode>,
)
