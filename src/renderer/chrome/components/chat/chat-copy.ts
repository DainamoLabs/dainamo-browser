import {
  destinationOf,
  type ChatFailure,
  type ChatSendOutcome,
  type ConsentKind,
  type PageConfirmationContent,
} from '@shared/chat'
import type { ChatModel, PageActionResult, TabAttachResult } from '@shared/ipc/contract'
import { MAX_PAGES_PER_MESSAGE, type PageUnsupportedReason } from '@shared/page-context'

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
    case 'not-finished':
      return {
        title: 'This answer was not finished.',
        hint: 'Dainamo closed while it was being written. Try again.',
        settings: false,
      }
    case 'destination-changed':
      return {
        title: `${provider} now sends requests somewhere else, so research stopped.`,
        hint: 'Nothing more was sent. Ask again to confirm where it goes.',
        settings: false,
      }
    case 'research-failed':
      return {
        title: 'None of the pages could be read by the model.',
        hint: 'Try again, or choose another model.',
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
export function sendNotice(outcome: ChatSendOutcome | 'too-soon' | 'failed'): string | null {
  switch (outcome) {
    case 'too-soon':
      return 'Wait a moment before starting research again.'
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
    case 'page-changed':
      return 'An attached page changed after you attached it, so nothing was sent. Attach it again or remove it.'
    case 'needs-confirmation':
      return null
    case 'failed':
      return 'Could not send the message. Try again.'
  }
}

// Where messages go (D-118); the new-tab page's Ask AI shows the same words (D-126).
export { destinationOf }

/** Why a page could not be attached (P2-3, D-121). */
export function unsupportedPageNotice(reason: PageUnsupportedReason | null): string {
  switch (reason) {
    case 'internal':
      return "Dainamo's own pages can't be shared with a model."
    case 'pdf':
      return "PDFs can't be read yet. Select text in the PDF and use the context menu instead."
    case 'error':
      return "This tab shows an error, so there's no page to read."
    case 'unsupported':
      return 'Only web pages (http and https) can be shared with a model.'
    case 'empty':
      return 'This page has no text to read.'
    case 'editable':
      return "This page is an editor, so its text isn't read. Select text and use the context menu instead."
    case 'excluded':
      return "This site's pages aren't shared with models."
    case 'limit':
      return `A message can carry at most ${String(MAX_PAGES_PER_MESSAGE)} pages. Remove one to add another.`
    case 'unavailable':
    case null:
      return "The page couldn't be read. Wait for it to load, then try again."
  }
}

/** What the sidebar says after a page action (null: nothing to say). */
export function pageActionNotice(result: PageActionResult | 'failed'): string | null {
  if (result === 'failed') return 'Could not read the page. Try again.'
  if (result.outcome === 'unsupported') return unsupportedPageNotice(result.reason)
  if (result.outcome === 'attached') return null
  return sendNotice(result.outcome)
}

/** The confirmation's question (D-122, D-143): names the provider and what would be sent. */
export function confirmationQuestion(
  content: PageConfirmationContent,
  provider: string,
  tabs: number | null = null,
): string {
  switch (content) {
    case 'page':
      return `Send this page's text to ${provider}?`
    case 'selection':
      return `Send the selected text to ${provider}?`
    case 'conversation':
      return `This chat includes page text or tab lists. Send it to ${provider}?`
    case 'tab-list':
      return `Send the titles and addresses of ${tabsText(tabs ?? 0)} to ${provider}?`
    case 'several':
      return `Send these to ${provider}?`
  }
}

/** "1 tab", "12 tabs". */
export function tabsText(count: number): string {
  return `${count.toLocaleString('en-US')} tab${count === 1 ? '' : 's'}`
}

/** What "Don't ask again" covers (D-143): page text, tab lists, or both. */
export function consentScope(asks: readonly ConsentKind[]): string {
  const page = asks.includes('page-text')
  const tabs = asks.includes('tab-list')
  if (page && tabs) return 'page text and tab lists'
  return tabs ? 'tab lists' : 'page text'
}

/** The card's line for content earlier messages carry along (D-143), by kind. */
export function earlierText(kinds: readonly ConsentKind[]): string {
  const page = kinds.includes('page-text')
  const tabs = kinds.includes('tab-list')
  const what = page && tabs ? 'Page text and tab lists' : tabs ? 'Tab lists' : 'Page text'
  return `${what} from earlier in this chat`
}

/** Why a tab was not attached (P3-2); null when it was. */
export function tabAttachNotice(result: TabAttachResult): string | null {
  switch (result.outcome) {
    case 'attached':
      return null
    case 'unsupported':
      return unsupportedPageNotice(result.reason)
    case 'unloaded':
      return 'This tab is unloaded to save memory. Load it to attach it.'
    case 'limit':
      return unsupportedPageNotice('limit')
    case 'missing':
      return 'That tab is no longer open in this window.'
    case 'busy':
      return 'Still reading the tabs you chose. Try again in a moment.'
  }
}

/** A character count as the chip shows it. */
export function charactersText(chars: number): string {
  return `${chars.toLocaleString('en-US')} character${chars === 1 ? '' : 's'}`
}

/** "1 request", "5 requests". */
export function requestsText(count: number): string {
  return `${count.toLocaleString('en-US')} request${count === 1 ? '' : 's'}`
}

/**
 * What research would send before it starts (P3-3, D-146): how many requests, how they are
 * split, and to which model and where (the destination words of D-118).
 */
export function researchPlanText(
  plan: { readonly requests: number; readonly perPage: boolean; readonly pages: number },
  model: ChatModel,
): string {
  const how = plan.perPage
    ? ' (one per page, then one to combine their notes)'
    : ` with all ${String(plan.pages)} pages`
  return `Research: ${requestsText(plan.requests)}${how} to ${model.modelName} · ${destinationOf(model)}`
}

/** Research's progress line (P3-3): which page it reads, or that it writes the answer. */
export function researchProgressText(progress: {
  readonly phase: 'reading' | 'answering'
  readonly done: number
  readonly failed: number
  readonly total: number
}): string {
  if (progress.phase === 'answering') {
    const read = progress.total - progress.failed
    return `Writing the answer from ${String(read)} of ${String(progress.total)} pages…`
  }
  const current = Math.min(progress.done + progress.failed + 1, progress.total)
  return `Reading page ${String(current)} of ${String(progress.total)}…`
}
