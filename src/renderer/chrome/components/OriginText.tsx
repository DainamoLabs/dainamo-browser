import { originParts } from './origin-parts'

/**
 * An untrusted origin as plain text in a prompt. When space runs out the host is cut from
 * the left (as in the address bar), so its registrable end stays visible: a host like
 * `accounts.google.com.….evil.example` shows `…evil.example`, never `accounts.google.com…`.
 * The scheme and port never shrink.
 */
export function OriginText({
  origin,
  testId,
}: {
  readonly origin: string
  readonly testId?: string
}) {
  const { scheme, host, port } = originParts(origin)
  return (
    <span
      data-testid={testId}
      title={origin}
      className="flex min-w-0 shrink items-baseline font-medium whitespace-pre text-text"
    >
      {scheme !== '' && <span className="shrink-0">{scheme}</span>}
      <span data-origin-host="" dir="rtl" className="min-w-0 shrink overflow-hidden text-ellipsis">
        <bdi dir="ltr">{host}</bdi>
      </span>
      {port !== '' && <span className="shrink-0">{port}</span>}
    </span>
  )
}
