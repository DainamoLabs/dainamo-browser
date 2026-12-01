import { useCallback, useEffect, useId, useState } from 'react'
import { IMPORT_SOURCE_NAMES, type ImportSource } from '@shared/import'
import type { ImportBrowserInfo, ImportProgress } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import {
  FULL_DISK_ACCESS_HELP,
  IMPORT_ERROR_SUMMARY,
  importSummary,
  progressText,
  type ImportSummary,
} from './import-text'
import { RadioRow, SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

type Browsers =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly list: readonly ImportBrowserInfo[] }

type Run =
  | { readonly status: 'idle' }
  | { readonly status: 'running'; readonly progress: ImportProgress | null }
  | { readonly status: 'done'; readonly summary: ImportSummary }

const SOURCE_DETAIL: Readonly<Record<ImportSource, string>> = {
  chrome: 'Bookmarks and history',
  firefox: 'Bookmarks and history',
  safari: 'Bookmarks, Reading List and history',
  html: 'Bookmarks exported from any browser (.html)',
}

const selectClass = cx(
  'h-8 w-full rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none',
  'focus:border-accent/50 focus:ring-2 focus:ring-accent/15',
)

/**
 * Settings → Import (D8): bookmarks and history from Chrome, Firefox or Safari on this
 * computer, or bookmarks from an HTML file. Main finds the browsers, reads their files in a
 * separate process and saves what is new; this page only names a browser and a profile.
 */
