import { useCallback, useEffect, useState } from 'react'
import { ShieldOff, X } from 'lucide-react'
import type { AdblockException, AdblockListsState } from '@shared/ipc/contract'
import { IconButton } from '../../ui/components/IconButton'
import { ToggleRow } from '../components/ToggleRow'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { SettingsCard, StatusLine } from './SettingsControls'
import type { SettingsState } from './use-settings'

const LIST_NAMES: Readonly<Record<string, string>> = {
  easylist: 'EasyList',
  easyprivacy: 'EasyPrivacy',
}

/** Update checks run at most once a day (D-096). */
const DAY_MS = 24 * 60 * 60 * 1000
/** How often Settings asks for the lists while an update check is due or running. */
const CHECK_POLL_MS = 1_000
/** How long it follows one (a check starts a few seconds after the switch, and is bounded). */
const CHECK_FOLLOW_MS = 3 * 60_000

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** "EasyList 202612020219 and EasyPrivacy 202612020212, from 2 Dec 2026 (bundled)". */
export function describeLists(lists: AdblockListsState): string {
  if (lists.source === null) return 'No filter lists could be loaded; nothing is blocked.'
  const names = lists.lists
    .map(({ id, version }) => `${LIST_NAMES[id] ?? id} ${version}`)
    .join(' and ')
  const when =
    lists.listsFetchedAt === null ? '' : `, from ${dateFormat.format(lists.listsFetchedAt)}`
  const source =
    lists.source === 'bundled'
      ? ' (included with Dainamo)'
      : lists.source === 'downloaded'
        ? ' (downloaded)'
        : ' (test rules)'
  return `${names}${when}${source}`
}

/** "Last checked …" for the update switch. */
export function describeLastCheck(lists: AdblockListsState): string {
  if (lists.checking) return 'Checking for new lists…'
  if (lists.lastCheckAt === null) return 'Not checked yet.'
  const when = dateFormat.format(lists.lastCheckAt)
  switch (lists.lastOutcome) {
    case 'updated':
      return `Last checked ${when}: lists updated.`
    case 'unchanged':
      return `Last checked ${when}: up to date.`
    case 'failed':
      return `Last checked ${when}: the lists could not be downloaded; the current ones stay.`
    case null:
      return `Last checked ${when}.`
  }
}

/**
 * Settings → Privacy → Ads and trackers (D15): the master switch, list updates with the lists
 * in use, and the sites where ads are allowed (each removable). Sites are untrusted text.
 */
export function AdBlockingCard({ state }: { readonly state: SettingsState }) {
  const { settings, set } = state
  const [exceptions, setExceptions] = useState<readonly AdblockException[] | null>(null)
  const [lists, setLists] = useState<AdblockListsState | null>(null)
  const [error, setError] = useState(false)

  const refresh = useCallback(() => {
    if (bridge === undefined) return
    Promise.all([bridge.adblock.listExceptions(), bridge.adblock.getLists()]).then(
      ([sites, current]) => {
        setExceptions(sites)
        setLists(current)
        setError(false)
      },
      (reason: unknown) => {
        console.error('[settings] could not load ad blocking state', reason)
        setError(true)
      },
    )
  }, [])
  useEffect(refresh, [refresh])
  useVisibilityRefresh(refresh)

  const remove = (site: string) => {
    if (bridge === undefined) return
    bridge.adblock.removeException(site).then(refresh, (reason: unknown) => {
      console.error('[settings] could not remove an ad blocking exception', reason)
      setError(true)
    })
  }

  const save = (key: 'adblock.enabled' | 'adblock.updateLists', value: boolean) => {
    set(key, value).then(
      () => {
        // Turning updates on starts a check a few seconds later (if none ran today).
        const last = lists?.lastCheckAt ?? null
        if (
          key === 'adblock.updateLists' &&
          value &&
          (last === null || Date.now() - last >= DAY_MS)
        )
          setAwaitingCheck(last)
      },
      (reason: unknown) => {
        console.error('[settings] saving an ad blocking setting failed', { key }, reason)
      },
    )
  }

  const enabled = settings?.['adblock.enabled'] ?? true
  const updates = settings?.['adblock.updateLists'] ?? false

  // While a check is due or running, follow it until it ends (at most a few minutes).
  const [awaitingCheck, setAwaitingCheck] = useState<number | null | false>(false)
  const following =
    updates &&
    lists !== null &&
    (lists.checking || (awaitingCheck !== false && lists.lastCheckAt === awaitingCheck))
  useEffect(() => {
    if (!following) return undefined
    const timer = setInterval(refresh, CHECK_POLL_MS)
    const stop = setTimeout(() => {
      setAwaitingCheck(false)
    }, CHECK_FOLLOW_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(stop)
    }
  }, [following, refresh])

  return (
    <>
      <SettingsCard title="Ads and trackers" data-testid="adblock-settings">
        <ToggleRow
          testId="adblock-enabled"
          label="Block ads and trackers"
          description="Requests to ad and tracking servers named in the filter lists are blocked, and ad elements they name are hidden. Pages themselves always open."
          checked={enabled}
          disabled={settings === null}
          onChange={(value) => {
            save('adblock.enabled', value)
          }}
        />
        <ToggleRow
          testId="adblock-update-lists"
          label="Update the filter lists daily"
          description="Downloads EasyList and EasyPrivacy from easylist.to once a day (only the two lists are requested; no cookies are sent). Off: the lists included with Dainamo are used, updated with each release."
          checked={updates}
          disabled={settings === null}
          onChange={(value) => {
            save('adblock.updateLists', value)
          }}
        >
          {lists !== null && (
            <div className="mt-2 flex flex-col gap-0.5 text-[12px] text-text-muted">
              <span data-testid="adblock-lists">{describeLists(lists)}</span>
              {updates && <span data-testid="adblock-last-check">{describeLastCheck(lists)}</span>}
            </div>
          )}
        </ToggleRow>
        <p className="py-3 text-[12px] text-text-subtle last:pb-0">
          EasyList and EasyPrivacy are made by The EasyList authors (easylist.to) and used under the
          CC BY-SA 3.0 license. Element hiding uses CSS only; no list-supplied scripts run in pages.
        </p>
      </SettingsCard>
      <SettingsCard title="Sites where ads are allowed" data-testid="adblock-exceptions">
        {exceptions !== null && exceptions.length === 0 && (
          <p data-testid="adblock-exceptions-empty" className="text-[13px] text-text-muted">
            No exceptions. Use the shield in the toolbar to allow ads on a site.
          </p>
        )}
        {exceptions?.map((exception) => (
          <div
            key={exception.site}
            data-testid="adblock-exception"
            data-site={exception.site}
            className="flex items-center gap-3 py-2 first:pt-0 last:pb-0"
          >
            <ShieldOff
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-text-muted"
            />
            <span className="min-w-0 flex-1 truncate text-[13px] text-text">{exception.site}</span>
            <IconButton
              data-testid="adblock-exception-remove"
              label={`Block ads on ${exception.site} again`}
              tooltip="Block ads on this site again"
              onClick={() => {
                remove(exception.site)
              }}
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        ))}
        {error && (
          <StatusLine kind="error" data-testid="adblock-error">
            Ad blocking settings could not be loaded or changed.
          </StatusLine>
        )}
      </SettingsCard>
    </>
  )
}
