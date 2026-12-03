import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Cloud, Group, X } from 'lucide-react'
import { destinationOf } from '@shared/chat'
import type {
  TabOrganizerEdits,
  TabOrganizerGroup,
  TabOrganizerModel,
  TabOrganizerState,
} from '@shared/ipc/contract'
import { MAX_TAB_GROUP_NAME_LENGTH, TAB_GROUP_COLOR_LABELS } from '@shared/tab-groups'
import { Button } from '../../../ui/components/Button'
import { IconButton } from '../../../ui/components/IconButton'
import { cx } from '../../../ui/cx'
import { bridge } from '../../bridge'
import {
  applyOrganizing,
  closeOrganizer,
  startOrganizing,
  useTabOrganizer,
} from '../../state/tab-organizer'
import { confirmationText, groupsText, organizerFailureCopy, tabsText } from './organizer-copy'

type Shown = Exclude<TabOrganizerState, { readonly status: 'idle' }>

const small = 'h-7 px-2.5 text-[12px]'

/** "llama3.2 · Local · Ollama" / "gpt-5 · Sent to OpenAI": where the request goes (D-118). */
function Destination({ model }: { readonly model: TabOrganizerModel }) {
  return (
    <span
      data-testid="tab-organizer-destination"
      data-location={model.location}
      className={cx(
        'min-w-0 truncate text-[12px] [unicode-bidi:plaintext]',
        model.location === 'remote' ? 'text-accent' : 'text-text-muted',
      )}
    >
      {model.modelName} · {destinationOf(model)}
    </span>
  )
}

/** The panel's frame: a heading row with Close, then the state's body. */
function Frame({
  state,
  title,
  model,
  children,
}: {
  readonly state: Shown
  readonly title: string
  readonly model?: TabOrganizerModel | null
  readonly children: ReactNode
}) {
  const titleId = useId()
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    closeOrganizer(state.id)
  }
  return (
    <section
      data-testid="tab-organizer"
      data-status={state.status}
      aria-labelledby={titleId}
      className="flex max-h-[60vh] shrink-0 flex-col border-b border-border bg-surface-1"
      onKeyDown={onKeyDown}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-3">
        <Group size={15} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-accent" />
        <h2 id={titleId} className="shrink-0 text-[13px] font-medium text-text">
          {title}
        </h2>
        {model !== undefined && model !== null ? <Destination model={model} /> : null}
        <IconButton
          data-testid="tab-organizer-close"
          label="Close"
          className="ml-auto"
          onClick={() => {
            closeOrganizer(state.id)
          }}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
      {children}
    </section>
  )
}

/** A line of text and the panel's buttons, for the simple states. */
function Message({
  text,
  hint,
  children,
}: {
  readonly text: string
  readonly hint?: string
  readonly children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pb-2.5">
      <div className="min-w-0 flex-1">
        <p data-testid="tab-organizer-message" className="text-[13px] text-text">
          {text}
        </p>
        {hint === undefined ? null : (
          <p className="text-[12px] text-text-muted [unicode-bidi:plaintext]">{hint}</p>
        )}
      </div>
      <div className="flex shrink-0 gap-2">{children}</div>
    </div>
  )
}

/** Takes the focus when the state appears (the panel opens from a native menu). */
function useFocusOnShow<T extends HTMLElement>(id: number) {
  const ref = useRef<T>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [id])
  return ref
}

function CloseButton({ id }: { readonly id: number }) {
  const ref = useFocusOnShow<HTMLButtonElement>(id)
  return (
    <Button
      ref={ref}
      data-testid="tab-organizer-dismiss"
      className={small}
      onClick={() => {
        closeOrganizer(id)
      }}
    >
      Close
    </Button>
  )
}

/**
 * "Send the titles and addresses of 12 tabs to OpenAI?" (D-152): before tab titles and
 * addresses go to a remote model. Cancel takes the focus, a repeated key never confirms, and
 * "Don't ask again" is offered outside private windows only.
 */
