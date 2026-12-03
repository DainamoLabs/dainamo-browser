import { useCallback, useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '../../../ui/components/Button'
import { ToggleRow } from '../../components/ToggleRow'
import { bridge } from '../../bridge'
import { useVisibilityRefresh } from '../../use-visibility-refresh'
import { SettingsCard, StatusLine } from '../SettingsControls'
import type { SettingsState } from '../use-settings'

const chats = (count: number) => (count === 1 ? '1 saved chat' : `${String(count)} saved chats`)

/**
 * Settings → AI → Conversations (P3-1, D-139): whether the AI sidebar's chats are saved, how
 * many are, and deleting them all. Turning saving off offers to delete what is stored (it is
 * kept otherwise). Deleting asks first, with Cancel focused.
 */
export function ConversationsCard({ state }: { readonly state: SettingsState }) {
  const { settings, set } = state
  const saving = settings?.['ai.saveConversations'] ?? true
  const [count, setCount] = useState<number | null>(null)
  const [asking, setAsking] = useState<'delete-all' | 'saving-off' | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)

  const refresh = useCallback(() => {
    if (bridge === undefined) return
    bridge.ai.countConversations().then(
      (result) => {
        setCount(result.count)
      },
      (reason: unknown) => {
        console.error('[settings] could not count the saved chats', reason)
      },
    )
  }, [])
  useEffect(refresh, [refresh])
  useVisibilityRefresh(refresh)

  useEffect(() => {
    if (asking !== null) cancel.current?.focus()
  }, [asking])

  const deleteAll = () => {
    if (bridge === undefined) return
    setBusy(true)
    setStatus(null)
    bridge.ai
      .deleteAllConversations()
      .then(
        ({ deleted }) => {
          setStatus({
            kind: 'info',
            text: deleted === 1 ? 'Deleted 1 chat.' : `Deleted ${String(deleted)} chats.`,
          })
          setAsking(null)
        },
        (reason: unknown) => {
          console.error('[settings] could not delete the saved chats', reason)
          setStatus({ kind: 'error', text: 'The chats could not be deleted. Try again.' })
        },
      )
      .finally(() => {
        setBusy(false)
        refresh()
      })
  }

  return (
    <SettingsCard title="Conversations" data-testid="ai-conversations">
      <ToggleRow
        testId="ai-save-conversations"
        label="Save AI conversations"
        description="Chats in the AI sidebar are kept on this device, with any page text you sent, so you can find and reopen them. Never in private windows. Dainamo writes the titles itself, without asking a model."
        checked={saving}
        disabled={settings === null}
        onChange={(value) => {
          setStatus(null)
          set('ai.saveConversations', value).then(
            () => {
              // Turned off: offer to delete what is stored (otherwise it stays).
              setAsking(!value && (count ?? 0) > 0 ? 'saving-off' : null)
            },
            (reason: unknown) => {
              console.error('[settings] saving the conversations setting failed', reason)
            },
          )
        }}
      />
      <div className="mt-3 flex items-center gap-3 border-t border-border pt-3">
        <span data-testid="ai-conversations-count" className="flex-1 text-[13px] text-text-muted">
          {count === null ? 'Counting saved chats…' : count === 0 ? 'No saved chats' : chats(count)}
        </span>
        <Button
          data-testid="ai-conversations-delete-all"
          variant="danger"
          disabled={busy || count === null || count === 0}
          onClick={() => {
            setStatus(null)
            setAsking('delete-all')
          }}
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          Delete all conversations…
        </Button>
      </div>
      {asking !== null && count !== null && (
        <div
          role="alertdialog"
          aria-labelledby="ai-conversations-question"
          data-testid="ai-conversations-confirmation"
          className="mt-3 flex flex-col gap-2.5 rounded-lg border border-danger/30 bg-surface-3 px-3.5 py-3"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setAsking(null)
            }
          }}
        >
          <p id="ai-conversations-question" className="text-[13px] text-text">
            {asking === 'saving-off'
              ? `Saving is off. Also delete the ${chats(count)} already on this device?`
              : `Delete all ${chats(count)}, with the page text they include?`}
          </p>
          <p className="text-[12px] text-text-muted">
            Windows showing one start a new chat. This cannot be undone.
          </p>
          <div className="flex gap-2">
            <Button
              data-testid="ai-conversations-delete-confirm"
              variant="danger"
              disabled={busy}
              onClick={deleteAll}
            >
              {asking === 'saving-off' ? 'Delete them' : 'Delete all'}
            </Button>
            <Button
              ref={cancel}
              data-testid="ai-conversations-delete-cancel"
              disabled={busy}
              onClick={() => {
                setAsking(null)
              }}
            >
              {asking === 'saving-off' ? 'Keep them' : 'Cancel'}
            </Button>
          </div>
        </div>
      )}
      {status !== null && (
        <StatusLine kind={status.kind} data-testid="ai-conversations-status">
          {status.text}
        </StatusLine>
      )}
    </SettingsCard>
  )
}
