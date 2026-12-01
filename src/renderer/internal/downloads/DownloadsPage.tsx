import { useCallback, useEffect, useState } from 'react'
import { File, FolderOpen, Pause, Play, X } from 'lucide-react'
import type { Download } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { PageLayout } from '../layout/PageLayout'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { useIsPrivateWindow } from '../use-window-kind'
import { applyDownloadEvent, progressOf, sourceLabel, statusText } from './download-text'

type Listing =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly downloads: readonly Download[] }

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * dainamo://downloads: every download, newest first, with live progress. Downloads in
 * progress can be paused, resumed and cancelled; completed files can be shown in their
 * folder. Files are never opened from here (D-027).
 */
export function DownloadsPage() {
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [notice, setNotice] = useState<string | null>(null)
  const isPrivate = useIsPrivateWindow() === true

  const reload = useCallback(() => {
    if (bridge === undefined) return
    bridge.downloads
      .list()
      .then((downloads) => {
        setListing({ status: 'ready', downloads })
      })
      .catch((error: unknown) => {
        console.error('[downloads] list failed', error)
        setListing({ status: 'error' })
      })
  }, [])

  useEffect(() => {
    reload()
    if (bridge === undefined) return undefined
    return bridge.downloads.onChanged((event) => {
      setListing((previous) =>
        previous.status === 'ready'
          ? { ...previous, downloads: applyDownloadEvent(previous.downloads, event) }
          : previous,
      )
    })
  }, [reload])
  // A file deleted while the page was hidden shows as deleted when it is back.
  useVisibilityRefresh(reload)

  /** Runs an action; a refusal (the download changed meanwhile) reloads the list. */
  const act = (what: string, action: () => Promise<unknown>) => {
    setNotice(null)
    action().catch((error: unknown) => {
      console.error(`[downloads] ${what} failed`, error)
      reload()
    })
  }

  const showInFolder = (download: Download) => {
    act('show in folder', async () => {
      if (bridge === undefined) return
      const outcome = await bridge.downloads.showInFolder(download.id)
      if (outcome === 'missing') {
        setNotice(`“${download.filename}” was moved or deleted.`)
        reload()
      }
    })
  }

  const finished =
    listing.status === 'ready' && listing.downloads.some((d) => d.state !== 'progressing')

  return (
    <PageLayout
      title="Downloads"
      actions={
        finished && (
          <Button
            data-testid="downloads-clear"
            onClick={() => {
              act('clear', async () => bridge?.downloads.clear())
            }}
          >
            Clear list
          </Button>
        )
      }
    >
      {isPrivate && (
        <p data-testid="downloads-private" className="pb-2 text-[13px] text-text-muted">
          Downloads from private windows. This list is forgotten when you close your last private
          window; the files stay where they were saved.
        </p>
      )}
      {notice !== null && (
        <p
          role="status"
          data-testid="downloads-notice"
          className="py-2 text-[13px] text-text-muted"
        >
          {notice}
        </p>
      )}
      {listing.status === 'error' && (
        <p role="alert" className="py-16 text-center text-[13px] text-danger">
          Downloads could not be loaded.
        </p>
      )}
      {listing.status === 'ready' && listing.downloads.length === 0 && (
        <p data-testid="downloads-empty" className="py-16 text-center text-[13px] text-text-muted">
          Files you download appear here.
        </p>
      )}
      {listing.status === 'ready' && listing.downloads.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1">
          {listing.downloads.map((download) => (
            <DownloadItem
              key={download.id}
              download={download}
              onPause={() => {
                act('pause', async () => bridge?.downloads.pause(download.id))
              }}
              onResume={() => {
                act('resume', async () => bridge?.downloads.resume(download.id))
              }}
              onCancel={() => {
                act('cancel', async () => bridge?.downloads.cancel(download.id))
              }}
              onShowInFolder={() => {
                showInFolder(download)
              }}
              onRemove={() => {
                act('remove', async () => bridge?.downloads.remove(download.id))
              }}
            />
          ))}
        </ul>
      )}
    </PageLayout>
  )
}

interface DownloadItemProps {
  readonly download: Download
  readonly onPause: () => void
  readonly onResume: () => void
  readonly onCancel: () => void
  readonly onShowInFolder: () => void
  readonly onRemove: () => void
}

function DownloadItem({
  download,
  onPause,
  onResume,
  onCancel,
  onShowInFolder,
  onRemove,
}: DownloadItemProps) {
  const inProgress = download.state === 'progressing'
  const resumable = download.canResume && (download.paused || download.state === 'interrupted')
  const available = download.state === 'completed' && !download.fileMissing
  const source = sourceLabel(download.url)
  const progress = progressOf(download)
  const dimmed = !inProgress && !available

  return (
    <li
      data-testid="download-entry"
      data-state={download.state}
      data-paused={download.paused}
      className="group flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-surface-2"
    >
      <span
        className={cx(
          'flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-2',
          dimmed ? 'text-text-subtle' : 'text-text-muted',
        )}
      >
        <File size={16} strokeWidth={1.75} aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          data-testid="download-entry-name"
          title={download.filename}
          className={cx(
            'truncate text-[13px]',
            dimmed ? 'text-text-muted' : 'text-text',
            download.fileMissing && 'line-through',
          )}
        >
          {download.filename}
        </span>
        {inProgress && (
          <div
            role="progressbar"
            aria-label={`Downloading ${download.filename}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
            className="h-1 w-full overflow-hidden rounded-full bg-surface-3"
          >
            <div
              className={cx(
                'h-full rounded-full transition-[width] duration-200',
                download.paused ? 'bg-text-subtle' : 'bg-accent',
                progress === null && 'w-1/3 animate-pulse',
              )}
              style={progress === null ? undefined : { width: `${progress * 100}%` }}
            />
          </div>
        )}
        <span
          data-testid="download-entry-status"
          className={cx(
            'truncate text-[12px]',
            download.state === 'interrupted' && !download.canResume
              ? 'text-danger'
              : 'text-text-subtle',
          )}
        >
          {statusText(download)}
          {source !== '' && ` · ${source}`}
          {!inProgress && ` · ${dateFormat.format(download.startedAt)}`}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {inProgress && !download.paused && (
          <IconButton data-testid="download-pause" label="Pause" onClick={onPause}>
            <Pause {...ICON} />
          </IconButton>
        )}
        {resumable && (
          <IconButton data-testid="download-resume" label="Resume" onClick={onResume}>
            <Play {...ICON} />
          </IconButton>
        )}
        {inProgress && (
          <IconButton data-testid="download-cancel" label="Cancel download" onClick={onCancel}>
            <X {...ICON} />
          </IconButton>
        )}
        {available && (
          <IconButton data-testid="download-show" label="Show in folder" onClick={onShowInFolder}>
            <FolderOpen {...ICON} />
          </IconButton>
        )}
        {!inProgress && (
          <IconButton
            data-testid="download-remove"
            label="Remove from list"
            className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
            onClick={onRemove}
          >
            <X {...ICON} />
          </IconButton>
        )}
      </div>
    </li>
  )
}
