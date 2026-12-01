import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SuggestionList } from './SuggestionList'
import './suggestions.css'

const container = document.getElementById('root')
if (container === null) throw new Error('Suggestion overlay root element #root is missing')

createRoot(container).render(
  <StrictMode>
    <SuggestionList />
  </StrictMode>,
)
