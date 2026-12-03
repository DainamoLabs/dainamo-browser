import { useState, type SyntheticEvent } from 'react'
import { ChevronDown, ChevronRight, Check, PlugZap, Trash2 } from 'lucide-react'
import {
  endpointOriginOf,
  MAX_API_KEY_LENGTH,
  MAX_BASE_URL_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
  PROVIDER_PRESETS,
} from '@shared/ai-providers'
import type { ListModelsResult, ProviderView } from '@shared/ipc/contract'
import { Button } from '../../../ui/components/Button'
import { Switch } from '../../../ui/components/Switch'
import { cx } from '../../../ui/cx'
import { bridge } from '../../bridge'
import { StatusLine } from '../SettingsControls'
import { Confirm, Field, INPUT_CLASS, NetworkBadge } from './ai-controls'
import { HubSection } from './HubSection'
import {
  destinationText,
  ENDPOINT_PROBLEMS,
  endpointHint,
  hostOf,
  keyStatusText,
  SET_KEY_ERRORS,
} from './ai-text'

type TestState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'testing' }
  | { readonly kind: 'done'; readonly result: ListModelsResult }

/**
 * One configured provider: its name, where it runs, on/off; expanded, its address, key
 * (write-only), "Test connection" with the models it lists (choose the default there) and
 * removal. Names, addresses and model ids are untrusted text and rendered as text.
 */
export function ProviderCard({
  provider,
  isDefaultProvider,
  defaultModelId,
  keysAvailable,
  expanded,
  onToggleExpanded,
}: {
  readonly provider: ProviderView
  readonly isDefaultProvider: boolean
  readonly defaultModelId: string | null
  readonly keysAvailable: boolean
  readonly expanded: boolean
  readonly onToggleExpanded: () => void
}) {
  const preset = PROVIDER_PRESETS[provider.kind]
  const [test, setTest] = useState<TestState>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const run = (action: () => Promise<void>, failure: string) => {
    setError(null)
    setNotice(null)
    action().catch((reason: unknown) => {
      console.error(`[settings] ${failure}`, reason)
      setError(failure)
    })
  }

  const testConnection = () => {
    if (bridge === undefined) return
    const api = bridge.ai
    setTest({ kind: 'testing' })
    run(async () => {
      try {
        setTest({ kind: 'done', result: await api.listModels(provider.id) })
      } catch (reason) {
        setTest({ kind: 'idle' })
        throw reason
      }
    }, 'The connection could not be tested.')
  }

  const chooseModel = (modelId: string) => {
    if (bridge === undefined) return
    const api = bridge.ai
    run(async () => {
      const saved = await api.setDefaultModel({ providerId: provider.id, modelId })
      if (saved.outcome === 'missing') setError('This provider no longer exists.')
    }, 'The default model could not be saved.')
  }

  const toggleEnabled = (enabled: boolean) => {
    if (bridge === undefined) return
    const api = bridge.ai
    run(async () => {
      await api.updateProvider(provider.id, { enabled })
    }, 'The provider could not be changed.')
  }

  return (
    <div
      data-testid="ai-provider"
      data-provider-id={provider.id}
      data-kind={provider.kind}
      className="py-3 first:pt-0 last:pb-0"
    >
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid="ai-provider-expand"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={onToggleExpanded}
        >
          {expanded ? (
            <ChevronDown
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-text-subtle"
            />
          ) : (
            <ChevronRight
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-text-subtle"
            />
          )}
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <span
                data-testid="ai-provider-name"
                className="truncate text-[13px] font-medium text-text"
              >
                {provider.name}
              </span>
              <NetworkBadge network={provider.network} />
              {isDefaultProvider && defaultModelId !== null && (
                <span className="shrink-0 text-[11px] font-medium text-accent">Default</span>
              )}
            </span>
            <span className="truncate text-[12px] text-text-subtle">
              {preset.label} · {hostOf(provider.baseUrl)}
              {provider.defaultModel !== null && ` · ${provider.defaultModel}`}
            </span>
          </span>
        </button>
        <Switch
          data-testid="ai-provider-enabled"
          aria-label={`Use ${provider.name}`}
          checked={provider.enabled}
          onChange={toggleEnabled}
        />
      </div>

      {expanded && (
        <div className="mt-3 flex flex-col gap-4 border-l border-border pl-4">
          <p data-testid="ai-provider-destination" className="text-[12px] text-text-muted">
            {destinationText(provider)}
          </p>

          {provider.location === 'remote' && (
            <PageTextSection provider={provider} onError={setError} />
          )}
          {provider.location === 'remote' && provider.tabListsWithoutAsking && (
            <TabListSection provider={provider} onError={setError} />
          )}

          {provider.kind === 'llmhub' ? (
            <HubSection
              provider={provider}
              defaultModelId={isDefaultProvider ? defaultModelId : null}
              onChooseModel={chooseModel}
            />
          ) : (
            <ConnectionSection
              provider={provider}
              test={test}
              defaultModelId={isDefaultProvider ? defaultModelId : null}
              onTest={testConnection}
              onChooseModel={chooseModel}
            />
          )}

          {preset.apiKey !== 'none' && (
            <KeySection
              provider={provider}
              keysAvailable={keysAvailable}
              onError={setError}
              onNotice={setNotice}
            />
          )}

          <EditSection provider={provider} onError={setError} onNotice={setNotice} />

          <RemoveSection provider={provider} onError={setError} />

          {notice !== null && (
            <StatusLine kind="info" data-testid="ai-provider-notice">
              {notice}
            </StatusLine>
          )}
          {error !== null && (
            <StatusLine kind="error" data-testid="ai-provider-error">
              {error}
            </StatusLine>
          )}
        </div>
      )}
    </div>
  )
}

