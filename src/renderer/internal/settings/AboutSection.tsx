import { useEffect, useId, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { AppInfo } from '@shared/ipc/contract'
import { PROJECT_LICENSE, PROJECT_URL } from '@shared/project'
import { Button } from '../../ui/components/Button'
import { DainamoMark } from '../../ui/brand/DainamoMark'
import { bridge } from '../bridge'
import { dispositionOf, openLink } from '../open-link'
// The license ships inside the bundle (read at build time), so nothing is fetched to show it.
import licenseText from '../../../../LICENSE?raw'
import { SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

/** Name, versions, license and project link. Nothing here is fetched from the network. */
export function AboutSection() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [failed, setFailed] = useState(false)
  const [licenseOpen, setLicenseOpen] = useState(false)

  useEffect(() => {
    if (bridge === undefined) return
    let active = true
    bridge.app
      .getInfo()
      .then((value) => {
        if (active) setInfo(value)
      })
      .catch((error: unknown) => {
        console.error('[settings] app info unavailable', error)
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <SettingsSection id="about" title="About">
      <SettingsCard divided={false}>
        <div className="flex items-center gap-3">
          <DainamoMark size={36} className="shrink-0" />
          <div className="flex flex-col">
            <span className="text-[15px] font-semibold text-text" data-testid="about-name">
              Dainamo Browser
            </span>
            <span className="text-[12px] text-text-muted" data-testid="about-version">
              {info === null ? '…' : `Version ${info.version}`}
            </span>
          </div>
        </div>
        <dl
          data-testid="about-versions"
          className="mt-4 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-[12px]"
        >
          <dt className="text-text-subtle">Electron</dt>
          <dd className="font-mono text-text-muted" data-testid="about-electron">
            {info?.versions.electron ?? '…'}
          </dd>
          <dt className="text-text-subtle">Chromium</dt>
          <dd className="font-mono text-text-muted" data-testid="about-chromium">
            {info?.versions.chrome ?? '…'}
          </dd>
          <dt className="text-text-subtle">Node.js</dt>
          <dd className="font-mono text-text-muted" data-testid="about-node">
            {info?.versions.node ?? '…'}
          </dd>
        </dl>
        {failed && <StatusLine kind="error">Version information is unavailable.</StatusLine>}
      </SettingsCard>
      <SettingsCard>
        <div className="flex items-center gap-3 py-3 first:pt-0">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[13px] text-text">{PROJECT_LICENSE}</span>
            <span className="text-[12px] text-text-subtle">
              Open source. © Dainamo Labs and contributors
            </span>
          </div>
          <Button
            data-testid="about-license-open"
            onClick={() => {
              setLicenseOpen(true)
            }}
          >
            View license
          </Button>
        </div>
        <div className="flex items-center gap-3 py-3 last:pb-0">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[13px] text-text">Project</span>
            <span className="truncate text-[12px] text-text-subtle" data-testid="about-project-url">
              {PROJECT_URL}
            </span>
          </div>
          <Button
            data-testid="about-project-open"
            onClick={(event) => {
              // Settings stays open: the project opens in a new tab.
              const disposition = dispositionOf(event)
              openLink(PROJECT_URL, disposition === 'current' ? 'new-tab' : disposition)
            }}
          >
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
            Open
          </Button>
        </div>
      </SettingsCard>
      <LicenseDialog
        open={licenseOpen}
        onClose={() => {
          setLicenseOpen(false)
        }}
      />
    </SettingsSection>
  )
}

function LicenseDialog({
  open,
  onClose,
}: {
  readonly open: boolean
  readonly onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null) return
    if (open && !dialog.open) dialog.showModal()
    else if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      data-testid="about-license"
      aria-labelledby={titleId}
      className="m-auto w-[560px] max-w-[calc(100vw-32px)] rounded-xl border border-border-strong bg-surface-2 p-5 text-text shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop:bg-black/50"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <h2 id={titleId} className="text-[15px] font-semibold">
        {PROJECT_LICENSE}
      </h2>
      <pre
        data-testid="about-license-text"
        className="mt-3 max-h-[60vh] overflow-auto rounded-lg border border-border bg-surface-1 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-text-muted"
      >
        {licenseText}
      </pre>
      <div className="mt-4 flex justify-end">
        <Button onClick={onClose}>Close</Button>
      </div>
    </dialog>
  )
}
