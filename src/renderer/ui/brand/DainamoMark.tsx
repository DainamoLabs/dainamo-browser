import logoUrl from '../../../../resources/brand/dainamo-logo.svg'

interface DainamoMarkProps {
  readonly size: number
  readonly className?: string
}

/** The turbine-D mark (resources/brand/dainamo-logo.svg). Decorative unless labelled. */
export function DainamoMark({ size, className }: DainamoMarkProps) {
  return (
    <img src={logoUrl} width={size} height={size} alt="" draggable={false} className={className} />
  )
}
