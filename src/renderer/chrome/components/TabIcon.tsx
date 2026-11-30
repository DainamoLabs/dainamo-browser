import { useState } from 'react'
import { CircleAlert, Globe } from 'lucide-react'
import type { TabState } from '@shared/ipc/contract'
import { DainamoMark } from '../../ui/brand/DainamoMark'
import { isInternalPageUrl } from './tab-title'

interface TabIconProps {
  readonly tab: TabState
}

/** The 16px icon slot of a tab: crash, loading, Dainamo page, favicon or a generic globe. */
export function TabIcon({ tab }: TabIconProps) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
      <TabIconGlyph tab={tab} />
    </span>
  )
}

function TabIconGlyph({ tab }: TabIconProps) {
  if (tab.isCrashed) return <CircleAlert size={16} strokeWidth={1.75} className="text-danger" />
  if (tab.isLoading) {
    return (
      <span
        data-testid="tab-spinner"
        className="size-3.5 animate-spin rounded-full border-[1.5px] border-border-strong border-t-accent motion-reduce:animate-[spin_2s_linear_infinite]"
      />
    )
  }
  if (isInternalPageUrl(tab.url)) return <DainamoMark size={16} />
  if (tab.favicon?.startsWith('data:') === true) return <Favicon src={tab.favicon} />
  return <FallbackIcon />
}

function FallbackIcon() {
  return <Globe size={16} strokeWidth={1.75} className="text-text-subtle" />
}

/** A page favicon (a data: URL fetched by the main process); falls back if it can't decode. */
function Favicon({ src }: { readonly src: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (failedSrc === src) return <FallbackIcon />
  return (
    <img
      src={src}
      width={16}
      height={16}
      alt=""
      draggable={false}
      className="size-4 object-contain"
      onError={() => {
        setFailedSrc(src)
      }}
    />
  )
}
