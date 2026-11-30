import type { ComponentProps } from 'react'
import { cx } from '../cx'

/** Marks something that is visible but not built yet (AGENTS.md: no silent dead controls). */
export function WipBadge({ className, ...rest }: Omit<ComponentProps<'span'>, 'children'>) {
  return (
    <span
      className={cx(
        'inline-block rounded border border-border px-1.5 py-px align-middle text-[10px] font-medium tracking-wide text-text-subtle',
        className,
      )}
      {...rest}
    >
      WIP
    </span>
  )
}
