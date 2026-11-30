import type { ReactNode } from 'react'
import { DainamoMark } from '../../ui/brand/DainamoMark'

interface PageLayoutProps {
  readonly title: string
  /** Controls in the header, right of the title (search, page actions). */
  readonly actions?: ReactNode
  readonly children: ReactNode
}

/**
 * The frame of every internal page: a sticky header with the mark and the page title, and a
 * centred content column.
 */
export function PageLayout({ title, actions, children }: PageLayoutProps) {
  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-10 border-b border-border bg-surface-1/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-6">
          <DainamoMark size={20} className="shrink-0" />
          <h1 className="shrink-0 text-[15px] font-semibold tracking-tight text-text">{title}</h1>
          {actions !== undefined && (
            <div className="ml-auto flex min-w-0 items-center gap-2">{actions}</div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 pt-4 pb-16">{children}</main>
    </div>
  )
}
