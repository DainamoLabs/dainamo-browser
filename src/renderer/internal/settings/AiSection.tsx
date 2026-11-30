import { Sparkles } from 'lucide-react'
import { WipBadge } from '../../ui/components/WipBadge'
import { SettingsCard, SettingsSection } from './SettingsControls'

/** A placeholder: AI providers and models arrive in Phase 2. No controls until then. */
export function AiSection() {
  return (
    <SettingsSection id="ai" title="AI">
      <SettingsCard data-testid="ai-placeholder">
        <div className="flex items-start gap-3">
          <Sparkles
            size={20}
            strokeWidth={1.75}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-accent"
          />
          <div className="flex flex-col gap-1.5 text-[13px] text-text-muted">
            <p className="flex items-center gap-2 font-medium text-text">
              Your models, your rules <WipBadge />
            </p>
            <p>
              Dainamo will work with the models you choose: local ones running on this device
              (Ollama, llama.cpp, LM Studio) or cloud providers with your own keys. Nothing is sent
              anywhere unless you set it up, and there is no Dainamo account.
            </p>
            <p>Model and provider settings arrive in a later version.</p>
          </div>
        </div>
      </SettingsCard>
    </SettingsSection>
  )
}
