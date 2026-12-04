import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { AppWindow, Globe, Monitor, MonitorUp } from 'lucide-react'
import type { ScreenSharePicker as Picker, ScreenShareSource } from '@shared/ipc/contract'
import type { ShareSourceKind } from '@shared/screen-share'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { useActivationDelay } from '../../ui/hooks/use-activation-delay'
import {
  cancelShare,
  chooseShareSource,
  openScreenRecordingSettings,
  useScreenShare,
} from '../state/screen-share'
import { useWindowState } from '../state/window-state'
import { OriginText } from './OriginText'

const GROUPS: readonly { readonly kind: ShareSourceKind; readonly label: string }[] = [
  { kind: 'screen', label: 'Entire screen' },
  { kind: 'window', label: 'Windows' },
  { kind: 'tab', label: 'Tabs' },
]

const ICON = { strokeWidth: 1.75, 'aria-hidden': true } as const

function KindIcon({ kind, size }: { readonly kind: ShareSourceKind; readonly size: number }) {
  if (kind === 'screen') return <Monitor size={size} {...ICON} />
  if (kind === 'window') return <AppWindow size={size} {...ICON} />
  return <Globe size={size} {...ICON} />
}

/** What the OS permits, said above the rows when screens and windows cannot be offered. */
function AccessNotice({ picker }: { readonly picker: Picker }) {
  if (picker.loading) {
    return (
      <p data-testid="screen-share-loading" className="px-3 pb-2 text-[12px] text-text-muted">
        Looking for screens and windows…
      </p>
    )
  }
  if (picker.screenAccess === 'granted') return null
  const needed = picker.screenAccess === 'needed'
  return (
    <div
      data-testid="screen-share-access"
      data-access={picker.screenAccess}
      className="mx-3 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border bg-surface-2 px-3 py-2"
    >
      <p className="min-w-0 flex-1 text-[12px] text-text-muted">
        {needed
          ? 'To share a screen or a window, turn on Dainamo Browser in System Settings → Privacy & Security → Screen & System Audio Recording, then quit and reopen Dainamo. Tabs can be shared now.'
          : 'Screens and windows could not be listed. Tabs can still be shared.'}
      </p>
      {needed && picker.canOpenSystemSettings ? (
        <Button
          data-testid="screen-share-open-settings"
          className="h-7 px-2.5 text-[12px]"
          onClick={() => {
            openScreenRecordingSettings(picker.requestId)
          }}
        >
          Open System Settings
        </Button>
      ) : null}
    </div>
  )
}

/** One row: a thumbnail card for a screen or window, a line for a tab. */
function SourceOption({
  source,
  selected,
  focusable,
  onSelect,
  onKeyDown,
  buttonRef,
}: {
  readonly source: ScreenShareSource
  readonly selected: boolean
  readonly focusable: boolean
  readonly onSelect: () => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  readonly buttonRef: (element: HTMLButtonElement | null) => void
}) {
  const common = {
    ref: buttonRef,
    type: 'button' as const,
    role: 'radio',
    'aria-checked': selected,
    tabIndex: focusable ? 0 : -1,
    'data-testid': 'screen-share-source',
    'data-source-id': source.id,
    'data-kind': source.kind,
    onClick: onSelect,
    onKeyDown,
  }
  const ring = selected
    ? 'border-accent bg-accent/10'
    : 'border-border hover:border-border-strong hover:bg-surface-3/60'
  if (source.kind === 'tab') {
    return (
      <button
        {...common}
        className={cx('flex h-9 w-full min-w-0 items-center gap-2 rounded-md border px-2.5', ring)}
      >
        <span className="shrink-0 text-text-subtle">
          <KindIcon kind="tab" size={15} />
        </span>
        <span
          data-testid="screen-share-source-name"
          className="min-w-0 truncate text-[12px] text-text [unicode-bidi:plaintext]"
        >
          {source.name}
        </span>
        <span className="ml-auto min-w-0 shrink truncate text-[11px] text-text-subtle">
          {source.detail}
        </span>
      </button>
    )
  }
  return (
    <button
      {...common}
      className={cx('flex w-[176px] shrink-0 flex-col gap-1.5 rounded-md border p-1.5', ring)}
    >
      <span className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-sm bg-surface-3 text-text-subtle">
        {source.thumbnail === null ? (
          <KindIcon kind={source.kind} size={22} />
        ) : (
          <img
            src={source.thumbnail}
            alt=""
            draggable={false}
            className="size-full object-contain"
          />
        )}
      </span>
      <span
        data-testid="screen-share-source-name"
        className="w-full truncate text-left text-[12px] text-text [unicode-bidi:plaintext]"
      >
        {source.name}
      </span>
    </button>
  )
}

/**
 * The screen-sharing picker (D18, D-157): a page's `getDisplayMedia()` asks, main shows this
 * panel above the content area (never over the page) naming the site's origin, with the
 * screens, windows and tabs main offered. Nothing is shared until the user picks a row and
 * presses Share; Cancel has the focus, Share ignores activation briefly after appearing or
 * after the window regains focus (clickjacking), and Esc cancels. Names are text only.
 */
