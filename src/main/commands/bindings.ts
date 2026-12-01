import type { Platform } from '@shared/platform'

/**
 * Browser commands and their keyboard shortcuts (docs/phase-1-plan.md, "Keyboard
 * shortcuts"; D-030, D-031). Pure and Electron-free: the menu and the `before-input-event`
 * dispatcher both read these definitions, so a shortcut is declared once.
 */
export const TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8] as const
export type TabNumber = (typeof TAB_NUMBERS)[number]

export type CommandId =
  | 'new-tab'
  | 'new-window'
  | 'new-private-window'
  | 'close-tab'
  | 'reopen-closed-tab'
  | 'focus-address-bar'
  | 'reload'
  | 'hard-reload'
  | 'stop'
  | 'back'
  | 'forward'
  | 'next-tab'
  | 'previous-tab'
  | `select-tab-${TabNumber}`
  | 'select-last-tab'
  | 'bookmark-tab'
  | 'show-bookmarks'
  | 'toggle-bookmarks-bar'
  | 'focus-bookmarks-bar'
  | 'show-history'
  | 'show-downloads'
  | 'show-settings'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'toggle-ai-sidebar'
  | 'find'
  | 'find-next'
  | 'find-previous'
  | 'print'

/**
 * A key combination. `primary` is Cmd on macOS and Ctrl elsewhere; `ctrl` is the Control key
 * itself (macOS Ctrl+Tab). Modifiers must match exactly, so Ctrl+Alt (AltGr on Windows)
 * combinations never trigger a Ctrl shortcut.
 *
 * `key` is a `KeyboardEvent.key` value: a lower-case letter, a digit, punctuation, a named
 * key (`Tab`, `ArrowLeft`, `F5`, …) or a numpad key by its `code` (`NumpadAdd`).
 */
export interface KeyBinding {
  readonly key: string
  readonly primary?: boolean
  readonly ctrl?: boolean
  readonly alt?: boolean
  readonly shift?: boolean
}

export interface CommandDefinition {
  readonly id: CommandId
  /** Menu label. */
  readonly label: string
  /** The first binding is the one the menu shows; all of them work. */
  readonly bindings: readonly KeyBinding[]
  /** Held keys repeat the command (tab switching, zoom); others run once per press. */
  readonly repeats: boolean
  /**
   * The key still reaches the page (Esc must keep closing a page's dialogs); the command
   * runs only from tab content, alongside it. Every other command is reserved: the page
   * never sees its keys and cannot block it.
   */
  readonly passThrough: boolean
  /**
   * The page gets the key first and may keep it (`preventDefault`), as in Chrome (D-037):
   * the `before-input-event` dispatcher leaves it alone and the command runs from its menu
   * accelerator, which Chromium only reaches with keys the page did not handle. Every
   * binding of such a command is a menu accelerator (aliases as hidden items). macOS only:
   * elsewhere the find and print keys are reserved like other shortcuts.
   */
  readonly pageFirst: boolean
}

const primary = (key: string, extra: Omit<KeyBinding, 'key' | 'primary'> = {}): KeyBinding => ({
  key,
  primary: true,
  ...extra,
})

const define = (
  id: CommandId,
  label: string,
  bindings: readonly KeyBinding[],
  options: {
    readonly repeats?: boolean
    readonly passThrough?: boolean
    readonly pageFirst?: boolean
  } = {},
): CommandDefinition => ({
  id,
  label,
  bindings,
  repeats: options.repeats ?? false,
  passThrough: options.passThrough ?? false,
  pageFirst: options.pageFirst ?? false,
})