function Confirmation({ state }: { readonly state: Extract<Shown, { status: 'confirm' }> }) {
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const cancel = useFocusOnShow<HTMLButtonElement>(state.id)
  const rememberId = useId()
  const provider = state.model.providerName
  return (
    <div className="flex flex-col gap-2 px-3 pb-2.5" role="group" aria-label="Confirm sending">
      <p
        data-testid="tab-organizer-question"
        className="flex items-start gap-1.5 text-[13px] text-text"
      >
        <Cloud
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-accent"
        />
        <span className="[unicode-bidi:plaintext]">
          {confirmationText(state.tabCount, provider)}
        </span>
      </p>
      <p className="text-[12px] leading-relaxed text-text-muted">
        Each tab&apos;s title and its site and path (without anything after “?” or “#”) leave this
        computer for {provider}. No page text is sent. Local models never ask.
        {state.leftOut > 0
          ? ` Only the first ${tabsText(state.tabCount)} are sent; ${tabsText(state.leftOut)} more stay as they are.`
          : ''}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {state.canRemember ? (
          <label
            htmlFor={rememberId}
            className="flex items-center gap-2 text-[12px] text-text-muted select-none"
          >
            <input
              id={rememberId}
              type="checkbox"
              data-testid="tab-organizer-remember"
              checked={remember}
              className="size-3.5 accent-[var(--accent)]"
              onChange={(event) => {
                setRemember(event.target.checked)
              }}
            />
            Don’t ask again for {provider}
          </label>
        ) : (
          <p data-testid="tab-organizer-private" className="text-[12px] text-text-subtle">
            Private window: you’ll be asked each time.
          </p>
        )}
        <div className="ml-auto flex gap-2">
          <Button
            ref={cancel}
            data-testid="tab-organizer-cancel"
            className={small}
            onClick={() => {
              closeOrganizer(state.id)
            }}
          >
            Cancel
          </Button>
          <Button
            data-testid="tab-organizer-send"
            variant="primary"
            className={small}
            disabled={busy}
            onKeyDown={(event) => {
              // A key held down (auto-repeat) never confirms: only a deliberate press does.
              if (event.repeat) event.preventDefault()
            }}
            onClick={() => {
              setBusy(true)
              void startOrganizing(state.id, state.canRemember && remember).finally(() => {
                setBusy(false)
              })
            }}
          >
            Send to {provider}
          </Button>
        </div>
      </div>
    </div>
  )
}

function Working({ state }: { readonly state: Extract<Shown, { status: 'working' }> }) {
  const cancel = useFocusOnShow<HTMLButtonElement>(state.id)
  return (
    <div className="flex items-center gap-3 px-3 pb-2.5" aria-live="polite">
      <span
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-border-strong border-t-accent motion-reduce:animate-[spin_2s_linear_infinite]"
      />
      <p data-testid="tab-organizer-message" className="min-w-0 flex-1 text-[13px] text-text">
        Suggesting groups for {tabsText(state.tabCount)}…
      </p>
      <Button
        ref={cancel}
        data-testid="tab-organizer-cancel"
        className={small}
        onClick={() => {
          closeOrganizer(state.id)
        }}
      >
        Cancel
      </Button>
    </div>
  )
}

interface GroupEdit {
  readonly included: boolean
  readonly name: string
  readonly tabs: ReadonlySet<number>
}

function ProposedGroupRow({
  group,
  edit,
  onChange,
}: {
  readonly group: TabOrganizerGroup
  readonly edit: GroupEdit
  readonly onChange: (edit: GroupEdit) => void
}) {
  const label = edit.name.trim() === '' ? `${TAB_GROUP_COLOR_LABELS[group.color]} group` : edit.name
  return (
    <li data-testid="tab-organizer-group" data-index={group.index} className="py-1.5">
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          data-testid="tab-organizer-group-include"
          aria-label={`Include ${label}`}
          checked={edit.included}
          className="size-3.5 shrink-0 accent-[var(--accent)]"
          onChange={(event) => {
            onChange({ ...edit, included: event.target.checked })
          }}
        />
        <span
          aria-hidden="true"
          className="size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: `var(--group-${group.color})` }}
        />
        <input
          type="text"
          data-testid="tab-organizer-group-name"
          aria-label="Group name"
          value={edit.name}
          maxLength={MAX_TAB_GROUP_NAME_LENGTH}
          placeholder={`${TAB_GROUP_COLOR_LABELS[group.color]} group`}
          disabled={!edit.included}
          spellCheck={false}
          className="h-7 w-56 min-w-0 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text outline-none focus:border-accent disabled:opacity-50"
          onChange={(event) => {
            onChange({ ...edit, name: event.target.value })
          }}
        />
        <span className="text-[12px] text-text-muted tabular-nums">{tabsText(edit.tabs.size)}</span>
      </div>
      <ul className="mt-1 ml-6 flex flex-col">
        {group.tabs.map((tab) => (
          <li key={tab.number}>
            <label
              data-testid="tab-organizer-tab"
              data-number={tab.number}
              className={cx(
                'flex min-w-0 items-center gap-2 rounded px-1 py-0.5 text-[12px] select-none',
                edit.included ? 'hover:bg-surface-2' : 'opacity-50',
              )}
            >
              <input
                type="checkbox"
                data-testid="tab-organizer-tab-include"
                checked={edit.tabs.has(tab.number)}
                disabled={!edit.included}
                className="size-3.5 shrink-0 accent-[var(--accent)]"
                onChange={(event) => {
                  const tabs = new Set(edit.tabs)
                  if (event.target.checked) tabs.add(tab.number)
                  else tabs.delete(tab.number)
                  onChange({ ...edit, tabs })
                }}
              />
              <span
                data-testid="tab-organizer-tab-title"
                className="min-w-0 shrink truncate text-text [unicode-bidi:plaintext]"
              >
                {tab.title === '' ? 'Untitled' : tab.title}
              </span>
              {tab.address === '' ? null : (
                <span className="min-w-0 shrink-[2] truncate text-text-subtle [unicode-bidi:plaintext]">
                  {tab.address}
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
    </li>
  )
}

/**
 * The proposal (D-154): its groups with their tabs, to rename, uncheck (whole groups or single
 * tabs) and apply. Apply sends only the proposal's id, the chosen groups' indexes and names
 * and a subset of their tab numbers; main does the rest.
 */
function Proposal({ state }: { readonly state: Extract<Shown, { status: 'proposal' }> }) {
  const [edits, setEdits] = useState<readonly GroupEdit[]>(() =>
    state.groups.map((group) => ({
      included: true,
      name: group.name,
      tabs: new Set(group.tabs.map((tab) => tab.number)),
    })),
  )
  const [busy, setBusy] = useState(false)
  const first = useFocusOnShow<HTMLDivElement>(state.id)
  const chosen: TabOrganizerEdits = state.groups.flatMap((group, position) => {
    const edit = edits[position]
    if (edit?.included !== true || edit.tabs.size === 0) return []
    return [
      {
        index: group.index,
        name: edit.name,
        tabs: group.tabs.map((tab) => tab.number).filter((number) => edit.tabs.has(number)),
      },
    ]
  })
  const tabCount = chosen.reduce((sum, group) => sum + group.tabs.length, 0)
  return (
    <>
      <div
        ref={first}
        tabIndex={-1}
        className="min-h-0 overflow-y-auto px-3 outline-none"
        aria-label="Suggested groups"
      >
        <ul className="flex flex-col divide-y divide-border">
          {state.groups.map((group, position) => {
            const edit = edits[position]
            if (edit === undefined) return null
            return (
              <ProposedGroupRow
                key={group.index}
                group={group}
                edit={edit}
                onChange={(next) => {
                  setEdits((current) => current.map((item, at) => (at === position ? next : item)))
                }}
              />
            )
          })}
        </ul>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-3 py-2">
        <p
          data-testid="tab-organizer-apply-note"
          className="min-w-0 flex-1 text-[12px] text-text-muted"
        >
          Apply puts the checked tabs into new groups; no tab is closed or reloaded.
          {state.ungrouped > 0 ? ` ${tabsText(state.ungrouped)} stay ungrouped.` : ''} To undo,
          choose Ungroup in a group&apos;s menu.
        </p>
        <div className="flex shrink-0 gap-2">
          <Button
            data-testid="tab-organizer-cancel"
            className={small}
            onClick={() => {
              closeOrganizer(state.id)
            }}
          >
            Cancel
          </Button>
          <Button
            data-testid="tab-organizer-apply"
            variant="primary"
            className={small}
            disabled={busy || chosen.length === 0}
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault()
            }}
            onClick={() => {
              setBusy(true)
              void applyOrganizing(state.id, chosen).finally(() => {
                setBusy(false)
              })
            }}
          >
            {chosen.length === 0
              ? 'Apply'
              : `Apply ${groupsText(chosen.length)} (${tabsText(tabCount)})`}
          </Button>
        </div>
      </div>
    </>
  )
}

function Body({ state }: { readonly state: Shown }) {
  switch (state.status) {
    case 'no-model':
      return (
        <Message
          text={
            state.hasProviders
              ? 'Choose a default model in Settings → AI to organize tabs.'
              : 'Set up a model in Settings → AI to organize tabs.'
          }
        >
          <Button
            data-testid="tab-organizer-settings"
            variant="primary"
            className={small}
            onClick={() => {
              closeOrganizer(state.id)
              bridge.chat.openSettings().catch((error: unknown) => {
                console.error('[tab-organizer] opening Settings failed', error)
              })
            }}
          >
            Open Settings
          </Button>
          <CloseButton id={state.id} />
        </Message>
      )
    case 'too-few':
      return (
        <Message text="Organizing needs at least 2 tabs that are not pinned or in a group.">
          <CloseButton id={state.id} />
        </Message>
      )
    case 'confirm':
      return <Confirmation key={state.id} state={state} />
    case 'working':
      return <Working state={state} />
    case 'proposal':
      return <Proposal key={state.id} state={state} />
    case 'error': {
      const copy = organizerFailureCopy(state.failure, state.model)
      return (
        <Message
          text={copy.title}
          hint={[
            state.detail,
            copy.hint,
            'Choose Organize Tabs with AI in a tab’s menu to try again.',
          ]
            .filter((line) => line !== '')
            .join(' ')}
        >
          <CloseButton id={state.id} />
        </Message>
      )
    }
    case 'applied':
      return (
        <Message
          text={`Made ${groupsText(state.groups)} with ${tabsText(state.tabs)}.`}
          hint={`${tabsText(state.skipped)} skipped: closed, moved to another window, pinned or grouped since the suggestion.`}
        >
          <CloseButton id={state.id} />
        </Message>
      )
  }
}

function titleOf(state: Shown): string {
  switch (state.status) {
    case 'proposal':
      return `Suggested groups (${String(state.groups.length)})`
    case 'applied':
      return 'Tabs organized'
    default:
      return 'Organize tabs with AI'
  }
}

/**
 * AI tab organization (P3-4, D-150 to D-154): the window's panel, drawn as a bar between the
 * toolbar and the page like the shield's panel (the page's native view paints over any DOM
 * popover, D-020). Main owns its state; this renders it and sends the user's choices. Tab
 * titles and addresses are shown as text only.
 */
export function TabOrganizerPanel() {
  const state = useTabOrganizer((s) => s.state)
  const notice = useTabOrganizer((s) => s.notice)
  if (state.status === 'idle') return null
  const model =
    state.status === 'confirm' ||
    state.status === 'working' ||
    state.status === 'proposal' ||
    state.status === 'error'
      ? state.model
      : null
  return (
    <Frame state={state} title={titleOf(state)} model={model}>
      <Body state={state} />
      {notice === null ? null : (
        <p
          data-testid="tab-organizer-notice"
          role="status"
          className="px-3 pb-2 text-[12px] text-danger"
        >
          {notice}
        </p>
      )}
    </Frame>
  )
}
