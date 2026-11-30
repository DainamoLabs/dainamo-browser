import {
  ArrowLeft,
  CircleAlert,
  CircleSlash,
  RotateCw,
  SearchX,
  ShieldAlert,
  WifiOff,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { TabId, TabLoadError } from '@shared/ipc/contract'
import { describeLoadError, type LoadErrorKind } from '@shared/url/load-error'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { goBack, reloadTab } from '../state/tab-actions'
import { hostOf } from '@shared/url/address-text'

interface ErrorPanelProps {
  readonly tabId: TabId
  readonly error: TabLoadError
  readonly canGoBack: boolean
}

const ICONS: Readonly<Record<LoadErrorKind, LucideIcon>> = {
  offline: WifiOff,
  certificate: ShieldAlert,
  tls: ShieldAlert,
  'not-found': SearchX,
  blocked: CircleSlash,
  unreachable: CircleAlert,
  other: CircleAlert,
}

/**
 * Shown in place of the web view (which the main process hides) when the main-frame load
 * failed. Certificate errors deliberately offer no way to proceed (docs/security.md, "TLS").
 */
export function ErrorPanel({ tabId, error, canGoBack }: ErrorPanelProps) {
  const info = describeLoadError(error.code, hostOf(error.url))
  const Icon = ICONS[info.kind]

  return (
    <div
      data-testid="error-panel"
      data-error-kind={info.kind}
      role="alert"
      className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <Icon
        size={32}
        strokeWidth={1.5}
        aria-hidden="true"
        className={cx(info.kind === 'certificate' ? 'text-danger' : 'text-text-subtle')}
      />
      <div className="flex max-w-md flex-col gap-1.5">
        <h1 data-testid="error-title" className="text-[15px] font-medium text-text">
          {info.title}
        </h1>
        <p className="text-[13px] break-words text-text-muted">{info.detail}</p>
        <p className="font-mono text-[11px] text-text-subtle">ERR {error.code}</p>
      </div>
      <div className="flex gap-2">
        {canGoBack && (
          <Button
            data-testid="error-back"
            onClick={() => {
              goBack(tabId)
            }}
          >
            <ArrowLeft size={14} strokeWidth={2} aria-hidden="true" />
            Go back
          </Button>
        )}
        <Button
          variant="primary"
          data-testid="error-retry"
          onClick={() => {
            reloadTab(tabId)
          }}
        >
          <RotateCw size={14} strokeWidth={2} aria-hidden="true" />
          Try again
        </Button>
      </div>
    </div>
  )
}
