/** An origin split for display: the host can then be cut from the left, never its end. */
export interface OriginParts {
  /** `https://`, or '' when the text is not a URL origin. */
  readonly scheme: string
  /** The host (IPv6 in brackets), or the whole text when it is not a URL origin. */
  readonly host: string
  /** `:8080`, or ''. */
  readonly port: string
}

/** Splits `https://host:port` into its parts; anything else is all host. */
export function originParts(origin: string): OriginParts {
  const match = /^([a-z][a-z0-9+.-]*:\/\/)(\[[^\]]*\]|[^/:]*)(:\d+)?\/?$/i.exec(origin)
  if (match === null) return { scheme: '', host: origin, port: '' }
  const [, scheme = '', host = '', port = ''] = match
  return { scheme, host, port }
}
