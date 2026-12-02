import { useState, type SyntheticEvent } from 'react'
import {
  MAX_API_KEY_LENGTH,
  MAX_BASE_URL_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
  PROVIDER_KINDS,
  PROVIDER_PRESETS,
  type ProviderKind,
} from '@shared/ai-providers'
import { Button } from '../../../ui/components/Button'
import { cx } from '../../../ui/cx'
import { bridge } from '../../bridge'
import { StatusLine } from '../SettingsControls'
import { Confirm, Field, INPUT_CLASS, NetworkBadge } from './ai-controls'
import { ENDPOINT_PROBLEMS, endpointHint, SET_KEY_ERRORS } from './ai-text'

/**
 * Adding a provider: pick a kind (each with its preset address), name it, and for kinds
 * with an editable address, type one. Plain http on the local network needs a confirmation.
 * A key, if given, is sent to main once and never shown again. Nothing is contacted.
 */
export function AddProviderForm({
  keysAvailable,
  onDone,
}: {
  readonly keysAvailable: boolean
  readonly onDone: (addedId: string | null) => void
}) {
  const [kind, setKind] = useState<ProviderKind>('ollama')
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS.ollama.defaultBaseUrl)
  const [allowPrivateHttp, setAllowPrivateHttp] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const preset = PROVIDER_PRESETS[kind]
  const hint = preset.baseUrlEditable
    ? endpointHint(baseUrl, allowPrivateHttp)
    : { problem: null, network: 'internet' as const }
  const needsConfirmation =
    preset.baseUrlEditable && endpointHint(baseUrl, false).problem === 'needs-confirmation'

  const choose = (next: ProviderKind) => {
    setKind(next)
    setBaseUrl(PROVIDER_PRESETS[next].defaultBaseUrl)
    setAllowPrivateHttp(false)
    setError(null)
  }

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (bridge === undefined || busy) return
    setBusy(true)
    setError(null)
    try {
      const added = await bridge.ai.addProvider({
        kind,
        allowPrivateHttp,
        ...(name.trim() !== '' && { name: name.trim() }),
        ...(preset.baseUrlEditable && { baseUrl: baseUrl.trim() }),
      })
      if (added.outcome === 'invalid-url') {
        setError(ENDPOINT_PROBLEMS[added.reason])
        return
      }
      if (added.outcome === 'too-many') {
        setError('You have the most providers Dainamo keeps. Remove one first.')
        return
      }
      const key = apiKey.trim()
      setApiKey('')
      if (key !== '' && preset.apiKey !== 'none') {
        const saved = await bridge.ai.setKey(added.provider.id, key)
        if (saved.outcome !== 'saved') {
          setError(
            `The provider was added, but ${
              saved.outcome === 'unavailable'
                ? SET_KEY_ERRORS[saved.reason]
                : SET_KEY_ERRORS[saved.outcome]
            }`,
          )
          onDone(added.provider.id)
          return
        }
      }
      onDone(added.provider.id)
    } catch (reason) {
      console.error('[settings] adding a model provider failed', reason)
      setError('The provider could not be added.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      data-testid="ai-add-provider-form"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-[12px] font-medium text-text-muted">Kind</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {PROVIDER_KINDS.map((option) => {
            const optionPreset = PROVIDER_PRESETS[option]
            const checked = option === kind
            return (
              <label
                key={option}
                data-testid={`ai-kind-${option}`}
                className={cx(
                  'flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-3 py-2 transition-colors duration-100',
                  'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus-ring',
                  checked
                    ? 'border-accent/60 bg-accent/10'
                    : 'border-border bg-surface-3/60 hover:border-border-strong',
                )}
              >
                <input
                  type="radio"
                  name="ai-provider-kind"
                  value={option}
                  checked={checked}
                  className="sr-only"
                  onChange={() => {
                    choose(option)
                  }}
                />
                <span className="text-[13px] font-medium text-text">{optionPreset.label}</span>
                <span className="text-[11px] text-text-subtle">
                  {optionPreset.baseUrlEditable ? 'Local or self-hosted' : 'Cloud, needs a key'}
                </span>
              </label>
            )
          })}
        </div>
        <p className="text-[12px] text-text-subtle">{preset.description}</p>
      </fieldset>

      <Field label="Name">
        {(id) => (
          <input
            id={id}
            data-testid="ai-add-name"
            value={name}
            maxLength={MAX_PROVIDER_NAME_LENGTH}
            placeholder={preset.label}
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
            ) : (
              'The server’s base URL. Plain http is allowed for this device and, once confirmed, your local network.'
            )
          }
        >
          {(id, hintId) => (
            <div className="flex items-center gap-2">
              <input
                id={id}
                data-testid="ai-add-url"
                value={baseUrl}
                maxLength={MAX_BASE_URL_LENGTH}
                placeholder="http://127.0.0.1:11434"
                spellCheck={false}
                autoComplete="off"
                aria-describedby={hintId}
                aria-invalid={hint.problem !== null && hint.problem !== 'needs-confirmation'}
                className={cx(INPUT_CLASS, 'font-mono text-[12px]')}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  setError(null)
                }}
              />
              {hint.network !== null && <NetworkBadge network={hint.network} />}
            </div>
          )}
        </Field>
      ) : (
        <p className="text-[12px] text-text-muted">
          Address: <span className="font-mono">{preset.defaultBaseUrl}</span> (fixed, so your key is
          only ever sent to {preset.label}).
        </p>
      )}

      {needsConfirmation && (
        <Confirm
          testId="ai-add-confirm-http"
          checked={allowPrivateHttp}
          onChange={setAllowPrivateHttp}
        >
          This server is on my local network and uses plain http. I understand that conversations
          {preset.apiKey === 'none' ? '' : ' and the API key'} travel to it unencrypted, so other
          devices on the network could read them.
        </Confirm>
      )}

      {preset.apiKey !== 'none' && (
        <Field
          label={preset.apiKey === 'required' ? 'API key' : 'API key (optional)'}
          hint={
            keysAvailable
              ? 'Encrypted with your system keychain. It is never shown again, only whether one is saved.'
              : 'API keys cannot be saved on this system (no keyring).'
          }
        >
          {(id, hintId) => (
            <input
              id={id}
              data-testid="ai-add-key"
              type="password"
              value={apiKey}
              maxLength={MAX_API_KEY_LENGTH}
              disabled={!keysAvailable}
              spellCheck={false}
              autoComplete="off"
              aria-describedby={hintId}
              className={cx(INPUT_CLASS, 'font-mono text-[12px]')}
              onChange={(event) => {
                setApiKey(event.target.value)
              }}
            />
          )}
        </Field>
      )}

      {preset.baseUrlEditable || (
        <p className="text-[12px] text-text-muted">
          Messages you send with a {preset.label} model, and anything you attach to them, are sent
          to {preset.label} and handled under its terms and privacy policy.
        </p>
      )}

      {error !== null && (
        <StatusLine kind="error" data-testid="ai-add-error">
          {error}
        </StatusLine>
      )}

      <div className="flex justify-end gap-2">
        <Button
          data-testid="ai-add-cancel"
          onClick={() => {
            onDone(null)
          }}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          data-testid="ai-add-submit"
          disabled={busy || (needsConfirmation && !allowPrivateHttp)}
        >
          Add provider
        </Button>
      </div>
    </form>
  )
}
