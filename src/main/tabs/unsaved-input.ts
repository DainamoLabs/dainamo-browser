/**
 * The unsaved-input check (D-082): before a tab is discarded, main asks its page whether a
 * form control holds input the user has not submitted, including changes made only with
 * the mouse (a checkbox, a select, a slider, a picked file) that `input-event` typing
 * detection cannot see.
 *
 * The script is fixed (no page-supplied or dynamic code), only reads the DOM and returns a
 * boolean. It runs in its own isolated world, so page script cannot change the built-ins,
 * prototypes or wrappers it uses; a page can only change the shared DOM, and a page that
 * makes itself look clean only loses its own state. It never runs with a user gesture.
 */

/**
 * The isolated world the check runs in. 0 is the page's main world and 999 the world
 * Electron uses for preloads (internal pages); this one is used for nothing else.
 */
export const UNSAVED_INPUT_WORLD_ID = 1081

/** Elements visited at most; a bigger document counts as having unsaved input. */
export const UNSAVED_INPUT_ELEMENT_LIMIT = 200_000

/**
 * The check, as the source of a function of the document to read. It walks the document,
 * open shadow roots and same-origin frames (`contentDocument` is null for cross-origin
 * ones, which it cannot read), and compares every form control with its default:
 * `checked`/`defaultChecked`, each option's `selected` with the selectedness a form reset
 * would give it, `value`/`defaultValue` (an `<input>`'s default as its type sanitizes it,
 * e.g. a range's midpoint or a colour's `#000000`), and chosen files.
 */
export const UNSAVED_INPUT_FUNCTION = `function hasUnsavedInput(document) {
  'use strict'
  const HTML = 'http://www.w3.org/1999/xhtml'
  const LIMIT = ${UNSAVED_INPUT_ELEMENT_LIMIT}
  let visited = 0
  const optionDisabled = (option) => {
    if (option.disabled) return true
    const parent = option.parentElement
    return parent !== null && parent.localName === 'optgroup' && parent.disabled === true
  }
  const selectChanged = (select) => {
    const options = select.options
    const count = options.length
    let lastDefault = -1
    for (let i = 0; i < count; i++) if (options[i].defaultSelected) lastDefault = i
    let firstEnabled = -1
    if (!select.multiple && lastDefault === -1 && select.size <= 1) {
      for (let i = 0; i < count; i++) {
        if (!optionDisabled(options[i])) {
          firstEnabled = i
          break
        }
      }
    }
    for (let i = 0; i < count; i++) {
      const option = options[i]
      const expected = select.multiple
        ? option.defaultSelected
        : lastDefault === -1
          ? i === firstEnabled
          : i === lastDefault
      if (option.selected !== expected) return true
    }
    return false
  }
  const sanitizedDefault = (input) => {
    const probe = input.ownerDocument.createElement('input')
    // The type goes last: changing it sanitizes the value with the bounds set so far.
    for (const name of ['min', 'max', 'step', 'multiple', 'value', 'type']) {
      const value = input.getAttribute(name)
      if (value !== null) probe.setAttribute(name, value)
    }
    return probe.value
  }
  const changed = (element) => {
    if (element.namespaceURI !== HTML) return false
    switch (element.localName) {
      case 'select':
        return selectChanged(element)
      case 'textarea':
        return element.value !== element.defaultValue
      case 'input': {
        const type = element.type
        if (type === 'checkbox' || type === 'radio') return element.checked !== element.defaultChecked
        if (type === 'file') return element.files !== null && element.files.length > 0
        return element.value !== element.defaultValue && element.value !== sanitizedDefault(element)
      }
      default:
        return false
    }
  }
  const scan = (root) => {
    const walker = (root.ownerDocument || root).createTreeWalker(root, 1)
    for (let element = walker.nextNode(); element !== null; element = walker.nextNode()) {
      visited += 1
      if (visited > LIMIT) return true
      if (changed(element)) return true
      if (element.shadowRoot && scan(element.shadowRoot)) return true
      if (element.localName === 'iframe' || element.localName === 'frame') {
        const inner = element.contentDocument
        if (inner && scan(inner)) return true
      }
    }
    return false
  }
  return scan(document)
}`

/** The script main runs in the page's isolated world: the check applied to `document`. */
export const UNSAVED_INPUT_SCRIPT = `(${UNSAVED_INPUT_FUNCTION})(document)`

/**
 * The check's answer, or null if it is not one (only `true` or `false` are; anything else
 * counts as no answer).
 */
export function unsavedInputAnswer(result: unknown): boolean | null {
  return typeof result === 'boolean' ? result : null
}

/**
 * Whether the page has had user activation (D-081), read in the same isolated world just
 * before a discard's unload, which itself gives the page activation. Read-only; a boolean.
 */
export const PAGE_ACTIVATION_SCRIPT = 'navigator.userActivation.hasBeenActive === true'

/**
 * A no-op answered by the page (D-081): once it returns, the page's answer to a cancelled
 * unload, sent before it, has reached main, so a repeated unload is not dropped.
 */
export const PAGE_ROUND_TRIP_SCRIPT = 'true'
