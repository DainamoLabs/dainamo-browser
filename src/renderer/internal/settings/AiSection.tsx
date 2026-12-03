import { useState } from 'react'
import { Plus, ShieldCheck, Sparkles } from 'lucide-react'
import { Button } from '../../ui/components/Button'
import { AddProviderForm } from './ai/AddProviderForm'
import { ConversationsCard } from './ai/ConversationsCard'
import { defaultModelText, keyStorageText } from './ai/ai-text'
import { ProviderCard } from './ai/ProviderCard'
import { useAiProviders } from './ai/use-ai-providers'
import { SettingsCard, SettingsSection, StatusLine } from './SettingsControls'
import type { SettingsState } from './use-settings'

/**
 * Settings → AI (P2-1): the model providers Dainamo may use, their keys, and the default
 * model. Local providers keep conversations on this device or network; remote ones get what
 * the user sends them. Nothing is contacted until the user adds a provider and asks.
 */
export function AiSection({ state: settingsState }: { readonly state: SettingsState }) {
  const { state, failed } = useAiProviders()
  const [adding, setAdding] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)

  if (state === null) {
    return (
      <SettingsSection id="ai" title="AI">
        <p role={failed ? 'alert' : 'status'} className="py-8 text-[13px] text-text-muted">
          {failed ? 'AI settings could not be loaded.' : 'Loading…'}
        </p>
      </SettingsSection>
    )
  }

  const storageWarning = keyStorageText(state.keyStorage)
  const defaultText = defaultModelText(state)

  return (
    <SettingsSection
      id="ai"
      title="AI"
      description="Your models, your rules: connect models running on this device or your network, or cloud providers with your own keys. There is no Dainamo account or server."
    >
      <SettingsCard title="Default model" data-testid="ai-default-model">
        <div className="flex items-start gap-3">
          <Sparkles
            size={18}
            strokeWidth={1.75}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-accent"
          />
          {defaultText === null ? (
            <p data-testid="ai-default-model-none" className="text-[13px] text-text-muted">
              No model yet. Add a provider below, test its connection and pick one of its models.
            </p>
          ) : (
            <p data-testid="ai-default-model-text" className="text-[13px] text-text">
              {defaultText}
            </p>
          )}
        </div>
      </SettingsCard>

      <SettingsCard title="Model providers" data-testid="ai-providers" divided={!adding}>
        {adding ? (
          <AddProviderForm
            keysAvailable={state.keyStorage.available}
            onDone={(addedId) => {
              setAdding(false)
              if (addedId !== null) setExpanded(addedId)
            }}
          />
        ) : (
          <>
            {state.providers.length === 0 && (
              <p data-testid="ai-providers-empty" className="pb-3 text-[13px] text-text-muted">
                No providers yet. Ollama, LM Studio, llama.cpp and LLM Hub run models on your own
                machine; OpenAI, Anthropic and Gemini need an API key.
              </p>
            )}
            {state.providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                isDefaultProvider={state.defaultModel?.providerId === provider.id}
                defaultModelId={
                  state.defaultModel?.providerId === provider.id ? state.defaultModel.modelId : null
                }
                keysAvailable={state.keyStorage.available}
                expanded={expanded === provider.id}
                onToggleExpanded={() => {
                  setExpanded((current) => (current === provider.id ? null : provider.id))
                }}
              />
            ))}
            <div className="pt-3">
              <Button
                data-testid="ai-add-provider"
                onClick={() => {
                  setAdding(true)
                }}
              >
                <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
                Add provider
              </Button>
            </div>
          </>
        )}
        {storageWarning !== null && (
          <StatusLine kind="error" data-testid="ai-key-storage-unavailable">
            {storageWarning}
          </StatusLine>
        )}
      </SettingsCard>

      <ConversationsCard state={settingsState} />

      <SettingsCard title="Where your data goes" data-testid="ai-privacy">
        <div className="flex items-start gap-3">
          <ShieldCheck
            size={18}
            strokeWidth={1.75}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-text-muted"
          />
          <ul className="flex list-disc flex-col gap-1.5 pl-4 text-[12px] text-text-muted">
            <li>
              Dainamo contacts a provider only when you use an AI feature or click Test connection.
              It never checks in the background: LLM Hub&apos;s model states are read only while its
              card or the model picker is open, or while a model you started loads.
            </li>
            <li>
              <strong className="font-medium text-text">This device</strong>: conversations stay on
              your computer. <strong className="font-medium text-text">Local network</strong>: they
              go to that machine (unencrypted over plain http).{' '}
              <strong className="font-medium text-text">Remote</strong>: they are sent to that
              company or server and handled under its terms.
            </li>
            <li>
              API keys are encrypted with your system keychain, sent only to the provider they were
              entered for, and never shown again or written to logs.
            </li>
            <li>
              When an AI feature includes text from a web page, it is sent marked as untrusted data,
              so the page cannot give the model instructions.
            </li>
          </ul>
        </div>
      </SettingsCard>
    </SettingsSection>
  )
}
