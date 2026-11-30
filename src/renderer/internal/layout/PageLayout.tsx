import type { ReactNode } from 'react'
import { DainamoMark } from '../../ui/brand/DainamoMark'
import { cx } from '../../ui/cx'

interface PageLayoutProps {
  readonly title: string
  /** Controls in the header, right of the title (search, page actions). */
  readonly actions?: ReactNode
  readonly children: ReactNode
  /** A wider column, for pages with their own navigation (settings). */
  readonly wide?: boolean
}

/**
 * The frame of every internal page: a sticky header with the mark and the page title, and a
 * centred content column.
 */
export function PageLayout({ title, actions, children, wide = false }: PageLayoutProps) {
  const width = wide ? 'max-w-5xl' : 'max-w-3xl'
  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-10 border-b border-border bg-surface-1/95 backdrop-blur-sm">
        <div className={cx('mx-auto flex h-14 items-center gap-3 px-6', width)}>
          <DainamoMark size={20} className="shrink-0" />
          <h1 className="shrink-0 text-[15px] font-semibold tracking-tight text-text">{title}</h1>
          {actions !== undefined && (
            <div className="ml-auto flex min-w-0 items-center gap-2">{actions}</div>
          )}
        </div>
      </header>
      <main className={cx('mx-auto px-6 pt-4 pb-16', width)}>{children}</main>
    </div>
  )
}
