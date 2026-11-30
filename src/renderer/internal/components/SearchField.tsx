import { Search, X } from 'lucide-react'
import { cx } from '../../ui/cx'

interface SearchFieldProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly label: string
  readonly placeholder: string
  readonly 'data-testid'?: string
}

/** A compact search input with a clear button. */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  'data-testid': testId,
}: SearchFieldProps) {
  return (
    <div
      className={cx(
        'flex h-8 w-64 min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-2 px-2.5',
        'focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15',
      )}
    >
      <Search size={14} strokeWidth={2} aria-hidden="true" className="shrink-0 text-text-subtle" />
      <input
        type="search"
        data-testid={testId}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        maxLength={256}
        spellCheck={false}
        autoComplete="off"
        className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-text outline-none placeholder:text-text-subtle [&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => {
          onChange(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value !== '') {
            event.preventDefault()
            onChange('')
          }
        }}
      />
      {value !== '' && (
        <button
          type="button"
          aria-label="Clear search"
          className="flex size-5 shrink-0 items-center justify-center rounded text-text-subtle hover:text-text"
          onClick={() => {
            onChange('')
          }}
        >
          <X size={12} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
