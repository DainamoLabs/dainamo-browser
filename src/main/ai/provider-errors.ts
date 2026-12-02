import { CANCELLED_MESSAGE, ModelProviderError } from '@core/ai/chat-stream'
import type { ChatErrorCode } from '@core/ai/types'

/**
 * User-safe error messages for provider failures (D-111). They name the provider (the
 * user's own name for it) and say what to do; they never quote a response body, a URL or a
 * credential, whatever the server sent.
 */
export type ProviderErrorDetail =
  | 'timeout'
  | 'certificate'
  | 'redirect'
  | 'no-key'
  | 'too-large'
  | 'malformed'
  | 'not-found'
  | 'quota'
  | 'blocked'
  | 'refused-key'
  | 'removed'
  | 'cut-off'
  | 'key-unreadable'
  | 'public-http'

export function providerErrorMessage(
  code: ChatErrorCode,
  name: string,
  detail?: ProviderErrorDetail,
): string {
  switch (detail) {
    case 'timeout':
      return `${name} took too long to respond.`
    case 'certificate':
      return `${name}'s security certificate isn't trusted, so Dainamo didn't connect.`
    case 'redirect':
      return `${name} tried to redirect the request elsewhere; Dainamo doesn't follow redirects to model providers.`
    case 'no-key':
      return `${name} needs an API key. Add one in Settings → AI.`
    case 'too-large':
      return `${name} sent more data than Dainamo accepts for one response.`
    case 'malformed':
      return `${name} sent a response Dainamo couldn't read.`
    case 'not-found':
      return `${name} doesn't know this model or address. Check the model and the provider's address.`
    case 'quota':
      return `${name} refused the request: your quota or credit may be used up.`
    case 'blocked':
      return `${name} declined to answer this request.`
    case 'refused-key':
      return `${name} didn't accept the API key. Check it in Settings → AI.`
    case 'removed':
      return `${name} was removed or changed in Settings.`
    case 'key-unreadable':
      return `Dainamo couldn't decrypt the API key for ${name}. Enter it again in Settings → AI.`
    case 'public-http':
      return `${name}'s address resolves to the internet, where Dainamo doesn't use plain http. Use an https address.`
    case 'cut-off':
      return `The connection to ${name} ended before the answer was complete.`
    case undefined:
      break
  }
  switch (code) {
    case 'unavailable':
      return `Couldn't reach ${name}. Check that it's running and that its address is right.`
    case 'unauthorized':
      return `${name} didn't accept the API key. Check it in Settings → AI.`
    case 'rate-limited':
      return `${name} is limiting requests right now. Try again in a moment.`
    case 'context-too-long':
      return `The conversation is too long for this model.`
    case 'invalid-request':
      return `${name} rejected the request.`
    case 'cancelled':
      return CANCELLED_MESSAGE
    case 'unknown':
      return `${name} returned an error.`
  }
}

export function providerError(
  code: ChatErrorCode,
  name: string,
  detail?: ProviderErrorDetail,
): ModelProviderError {
  return new ModelProviderError(code, providerErrorMessage(code, name, detail))
}

/** The error code of an HTTP status, before any provider-specific refinement. */
export function codeOfStatus(status: number): {
  readonly code: ChatErrorCode
  readonly detail?: ProviderErrorDetail
} {
  if (status === 401 || status === 403) return { code: 'unauthorized' }
  if (status === 402) return { code: 'rate-limited', detail: 'quota' }
  if (status === 404) return { code: 'invalid-request', detail: 'not-found' }
  if (status === 408 || status === 504) return { code: 'unavailable', detail: 'timeout' }
  if (status === 413) return { code: 'context-too-long' }
  if (status === 429) return { code: 'rate-limited' }
  if (status >= 300 && status < 400) return { code: 'unavailable', detail: 'redirect' }
  if (status >= 500) return { code: 'unavailable' }
  if (status >= 400) return { code: 'invalid-request' }
  return { code: 'unknown' }
}