function ConnectionSection({
  provider,
  test,
  defaultModelId,
  onTest,
  onChooseModel,
}: {
  readonly provider: ProviderView
  readonly test: TestState
  readonly defaultModelId: string | null
  readonly onTest: () => void
  readonly onChooseModel: (modelId: string) => void
}) {
  const result = test.kind === 'done' ? test.result : null
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Button data-testid="ai-provider-test" disabled={test.kind === 'testing'} onClick={onTest}>
          <PlugZap size={14} strokeWidth={1.75} aria-hidden="true" />
          {test.kind === 'testing' ? 'Testing…' : 'Test connection'}
        </Button>
        <span className="text-[12px] text-text-subtle">
          Lists the models {provider.name} offers. Nothing is sent until you click.
        </span>
      </div>
      {result?.outcome === 'error' && (
        <StatusLine kind="error" data-testid="ai-provider-test-result">
          {result.message}
        </StatusLine>
      )}
      {result?.outcome === 'ok' && (
        <>
          <p
            role="status"
            data-testid="ai-provider-test-result"
            data-outcome="ok"
            className="flex items-center gap-1.5 text-[12px] text-success"
          >
            <Check size={13} strokeWidth={2} aria-hidden="true" />
            Connected:{' '}
            {result.models.length === 1 ? '1 model' : `${String(result.models.length)} models`}
          </p>
          {result.models.length > 0 && (
            <fieldset className="flex flex-col">
              <legend className="mb-1 text-[12px] font-medium text-text-muted">
                Default model
              </legend>
              <div
                data-testid="ai-provider-models"
                className="flex max-h-64 flex-col overflow-y-auto rounded-md border border-border"
              >
                {result.models.map((model) => {
                  const chosen = model.id === defaultModelId
                  return (
                    <label
                      key={model.id}
                      data-testid="ai-model"
                      data-model-id={model.id}
                      className={cx(
                        'flex cursor-pointer items-center gap-2.5 border-b border-border px-3 py-1.5 last:border-b-0',
                        chosen ? 'bg-accent/10' : 'hover:bg-surface-3',
                      )}
                    >
                      <input
                        type="radio"
                        name={`ai-default-model-${provider.id}`}
                        checked={chosen}
                        className="size-3.5 shrink-0 accent-accent"
                        onChange={() => {
                          onChooseModel(model.id)
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-text">
                        {model.displayName}
                      </span>
                      {model.displayName !== model.id && (
                        <span className="truncate font-mono text-[11px] text-text-subtle">
                          {model.id}
                        </span>
                      )}
                    </label>
                  )
                })}
              </div>
            </fieldset>
          )}
        </>
      )}
    </div>
  )
}

function KeySection({
  provider,
  keysAvailable,
  onError,
  onNotice,
}: {
  readonly provider: ProviderView
  readonly keysAvailable: boolean
  readonly onError: (message: string | null) => void
  readonly onNotice: (message: string | null) => void
}) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)

  const save = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (bridge === undefined || busy || key.trim() === '') return
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const result = await bridge.ai.setKey(provider.id, key.trim())
      setKey('')
      if (result.outcome === 'saved') onNotice('API key saved.')
      else
        onError(
          result.outcome === 'unavailable'
            ? SET_KEY_ERRORS[result.reason]
            : SET_KEY_ERRORS[result.outcome],
        )
    } catch (reason) {
      console.error('[settings] saving an API key failed', reason)
      onError('The API key could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const remove = () => {
    if (bridge === undefined) return
    onError(null)
    bridge.ai.clearKey(provider.id).then(
      () => {
        onNotice('API key removed.')
      },
      (reason: unknown) => {
        console.error('[settings] removing an API key failed', reason)
        onError('The API key could not be removed.')
      },
    )
  }

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        void save(event)
      }}
    >
      <span
        data-testid="ai-provider-key-status"
        className="text-[12px] font-medium text-text-muted"
      >
        {keyStatusText(provider)}
      </span>
      <div className="flex items-center gap-2">
        <input
          data-testid="ai-provider-key"
          type="password"
          aria-label={`New API key for ${provider.name}`}
          value={key}
          maxLength={MAX_API_KEY_LENGTH}
          disabled={!keysAvailable}
          placeholder={provider.hasKey ? 'Replace the key' : 'Paste the key'}
          spellCheck={false}
          autoComplete="off"
          className={cx(INPUT_CLASS, 'font-mono text-[12px]')}
          onChange={(event) => {
            setKey(event.target.value)
          }}
        />
        <Button
          type="submit"
          data-testid="ai-provider-key-save"
          disabled={busy || key.trim() === ''}
        >
          Save key
        </Button>
        {provider.hasKey && (
          <Button data-testid="ai-provider-key-remove" onClick={remove}>
            Remove key
          </Button>
        )}
      </div>
      <span className="text-[12px] text-text-subtle">
        Encrypted with your system keychain and sent only to {hostOf(provider.baseUrl)}. Dainamo
        never shows it again.
      </span>
    </form>
  )
}

