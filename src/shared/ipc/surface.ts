import type { InternalHost } from '../internal-url'

/**
 * Who is calling over IPC. Resolved by the main process from the sender's identity and
 * top-level frame URL; never taken from the renderer's word (docs/security.md, "IPC").
 */
export type Surface =
  | { readonly kind: 'chrome' }
  /** The address bar's suggestion dropdown (an overlay view showing browser UI rows, D2). */
  | { readonly kind: 'suggestions' }
  | { readonly kind: 'internal'; readonly host: InternalHost }

/** Which surfaces may use a channel. Omitted means denied. */
export interface SurfaceAccess {
  readonly chrome?: true
  readonly suggestions?: true
  readonly internal?: readonly InternalHost[]
}

export function isSurfaceAllowed(access: SurfaceAccess, surface: Surface): boolean {
  switch (surface.kind) {
    case 'chrome':
      return access.chrome === true
    case 'suggestions':
      return access.suggestions === true
    case 'internal':
      return access.internal?.includes(surface.host) ?? false
  }
}

export function describeSurface(surface: Surface): string {
  return surface.kind === 'internal' ? `internal:${surface.host}` : surface.kind
}