export function ImportSection() {
  const [browsers, setBrowsers] = useState<Browsers>({ status: 'loading' })
  const [source, setSource] = useState<ImportSource>('html')
  const [profile, setProfile] = useState('')
  const [bookmarks, setBookmarks] = useState(true)
  const [history, setHistory] = useState(true)
  const [run, setRun] = useState<Run>({ status: 'idle' })
  const profileId = useId()

  /** Asks main which browsers have data (state changes only when it answers). */
  const fetchBrowsers = useCallback(() => {
    if (bridge === undefined) return
    bridge.import
      .listBrowsers()
      .then((list) => {
        setBrowsers({ status: 'ready', list })
        const first = list[0]
        setSource(first?.browser ?? 'html')
        setProfile(first?.profiles[0]?.id ?? '')
      })
      .catch((error: unknown) => {
        console.error('[settings] listing browsers to import from failed', error)
        setBrowsers({ status: 'error' })
      })
  }, [])

  useEffect(() => {
    fetchBrowsers()
  }, [fetchBrowsers])

  const lookAgain = () => {
    setBrowsers({ status: 'loading' })
    setRun({ status: 'idle' })
    fetchBrowsers()
  }

  useEffect(() => {
    if (bridge === undefined) return
    const api = bridge.import
    const stopProgress = api.onProgress((progress) => {
      setRun((current) =>
        current.status === 'running' ? { status: 'running', progress } : current,
      )
    })
    // The end of an import this page did not start in its current document (it was
    // reloaded or opened meanwhile); for one it started, the same summary again.
    const stopFinished = api.onFinished(({ source: from, result }) => {
      setRun({ status: 'done', summary: importSummary(from, result) })
    })
    // An import already running (this page was reloaded or opened during it): show its
    // progress and Cancel.
    api
      .state()
      .then((state) => {
        if (!state.running) return
        setSource(state.source)
        setRun((current) =>
          current.status === 'idle' ? { status: 'running', progress: state.progress } : current,
        )
      })
      .catch((error: unknown) => {
        console.error('[settings] reading the import state failed', error)
      })
    return () => {
      stopProgress()
      stopFinished()
    }
  }, [])

  const list = browsers.status === 'ready' ? browsers.list : []
  const browser = list.find((candidate) => candidate.browser === source) ?? null
  const chosen = browser?.profiles.find((candidate) => candidate.id === profile) ?? null
  const canBookmarks = source === 'html' || chosen?.bookmarks === true
  const canHistory = source !== 'html' && chosen?.history === true
  const wantsBookmarks = canBookmarks && bookmarks
  const wantsHistory = canHistory && history
  const running = run.status === 'running'

  const choose = (next: ImportSource) => {
    setSource(next)
    setProfile(list.find((candidate) => candidate.browser === next)?.profiles[0]?.id ?? '')
    setRun({ status: 'idle' })
  }

  const start = () => {
    if (bridge === undefined || running || (!wantsBookmarks && !wantsHistory)) return
    const api = bridge.import
    setRun({ status: 'running', progress: null })
    api
      .start({
        source,
        bookmarks: wantsBookmarks,
        history: wantsHistory,
        ...(source !== 'html' && { profile }),
      })
      .then((result) => {
        setRun({ status: 'done', summary: importSummary(source, result) })
      })
      .catch((error: unknown) => {
        console.error('[settings] import failed', error)
        setRun({ status: 'done', summary: IMPORT_ERROR_SUMMARY })
      })
  }

  const cancel = () => {
    bridge?.import.cancel().catch((error: unknown) => {
      console.error('[settings] cancelling the import failed', error)
    })
  }

  const summary = run.status === 'done' ? run.summary : null

  return (
    <SettingsSection
      id="import"
      title="Import"
      description="Copy bookmarks and history from another browser on this computer, or bookmarks from a file. The other browser’s files are only read; bookmarks you already have are skipped."
    >
      <SettingsCard title="Import browser data" divided={false} data-testid="import-card">
        {browsers.status === 'loading' && (
          <p role="status" className="text-[13px] text-text-muted">
            Looking for browsers…
          </p>
        )}
        {browsers.status === 'error' && (
          <StatusLine kind="error">Other browsers could not be looked for.</StatusLine>
        )}
        <div
          role="radiogroup"
          aria-label="Import from"
          className="flex flex-col divide-y divide-border"
        >
          {list.map((candidate) => (
            <RadioRow
              key={candidate.browser}
              name="import-source"
              value={candidate.browser}
              data-testid={`import-source-${candidate.browser}`}
              checked={source === candidate.browser}
              disabled={running}
              label={IMPORT_SOURCE_NAMES[candidate.browser]}
              description={
                candidate.status === 'needs-access'
                  ? 'Needs Full Disk Access'
                  : SOURCE_DETAIL[candidate.browser]
              }
              onSelect={() => {
                choose(candidate.browser)
              }}
            />
          ))}
          <RadioRow
            name="import-source"
            value="html"
            data-testid="import-source-html"
            checked={source === 'html'}
            disabled={running}
            label={IMPORT_SOURCE_NAMES.html}
            description={SOURCE_DETAIL.html}
            onSelect={() => {
              choose('html')
            }}
          />
        </div>
        {browsers.status === 'ready' && list.length === 0 && (
          <p data-testid="import-none" className="mt-3 text-[12px] text-text-subtle">
            No Chrome, Firefox or Safari data was found on this computer.
          </p>
        )}

        {browser !== null && browser.profiles.length > 1 && (
          <div className="mt-4">
            <label htmlFor={profileId} className="block text-[12px] text-text-muted">
              Profile
            </label>
            <select
              id={profileId}
              data-testid="import-profile"
              value={profile}
              disabled={running}
              className={cx(selectClass, 'mt-1.5')}
              onChange={(event) => {
                setProfile(event.target.value)
              }}
            >
              {browser.profiles.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {browser?.status === 'needs-access' && (
          <StatusLine kind="info" data-testid="import-needs-access">
            {FULL_DISK_ACCESS_HELP}
          </StatusLine>
        )}

        {source !== 'html' && (
          <fieldset className="mt-4 flex flex-col gap-2" disabled={running}>
            <legend className="text-[12px] text-text-muted">What to import</legend>
            <Check
              testId="import-bookmarks"
              label="Bookmarks"
              checked={wantsBookmarks}
              disabled={!canBookmarks}
              onChange={setBookmarks}
            />
            <Check
              testId="import-history"
              label="History from the last 90 days"
              checked={wantsHistory}
              disabled={!canHistory}
              onChange={setHistory}
            />
          </fieldset>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {running ? (
            <>
              <Button data-testid="import-cancel" onClick={cancel}>
                Cancel
              </Button>
              <span
                role="status"
                data-testid="import-progress"
                className="text-[12px] text-text-muted"
              >
                {progressText(run.progress)}
              </span>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                data-testid="import-start"
                disabled={(!wantsBookmarks && !wantsHistory) || browsers.status === 'loading'}
                onClick={start}
              >
                {source === 'html' ? 'Choose file…' : 'Import'}
              </Button>
              <Button data-testid="import-refresh" onClick={lookAgain}>
                Look again
              </Button>
            </>
          )}
        </div>

        {summary !== null && summary.lines.length > 0 && (
          <div
            role={summary.tone === 'error' ? 'alert' : 'status'}
            data-testid="import-result"
            data-tone={summary.tone}
            className={cx(
              'mt-4 rounded-md border px-3 py-2 text-[13px]',
              summary.tone === 'error'
                ? 'border-danger/40 text-danger'
                : 'border-border bg-surface-3/60 text-text-muted',
            )}
          >
            {summary.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {summary.folderId !== null && (
              <a
                data-testid="import-show-folder"
                href={`dainamo://bookmarks/#folder=${String(summary.folderId)}`}
                className="mt-1 inline-block text-accent hover:underline"
              >
                Show in Bookmarks
              </a>
            )}
          </div>
        )}
      </SettingsCard>
    </SettingsSection>
  )
}

function Check({
  testId,
  label,
  checked,
  disabled,
  onChange,
}: {
  readonly testId: string
  readonly label: string
  readonly checked: boolean
  readonly disabled: boolean
  readonly onChange: (value: boolean) => void
}) {
  const id = useId()
  return (
    <div className={cx('flex items-center gap-2.5', disabled && 'opacity-50')}>
      <input
        id={id}
        type="checkbox"
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        className="size-4 accent-accent"
        onChange={(event) => {
          onChange(event.target.checked)
        }}
      />
      <label htmlFor={id} className="text-[13px] text-text">
        {label}
      </label>
    </div>
  )
}
