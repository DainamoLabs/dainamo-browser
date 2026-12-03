import { describe, expect, it, vi } from 'vitest'
import { MAX_SELECTION_TEXT_LENGTH } from '@shared/page-context'
import type { ChatSendOutcome } from '@shared/chat'
import { testLogger } from '../../storage/testing'
import type { ChatSession } from '../chat/chat-session'
import { createPageActions } from './page-actions'
import type { ReadableTab } from './page-reader'
import type { PageAttachmentInput } from './page-text'

const URL = 'https://e.test/doc'

function tab(overrides: Partial<ReadableTab> = {}): ReadableTab {
  return {
    tabId: 1,
    contentsId: 11,
    document: 1,
    url: URL,
    title: 'Doc',
    failed: false,
    run: () => Promise.resolve({ kind: 'text', text: 'Page body', truncated: false, url: URL }),
    current: () => ({ contentsId: 11, document: 1, url: URL }),
    ...overrides,
  }
}

function setup(options: { sent?: ChatSendOutcome; tab?: ReadableTab | undefined } = {}) {
  const attached: PageAttachmentInput[] = []
  const sends: [string, number | undefined][] = []
  const session = {
    attach: (input: PageAttachmentInput) => {
      attached.push(input)
      return attached.length
    },
    canAttachPage: () => true,
    send: (text: string, sendOptions?: { attachmentId?: number }) => {
      sends.push([text, sendOptions?.attachmentId])
      return options.sent ?? 'sent'
    },
  } as unknown as ChatSession
  const current = 'tab' in options ? options.tab : tab()
  const deps = {
    session: vi.fn(() => session),
    activeTab: vi.fn(() => current),
    tabOf: vi.fn(() => current),
    openSidebar: vi.fn(),
    focus: vi.fn(),
    notify: vi.fn(),
    language: () => 'German',
    log: testLogger(),
  }
  return { actions: createPageActions(deps), deps, session, attached, sends }
}

describe('page actions (P2-3)', () => {
  it('attaches the active tab without sending anything', async () => {
    const { actions, session, attached, sends } = setup()
    expect(await actions.attach(1, session)).toEqual({ outcome: 'attached', reason: null })
    expect(attached).toMatchObject([{ kind: 'page', text: 'Page body', title: 'Doc' }])
    expect(sends).toEqual([])
  })

  it('summarizes with the fixed request and the attachment it just made', async () => {
    const { actions, session, sends } = setup({ sent: 'needs-confirmation' })
    expect(await actions.summarize(1, session)).toEqual({
      outcome: 'needs-confirmation',
      reason: null,
    })
    expect(sends).toEqual([
      ['Summarize this page. Give its main points in a few short paragraphs or a list.', 1],
    ])
  })

  it('reports a page it may not read, and sends nothing', async () => {
    const { actions, session, sends } = setup({ tab: tab({ url: 'dainamo://settings/' }) })
    expect(await actions.summarize(1, session)).toEqual({
      outcome: 'unsupported',
      reason: 'internal',
    })
    const none = setup({ tab: undefined })
    expect(await none.actions.attach(1, none.session)).toEqual({
      outcome: 'unsupported',
      reason: 'unavailable',
    })
    expect(sends).toEqual([])
  })

  it('sends only the bounded selection with a fixed instruction from the menu', async () => {
    const { actions, deps, attached, sends } = setup()
    await actions.fromMenu(1, 11, {
      kind: 'selection',
      action: 'translate',
      text: `${'s'.repeat(MAX_SELECTION_TEXT_LENGTH)}tail`,
    })
    expect(deps.openSidebar).toHaveBeenCalled()
    expect(deps.tabOf).toHaveBeenCalledWith(1, 11)
    expect(attached[0]).toMatchObject({ kind: 'selection', url: URL, truncated: true })
    expect(attached[0]?.text).toHaveLength(MAX_SELECTION_TEXT_LENGTH)
    expect(sends).toEqual([
      ['Translate the selected text into German. Reply with the translation only.', 1],
    ])
    expect(deps.notify).not.toHaveBeenCalled()
  })

  it('"Ask AI about selection" only attaches and focuses the input', async () => {
    const { actions, deps, sends } = setup()
    await actions.fromMenu(1, 11, { kind: 'selection', action: 'ask', text: 'words' })
    expect(sends).toEqual([])
    expect(deps.focus).toHaveBeenCalledWith(1, true)
  })

  it('tells the sidebar why a menu action did nothing', async () => {
    const { actions, deps, sends } = setup({ tab: tab({ failed: true }) })
    await actions.fromMenu(1, 11, { kind: 'selection', action: 'explain', text: 'x' })
    expect(deps.notify).toHaveBeenCalledWith(1, { outcome: 'unsupported', reason: 'error' })
    const blank = setup()
    await blank.actions.fromMenu(1, 11, { kind: 'selection', action: 'explain', text: ' \u200b ' })
    expect(blank.deps.notify).toHaveBeenCalledWith(1, { outcome: 'unsupported', reason: 'empty' })
    const busy = setup({ sent: 'busy' })
    await busy.actions.fromMenu(1, 11, { kind: 'summarize' })
    expect(busy.deps.notify).toHaveBeenCalledWith(1, { outcome: 'busy', reason: null })
    expect(sends).toEqual([])
  })

  it('keeps an excluded site out (the site exception hook)', async () => {
    const { session, sends, attached } = setup()
    const actions = createPageActions({
      session: () => session,
      activeTab: () => tab(),
      tabOf: () => tab(),
      openSidebar: vi.fn(),
      focus: vi.fn(),
      notify: vi.fn(),
      language: () => 'German',
      siteAllowed: (url) => !url.startsWith('https://e.test/'),
      log: testLogger(),
    })
    expect(await actions.summarize(1, session)).toEqual({
      outcome: 'unsupported',
      reason: 'excluded',
    })
    await actions.fromMenu(1, 11, { kind: 'selection', action: 'explain', text: 'words' })
    expect(attached).toEqual([])
    expect(sends).toEqual([])
  })

  it('does nothing for a tab that is not in the window', async () => {
    const { actions, deps, attached } = setup({ tab: undefined })
    await actions.fromMenu(1, 99, { kind: 'summarize' })
    expect(deps.openSidebar).not.toHaveBeenCalled()
    expect(attached).toEqual([])
  })
})
