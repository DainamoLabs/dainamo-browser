import { useId, useState } from 'react'
import { QUERY_PLACEHOLDER, SEARCH_ENGINE_IDS, SEARCH_ENGINES } from '@shared/search-engines'
import type { SearchEngineSetting, Settings } from '@shared/settings/schema'
import { Button } from '../../ui/components/Button'
import {
  customEngineProblem,
  MAX_ENGINE_NAME_LENGTH,
  MAX_SEARCH_TEMPLATE_LENGTH,
} from './custom-engine'
import { RadioRow, SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

interface SearchEngineSectionProps {
  readonly engine: SearchEngineSetting
  readonly onChange: (engine: Settings['search.engine']) => Promise<void>
}

const hostOf = (template: string) => new URL(template.replace(QUERY_PLACEHOLDER, '')).host

/** Address-bar searches: a preset engine or a custom URL template. */
export function SearchEngineSection({ engine, onChange }: SearchEngineSectionProps) {
  const radioName = useId()
  const nameId = useId()
  const templateId = useId()
  const [customOpen, setCustomOpen] = useState(engine.kind === 'custom')
  const [name, setName] = useState(engine.kind === 'custom' ? engine.name : '')
  const [template, setTemplate] = useState(engine.kind === 'custom' ? engine.template : '')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  /** The form holds typing that is not saved: syncs never discard or hide it. */
  const [dirty, setDirty] = useState(false)

  // An engine chosen elsewhere (another settings page or window), or main's value after it
  // refused a save, shows here too: adjust the form while rendering when the stored engine
  // changes, rather than in an effect. An unsaved draft stays open and untouched.
  const storedKey =
    engine.kind === 'custom' ? `custom\n${engine.name}\n${engine.template}` : engine.id
  const [syncedKey, setSyncedKey] = useState(storedKey)
  if (syncedKey !== storedKey) {
    setSyncedKey(storedKey)
    if (engine.kind === 'custom') {
      setCustomOpen(true)
      if (!dirty) {
        setName(engine.name)
        setTemplate(engine.template)
      }
    } else if (!dirty) {
      setCustomOpen(false)
    }
  }

  const choosePreset = (id: (typeof SEARCH_ENGINE_IDS)[number]) => {
    setCustomOpen(false)
    setDirty(false)
    setError(null)
    setSaved(false)
    onChange({ kind: 'preset', id }).catch((cause: unknown) => {
      console.error('[settings] saving the search engine failed', cause)
      setError('The search engine could not be changed.')
    })
  }

  const saveCustom = () => {
    setSaved(false)
    const problem = customEngineProblem(name, template.trim())
    if (problem !== null) {
      setError(problem)
      return
    }
    setError(null)
    onChange({ kind: 'custom', name: name.trim(), template: template.trim() })
      .then(() => {
        setSaved(true)
        setDirty(false)
      })
      .catch((cause: unknown) => {
        console.error('[settings] saving the custom search engine failed', cause)
        // Main validates too; it only refuses what the page would have caught.
        setError('That search engine could not be saved. Check its address.')
      })
  }

  const customActive = engine.kind === 'custom'
  /** Until a custom engine is saved, the preset in use keeps working, and says so. */
  const presetInUse = engine.kind === 'preset' ? engine.id : null

  return (
    <SettingsSection
      id="search"
      title="Search engine"
      description="Used when you search from the address bar or the new-tab page."
    >
      <SettingsCard divided={false}>
        <div
          role="radiogroup"
          aria-label="Search engine"
          className="flex flex-col divide-y divide-border"
        >
          {SEARCH_ENGINE_IDS.map((id) => {
            const preset = SEARCH_ENGINES[id]
            return (
              <RadioRow
                key={id}
                name={radioName}
                value={id}
                data-testid={`search-engine-${id}`}
                checked={!customOpen && engine.kind === 'preset' && engine.id === id}
                label={preset.name}
                description={
                  customOpen && presetInUse === id
                    ? `${hostOf(preset.template)} · In use until a custom engine is saved`
                    : hostOf(preset.template)
                }
                onSelect={() => {
                  choosePreset(id)
                }}
              />
            )
          })}
          <RadioRow
            name={radioName}
            value="custom"
            data-testid="search-engine-custom"
            checked={customOpen}
            label="Custom"
            description={
              customActive
                ? `In use: ${engine.name}${dirty ? ' · Changes not saved' : ''}`
                : customOpen
                  ? 'Not saved yet'
                  : 'Any search engine, by its address'
            }
            onSelect={() => {
              setCustomOpen(true)
              setError(null)
              setSaved(false)
            }}
          >
            {customOpen && (
              <form
                data-testid="custom-engine-form"
                className="mt-3 ml-7 flex flex-col gap-2.5"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault()
                  saveCustom()
                }}
              >
                <div className="flex flex-col gap-1">
                  <label htmlFor={nameId} className="text-[12px] text-text-muted">
                    Name
                  </label>
                  <input
                    id={nameId}
                    data-testid="custom-engine-name"
                    value={name}
                    maxLength={MAX_ENGINE_NAME_LENGTH}
                    placeholder="Kagi"
                    spellCheck={false}
                    autoComplete="off"
                    className="h-8 rounded-md border border-border bg-surface-3 px-2.5 text-[13px] text-text outline-none placeholder:text-text-subtle focus:border-accent/50"
                    onChange={(event) => {
                      setName(event.target.value)
                      setDirty(true)
                      setSaved(false)
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={templateId} className="text-[12px] text-text-muted">
                    Search address, with {QUERY_PLACEHOLDER} in place of the search terms
                  </label>
                  <input
                    id={templateId}
                    data-testid="custom-engine-template"
                    value={template}
                    maxLength={MAX_SEARCH_TEMPLATE_LENGTH}
                    placeholder="https://kagi.com/search?q=%s"
                    spellCheck={false}
                    autoComplete="off"
                    className="h-8 rounded-md border border-border bg-surface-3 px-2.5 font-mono text-[12px] text-text outline-none placeholder:text-text-subtle focus:border-accent/50"
                    onChange={(event) => {
                      setTemplate(event.target.value)
                      setDirty(true)
                      setSaved(false)
                    }}
                  />
                </div>
                <div className="flex items-center gap-3">
                  <Button type="submit" variant="primary" data-testid="custom-engine-save">
                    Use this search engine
                  </Button>
                  {saved && error === null && (
                    <span role="status" className="text-[12px] text-success">
                      Saved
                    </span>
                  )}
                </div>
              </form>
            )}
          </RadioRow>
        </div>
        {error !== null && (
          <StatusLine kind="error" data-testid="search-engine-error">
            {error}
          </StatusLine>
        )}
      </SettingsCard>
    </SettingsSection>
  )
}
