import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  UNSAVED_INPUT_ELEMENT_LIMIT,
  UNSAVED_INPUT_FUNCTION,
  UNSAVED_INPUT_SCRIPT,
  UNSAVED_INPUT_WORLD_ID,
  unsavedInputAnswer,
} from './unsaved-input'

/**
 * The check runs on a minimal fake DOM here (the real one is covered by
 * tests/e2e/tab-discard-unsaved.spec.ts): only the properties it reads.
 */

const HTML = 'http://www.w3.org/1999/xhtml'

interface FakeElement {
  localName: string
  namespaceURI: string
  children: FakeElement[]
  parentElement: FakeElement | null
  ownerDocument: FakeDocument
  shadowRoot?: FakeRoot | null
  contentDocument?: FakeDocument | null
  attributes: Record<string, string>
  getAttribute(name: string): string | null
  [property: string]: unknown
}

interface FakeRoot {
  children: FakeElement[]
  ownerDocument: FakeDocument | null
}

interface FakeDocument extends FakeRoot {
  createTreeWalker(root: FakeRoot, show: number): { nextNode(): FakeElement | null }
  createElement(name: string): FakeElement
}

/** Elements under `root` in tree order (the root itself excluded). */
function descendants(root: FakeRoot): FakeElement[] {
  return root.children.flatMap((child) => [child, ...descendants(child)])
}

/** What a fresh `<input>` with these attributes reports as its value (sanitized). */
function sanitized(attributes: Record<string, string>): string {
  const value = attributes.value ?? ''
  if (attributes.type === 'range') {
    const min = Number(attributes.min ?? 0)
    const max = Number(attributes.max ?? 100)
    return value !== '' && Number.isFinite(Number(value)) ? value : String((min + max) / 2)
  }
  if (attributes.type === 'color') return /^#[0-9a-f]{6}$/u.test(value) ? value : '#000000'
  return value
}

function makeDocument(): FakeDocument {
  const doc: FakeDocument = {
    children: [],
    ownerDocument: null,
    createTreeWalker(root) {
      const nodes = descendants(root)
      let next = 0
      return { nextNode: () => nodes[next++] ?? null }
    },
    createElement(name) {
      const probe = element(doc, name, {})
      // As in Chromium: setting the type sanitizes the value once, with the attributes set
      // so far (a range typed first would keep the 0–100 midpoint).
      let stored: string | undefined
      probe.setAttribute = (attribute: string, value: string) => {
        probe.attributes[attribute] = value
        if (attribute === 'type') stored = sanitized(probe.attributes)
      }
      Object.defineProperty(probe, 'value', { get: () => stored ?? sanitized(probe.attributes) })
      return probe
    },
  }
  return doc
}

function element(
  doc: FakeDocument,
  localName: string,
  properties: Record<string, unknown>,
  attributes: Record<string, string> = {},
  children: FakeElement[] = [],
): FakeElement {
  const node: FakeElement = {
    localName,
    namespaceURI: HTML,
    children,
    parentElement: null,
    ownerDocument: doc,
    attributes: {
      ...(typeof properties.type === 'string' && { type: properties.type }),
      ...attributes,
    },
    getAttribute(name) {
      return this.attributes[name] ?? null
    },
    setAttribute(name: string, value: string) {
      this.attributes[name] = value
    },
    ...properties,
  }
  for (const child of children) child.parentElement = node
  return node
}

const text = (doc: FakeDocument, value: string, defaultValue = '') =>
  element(doc, 'input', { type: 'text', value, defaultValue }, { value: defaultValue })
const checkbox = (doc: FakeDocument, checked: boolean, defaultChecked = false) =>
  element(doc, 'input', { type: 'checkbox', checked, defaultChecked })
const option = (doc: FakeDocument, selected: boolean, defaultSelected = false, disabled = false) =>
  element(doc, 'option', { selected, defaultSelected, disabled })
const select = (doc: FakeDocument, options: FakeElement[], multiple = false, size = 0) => {
  const node = element(doc, 'select', { multiple, size }, {}, options)
  node.options = options
  return node
}

/** The check, evaluated in a fresh context: it relies on nothing but its argument. */
const check = runInNewContext(`(${UNSAVED_INPUT_FUNCTION})`) as (doc: FakeDocument) => unknown

/** A document holding `build(doc)`'s elements. */
const page = (build: (doc: FakeDocument) => FakeElement[]) => {
  const doc = makeDocument()
  doc.children = build(doc)
  return doc
}

