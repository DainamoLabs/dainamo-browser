import type { ComponentProps } from 'react'
import { cx } from '../cx'

export interface SwitchProps extends Omit<
  ComponentProps<'button'>,
  'role' | 'aria-checked' | 'onChange' | 'children'
> {
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}

/** An on/off toggle (`role="switch"`). Label it with `aria-label` or `aria-labelledby`. */
export function Switch({ checked, onChange, className, type = 'button', ...rest }: SwitchProps) {
  return (
    <button
      type={type}
      role="switch"
      aria-checked={checked}
      className={cx(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-100',
        'disabled:pointer-events-none disabled:opacity-50',
        checked ? 'border-accent bg-accent' : 'border-border-strong bg-surface-3',
        className,
      )}
      onClick={() => {
        onChange(!checked)
      }}
      {...rest}
    >
      <span
        aria-hidden="true"
        className={cx(
          'size-3.5 rounded-full transition-transform duration-100',
          checked ? 'translate-x-[18px] bg-accent-contrast' : 'translate-x-[2px] bg-text-muted',
        )}
      />
    </button>
  )
}
