import { describe, expect, it } from 'vitest'
import { CHAT_LIMITS } from '@shared/chat'
import {
  decodeMessage,
  encodeMessage,
  MAX_STORED_DATA_LENGTH,
  MESSAGE_FORMAT_VERSION,
} from './conversation-format'
import type { MessageRecord } from './conversation-record'

const MODEL = {
  providerId: 'prov',
  modelId: 'm1',
  providerName: 'Prov',
  modelName: 'Model One',
  location: 'remote',
} as const

const QUESTION: MessageRecord = {
  id: 1,
  role: 'user',
  text: 'What does it say?',
  status: 'complete',
  model: null,
  truncated: false,
  error: null,
  attachments: [
    {
      kind: 'page',
      title: 'Fixture Article',
      url: 'https://page.example/article',
      text: 'ARTICLE text',
      truncated: true,
    },
  ],
  at: 1000,
}

const ANSWER: MessageRecord = {
  id: 2,
  role: 'assistant',
  text: 'It says hello.',
  status: 'error',
  model: MODEL,
  truncated: false,
  error: { code: 'rate-limited', detail: 'slow down' },
  attachments: [],
  at: 2000,
}

const row = (data: unknown, overrides: Partial<ReturnType<typeof encodeMessage>> = {}) => ({
  seq: 1,
  role: 'user',
  text: 'q',
  data: typeof data === 'string' ? data : JSON.stringify(data),
  createdAt: 1,
  ...overrides,
})

const VALID = {
  v: 1,
  status: 'complete',
  model: null,
  truncated: false,
  error: null,
  attachments: [],
}

describe('stored message format', () => {
  it('round-trips questions with their page text, and answers with their model', () => {
    for (const message of [QUESTION, ANSWER]) {
      const encoded = encodeMessage(message)
      expect(encoded).toMatchObject({ seq: message.id, role: message.role, text: message.text })
      expect(JSON.parse(encoded.data)).toMatchObject({ v: MESSAGE_FORMAT_VERSION })
      expect(decodeMessage(encoded)).toEqual({ message })
    }
  })

  it('restores an answer saved while it streamed as not finished, without text', () => {
    const marker = encodeMessage({ ...ANSWER, status: 'streaming', error: null, text: '' })
    expect(decodeMessage({ ...marker, text: 'partial' })).toEqual({
      message: {
        ...ANSWER,
        text: '',
        status: 'error',
        error: { code: 'not-finished', detail: '' },
      },
    })
  })

  it('cleans names and error details read back from the profile', () => {
    const encoded = encodeMessage({
      ...ANSWER,
      model: { ...MODEL, providerName: 'Ev‮il\u0000 Corp', modelName: 'x\n\ny' },
      error: { code: 'unknown', detail: 'bad​‮detail' },
    })
    const decoded = decodeMessage(encoded)
    expect(decoded).toMatchObject({
      message: {
        model: { providerName: 'Evil Corp', modelName: 'x y' },
        error: { detail: 'baddetail' },
      },
    })
  })

  it('refuses rows that are not valid, saying why', () => {
    const cases: [ReturnType<typeof row>, string][] = [
      [row(VALID, { role: 'system' }), 'role'],
      [row(VALID, { seq: 0 }), 'id'],
      [row(VALID, { text: 'x'.repeat(CHAT_LIMITS.maxAnswerLength + 1) }), 'text'],
      [row('x'.repeat(MAX_STORED_DATA_LENGTH + 1)), 'size'],
      [row('{not json'), 'json'],
      [row({ ...VALID, v: 3 }), 'shape'],
      [row({ ...VALID, v: 0 }), 'shape'],
      [row({ ...VALID, extra: true }), 'shape'],
      [row({ ...VALID, status: 'pending' }), 'shape'],
      [row({ ...VALID, attachments: [{ kind: 'tab-list', tabs: [] }] }), 'shape'],
      [
        row({
          ...VALID,
          attachments: [
            { kind: 'page', title: 't', url: 'u', text: 'x'.repeat(60_001), truncated: false },
          ],
        }),
        'shape',
      ],
      [
        row({
          ...VALID,
          attachments: [
            { kind: 'selection', title: 't', url: 'u', text: 'x'.repeat(10_001), truncated: false },
          ],
        }),
        'shape',
      ],
      [
        row({
          ...VALID,
          attachments: Array.from({ length: 17 }, () => ({
            kind: 'page',
            title: 't',
            url: 'u',
            text: 'x',
            truncated: false,
          })),
        }),
        'shape',
      ],
      // A question is never an error or from a model; an answer carries no page.
      [row({ ...VALID, status: 'error', error: { code: 'unknown', detail: '' } }), 'inconsistent'],
      [row({ ...VALID, model: MODEL }), 'inconsistent'],
      [
        row(
          {
            ...VALID,
            attachments: [{ kind: 'page', title: 't', url: 'u', text: 'x', truncated: false }],
          },
          { role: 'assistant' },
        ),
        'inconsistent',
      ],
      [row(null), 'shape'],
    ]
    for (const [input, problem] of cases) expect(decodeMessage(input)).toEqual({ problem })
  })
})

