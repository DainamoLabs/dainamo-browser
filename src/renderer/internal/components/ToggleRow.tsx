import { useId, type ReactNode } from 'react'
import { Switch } from '../../ui/components/Switch'

/** A labelled on/off setting with a description, and optional controls below it. */
export function ToggleRow({
  testId,
  label,
  description,
  checked,
  disabled = false,
  onChange,
  children,
}: {
  readonly testId: string
  readonly label: ReactNode
  readonly description: ReactNode
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (value: boolean) => void
  readonly children?: ReactNode
}) {
  const labelId = useId()
  const descriptionId = useId()
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={labelId} className="text-[13px] text-text">
            {label}
          </span>
          <span id={descriptionId} className="text-[12px] text-text-subtle">
            {description}
          </span>
        </div>
        <Switch
          data-testid={testId}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
        />
      </div>
      {children}
    </div>
  )
}
