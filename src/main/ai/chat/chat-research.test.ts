import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatRequest } from '@core/ai/types'
import type { ChatSnapshot } from '@shared/ipc/contract'
import { testLogger } from '../../storage/testing'
import type { PageAttachmentInput, PageSource } from '../page/page-text'
import { RESEARCH_STEP_PROMPT, RESEARCH_SYSTEM_PROMPT } from '../research/research-request'
import { chunked, createFakeProvider, type FakeStep } from '../testing/fake-provider'
import { createFakeModelListing, createFakeModelRegistry } from '../testing/fake-registry'
import { createChatSession, type ChatSession, type PageAccess } from './chat-session'
import type { ConversationRecord } from './conversation-record'
import { createModelCatalog } from './model-catalog'

/**
 * Research across pages in the chat session (P3-3, D-145 to D-149): the plan, the requests
 * (what each one carries), citations and quote checks, progress, cancel, failures, the one
 * confirmation, a destination change, citations' targets and saving.
 */

const page = (tabId: number, marker: string): PageAttachmentInput => ({
  kind: 'page',
  tabId,
  contentsId: tabId + 100,
  document: 1,
  url: `https://site${String(tabId)}.example/article#top`,
  title: `Page ${String(tabId)}`,
  text: `${marker} The page says turbines turn slowly and make power.`,
  truncated: false,
})

const MARKERS = ['ALPHA-1', 'BETA-2', 'GAMMA-3']

/** The system text and the joined text of the user message. */
function partsOf(request: ChatRequest) {
  const system = request.messages
    .filter((message) => message.role === 'system')
    .flatMap((message) => message.content)
    .map((part) => (part.kind === 'text' ? part.text : ''))
    .join('')
  const user = request.messages.filter((message) => message.role === 'user')
  const parts = user.flatMap((message) => message.content)
  return { system, user, parts }
}

const textOf = (request: ChatRequest) =>
  partsOf(request)
    .parts.map((part) => (part.kind === 'image' ? '' : part.text))
    .join('\n')

interface Options {
  readonly location?: 'local' | 'remote'
  readonly budget?: number
  readonly answer?: (request: ChatRequest) => readonly FakeStep[]
  readonly step?: (request: ChatRequest) => readonly FakeStep[]
  readonly isPrivate?: boolean
  readonly origin?: { value: string }
  readonly current?: (source: PageSource) => boolean
  readonly onReplace?: (record: ConversationRecord) => void
}

function setup(options: Options = {}) {
  const origin = options.origin ?? { value: 'https://api.example' }
  const remembered: string[] = []
  const access: PageAccess = {
    isCurrent: options.current ?? (() => true),
    originOf: () => origin.value,
    consented: () => false,
    remember: (providerId, at, kind) => remembered.push(`${providerId}:${at}:${kind}`),
  }
  const provider = createFakeProvider({
    id: 'prov',
    displayName: 'Prov',
    location: options.location ?? 'local',
    models: [{ id: 'm1', displayName: 'Model One' }],
    respond: (request) => {
      if (partsOf(request).system === RESEARCH_STEP_PROMPT) {
        if (options.step !== undefined) return options.step(request)
        const marker = MARKERS.find((candidate) => textOf(request).includes(candidate))
        return chunked(`Notes: ${marker ?? '?'} says turbines turn slowly.`, 20, 1)
      }
      return options.answer?.(request) ?? chunked('Turbines turn slowly [1] [2].', 10, 1)
    },
  })
  const registry = createFakeModelRegistry([provider], { providerId: 'prov', modelId: 'm1' })
  const catalog = createModelCatalog({ registry, listing: createFakeModelListing(registry) })
  const changes: ChatSnapshot[] = []
  let ids = 0
  const session: ChatSession = createChatSession({
    registry,
    describe: (selection) => catalog.describe(selection),
    isPrivate: options.isPrivate ?? false,
    page: access,
    gate: { acquire: () => () => undefined },
    onChange: () => changes.push(session.snapshot()),
    onDelta: () => undefined,
    newConversationId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
    log: testLogger(),
    ...(options.budget !== undefined && { researchBudget: options.budget }),
    ...(options.onReplace !== undefined && { onReplace: options.onReplace, saved: () => true }),
  })
  return { session, provider, registry, changes, remembered, origin }
}

