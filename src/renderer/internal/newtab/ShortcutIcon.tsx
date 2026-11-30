import { useState } from 'react'
import { Globe } from 'lucide-react'
import { cx } from '../../ui/cx'
import { initialOf, TINT_CLASSES, tintIndexOf } from '../components/page-initial'

/**
 * A shortcut's icon: the favicon the store has for its page (`/_favicon`, same-origin, D-019),
 * or a letter tile with a tint chosen by host. Nothing is fetched from the internet here.
 */
export function ShortcutIcon({ url }: { readonly url: string }) {
  const [failed, setFailed] = useState(false)
  if (!failed) {
    return (
      <span className="flex size-10 items-center justify-center rounded-lg bg-surface-3/80">
        <img
          src={`/_favicon?url=${encodeURIComponent(url)}`}
          width={24}
          height={24}
          alt=""
          draggable={false}
          data-testid="shortcut-favicon"
          className="size-6 object-contain"
          onError={() => {
            setFailed(true)
          }}
        />
      </span>
    )
  }
  const letter = initialOf(url)
  return (
    <span
      aria-hidden="true"
      data-testid="shortcut-letter"
      className={cx(
        'flex size-10 items-center justify-center rounded-lg text-[17px] font-semibold',
        TINT_CLASSES[tintIndexOf(url)],
      )}
    >
      {letter ?? <Globe size={20} strokeWidth={1.75} />}
    </span>
  )
}
