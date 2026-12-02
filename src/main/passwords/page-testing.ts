import { runInNewContext } from 'node:vm'

/**
 * Tests only: a minimal DOM for running the real page scripts (page-scripts.ts) in a `vm`
 * context. A document has its window's origin (`defaultView.origin`, `"null"` when opaque),
 * its URL's origin (`location.origin`), inputs and frames.
 */

export interface FakeInput {
  readonly namespaceURI: string
  readonly localName: 'input'
  readonly type: string
  value: string
  readonly events: string[]
  readonly isConnected: boolean
  readonly disabled: boolean
  readonly readOnly: boolean
  readonly form: null
  readonly ownerDocument: FakeDocument
  getClientRects(): unknown[]
  closest(): null
  getAttribute(): null
  dispatchEvent(event: { type: string }): void
}

/** An iframe element: its document, or none (cross-origin, as Chromium answers). */
export interface FakeFrame {
  readonly localName: 'iframe'
  readonly contentDocument: FakeDocument | null
}

export interface FakeDocument {
  readonly defaultView: { readonly origin: string } | null
  readonly location: { readonly origin: string }
  activeElement: FakeInput | FakeFrame | null
  readonly inputs: FakeInput[]
  readonly frames: FakeFrame[]
  querySelectorAll(selector: string): readonly (FakeInput | FakeFrame)[]
  addEventListener(type: string): void
  readonly listeners: string[]
}

export interface FakeDocumentOptions {
  /** The window's origin (`self.origin`): `"null"` for an opaque one. */
  readonly origin: string
  /** The URL's origin, if it differs (a CSP-sandboxed document keeps its URL's). */
  readonly urlOrigin?: string
  /** Input types, in document order. */
  readonly inputs?: readonly string[]
  /** Frame documents; null for a frame whose document cannot be read. */
  readonly frames?: readonly (FakeDocument | null)[]
}

export function fakeDocument(options: FakeDocumentOptions): FakeDocument {
  const doc: FakeDocument = {
    defaultView: { origin: options.origin },
    location: { origin: options.urlOrigin ?? options.origin },
    activeElement: null,
    inputs: [],
    frames: [],
    listeners: [],
    querySelectorAll: (selector) => {
      if (selector === 'input') return doc.inputs
      if (selector === 'iframe, frame') return doc.frames
      return []
    },
    addEventListener(type) {
      doc.listeners.push(type)
    },
  }
  for (const type of options.inputs ?? []) {
    doc.inputs.push({
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      localName: 'input',
      type,
      value: '',
      events: [],
      isConnected: true,
      disabled: false,
      readOnly: false,
      form: null,
      ownerDocument: doc,
      getClientRects: () => [{}],
      closest: () => null,
      getAttribute: () => null,
      dispatchEvent(event) {
        this.events.push(event.type)
      },
    })
  }
  for (const inner of options.frames ?? []) {
    doc.frames.push({ localName: 'iframe', contentDocument: inner })
  }
  return doc
}

/** Runs a page script with `document` as its document; a fresh isolated world each time. */
export function runPageScript(code: string, document: FakeDocument): unknown {
  return runInNewContext(code, {
    document,
    Event: class {
      constructor(readonly type: string) {}
    },
  })
}
