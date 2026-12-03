import { useCallback, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { DainamoMark } from '../../ui/brand/DainamoMark'
import { cx } from '../../ui/cx'
import { CustomizePanel } from './CustomizePanel'
import { FeatureCards } from './FeatureCards'
import { NewTabSearch, type NewTabSearchHandle } from './NewTabSearch'
import { ShortcutDialog, type ShortcutDialogTarget } from './ShortcutDialog'
import { ShortcutGrid } from './ShortcutGrid'
import { useNewTabPreferences } from './use-new-tab-preferences'
import { useShortcuts } from './use-shortcuts'

/**
 * dainamo://newtab: the logo, the Web / Ask AI input, shortcuts, the AI feature cards (Ask AI
 * works; the rest are later phases) and an optional wallpaper, each section switchable in the
 * customization panel.
 */
export function NewTabPage() {
  const { preferences, setPreference, chooseWallpaper, removeWallpaper } = useNewTabPreferences()
  const [dialog, setDialog] = useState<ShortcutDialogTarget | null>(null)
  const { shortcuts, add, update, remove, move } = useShortcuts({ paused: dialog !== null })
  const [customizing, setCustomizing] = useState(false)
  const [wallpaperFailed, setWallpaperFailed] = useState<string | null>(null)
  const search = useRef<NewTabSearchHandle>(null)
  const askAi = useCallback(() => {
    search.current?.focusAskAi()
  }, [])
  const closeCustomize = useCallback(() => {
    setCustomizing(false)
  }, [])

  const wallpaper = preferences?.showWallpaper === true ? preferences.wallpaper : null
  const showWallpaper = wallpaper !== null && wallpaperFailed !== wallpaper.version
  const showAi = preferences?.showAiElements === true

  return (
    <div className="relative min-h-full overflow-x-hidden" data-testid="newtab">
      {showWallpaper && (
        <>
          <img
            data-testid="wallpaper"
            src={`/_wallpaper?v=${encodeURIComponent(wallpaper.version)}`}
            alt=""
            draggable={false}
            className="pointer-events-none fixed inset-0 size-full object-cover select-none"
            onError={() => {
              setWallpaperFailed(wallpaper.version)
            }}
          />
          {/* Keeps text legible over any image. */}
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 bg-gradient-to-b from-surface-0/45 via-surface-0/35 to-surface-0/70"
          />
        </>
      )}

      <div className="absolute top-4 right-4 z-10">
        <button
          type="button"
          data-testid="customize-button"
          aria-label="Customize new tab"
          aria-expanded={customizing}
          title="Customize new tab"
          disabled={preferences === null}
          className={cx(
            'flex size-9 items-center justify-center rounded-lg border text-text-muted transition-colors duration-100',
            'hover:border-border-strong hover:text-text disabled:opacity-50',
            showWallpaper ? 'border-border bg-surface-1/70 backdrop-blur-sm' : 'border-transparent',
            customizing && 'border-border-strong bg-surface-2 text-text',
          )}
          onClick={() => {
            setCustomizing((open) => !open)
          }}
        >
          <SlidersHorizontal size={17} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {customizing && preferences !== null && (
          <CustomizePanel
            preferences={preferences}
            onClose={closeCustomize}
            onToggle={setPreference}
            onChooseWallpaper={async () => {
              const outcome = await chooseWallpaper()
              setWallpaperFailed(null)
              return outcome
            }}
            onRemoveWallpaper={removeWallpaper}
          />
        )}
      </div>

      <main className="relative mx-auto flex w-full max-w-[760px] flex-col items-center px-6 pt-[14vh] pb-16">
        <header className="flex items-center gap-5">
          <DainamoMark size={76} className="shrink-0" />
          <div className="flex flex-col">
            <h1 className="text-[40px] leading-none font-semibold tracking-tight text-text">
              Dainamo Browser
            </h1>
            <p className="mt-3 pl-0.5 text-[12px] font-medium tracking-[0.42em] text-text-muted">
              AI-FIRST BROWSING
            </p>
          </div>
        </header>

        <section className="mt-12 w-full" aria-label="Search">
          <NewTabSearch ref={search} aiAvailable={showAi} />
        </section>

        {preferences?.showShortcuts === true && shortcuts !== null && (
          <section className="mt-8 w-full" aria-label="Shortcuts">
            <ShortcutGrid
              shortcuts={shortcuts}
              onAdd={() => {
                setDialog({ kind: 'add' })
              }}
              onEdit={(shortcut) => {
                setDialog({ kind: 'edit', shortcut })
              }}
              onMove={move}
            />
          </section>
        )}

        {showAi && (
          <section className="mt-12 w-full" aria-label="AI features">
            <FeatureCards onAskAi={askAi} />
          </section>
        )}
      </main>

      {dialog !== null && shortcuts !== null && (
        <ShortcutDialog
          target={dialog}
          shortcuts={shortcuts}
          onClose={() => {
            setDialog(null)
          }}
          onAdd={add}
          onUpdate={update}
          onRemove={remove}
          onMove={move}
        />
      )}
    </div>
  )
}