export function ScreenSharePicker() {
  const picker = useScreenShare((store) => store.state.picker)
  const notice = useScreenShare((store) => store.notice)
  if (picker === null) return null
  return <PickerPanel key={picker.requestId} picker={picker} notice={notice} />
}

function PickerPanel({
  picker,
  notice,
}: {
  readonly picker: Picker
  readonly notice: string | null
}) {
  const titleId = useId()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [audio, setAudio] = useState(true)
  const [busy, setBusy] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef(new Map<string, HTMLButtonElement>())
  const windowFocused = useWindowState((state) => state.isFocused)
  const guard = useActivationDelay(picker.requestId, windowFocused)

  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  const ordered = GROUPS.flatMap(({ kind }) =>
    picker.sources.filter((source) => source.kind === kind),
  )
  const selected = ordered.find((source) => source.id === selectedId) ?? null
  const offersAudio = picker.audioRequested && selected?.kind === 'tab'
  const focusableId = selected?.id ?? ordered[0]?.id

  const share = () => {
    if (selected === null || busy) return
    setBusy(true)
    void chooseShareSource(picker.requestId, selected.id, offersAudio && audio).finally(() => {
      setBusy(false)
    })
  }

  const onPanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancelShare(picker.requestId)
  }

  /** Arrow keys move the choice through the rows (one radio group across the sections). */
  const onOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0
    if (step === 0 || ordered.length === 0) return
    event.preventDefault()
    const next = ordered[(index + step + ordered.length) % ordered.length]
    if (next === undefined) return
    setSelectedId(next.id)
    optionRefs.current.get(next.id)?.focus()
  }

  return (
    <section
      data-testid="screen-share-picker"
      data-request-id={picker.requestId}
      aria-labelledby={titleId}
      className="flex max-h-[60vh] shrink-0 flex-col border-b border-border bg-surface-1"
      onKeyDown={onPanelKeyDown}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-3">
        <MonitorUp size={15} {...ICON} className="shrink-0 text-accent" />
        <h2
          id={titleId}
          className="flex min-w-0 flex-1 overflow-hidden text-[13px] whitespace-pre text-text-muted"
        >
          <OriginText origin={picker.origin} testId="screen-share-origin" />
          <span className="shrink-0"> wants to share your screen. Choose what to share.</span>
        </h2>
      </div>
      <AccessNotice picker={picker} />
      <div role="radiogroup" aria-labelledby={titleId} className="min-h-0 overflow-y-auto px-3">
        {GROUPS.map(({ kind, label }) => {
          const sources = ordered.filter((source) => source.kind === kind)
          if (sources.length === 0) return null
          return (
            <div key={kind} className="pb-2.5">
              <h3 className="pb-1.5 text-[11px] font-medium tracking-wide text-text-subtle uppercase">
                {label}
              </h3>
              <div className={cx(kind === 'tab' ? 'flex flex-col gap-1' : 'flex flex-wrap gap-2')}>
                {sources.map((source) => {
                  const index = ordered.indexOf(source)
                  return (
                    <SourceOption
                      key={source.id}
                      source={source}
                      selected={source.id === selectedId}
                      focusable={source.id === focusableId}
                      onSelect={() => {
                        setSelectedId(source.id)
                      }}
                      onKeyDown={(event) => {
                        onOptionKeyDown(event, index)
                      }}
                      buttonRef={(element) => {
                        if (element === null) optionRefs.current.delete(source.id)
                        else optionRefs.current.set(source.id, element)
                      }}
                    />
                  )
                })}
              </div>
            </div>
          )
        })}
        {ordered.length === 0 && !picker.loading ? (
          <p data-testid="screen-share-empty" className="pb-2.5 text-[12px] text-text-muted">
            Nothing can be shared right now.
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-3 py-2">
        {offersAudio ? (
          <label className="flex items-center gap-2 text-[12px] text-text-muted">
            <input
              type="checkbox"
              data-testid="screen-share-audio"
              checked={audio}
              onChange={(event) => {
                setAudio(event.target.checked)
              }}
              className="size-3.5 accent-accent"
            />
            Also share the tab’s audio
          </label>
        ) : null}
        {notice === null ? null : (
          <p role="status" className="text-[12px] text-danger">
            {notice}
          </p>
        )}
        <div className="ml-auto flex shrink-0 gap-2">
          <Button
            ref={cancelRef}
            data-testid="screen-share-cancel"
            onClick={() => {
              cancelShare(picker.requestId)
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="screen-share-share"
            data-armed={guard.armed}
            disabled={selected === null || busy}
            aria-disabled={!guard.armed}
            className={guard.armed ? undefined : 'opacity-60'}
            onPointerDown={guard.onPointerDown}
            onClick={(event) => {
              if (guard.accepts(event)) share()
            }}
          >
            Share
          </Button>
        </div>
      </div>
    </section>
  )
}
