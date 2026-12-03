import { describe, expect, it } from 'vitest'
import { TAB_ORGANIZER_LIMITS } from '@shared/tab-organizer'
import { parseProposal } from './proposal-parser'

const OFFERED = new Set([1, 2, 3, 4, 5, 6])

const json = (value: unknown) => JSON.stringify(value)

describe('parseProposal', () => {
  it('reads a plain JSON answer', () => {
    expect(
      parseProposal(
        json({
          groups: [
            { name: 'Research', color: 'blue', tabs: [1, 2] },
            { name: 'Shopping', color: 'green', tabs: [3] },
          ],
        }),
        OFFERED,
      ),
    ).toEqual({
      ok: true,
      groups: [
        { name: 'Research', color: 'blue', numbers: [1, 2] },
        { name: 'Shopping', color: 'green', numbers: [3] },
      ],
    })
  })

  it('finds JSON in a code fence, after prose, or after a thinking block', () => {
    const proposal = json({ groups: [{ name: 'Docs', color: 'red', tabs: [4, 5] }] })
    const expected = {
      ok: true,
      groups: [{ name: 'Docs', color: 'red', numbers: [4, 5] }],
    }
    expect(
      parseProposal(`Sure!\n\`\`\`json\n${proposal}\n\`\`\`\nHope it helps.`, OFFERED),
    ).toEqual(expected)
    expect(parseProposal(`\`\`\`\n${proposal}\n\`\`\``, OFFERED)).toEqual(expected)
    expect(parseProposal(`Here you go: ${proposal} Done.`, OFFERED)).toEqual(expected)
    expect(
      parseProposal(`<think>tabs {1} and "2" look alike…</think>\n${proposal}`, OFFERED),
    ).toEqual(expected)
    // A bare array of groups.
    expect(parseProposal(json([{ name: 'Docs', color: 'red', tabs: [4, 5] }]), OFFERED)).toEqual(
      expected,
    )
    // Numbers written as strings, "#3", colour as "colour", name as "title".
    expect(
      parseProposal(
        json({ groups: [{ title: 'Docs', colour: 'RED', tabs: ['4', '#5'] }] }),
        OFFERED,
      ),
    ).toEqual(expected)
  })

  it('drops unknown and repeated numbers, and groups left empty', () => {
    expect(
      parseProposal(
        json({
          groups: [
            { name: 'A', color: 'blue', tabs: [1, 1, 99, 0, 2] },
            { name: 'B', color: 'red', tabs: [2, 7] },
            { name: 'C', color: 'green', tabs: [3, 2] },
          ],
        }),
        OFFERED,
      ),
    ).toEqual({
      ok: true,
      groups: [
        { name: 'A', color: 'blue', numbers: [1, 2] },
        { name: 'C', color: 'green', numbers: [3] },
      ],
    })
  })

  it('gives groups without a palette colour the first free one', () => {
    const result = parseProposal(
      json({
        groups: [
          { name: 'A', tabs: [1] },
          { name: 'B', color: 'grey', tabs: [2] },
          { name: 'C', color: 'magenta', tabs: [3] },
          { name: 'D', color: 'gray', tabs: [4] },
        ],
      }),
      OFFERED,
    )
    expect(result.ok && result.groups.map((group) => group.color)).toEqual([
      'blue',
      'grey',
      'red',
      'grey',
    ])
  })

  it('cleans hostile names: control, bidi and zero-width characters, length', () => {
    const result = parseProposal(
      json({
        groups: [
          { name: '‮evil​\n\u0000Name⁦  x', color: 'blue', tabs: [1] },
          { name: 'n'.repeat(150), color: 'red', tabs: [2] },
          { name: null, color: 'red', tabs: [3] },
          { name: '<img src=x onerror=alert(1)>', tabs: [4] },
        ],
      }),
      OFFERED,
    )
    expect(result).toMatchObject({ ok: true })
    const names = result.ok ? result.groups.map((group) => group.name) : []
    expect(names[0]).toBe('evilName x')
    expect(names[1]).toBe('n'.repeat(50))
    expect(names[2]).toBe('')
    // Shown as text only, so markup stays text (cut to 50 characters).
    expect(names[3]).toBe('<img src=x onerror=alert(1)>')
  })

  it('keeps at most maxGroups groups', () => {
    const offered = new Set(Array.from({ length: 40 }, (_, index) => index + 1))
    const result = parseProposal(
      json({
        groups: Array.from({ length: 20 }, (_, index) => ({
          name: `G${String(index)}`,
          tabs: [index + 1],
        })),
      }),
      offered,
    )
    expect(result.ok && result.groups).toHaveLength(TAB_ORGANIZER_LIMITS.maxGroups)
  })

  it.each([
    ['empty', ''],
    ['prose', 'I would group the news tabs together and the shopping ones apart.'],
    ['broken JSON', '{"groups": [{"name": "A", "tabs": [1, 2]'],
    ['wrong shape', json({ groups: { name: 'A', tabs: [1] } })],
    ['tabs not numbers', json({ groups: [{ name: 'A', tabs: ['one', 'two'] }] })],
    ['fractional numbers', json({ groups: [{ name: 'A', tabs: [1.5] }] })],
    ['no tabs key', json({ groups: [{ name: 'A' }] })],
    ['name too long', json({ groups: [{ name: 'x'.repeat(201), tabs: [1] }] })],
    [
      'too many groups',
      json({ groups: Array.from({ length: 41 }, () => ({ name: 'A', tabs: [1] })) }),
    ],
    [
      'too many numbers',
      json({ groups: [{ name: 'A', tabs: Array.from({ length: 201 }, () => 1) }] }),
    ],
    ['unclosed thinking', `<think>${json({ groups: [{ name: 'A', tabs: [1] }] })}`],
  ])('refuses %s', (_label, answer) => {
    expect(parseProposal(answer, OFFERED)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('refuses an answer past maxAnswerLength', () => {
    const answer = json({ groups: [{ name: 'A', tabs: [1] }] }).padEnd(
      TAB_ORGANIZER_LIMITS.maxAnswerLength + 1,
      ' ',
    )
    expect(parseProposal(answer, OFFERED)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('reports a valid proposal with no offered tab as empty', () => {
    expect(parseProposal(json({ groups: [{ name: 'A', tabs: [42, 43] }] }), OFFERED)).toEqual({
      ok: false,
      reason: 'empty',
    })
    expect(parseProposal(json({ groups: [] }), OFFERED)).toEqual({ ok: false, reason: 'empty' })
  })

  it('stays fast on hostile input of the largest size', () => {
    const hostile = [
      '<think>'.repeat(2000),
      '```'.repeat(6000),
      '{'.repeat(19_000),
      '["'.repeat(9000),
    ]
    for (const answer of hostile) {
      const started = performance.now()
      expect(parseProposal(answer.slice(0, TAB_ORGANIZER_LIMITS.maxAnswerLength), OFFERED).ok).toBe(
        false,
      )
      expect(performance.now() - started).toBeLessThan(500)
    }
  })
})
