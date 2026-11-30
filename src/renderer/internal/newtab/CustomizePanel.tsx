import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ImagePlus, Trash2, X } from 'lucide-react'
import type { NewTabPreferenceKey, NewTabPreferences, WallpaperOutcome } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Switch } from '../../ui/components/Switch'

interface CustomizePanelProps {
  readonly preferences: NewTabPreferences
  readonly onClose: () => void
  readonly onToggle: (key: NewTabPreferenceKey, value: boolean) => void
  readonly onChooseWallpaper: () => Promise<WallpaperOutcome | 'failed'>
  readonly onRemoveWallpaper: () => Promise<boolean>
}

const OUTCOME_MESSAGES: Readonly<Partial<Record<WallpaperOutcome | 'failed', string>>> = {
  'too-large': 'That image is too large. Choose one under 15 MB.',
  unsupported: 'That file is not a PNG, JPEG, WebP or AVIF image.',
  failed: 'The wallpaper could not be changed.',
}

/** The new-tab page's settings: which sections show, and the wallpaper. */
export function CustomizePanel({
  preferences,
  onClose,
  onToggle,
  onChooseWallpaper,
  onRemoveWallpaper,
}: CustomizePanelProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const titleId = useId()

  // Close on Escape or a click elsewhere on the page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const onPointer = (event: PointerEvent) => {
      const panel = panelRef.current
      if (panel !== null && event.target instanceof Node && !panel.contains(event.target)) {
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [onClose])

  const choose = () => {
    setBusy(true)
    setMessage(null)
    // Neither rejects: failures come back as an outcome.
    void onChooseWallpaper()
      .then((outcome) => {
        setMessage(OUTCOME_MESSAGES[outcome] ?? null)
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const remove = () => {
    setBusy(true)
    setMessage(null)
    void onRemoveWallpaper()
      .then((removed) => {
        if (!removed) setMessage(OUTCOME_MESSAGES.failed ?? null)
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const hasWallpaper = preferences.wallpaper !== null

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-labelledby={titleId}
      data-testid="customize-panel"
      className="absolute top-12 right-0 z-20 w-80 rounded-xl border border-border-strong bg-surface-2 p-4 text-left shadow-[0_16px_48px_rgb(0_0_0/0.5)]"
    >
      <div className="flex items-center">
        <h2 id={titleId} className="text-[14px] font-semibold text-text">
          Customize new tab
        </h2>
        <IconButton className="ml-auto" label="Close" onClick={onClose}>
          <X size={14} strokeWidth={2} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="mt-3 flex flex-col divide-y divide-border">
        <ToggleRow
          testId="toggle-shortcuts"
          label="Shortcuts"
          description="Your sites, below the search box"
          checked={preferences.showShortcuts}
          onChange={(value) => {
            onToggle('newTab.showShortcuts', value)
          }}
        />
        <ToggleRow
          testId="toggle-ai"
          label="AI elements"
          description="Ask AI mode and the feature cards"
          checked={preferences.showAiElements}
          onChange={(value) => {
            onToggle('newTab.showAiElements', value)
          }}
        />
        <ToggleRow
          testId="toggle-wallpaper"
          label="Wallpaper"
          description={hasWallpaper ? 'Your image behind the page' : 'Choose an image first'}
          checked={preferences.showWallpaper}
          disabled={!hasWallpaper && !preferences.showWallpaper}
          onChange={(value) => {
            onToggle('newTab.showWallpaper', value)
          }}
        >
          <div className="mt-3 flex items-center gap-2">
            <Button data-testid="wallpaper-choose" disabled={busy} onClick={choose}>
              <ImagePlus size={14} strokeWidth={1.75} aria-hidden="true" />
              {hasWallpaper ? 'Change image…' : 'Choose image…'}
            </Button>
            {hasWallpaper && (
              <Button
                variant="danger"
                data-testid="wallpaper-remove"
                disabled={busy}
                onClick={remove}
              >
                <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                Remove
              </Button>
            )}
          </div>
          {message !== null && (
            <p
              role="alert"
              data-testid="wallpaper-message"
              className="mt-2 text-[12px] text-danger"
            >
              {message}
            </p>
          )}
        </ToggleRow>
      </div>
    </div>
  )
}

function ToggleRow({
  testId,
  label,
  description,
  checked,
  disabled = false,
  onChange,
  children,
}: {
  readonly testId: string
  readonly label: string
  readonly description: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (value: boolean) => void
  readonly children?: ReactNode
}) {
  const labelId = useId()
  const descriptionId = useId()
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={labelId} className="text-[13px] text-text">
            {label}
          </span>
          <span id={descriptionId} className="text-[12px] text-text-subtle">
            {description}
          </span>
        </div>
        <Switch
          data-testid={testId}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
        />
      </div>
      {children}
    </div>
  )
}
