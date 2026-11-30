import type { ExternalRequest } from '@shared/ipc/contract'

/** What the external-app prompt says will open: the app's name, else "a mailto: link". */
export function externalTargetLabel(request: Pick<ExternalRequest, 'scheme' | 'appName'>): string {
  const app = request.appName?.trim() ?? ''
  if (app !== '') return app
  const scheme = request.scheme.trim().replace(/:+$/, '')
  return scheme === '' ? 'a link in another app' : `a ${scheme}: link`
}
