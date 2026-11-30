/**
 * M0 placeholder for the browser UI. The tab strip, toolbar and sidebar arrive in M1–M2.
 */
export function App() {
  const { platform, versions } = window.dainamo

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-10 items-center border-b border-border bg-surface-0 px-3 text-text-muted">
        Dainamo Browser
      </header>
      <main className="flex flex-1 items-center justify-center bg-surface-1">
        <p className="text-text-subtle" data-testid="build-info">
          {platform} · Electron {versions.electron} · Chromium {versions.chrome}
        </p>
      </main>
    </div>
  )
}
