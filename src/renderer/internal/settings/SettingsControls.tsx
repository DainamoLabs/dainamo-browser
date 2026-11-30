import { useId, type ReactNode } from 'react'
import { cx } from '../../ui/cx'

/** One section of the settings page: a heading, an optional intro, and a card of rows. */
export function SettingsSection({
  id,
  title,
  description,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly description?: ReactNode
  readonly children: ReactNode
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} data-testid={`settings-section-${id}`}>
      <h2 id={headingId} className="text-[17px] font-semibold tracking-tight text-text">
        {title}
      </h2>
      {description !== undefined && (
        <p className="mt-1 text-[13px] text-text-muted">{description}</p>
      )}
      <div className="mt-4 flex flex-col gap-4">{children}</div>
    </section>
  )
}

/** A bordered group of setting rows. */
export function SettingsCard({
  title,
  badge,
  children,
  divided = true,
  className,
  'data-testid': testId,
}: {
  readonly title?: ReactNode
  readonly badge?: ReactNode
  readonly children: ReactNode
  /** Hairlines between the children (rows); off when the children lay themselves out. */
  readonly divided?: boolean
  readonly className?: string
  readonly 'data-testid'?: string
}) {
  return (
    <div
      data-testid={testId}
      className={cx('rounded-xl border border-border bg-surface-2/60 px-4 py-3.5', className)}
    >
      {title !== undefined && (
        <div className="mb-3 flex items-center gap-2">
          <h3 className="text-[13px] font-semibold text-text">{title}</h3>
          {badge}
        </div>
      )}
      {divided ? <div className="flex flex-col divide-y divide-border">{children}</div> : children}
    </div>
  )
}

/** A radio option with a label and a description; part of a `role="radiogroup"`. */
export function RadioRow({
  name,
  value,
  checked,
  disabled = false,
  label,
  description,
  onSelect,
  children,
  'data-testid': testId,
}: {
  readonly name: string
  readonly value: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly label: ReactNode
  readonly description?: ReactNode
  readonly onSelect: () => void
  readonly children?: ReactNode
  readonly 'data-testid'?: string
}) {
  const inputId = useId()
  const descriptionId = useId()
  return (
    <div className="py-2.5 first:pt-0 last:pb-0">
      <div className={cx('flex items-start gap-3', disabled && 'opacity-60')}>
        <input
          id={inputId}
          type="radio"
          name={name}
          value={value}
          checked={checked}
          disabled={disabled}
          data-testid={testId}
          aria-describedby={description === undefined ? undefined : descriptionId}
          className="mt-0.5 size-4 shrink-0 accent-accent"
          onChange={() => {
            onSelect()
          }}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <label htmlFor={inputId} className="text-[13px] text-text">
            {label}
          </label>
          {description !== undefined && (
            <span id={descriptionId} className="text-[12px] text-text-subtle">
              {description}
            </span>
          )}
        </div>
      </div>
      {children}
    </div>
  )
}

/** A short status line under a control: `error` is announced, `info` is polite. */
export function StatusLine({
  kind,
  children,
  'data-testid': testId,
}: {
  readonly kind: 'error' | 'info'
  readonly children: ReactNode
  readonly 'data-testid'?: string
}) {
  return (
    <p
      role={kind === 'error' ? 'alert' : 'status'}
      data-testid={testId}
      className={cx('mt-2 text-[12px]', kind === 'error' ? 'text-danger' : 'text-text-muted')}
    >
      {children}
    </p>
  )
}