function EditSection({
  provider,
  onError,
  onNotice,
}: {
  readonly provider: ProviderView
  readonly onError: (message: string | null) => void
  readonly onNotice: (message: string | null) => void
}) {
  const preset = PROVIDER_PRESETS[provider.kind]
  const [name, setName] = useState(provider.name)
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [allowPrivateHttp, setAllowPrivateHttp] = useState(provider.allowPrivateHttp)
  const hint = endpointHint(baseUrl, allowPrivateHttp)
  const needsConfirmation = endpointHint(baseUrl, false).problem === 'needs-confirmation'
  const urlChanged = preset.baseUrlEditable && baseUrl.trim() !== provider.baseUrl
  const losesKey =
    urlChanged &&
    provider.hasKey &&
    endpointOriginOf(baseUrl.trim()) !== endpointOriginOf(provider.baseUrl)
  const changed =
    name.trim() !== provider.name || urlChanged || allowPrivateHttp !== provider.allowPrivateHttp

  const save = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (bridge === undefined || !changed) return
    onError(null)
    onNotice(null)
    try {
      const result = await bridge.ai.updateProvider(provider.id, {
        ...(name.trim() !== provider.name && { name: name.trim() }),
        ...(urlChanged && { baseUrl: baseUrl.trim() }),
        ...(allowPrivateHttp !== provider.allowPrivateHttp && { allowPrivateHttp }),
      })
      if (result.outcome === 'invalid-url') onError(ENDPOINT_PROBLEMS[result.reason])
      else if (result.outcome === 'missing') onError('This provider no longer exists.')
      else {
        setName(result.provider.name)
        setBaseUrl(result.provider.baseUrl)
        onNotice(
          result.keyRemoved
            ? 'Saved. The API key was removed: enter it again for the new address.'
            : 'Saved.',
        )
      }
    } catch (reason) {
      console.error('[settings] changing a model provider failed', reason)
      onError('The provider could not be changed.')
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        void save(event)
      }}
    >
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            data-testid="ai-provider-edit-name"
            value={name}
            maxLength={MAX_PROVIDER_NAME_LENGTH}
            spellCheck={false}
            autoComplete="off"
            className={INPUT_CLASS}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        )}
      </Field>
      {preset.baseUrlEditable ? (
        <Field
          label="Address"
          hint={
            hint.problem !== null && hint.problem !== 'needs-confirmation' ? (
              <span className="text-danger">{ENDPOINT_PROBLEMS[hint.problem]}</span>
            ) : losesKey ? (
              'Changing the server removes the saved API key: keys are only sent where they were entered.'
            ) : undefined
          }
        >
          {(id, hintId) => (
            <input
              id={id}
              data-testid="ai-provider-edit-url"
              value={baseUrl}
              maxLength={MAX_BASE_URL_LENGTH}
              spellCheck={false}
              autoComplete="off"
              aria-describedby={hintId}
              className={cx(INPUT_CLASS, 'font-mono text-[12px]')}
              onChange={(event) => {
                setBaseUrl(event.target.value)
              }}
            />
          )}
        </Field>
      ) : (
        <p className="text-[12px] text-text-subtle">
          Address: <span className="font-mono">{provider.baseUrl}</span> (fixed)
        </p>
      )}
      {preset.baseUrlEditable && needsConfirmation && (
        <Confirm
          testId="ai-provider-edit-confirm-http"
          checked={allowPrivateHttp}
          onChange={setAllowPrivateHttp}
        >
          Use plain http on my local network: conversations
          {preset.apiKey === 'none' ? '' : ' and the API key'} travel unencrypted.
        </Confirm>
      )}
      {changed && (
        <div className="flex gap-2">
          <Button
            type="submit"
            data-testid="ai-provider-edit-save"
            disabled={needsConfirmation && !allowPrivateHttp}
          >
            Save changes
          </Button>
          <Button
            onClick={() => {
              setName(provider.name)
              setBaseUrl(provider.baseUrl)
              setAllowPrivateHttp(provider.allowPrivateHttp)
            }}
          >
            Undo
          </Button>
        </div>
      )}
    </form>
  )
}

