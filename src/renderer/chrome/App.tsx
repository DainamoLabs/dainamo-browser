import { useEffect } from 'react'
import { TitleBar } from './components/TitleBar'
import { syncWindowState } from './state/window-state'
import { bridge } from './bridge'

/** Browser UI shell. Tabs (M2) and navigation controls (M3) are added next. */
export function App() {
  useEffect(() => syncWindowState(), [])
  const { platform, versions } = bridge

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <main className="flex flex-1 items-center justify-center bg-surface-1">
        <p className="text-text-subtle" data-testid="build-info">
          {platform} · Electron {versions.electron} · Chromium {versions.chrome}
        </p>
      </main>
    </div>
  )
}