/** Every command with its bindings on `platform`. */
export function commandDefinitions(platform: Platform): readonly CommandDefinition[] {
  const mac = platform === 'darwin'
  return [
    define('new-tab', 'New Tab', [primary('t')]),
    define('new-window', 'New Window', [primary('n')]),
    define('new-private-window', 'New Private Window', [primary('n', { shift: true })]),
    define('close-tab', 'Close Tab', [primary('w')]),
    define('reopen-closed-tab', 'Reopen Closed Tab', [primary('t', { shift: true })]),
    define('focus-address-bar', mac ? 'Open Location…' : 'Open Location', [
      primary('l'),
      { key: 'F6' },
      ...(mac ? [] : [{ key: 'd', alt: true }]),
    ]),
    define('reload', 'Reload This Page', [primary('r'), { key: 'F5' }]),
    define('hard-reload', 'Hard Reload This Page', [
      primary('r', { shift: true }),
      ...(mac ? [] : [primary('F5'), { key: 'F5', shift: true }]),
    ]),
    define('stop', 'Stop', [{ key: 'Escape' }], { passThrough: true }),
    define('back', 'Back', mac ? [primary('[')] : [{ key: 'ArrowLeft', alt: true }], {
      repeats: true,
    }),
    define('forward', 'Forward', mac ? [primary(']')] : [{ key: 'ArrowRight', alt: true }], {
      repeats: true,
    }),
    define(
      'next-tab',
      'Select Next Tab',
      [
        { key: 'Tab', ctrl: true },
        ...(mac
          ? [primary('ArrowRight', { alt: true }), primary(']', { shift: true })]
          : [primary('PageDown')]),
      ],
      { repeats: true },
    ),
    define(
      'previous-tab',
      'Select Previous Tab',
      [
        { key: 'Tab', ctrl: true, shift: true },
        ...(mac
          ? [primary('ArrowLeft', { alt: true }), primary('[', { shift: true })]
          : [primary('PageUp')]),
      ],
      { repeats: true },
    ),
    ...TAB_NUMBERS.map((n) => define(`select-tab-${n}`, `Select Tab ${n}`, [primary(String(n))])),
    define('select-last-tab', 'Select Last Tab', [primary('9')]),
    define('bookmark-tab', 'Bookmark This Tab…', [primary('d')]),
    define('show-bookmarks', 'Show All Bookmarks', []),
    define('toggle-bookmarks-bar', 'Toggle Bookmarks Bar', [primary('b', { shift: true })]),
    // Chrome's Alt+Shift+B on Windows and Linux; Cmd+Option+Shift+B on macOS (D-077), where
    // Option+Shift+B alone types a character.
    define('focus-bookmarks-bar', 'Focus Bookmarks Bar', [
      mac ? primary('b', { alt: true, shift: true }) : { key: 'b', alt: true, shift: true },
    ]),
    define(
      'show-history',
      'Show Full History',
      mac ? [primary('y'), primary('h', { shift: true })] : [primary('h')],
    ),
    define(
      'show-downloads',
      'Show Downloads',
      mac ? [primary('j', { shift: true })] : [primary('j')],
    ),
    define('show-settings', mac ? 'Settings…' : 'Settings', [primary(',')]),
    define(
      'zoom-in',
      'Zoom In',
      [primary('='), primary('=', { shift: true }), primary('+'), primary('NumpadAdd')],
      { repeats: true },
    ),
    define(
      'zoom-out',
      'Zoom Out',
      [primary('-'), primary('-', { shift: true }), primary('NumpadSubtract')],
      { repeats: true },
    ),
    define('zoom-reset', 'Actual Size', [primary('0'), primary('Numpad0')]),
    define('toggle-ai-sidebar', 'Toggle AI Sidebar', [primary('.', { shift: true })]),
    // On macOS pages such as online editors may take these keys for their own search; on
    // Windows and Linux the browser keeps them, as the menu route there is unverified (D-037).
    define('find', mac ? 'Find…' : 'Find', [primary('f')], { pageFirst: mac }),
    define('find-next', 'Find Next', [primary('g'), ...(mac ? [] : [{ key: 'F3' }])], {
      pageFirst: mac,
    }),
    define(
      'find-previous',
      'Find Previous',
      [primary('g', { shift: true }), ...(mac ? [] : [{ key: 'F3', shift: true }])],
      { pageFirst: mac },
    ),
    // Like find (D-037, D-045): web apps (online editors) print their own way on macOS.
    define('print', mac ? 'Print…' : 'Print', [primary('p')], { pageFirst: mac }),
  ]
}

