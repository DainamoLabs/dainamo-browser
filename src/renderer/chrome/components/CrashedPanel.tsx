import { CircleAlert, RotateCw } from 'lucide-react'
import type { TabId } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { reloadTab } from '../state/tab-actions'

interface CrashedPanelProps {
  readonly tabId: TabId
}

/** Shown in place of the web view (which the main process hides) when a tab's renderer dies. */
export function CrashedPanel({ tabId }: CrashedPanelProps) {
  return (
    <div
      data-testid="crashed-panel"
      role="alert"
      className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <CircleAlert size={32} strokeWidth={1.5} className="text-text-subtle" aria-hidden="true" />
      <div className="flex max-w-sm flex-col gap-1.5">
        <h1 className="text-[15px] font-medium text-text">This page crashed</h1>
        <p className="text-[13px] text-text-muted">
          Something went wrong while displaying this page. Reload to try again.
        </p>
      </div>
      <Button
        variant="primary"
        data-testid="crashed-reload"
        onClick={() => {
          reloadTab(tabId)
        }}
      >
        <RotateCw size={14} strokeWidth={2} aria-hidden="true" />
        Reload
      </Button>
    </div>
  )
}
