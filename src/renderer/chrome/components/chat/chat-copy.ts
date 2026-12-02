import type { ChatFailure, ChatSendOutcome } from '@shared/chat'
import type { ChatModel } from '@shared/ipc/contract'

export interface FailureCopy {
  readonly title: string
  readonly hint: string
  /** The fix is in Settings → AI (a key, an endpoint). */
  readonly settings: boolean
}

/** Friendly words for why an answer failed (D-116). Names are shown as text only. */
export function failureCopy(code: ChatFailure, model: ChatModel | null): FailureCopy {
  const provider = model?.providerName ?? 'The model provider'
  const local = model?.location === 'local'
  switch (code) {
    case 'unavailable':
      return {
        title: `Couldn't reach ${provider}.`,
        hint: local
          ? 'Check that it is running on this device, then try again.'
          : 'Check your internet connection, then try again.',
        settings: local,
      }
    case 'unauthorized':
      return {
        title: `${provider} did not accept the API key.`,
        hint: 'Check the key in Settings → AI.',
        settings: true,
      }
    case 'rate-limited':
      return {
        title: `${provider} is limiting requests right now.`,
        hint: 'Wait a moment, then try again.',
        settings: false,
      }
    case 'context-too-long':
      return {
        title: `This conversation is too long for ${model?.modelName ?? 'the model'}.`,
        hint: 'Start a new chat, or choose a model with a larger context.',
        settings: false,
      }
    case 'invalid-request':
      return {
        title: `${provider} could not handle this request.`,
        hint: 'Try again, or choose another model.',
        settings: false,
      }
    case 'timeout':
      return {
        title: `${provider} stopped responding.`,
        hint: local ? 'A local model may still be loading. Try again.' : 'Try again.',
        settings: false,
      }
    case 'interrupted':
      return {
        title: `${provider} ended the answer early.`,
        hint: 'It was not stopped here. Try again.',
        settings: false,
      }
    case 'provider-removed':
      return {
        title: `${provider} was removed, so the answer stopped.`,
        hint: 'Choose another model to go on.',
        settings: false,
      }
    case 'unknown':
      return {
        title: 'Something went wrong while getting the answer.',
        hint: 'Try again.',
        settings: false,
      }
  }
}

/** Why a message was not sent, for the composer; null when it was. */
export function sendNotice(outcome: ChatSendOutcome | 'failed'): string | null {
  switch (outcome) {
    case 'sent':
      return null
    case 'busy':
      return 'Wait for the current answer, or stop it. (Other windows may also be answering.)'
    case 'no-model':
      return 'Choose a model first, or set one up in Settings → AI.'
    case 'full':
      return 'This chat is full. Start a new chat to go on.'
    case 'nothing':
      return null
    case 'failed':
      return 'Could not send the message. Try again.'
  }
}

/** Where messages to `model` go, for the line under the input (D-118). */
export function destinationOf(model: ChatModel): string {
  return model.location === 'local'
    ? `Local · ${model.providerName}`
    : `Sent to ${model.providerName}`
}
