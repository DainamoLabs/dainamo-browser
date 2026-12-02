import { useId, type ReactNode } from 'react'
import { Globe, Laptop, Network } from 'lucide-react'
import type { EndpointNetwork } from '@shared/ai-providers'
import { cx } from '../../../ui/cx'
import { NETWORK_LABELS } from './ai-text'

export const INPUT_CLASS =
  'h-8 w-full rounded-md border border-border bg-surface-3 px-2.5 text-[13px] text-text outline-none placeholder:text-text-subtle focus:border-accent/50 disabled:opacity-60'

const NETWORK_ICONS = { 'this-device': Laptop, 'local-network': Network, internet: Globe } as const

/** Where a provider runs: this device, the local network, or remote. */
export function NetworkBadge({ network }: { readonly network: EndpointNetwork }) {
  const Icon = NETWORK_ICONS[network]
  return (
    <span
      data-testid="ai-provider-network"
      data-network={network}
      className={cx(
        'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-[11px] font-medium',
        network === 'internet'
          ? 'border-accent/40 bg-accent/10 text-accent'
          : 'border-border bg-surface-3 text-text-muted',
      )}
    >
      <Icon size={11} strokeWidth={2} aria-hidden="true" />
      {NETWORK_LABELS[network]}
    </span>
  )
}

/** A labelled text field. */
export function Field({
  label,
  hint,
  children,
}: {
  readonly label: string
  readonly hint?: ReactNode
  readonly children: (id: string, hintId: string | undefined) => ReactNode
}) {
  const id = useId()
  const hintId = useId()
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] font-medium text-text-muted">
        {label}
      </label>
      {children(id, hint === undefined ? undefined : hintId)}
      {hint !== undefined && (
        <span id={hintId} className="text-[12px] text-text-subtle">
          {hint}
        </span>
      )}
    </div>
  )
}

/** A checkbox with a label, for confirmations. */
export function Confirm({
  checked,
  onChange,
  children,
  testId,
}: {
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  readonly children: ReactNode
  readonly testId: string
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        data-testid={testId}
        checked={checked}
        className="mt-0.5 size-4 shrink-0 accent-accent"
        onChange={(event) => {
          onChange(event.target.checked)
        }}
      />
      <label htmlFor={id} className="text-[12px] text-text-muted">
        {children}
      </label>
    </div>
  )
}
