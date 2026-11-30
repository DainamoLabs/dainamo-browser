import type { ComponentProps, ReactNode } from 'react'
import { cx } from '../cx'

export interface IconButtonProps extends Omit<
  ComponentProps<'button'>,
  'aria-label' | 'title' | 'children'
> {
  /** Accessible name; also the tooltip unless `tooltip` is given. */
  readonly label: string
  readonly tooltip?: string
  /** The icon, 16px. */
  readonly children: ReactNode
}

/** A compact, borderless 28px button holding a single icon (toolbar controls). */
export function IconButton({
  label,
  tooltip,
  type = 'button',
  className,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={tooltip ?? label}
      className={cx(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted',
        'transition-colors duration-100 hover:bg-surface-3 hover:text-text active:bg-border-strong',
        'disabled:pointer-events-none disabled:text-text-subtle disabled:opacity-60',
        className,
      )}
      {...rest}
    />
  )
}
