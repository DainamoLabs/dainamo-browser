import type { TabOrganizerModel } from '@shared/ipc/contract'
import type { TabOrganizerFailure } from '@shared/tab-organizer'
import { failureCopy, type FailureCopy } from '../chat/chat-copy'

/** "1 tab" / "3 tabs". */
export function tabsText(count: number): string {
  return count === 1 ? '1 tab' : `${String(count)} tabs`
}

/** "1 group" / "3 groups". */
export function groupsText(count: number): string {
  return count === 1 ? '1 group' : `${String(count)} groups`
}

/** The remote confirmation's question (D-152): names the provider and what goes. */
export function confirmationText(tabCount: number, providerName: string): string {
  return `Send the titles and addresses of ${tabsText(tabCount)} to ${providerName}?`
}

/** Why a suggestion failed, in words (P3-4); the chat's words for the provider's failures. */
export function organizerFailureCopy(
  failure: TabOrganizerFailure,
  model: TabOrganizerModel | null,
): FailureCopy {
  const name = model?.modelName ?? 'The model'
  switch (failure) {
    case 'invalid-output':
      return {
        title: `${name} did not answer with groups Dainamo could read.`,
        hint: 'Nothing was changed. Try again, or choose another default model in Settings → AI.',
        settings: false,
      }
    case 'no-groups':
      return {
        title: `${name} did not suggest any groups for these tabs.`,
        hint: 'Nothing was changed.',
        settings: false,
      }
    case 'too-long':
      return {
        title: `${name}'s answer was too long to be a list of groups.`,
        hint: 'Nothing was changed. Try again, or choose another default model in Settings → AI.',
        settings: false,
      }
    case 'busy':
      return {
        title: 'Other windows are organizing their tabs right now.',
        hint: 'Wait for them to finish, then try again.',
        settings: false,
      }
    default:
      return failureCopy(failure, model === null ? null : { ...model, providerId: '', modelId: '' })
  }
}