const attachAll = (session: ChatSession, count = 3) =>
  MARKERS.slice(0, count).map((marker, index) => session.attach(page(index + 1, marker)))

const settled = (session: ChatSession) =>
  vi.waitFor(() => {
    expect(session.snapshot().streaming).toBe(false)
  })

const answer = (session: ChatSession) => {
  const last = session.snapshot().messages.at(-1)
  if (last?.role !== 'assistant') throw new Error('no answer')
  return last
}

afterEach(() => {
  vi.useRealTimers()
})

describe('research: offering it', () => {
  it('is offered with two or more pages, with its plan; blocked with other attachments', () => {
    const { session } = setup()
    session.attach(page(1, 'A'))
    expect(session.snapshot().research).toBeNull()
    session.attach(page(2, 'B'))
    expect(session.snapshot().research).toEqual({
      pages: 2,
      requests: 1,
      perPage: false,
      blocked: false,
    })
    session.attachTabList({ tabs: [{ title: 't', address: 'a.example' }], leftOut: 0 })
    expect(session.snapshot().research?.blocked).toBe(true)
  })

  it('refuses anything but two or more pages, and stale or missing ones', () => {
    const current = { value: true }
    const { session, provider } = setup({ current: () => current.value })
    const [one] = attachAll(session, 1)
    expect(() => session.research('Q', [one ?? 0])).toThrow(RangeError)
    const selection = session.attach({ ...page(5, 'S'), kind: 'selection' })
    expect(() => session.research('Q', [one ?? 0, selection])).toThrow(RangeError)
    // Nothing else attached, even a chip the research leaves out.
    const two = session.attach(page(2, 'B'))
    expect(() => session.research('Q', [one ?? 0, two])).toThrow(RangeError)
    session.removeAttachment(selection)
    // A page chip the browser UI did not list (added meanwhile): not what it saw.
    const three = session.attach(page(3, 'C'))
    expect(session.research('Q', [one ?? 0, two])).toBe('page-changed')
    session.removeAttachment(three)
    expect(session.research('Q', [one ?? 0, 999])).toBe('page-changed')
    current.value = false
    expect(session.research('Q', [one ?? 0, two])).toBe('page-changed')
    expect(provider.requests).toEqual([])
  })
})

describe('research: the plan while a card waits', () => {
  it('is over every chip, not only the send the card holds', () => {
    const { session } = setup({ budget: 100, location: 'remote' })
    const [first] = attachAll(session)
    expect(session.snapshot().research).toMatchObject({ requests: 4, perPage: true })
    expect(session.send('Q', { attachmentIds: [first ?? 0] })).toBe('needs-confirmation')
    expect(session.snapshot().research).toMatchObject({ requests: 4, perPage: true })
  })
})