describe('the unsaved-input check', () => {
  it('finds nothing in a form left as it loaded', () => {
    const doc = page((d) => [
      element(d, 'form', {}, {}, [
        text(d, 'prefilled', 'prefilled'),
        checkbox(d, true, true),
        element(d, 'input', { type: 'radio', checked: false, defaultChecked: false }),
        // No option marked selected: the first enabled one is, as a reset would do.
        select(d, [option(d, false, false, true), option(d, true), option(d, false)]),
        select(d, [option(d, false), option(d, true, true)]),
        select(d, [option(d, false), option(d, false)], true),
        // A list box (size > 1) selects nothing by default.
        select(d, [option(d, false), option(d, false)], false, 4),
        // Defaults that their types sanitize: a range's midpoint, a colour's black.
        element(
          d,
          'input',
          { type: 'range', value: '5', defaultValue: '' },
          { min: '0', max: '10' },
        ),
        element(d, 'input', { type: 'color', value: '#000000', defaultValue: '' }),
        element(d, 'input', { type: 'file', files: { length: 0 } }),
        element(d, 'textarea', { value: 'note', defaultValue: 'note' }),
      ]),
    ])
    expect(check(doc)).toBe(false)
  })

  it.each([
    ['typed text', (d: FakeDocument) => text(d, 'draft')],
    ['a ticked checkbox', (d: FakeDocument) => checkbox(d, true)],
    ['an unticked checkbox', (d: FakeDocument) => checkbox(d, false, true)],
    [
      'a picked radio button',
      (d: FakeDocument) =>
        element(d, 'input', { type: 'radio', checked: true, defaultChecked: false }),
    ],
    ['another option', (d: FakeDocument) => select(d, [option(d, false), option(d, true)])],
    [
      'another option than the default one',
      (d: FakeDocument) => select(d, [option(d, true), option(d, false, true)]),
    ],
    [
      'an option picked in a multiple select',
      (d: FakeDocument) => select(d, [option(d, false), option(d, true)], true),
    ],
    [
      'a moved slider',
      (d: FakeDocument) =>
        element(
          d,
          'input',
          { type: 'range', value: '7', defaultValue: '' },
          { min: '0', max: '10' },
        ),
    ],
    [
      'a picked date',
      (d: FakeDocument) =>
        element(d, 'input', { type: 'date', value: '2026-12-01', defaultValue: '' }),
    ],
    [
      'a chosen file',
      (d: FakeDocument) => element(d, 'input', { type: 'file', files: { length: 1 } }),
    ],
    ['edited text', (d: FakeDocument) => element(d, 'textarea', { value: 'b', defaultValue: 'a' })],
  ])('finds %s', (_name, control) => {
    expect(check(page((d) => [element(d, 'div', {}, {}, [control(d)])]))).toBe(true)
  })

  it('reads same-origin frames and open shadow roots, not cross-origin frames', () => {
    const inner = page((d) => [checkbox(d, true)])
    expect(check(page((d) => [element(d, 'iframe', { contentDocument: inner })]))).toBe(true)
    expect(check(page((d) => [element(d, 'frame', { contentDocument: inner })]))).toBe(true)
    // A cross-origin frame's document cannot be read.
    expect(check(page((d) => [element(d, 'iframe', { contentDocument: null })]))).toBe(false)

    const doc = makeDocument()
    const shadow: FakeRoot = { children: [checkbox(doc, true)], ownerDocument: doc }
    doc.children = [element(doc, 'my-widget', { shadowRoot: shadow })]
    expect(check(doc)).toBe(true)
  })

  it('ignores elements that are not HTML form controls', () => {
    const doc = page((d) => {
      const svg = element(d, 'input', { type: 'text', value: 'x', defaultValue: '' })
      svg.namespaceURI = 'http://www.w3.org/2000/svg'
      return [svg, element(d, 'div', { value: 'x', defaultValue: '' })]
    })
    expect(check(doc)).toBe(false)
  })

  it('counts a document too big to read as holding input', () => {
    const doc = page((d) =>
      Array.from({ length: UNSAVED_INPUT_ELEMENT_LIMIT + 1 }, () => element(d, 'p', {})),
    )
    expect(check(doc)).toBe(true)
  })

  it('applies the check to the page document in its own world', () => {
    expect(UNSAVED_INPUT_SCRIPT).toBe(`(${UNSAVED_INPUT_FUNCTION})(document)`)
    expect(runInNewContext(UNSAVED_INPUT_SCRIPT, { document: page(() => []) })).toBe(false)
    // Neither the page's main world (0) nor Electron's preload world (999).
    expect([0, 999]).not.toContain(UNSAVED_INPUT_WORLD_ID)
  })
})

describe('unsavedInputAnswer', () => {
  it('accepts only a boolean', () => {
    expect(unsavedInputAnswer(true)).toBe(true)
    expect(unsavedInputAnswer(false)).toBe(false)
    for (const other of [undefined, null, 'true', 1, {}, []]) {
      expect(unsavedInputAnswer(other)).toBeNull()
    }
  })
})