describe('stored message format, version 2 (P3-2)', () => {
  const TABS: MessageRecord = {
    ...QUESTION,
    attachments: [
      { kind: 'page', title: 'One', url: 'https://one.example/', text: 'ONE', truncated: false },
      { kind: 'page', title: 'Two', url: 'https://two.example/', text: 'TWO', truncated: true },
      {
        kind: 'tab-list',
        tabs: [
          { title: 'One', address: 'one.example' },
          { title: '', address: 'two.example/path' },
        ],
        leftOut: 3,
      },
    ],
  }
  const V2 = { ...VALID, v: 2 }

  it('writes version 2 and round-trips several pages and a tab list', () => {
    expect(MESSAGE_FORMAT_VERSION).toBe(2)
    const encoded = encodeMessage(TABS)
    expect(JSON.parse(encoded.data)).toMatchObject({ v: 2 })
    expect(decodeMessage(encoded)).toEqual({ message: TABS })
  })

  it('still reads version 1 rows (P3-1) as they were written', () => {
    const v1 = row({
      ...VALID,
      attachments: [
        { kind: 'page', title: 'Old', url: 'https://old.example/', text: 'OLD', truncated: false },
      ],
    })
    expect(decodeMessage(v1)).toMatchObject({
      message: { attachments: [{ kind: 'page', title: 'Old', text: 'OLD' }] },
    })
  })

  it('cleans tab list titles and addresses read back, and refuses bad tab lists', () => {
    const decoded = decodeMessage(
      row({
        ...V2,
        attachments: [
          {
            kind: 'tab-list',
            tabs: [{ title: 'Ev‮il\u0000 Tab', address: 'a.example/​x' }],
            leftOut: 0,
          },
        ],
      }),
    )
    expect(decoded).toMatchObject({
      message: { attachments: [{ tabs: [{ title: 'Evil Tab', address: 'a.example/x' }] }] },
    })
    const tab = { title: 't', address: 'a' }
    const cases: [ReturnType<typeof row>, string][] = [
      // Missing its count, too many tabs, unknown fields, a negative count.
      [row({ ...V2, attachments: [{ kind: 'tab-list', tabs: [] }] }), 'shape'],
      [
        row({
          ...V2,
          attachments: [
            { kind: 'tab-list', tabs: Array.from({ length: 101 }, () => tab), leftOut: 0 },
          ],
        }),
        'shape',
      ],
      [
        row({
          ...V2,
          attachments: [{ kind: 'tab-list', tabs: [{ ...tab, text: 'page' }], leftOut: 0 }],
        }),
        'shape',
      ],
      [row({ ...V2, attachments: [{ kind: 'tab-list', tabs: [tab], leftOut: -1 }] }), 'shape'],
      // An answer carries no tab list either.
      [
        row(
          { ...V2, attachments: [{ kind: 'tab-list', tabs: [tab], leftOut: 0 }] },
          { role: 'assistant' },
        ),
        'inconsistent',
      ],
    ]
    for (const [input, problem] of cases) expect(decodeMessage(input)).toEqual({ problem })
  })
})