describe('research: one request', () => {
  it('sends the question and every page, numbered, and nothing else of the chat', async () => {
    const { session, provider } = setup()
    expect(session.send('Earlier question')).toBe('sent')
    await settled(session)
    const ids = attachAll(session)
    expect(session.research('How do turbines turn?', ids)).toBe('sent')
    await settled(session)
    expect(provider.requests).toHaveLength(2)
    const request = provider.requests[1]
    if (request === undefined) throw new Error('no request')
    const { system, user, parts } = partsOf(request)
    expect(system).toBe(RESEARCH_SYSTEM_PROMPT)
    expect(user).toHaveLength(1)
    expect(parts.map((part) => (part.kind === 'untrusted-text' ? part.source : part.kind))).toEqual(
      [
        '[1] https://site1.example/article',
        '[2] https://site2.example/article',
        '[3] https://site3.example/article',
        'text',
      ],
    )
    expect(textOf(request)).not.toContain('Earlier question')
    expect(parts.at(-1)).toEqual({ kind: 'text', text: 'How do turbines turn?' })
    const research = answer(session).research
    expect(research).toMatchObject({ requests: 1, perPage: false, citations: [1, 2], invalid: 0 })
    expect(research?.sources.map((source) => [source.title, source.host])).toEqual([
      ['Page 1', 'site1.example'],
      ['Page 2', 'site2.example'],
      ['Page 3', 'site3.example'],
    ])
    // The question is a normal message carrying the pages, so follow-ups have them.
    const question = session.snapshot().messages.at(-2)
    expect(question?.attachments).toHaveLength(3)
    expect(session.snapshot().attachments).toEqual([])
  })

  it('resolves citations: unknown numbers are invalid, quotes are checked', async () => {
    const { session } = setup({
      answer: () =>
        chunked(
          'Slowly [1]. Unknown [7]. "turbines turn slowly" [2]. "blades are purple" [3]. `[1]`',
          15,
          1,
        ),
    })
    session.research('Q', attachAll(session))
    await settled(session)
    const research = answer(session).research
    expect(research?.citations).toEqual([1, 2, 3])
    expect(research?.invalid).toBe(1)
    expect(research?.quotes).toEqual([
      { numbers: [2], text: 'turbines turn slowly', found: true },
      { numbers: [3], text: 'blades are purple', found: false },
    ])
  })
})

