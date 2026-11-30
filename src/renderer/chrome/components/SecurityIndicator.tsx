import { Globe, Lock, Search, TriangleAlert } from 'lucide-react'
import type { PageSecurity } from '@shared/url/page-security'
import { DainamoMark } from '../../ui/brand/DainamoMark'

/** The page's security, or `search` while the user edits (or the field is empty). */
export type AddressSecurity = PageSecurity | 'search'

interface SecurityIndicatorProps {
  readonly security: AddressSecurity
}

const LABELS: Readonly<Record<AddressSecurity, string | null>> = {
  secure: 'Connection is secure',
  insecure: 'Not secure',
  internal: 'Dainamo page',
  none: null,
  search: null,
}

/** The glyph at the left edge of the address bar. */
export function SecurityIndicator({ security }: SecurityIndicatorProps) {
  const label = LABELS[security]
  return (
    <span
      data-testid="security-indicator"
      data-security={security}
      className="flex shrink-0 items-center text-text-subtle"
      {...(label === null
        ? { 'aria-hidden': true }
        : { role: 'img', 'aria-label': label, title: label })}
    >
      <Glyph security={security} />
    </span>
  )
}

function Glyph({ security }: SecurityIndicatorProps) {
  switch (security) {
    case 'secure':
      return <Lock size={14} strokeWidth={2} />
    case 'insecure':
      return (
        <span className="flex h-5 items-center gap-1 rounded-md bg-surface-3 px-1.5 text-[12px] text-text-muted">
          <TriangleAlert size={12} strokeWidth={2} />
          Not secure
        </span>
      )
    case 'internal':
      return <DainamoMark size={14} />
    case 'none':
      return <Globe size={14} strokeWidth={2} />
    case 'search':
      return <Search size={14} strokeWidth={2} />
  }
}
