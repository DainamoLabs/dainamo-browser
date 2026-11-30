import { useState } from 'react'
import { Globe } from 'lucide-react'

/**
 * A page's stored favicon, served same-origin by `/_favicon?url=…` (D-019). Pages the store
 * has no icon for (a 404) get a letter tile, or a globe when the host doesn't start with one.
 */
export function PageIcon({ url }: { readonly url: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <FallbackIcon url={url} />
  return (
    <img
      src={`/_favicon?url=${encodeURIComponent(url)}`}
      width={16}
      height={16}
      alt=""
      draggable={false}
      className="size-4 shrink-0 object-contain"
      onError={() => {
        setFailed(true)
      }}
    />
  )
}

function FallbackIcon({ url }: { readonly url: string }) {
  const letter = initialOf(url)
  if (letter === null) {
    return (
      <Globe
        size={16}
        strokeWidth={1.75}
        aria-hidden="true"
        className="shrink-0 text-text-subtle"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      data-testid="page-icon-fallback"
      className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-surface-3 text-[10px] font-semibold text-text-muted"
    >
      {letter}
    </span>
  )
}

function initialOf(url: string): string | null {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return null
  }
  // IP addresses and hosts starting with a digit get the globe rather than a digit tile.
  const letter = /^\p{L}/u.exec(host.replace(/^www\./, ''))?.[0]
  return letter === undefined ? null : letter.toUpperCase()
}
