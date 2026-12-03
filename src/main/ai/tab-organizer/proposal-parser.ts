import { z } from 'zod'
import {
  cleanTabGroupName,
  isTabGroupColor,
  nextTabGroupColor,
  type TabGroupColor,
} from '@shared/tab-groups'
import { TAB_ORGANIZER_LIMITS } from '@shared/tab-organizer'

/** A group of a validated proposal: tab numbers that were offered, each in one group only. */
export interface ProposedGroup {
  readonly name: string
  readonly color: TabGroupColor
  readonly numbers: readonly number[]
}

export type ProposalParse =
  | { readonly ok: true; readonly groups: readonly ProposedGroup[] }
  /** `invalid`: no JSON proposal of the right shape; `empty`: no group kept a tab. */
  | { readonly ok: false; readonly reason: 'invalid' | 'empty' }

const L = TAB_ORGANIZER_LIMITS

/** A tab number as models write it: 3, or "3" (or "#3"). Other values fail the schema. */
const rawNumber = z.union([
  z.number().int().min(0).max(1_000_000),
  z
    .string()
    .regex(/^\s*#?\d{1,6}\s*$/)
    .transform((text) => Number(text.replace('#', ''))),
])

/**
 * The answer's shape, strictly bounded (D-153): at most `maxRawGroups` groups of at most
 * `maxRawTabsPerGroup` numbers, names of at most `maxRawNameLength` characters. Anything past
 * a bound makes the whole answer invalid; unknown keys are ignored.
 */
const rawGroupSchema = z.object({
  name: z.string().max(L.maxRawNameLength).nullish(),
  title: z.string().max(L.maxRawNameLength).nullish(),
  color: z.string().max(32).nullish(),
  colour: z.string().max(32).nullish(),
  tabs: z.array(rawNumber).max(L.maxRawTabsPerGroup),
})
const rawProposalSchema = z.object({ groups: z.array(rawGroupSchema).max(L.maxRawGroups) })

/** How many `{` (and `[`) positions are tried as the start of the JSON. */
const MAX_JSON_STARTS = 4

/**
 * The text without reasoning models' `<think>…</think>` blocks (Ollama and llama.cpp put
 * them before the answer); an unclosed one hides the rest. Linear: one forward scan.
 */
function withoutThinking(text: string): string {
  const lower = text.toLowerCase()
  let kept = ''
  let at = 0
  for (;;) {
    const open = lower.indexOf('<think>', at)
    if (open === -1) return kept + text.slice(at)
    kept += text.slice(at, open)
    const close = lower.indexOf('</think>', open)
    if (close === -1) return kept
    at = close + '</think>'.length
  }
}

/** The insides of fenced code blocks (```json … ```), as many models wrap JSON. Linear. */
function fencedBlocks(text: string): string[] {
  const blocks: string[] = []
  let at = 0
  for (;;) {
    const open = text.indexOf('```', at)
    if (open === -1) return blocks
    const close = text.indexOf('```', open + 3)
    if (close === -1) return blocks
    // The info string (`json`) runs to the end of the opening line.
    const inner = text.slice(open + 3, close)
    const newline = inner.indexOf('\n')
    const info = newline === -1 ? '' : inner.slice(0, newline)
    const body = (/^[a-zA-Z]*\s*$/.test(info) ? inner.slice(newline + 1) : inner).trim()
    if (body !== '') blocks.push(body)
    at = close + 3
  }
}

/**
 * The first balanced `{…}` or `[…]` from `start` (strings and escapes respected), or null.
 * Linear in the text's length.
 */
function balancedFrom(text: string, start: number): string | null {
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return null
}

/** The texts that may hold the JSON, most likely first. */
function candidates(answer: string): string[] {
  const text = withoutThinking(answer).trim()
  const found = [text, ...fencedBlocks(text)]
  for (const open of ['{', '[']) {
    let at = text.indexOf(open)
    for (let tries = 0; at !== -1 && tries < MAX_JSON_STARTS; tries += 1) {
      const block = balancedFrom(text, at)
      if (block !== null) found.push(block)
      at = text.indexOf(open, at + 1)
    }
  }
  return found
}

/** The candidate as JSON, or undefined when it is not JSON (then the next one is tried). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/** A colour as a model may write it: any case, and "gray" for grey. Null if not in the palette. */
function colorOf(raw: string | null | undefined): TabGroupColor | null {
  if (raw === null || raw === undefined) return null
  const value = raw.trim().toLowerCase()
  const color = value === 'gray' ? 'grey' : value
  return isTabGroupColor(color) ? color : null
}

/**
 * The model's answer as a proposal (D-153). Lenient about where the JSON is (alone, in a code
 * fence, or inside other text, after any thinking block; a bare array of groups is accepted),
 * strict about what it holds (`rawProposalSchema`). Then: numbers not offered are dropped, a
 * number already in an earlier group (or twice in one) is dropped, groups left without tabs
 * are dropped, at most `maxGroups` groups are kept, names are cleaned like any group name
 * (control, bidi and zero-width characters removed, whitespace collapsed, at most 50
 * characters) and a colour outside the palette gets the first one no other group has.
 * Nothing here is applied: the result is only shown as a proposal.
 */
export function parseProposal(answer: string, offered: ReadonlySet<number>): ProposalParse {
  if (answer.length > L.maxAnswerLength) return { ok: false, reason: 'invalid' }
  let raw: z.output<typeof rawProposalSchema> | null = null
  for (const candidate of candidates(answer)) {
    const json = parseJson(candidate)
    if (json === undefined) continue
    const result = rawProposalSchema.safeParse(Array.isArray(json) ? { groups: json } : json)
    if (result.success) {
      raw = result.data
      break
    }
  }
  if (raw === null) return { ok: false, reason: 'invalid' }

  const taken = new Set<number>()
  const pending: { name: string; color: TabGroupColor | null; numbers: number[] }[] = []
  for (const group of raw.groups) {
    if (pending.length >= L.maxGroups) break
    const numbers: number[] = []
    for (const number of group.tabs) {
      if (!offered.has(number) || taken.has(number)) continue
      taken.add(number)
      numbers.push(number)
    }
    if (numbers.length === 0) continue
    pending.push({
      name: cleanTabGroupName(group.name ?? group.title ?? ''),
      color: colorOf(group.color ?? group.colour),
      numbers,
    })
  }
  if (pending.length === 0) return { ok: false, reason: 'empty' }
  // Groups without a usable colour get the first one no other group of the proposal has.
  const used = pending.flatMap((group) => (group.color === null ? [] : [group.color]))
  const groups = pending.map((group): ProposedGroup => {
    let { color } = group
    if (color === null) {
      color = nextTabGroupColor(used)
      used.push(color)
    }
    return { name: group.name, color, numbers: group.numbers }
  })
  return { ok: true, groups }
}