describe('research: one request per page', () => {
  it('sends each page alone, then the notes, reporting progress', async () => {
    // 50 characters: every page (about 58) is cut to fit its own request.
    const { session, provider, changes } = setup({ budget: 50 })
    const ids = attachAll(session)
    expect(session.snapshot().research).toMatchObject({ requests: 4, perPage: true })
    session.research('How do turbines turn?', ids)
    await settled(session)
    expect(provider.requests).toHaveLength(4)
    const steps = provider.requests.slice(0, 3)
    steps.forEach((request, index) => {
      expect(partsOf(request).system).toBe(RESEARCH_STEP_PROMPT)
      const text = textOf(request)
      // Only its own page: never another page's text.
      MARKERS.forEach((marker, other) => {
        if (other === index) expect(text).toContain(marker)
        else expect(text).not.toContain(marker)
      })
    })
    const final = provider.requests[3]
    if (final === undefined) throw new Error('no final request')
    expect(partsOf(final).system).toBe(RESEARCH_SYSTEM_PROMPT)
    const notes = partsOf(final).parts.filter((part) => part.kind === 'untrusted-text')
    expect(notes).toHaveLength(3)
    // The notes are framed as untrusted model output, never the pages' own text.
    expect(textOf(final)).not.toContain('make power')
    expect(textOf(final)).toContain('Notes: ALPHA-1')
    const phases = changes.flatMap((snapshot) => {
      const progress = snapshot.messages.at(-1)?.research?.progress
      return progress === null || progress === undefined
        ? []
        : [`${progress.phase}:${String(progress.done)}`]
    })
    expect(phases).toContain('reading:0')
    expect(phases).toContain('reading:3')
    expect(phases).toContain('answering:3')
    expect(answer(session).research).toMatchObject({ requests: 4, perPage: true, progress: null })
    // Cut to the budget, and said so.
    expect(answer(session).research?.sources.every((source) => source.cut)).toBe(true)
  })

  it('checks quotes against the page text sent in its step, not the notes', async () => {
    const { session } = setup({
      budget: 100,
      step: () => chunked('The page says "blades are purple".', 50, 1),
      answer: () => chunked('"blades are purple" [1]. "turbines turn slowly" [2].', 20, 1),
    })
    session.research('Q', attachAll(session))
    await settled(session)
    expect(answer(session).research?.quotes).toEqual([
      { numbers: [1], text: 'blades are purple', found: false },
      { numbers: [2], text: 'turbines turn slowly', found: true },
    ])
  })

  it('reports a page that fails and goes on with the rest', async () => {
    const { session, provider } = setup({
      budget: 100,
      step: (request) =>
        textOf(request).includes('BETA-2')
          ? [{ error: 'context-too-long' }]
          : chunked('Notes.', 10, 1),
      answer: () => chunked('From [1] and [3], not [2].', 10, 1),
    })
    session.research('Q', attachAll(session))
    await settled(session)
    const final = provider.requests[3]
    if (final === undefined) throw new Error('no final request')
    expect(partsOf(final).parts.filter((part) => part.kind === 'untrusted-text')).toHaveLength(2)
    expect(textOf(final)).toContain('Sources [2] could not be read')
    const research = answer(session).research
    expect(research?.sources.map((source) => source.failed)).toEqual([false, true, false])
    // A failed page is not a source of the answer: citing it is invalid.
    expect(research?.citations).toEqual([1, 3])
    expect(research?.invalid).toBe(1)
    expect(answer(session).status).toBe('complete')
  })

  it('ends with an error when no page could be read', async () => {
    const { session, provider } = setup({
      budget: 100,
      step: () => [{ error: 'unauthorized', message: 'bad key' }],
    })
    session.research('Q', attachAll(session))
    await settled(session)
    expect(provider.requests).toHaveLength(3)
    expect(answer(session).error).toEqual({ code: 'research-failed', detail: 'bad key' })
  })

  it('stops every request in flight on Stop, and sends no more', async () => {
    const { session, provider } = setup({ budget: 100, step: () => [{ hang: true }] })
    session.research('Q', attachAll(session))
    await vi.waitFor(() => {
      expect(provider.active()).toBe(2)
    })
    session.stop()
    await vi.waitFor(() => {
      expect(provider.active()).toBe(0)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(provider.requests).toHaveLength(2)
    expect(answer(session).status).toBe('stopped')
  })

  it('times a step out and the run as a whole', async () => {
    vi.useFakeTimers()
    const { session } = setup({
      budget: 100,
      step: (request) =>
        textOf(request).includes('ALPHA-1') ? [{ hang: true }] : chunked('N', 5, 1),
    })
    session.research('Q', attachAll(session))
    await vi.advanceTimersByTimeAsync(120_000)
    await vi.waitFor(() => {
      expect(answer(session).research?.sources[0]?.failed).toBe(true)
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(answer(session).status).toBe('complete')
  })

  it('stops when its destination changes, in flight too', async () => {
    const origin = { value: 'https://api.example' }
    const { session, provider } = setup({
      budget: 100,
      location: 'remote',
      origin,
      step: () => [{ hang: true }],
    })
    const ids = attachAll(session)
    expect(session.research('Q', ids)).toBe('needs-confirmation')
    session.confirm(session.snapshot().confirmation?.id ?? 0, false)
    await vi.waitFor(() => {
      expect(provider.active()).toBe(2)
    })
    origin.value = 'https://elsewhere.example'
    // What the chat service does when the registry changes.
    session.modelsChanged()
    await vi.waitFor(() => {
      expect(provider.active()).toBe(0)
    })
    expect(answer(session).error?.code).toBe('destination-changed')
    expect(provider.requests).toHaveLength(2)
  })
})

describe('research: asking first', () => {
  it('asks once for every request of the run, naming them, before anything goes', async () => {
    const { session, provider, remembered } = setup({ budget: 100, location: 'remote' })
    expect(session.research('Q', attachAll(session))).toBe('needs-confirmation')
    const card = session.snapshot().confirmation
    expect(card).toMatchObject({
      providerName: 'Prov',
      content: 'several',
      research: { requests: 4, perPage: true },
      canRemember: true,
    })
    expect(card?.pages).toHaveLength(3)
    expect(provider.requests).toEqual([])
    expect(session.confirm(card?.id ?? 0, true)).toBe('sent')
    await settled(session)
    expect(provider.requests).toHaveLength(4)
    expect(remembered).toEqual(['prov:https://api.example:page-text'])
    // The pages went there: a follow-up with them does not ask again.
    expect(session.send('More?')).toBe('sent')
  })

  it('never asks for a local model; always asks and never stores in a private window', async () => {
    const local = setup()
    expect(local.session.research('Q', attachAll(local.session))).toBe('sent')
    await settled(local.session)
    const privateRun = setup({ location: 'remote', isPrivate: true })
    expect(privateRun.session.research('Q', attachAll(privateRun.session))).toBe(
      'needs-confirmation',
    )
    expect(privateRun.session.snapshot().confirmation?.canRemember).toBe(false)
    expect(
      privateRun.session.confirm(privateRun.session.snapshot().confirmation?.id ?? 0, true),
    ).toBe('sent')
    await settled(privateRun.session)
    expect(privateRun.remembered).toEqual([])
  })
})

describe('research: citations', () => {
  it('leads to the tab while it shows the page, else offers what was attached', async () => {
    const shown = new Map<number, boolean>([
      [1, true],
      [2, true],
      [3, true],
    ])
    const { session } = setup({ current: (source) => shown.get(source.tabId) === true })
    session.research('Q', attachAll(session))
    await settled(session)
    const { id } = answer(session)
    expect(session.citation(id, 2)).toEqual({
      kind: 'tab',
      tabId: 2,
      title: 'Page 2',
      host: 'site2.example',
    })
    shown.set(2, false)
    expect(session.citation(id, 2)).toEqual({
      kind: 'moved-on',
      tabId: null,
      title: 'Page 2',
      host: 'site2.example',
    })
    expect(session.sourceUrl(id, 2)).toBe('https://site2.example/article')
    // Out of range, or not a research answer: nothing.
    expect(session.citation(id, 0)).toBeNull()
    expect(session.citation(id, 4)).toBeNull()
    expect(session.citation(id - 1, 1)).toBeNull()
    expect(session.sourceUrl(id, 9)).toBeNull()
  })

  it('saves the answer with its citations; reopened, a citation offers the address', async () => {
    const saved: ConversationRecord[] = []
    const { session } = setup({
      onReplace: (record) => saved.push(record),
      answer: () => chunked('"turbines turn slowly" [1] and [5].', 10, 1),
    })
    session.research('Q', attachAll(session))
    await settled(session)
    const record = session.record()
    const stored = record.messages.at(-1)?.research
    expect(stored).toEqual({
      sources: [1, 2, 3].map((n) => ({
        title: `Page ${String(n)}`,
        url: `https://site${String(n)}.example/article`,
        failed: false,
        cut: false,
      })),
      citations: [1],
      invalid: 1,
      quotes: [{ numbers: [1], text: 'turbines turn slowly', found: true }],
      requests: 1,
      perPage: false,
    })
    session.restore({ id: record.id, title: 'Q', messages: record.messages, nextId: 9 })
    const reopened = answer(session)
    expect(reopened.research?.citations).toEqual([1])
    expect(session.citation(reopened.id, 1)).toMatchObject({ kind: 'moved-on', tabId: null })
    expect(session.sourceUrl(reopened.id, 1)).toBe('https://site1.example/article')
  })

  it('answers a research question again as research, with the same pages', async () => {
    const { session, provider } = setup({ budget: 100 })
    session.research('Q', attachAll(session))
    await settled(session)
    expect(session.regenerate()).toBe('sent')
    await settled(session)
    expect(provider.requests).toHaveLength(8)
    expect(answer(session).research).toMatchObject({ requests: 4, citations: [1, 2] })
  })
})