/** The parts of an Electron `Input` (before-input-event) a binding is matched against. */
export interface KeyInput {
  readonly type: string
  readonly key: string
  readonly code: string
  readonly meta: boolean
  readonly control: boolean
  readonly alt: boolean
  readonly shift: boolean
}

/** Physical keys of punctuation and digits, used when the layout changes the key value. */
const CODE_OF: Readonly<Record<string, string>> = {
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '.': 'Period',
  ',': 'Comma',
  '=': 'Equal',
  '-': 'Minus',
  ...Object.fromEntries(
    ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => [d, `Digit${d}`]),
  ),
}

const LATIN_LETTER = /^[a-z]$/i

/**
 * Whether the pressed key is the binding's key: by its value first; with `byCode`, by the
 * physical key, for layouts that change the value (shifted punctuation, AZERTY digits,
 * non-Latin letters).
 */
function keyMatches(bindingKey: string, input: KeyInput, byCode: boolean): boolean {
  if (bindingKey.startsWith('Numpad')) return input.code === bindingKey
  if (LATIN_LETTER.test(bindingKey)) {
    if (input.key.toLowerCase() === bindingKey) return true
    // Non-Latin layouts (Cyrillic, Greek, …) report another letter: fall back to the
    // physical key, as Chrome does. Latin layouts (Dvorak, AZERTY) keep their own letters.
    return (
      byCode && !LATIN_LETTER.test(input.key) && input.code === `Key${bindingKey.toUpperCase()}`
    )
  }
  if (input.key === bindingKey) return true
  const code = CODE_OF[bindingKey]
  return byCode && code !== undefined && input.code === code
}

export interface Modifiers {
  readonly meta: boolean
  readonly control: boolean
  readonly alt: boolean
  readonly shift: boolean
}

/** The modifier keys a binding needs on `platform`. */
export function modifiersOf(binding: KeyBinding, platform: Platform): Modifiers {
  const mac = platform === 'darwin'
  return {
    meta: mac && binding.primary === true,
    control: binding.ctrl === true || (!mac && binding.primary === true),
    alt: binding.alt === true,
    shift: binding.shift === true,
  }
}

function bindingMatches(
  binding: KeyBinding,
  input: KeyInput,
  platform: Platform,
  byCode: boolean,
): boolean {
  const wanted = modifiersOf(binding, platform)
  return (
    input.meta === wanted.meta &&
    input.control === wanted.control &&
    input.alt === wanted.alt &&
    input.shift === wanted.shift &&
    keyMatches(binding.key, input, byCode)
  )
}

/** The command a key press triggers, if any. Only key-down events trigger commands. */
export function matchCommand(
  definitions: readonly CommandDefinition[],
  input: KeyInput,
  platform: Platform,
): CommandDefinition | undefined {
  if (input.type !== 'keyDown') return undefined
  const find = (byCode: boolean) =>
    definitions.find((definition) =>
      definition.bindings.some((binding) => bindingMatches(binding, input, platform, byCode)),
    )
  // The key's own value wins (a German keyboard's + key is zoom in, not Cmd+]); the physical
  // key only decides when no command has that value.
  return find(false) ?? find(true)
}

const ACCELERATOR_KEYS: Readonly<Record<string, string>> = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  '+': 'Plus',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  Numpad0: 'num0',
}

/** Electron's accelerator string for a binding (menus display it). */
export function acceleratorOf(binding: KeyBinding): string {
  const parts: string[] = []
  if (binding.primary === true) parts.push('CmdOrCtrl')
  if (binding.ctrl === true) parts.push('Ctrl')
  if (binding.alt === true) parts.push('Alt')
  if (binding.shift === true) parts.push('Shift')
  const key =
    ACCELERATOR_KEYS[binding.key] ??
    (LATIN_LETTER.test(binding.key) ? binding.key.toUpperCase() : binding.key)
  parts.push(key)
  return parts.join('+')
}
