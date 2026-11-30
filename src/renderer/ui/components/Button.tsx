import type { ComponentProps } from 'react'
import { cx } from '../cx'

export type ButtonVariant = 'primary' | 'secondary' | 'danger'

export interface ButtonProps extends ComponentProps<'button'> {
  /**
   * `primary` for the main action of a surface, `danger` for a destructive one (after a
   * confirmation), `secondary` for everything else.
   */
  readonly variant?: ButtonVariant
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-contrast hover:bg-accent-hover',
  secondary: 'border border-border bg-surface-3 text-text hover:border-border-strong',
  danger: 'border border-danger/40 bg-danger/15 text-danger hover:bg-danger/25',
}

/** Standard text button. Icons passed as children are laid out with a small gap. */
export function Button({
  variant = 'secondary',
  type = 'button',
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-3.5',
        'text-[13px] font-medium whitespace-nowrap transition-colors duration-100',
        'disabled:pointer-events-none disabled:opacity-50',
        variantClasses[variant],
        className,
      )}
      {...rest}
    />
  )
}