function RemoveSection({
  provider,
  onError,
}: {
  readonly provider: ProviderView
  readonly onError: (message: string | null) => void
}) {
  const [confirming, setConfirming] = useState(false)
  if (!confirming) {
    return (
      <div>
        <Button
          data-testid="ai-provider-remove"
          onClick={() => {
            setConfirming(true)
          }}
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          Remove provider
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-text-muted">
        Remove {provider.name}
        {provider.hasKey ? ' and delete its API key' : ''}?
      </span>
      <Button
        variant="danger"
        data-testid="ai-provider-remove-confirm"
        onClick={() => {
          if (bridge === undefined) return
          bridge.ai.removeProvider(provider.id).catch((reason: unknown) => {
            console.error('[settings] removing a model provider failed', reason)
            onError('The provider could not be removed.')
          })
        }}
      >
        Remove
      </Button>
      <Button
        onClick={() => {
          setConfirming(false)
        }}
      >
        Cancel
      </Button>
    </div>
  )
}

/**
 * Page text (P2-3, D-122): whether the sidebar asks before sending page text to this remote
 * provider, and "Ask again" after the user chose "Don't ask again" there.
 */
function PageTextSection({
  provider,
  onError,
}: {
  readonly provider: ProviderView
  readonly onError: (message: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  if (!provider.pageTextWithoutAsking) {
    return (
      <p data-testid="ai-provider-page-text" className="text-[12px] text-text-subtle">
        The AI sidebar asks before sending page text to {provider.name}.
      </p>
    )
  }
  return (
    <div className="flex items-center gap-3">
      <p
        data-testid="ai-provider-page-text"
        data-without-asking="true"
        className="flex-1 text-[12px] text-text-muted"
      >
        Page text is sent to {provider.name} without asking (you chose “Don’t ask again”).
      </p>
      <Button
        data-testid="ai-provider-page-text-reset"
        className="h-7 px-2.5 text-[12px]"
        disabled={busy}
        onClick={() => {
          if (bridge === undefined) return
          setBusy(true)
          onError(null)
          bridge.ai
            .askBeforePageText(provider.id)
            .catch((reason: unknown) => {
              console.error('[settings] could not reset the page text choice', reason)
              onError('The choice could not be reset.')
            })
            .finally(() => {
              setBusy(false)
            })
        }}
      >
        Ask again
      </Button>
    </div>
  )
}

/**
 * Tab lists (P3-4, D-152): shown only after the user chose "Don't ask again" when organizing
 * tabs with this remote provider, with "Ask again".
 */
function TabListSection({
  provider,
  onError,
}: {
  readonly provider: ProviderView
  readonly onError: (message: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex items-center gap-3">
      <p data-testid="ai-provider-tab-lists" className="flex-1 text-[12px] text-text-muted">
        Tab titles and addresses are sent to {provider.name} without asking when you organize tabs
        or attach “My open tabs” in the chat (you chose “Don’t ask again”).
      </p>
      <Button
        data-testid="ai-provider-tab-lists-reset"
        className="h-7 px-2.5 text-[12px]"
        disabled={busy}
        onClick={() => {
          if (bridge === undefined) return
          setBusy(true)
          onError(null)
          bridge.ai
            .askBeforeTabLists(provider.id)
            .catch((reason: unknown) => {
              console.error('[settings] could not reset the tab list choice', reason)
              onError('The choice could not be reset.')
            })
            .finally(() => {
              setBusy(false)
            })
        }}
      >
        Ask again
      </Button>
    </div>
  )
}
