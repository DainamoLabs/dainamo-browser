import { MAX_SHORTCUTS, shortcutTitleOf, shortcutUrlOf } from '@shared/shortcuts'
import type { Logger } from '../logging'
import type { Shortcut, ShortcutChanges, ShortcutRepository } from '../storage/shortcut-repository'

/** A shortcut URL that is not a web page. */
export class InvalidShortcutUrlError extends Error {
  constructor() {
    super('shortcuts can only open web pages')
    this.name = 'InvalidShortcutUrlError'
  }
}

export class ShortcutNotFoundError extends Error {
  constructor(readonly id: number) {
    super(`no shortcut ${id}`)
    this.name = 'ShortcutNotFoundError'
  }
}

/** The new-tab page already holds MAX_SHORTCUTS. */
export class ShortcutLimitError extends Error {
  constructor() {
    super(`at most ${MAX_SHORTCUTS} shortcuts`)
    this.name = 'ShortcutLimitError'
  }
}

/**
 * The new-tab page's shortcuts. URLs are normalised with `shortcutUrlOf` (http(s) only, no
 * credentials) and titles bounded, whatever the page sends. The URLs of user-chosen shortcuts
 * (not untouched defaults, D-023) are kept in memory so their favicon links outlive history
 * like bookmarks' do.
 */
export interface ShortcutService {
  list(): Promise<Shortcut[]>
  /** Throws InvalidShortcutUrlError or ShortcutLimitError. */
  add(shortcut: { readonly url: string; readonly title: string }): Promise<Shortcut>
  /** Throws ShortcutNotFoundError or InvalidShortcutUrlError. */
  update(id: number, changes: ShortcutChanges): Promise<Shortcut>
  /** Removing a shortcut that no longer exists is a no-op. */
  remove(id: number): Promise<void>
  /** Moves a shortcut to `toIndex` and resolves to the new order. Throws ShortcutNotFoundError. */
  move(id: number, toIndex: number): Promise<Shortcut[]>
  /** The URL of every user-chosen shortcut (untouched defaults are not included). */
  urls(): ReadonlySet<string>
  /**
   * `listener` hears each URL that no user-chosen shortcut has any more (removed or
   * re-pointed).
   */
  onUrlReleased(listener: (url: string) => void): () => void
}

export async function createShortcutService(
  repository: ShortcutRepository,
  log: Logger,
): Promise<ShortcutService> {
  /** User-chosen shortcut URL → number of such shortcuts with it. */
  const counts = new Map<string, number>()
  /** Adjusts `url`'s count; true when it drops to none. */
  const count = (url: string, delta: number): boolean => {
    const next = (counts.get(url) ?? 0) + delta
    if (next > 0) counts.set(url, next)
    else counts.delete(url)
    return next <= 0
  }
  for (const { url, userChosen } of await repository.list()) if (userChosen) count(url, 1)

  const releaseListeners = new Set<(url: string) => void>()
  const released = (url: string) => {
    for (const listener of releaseListeners) {
      try {
        listener(url)
      } catch (error) {
        log.error('shortcut listener failed', { error })
      }
    }
  }

  const normalise = (url: string): string => {
    const normalised = shortcutUrlOf(url)
    if (normalised === null) throw new InvalidShortcutUrlError()
    return normalised
  }

  return {
    list: () => repository.list(),

    async add({ url, title }) {
      const added = await repository.add(
        { url: normalise(url), title: shortcutTitleOf(title) },
        MAX_SHORTCUTS,
      )
      if (added === null) throw new ShortcutLimitError()
      count(added.url, 1)
      return added
    },

    async update(id, changes) {
      const url = changes.url === undefined ? undefined : normalise(changes.url)
      const before = (await repository.list()).find((shortcut) => shortcut.id === id)
      if (before === undefined) throw new ShortcutNotFoundError(id)
      const updated = await repository.update(id, {
        ...(url !== undefined && { url }),
        ...(changes.title !== undefined && { title: shortcutTitleOf(changes.title) }),
      })
      if (updated === null) throw new ShortcutNotFoundError(id)
      if (updated.userChosen) count(updated.url, 1)
      if (before.userChosen && count(before.url, -1)) released(before.url)
      return updated
    },

    async remove(id) {
      const removed = await repository.remove(id)
      if (removed?.userChosen === true && count(removed.url, -1)) released(removed.url)
    },

    async move(id, toIndex) {
      const order = await repository.move(id, toIndex)
      if (order === null) throw new ShortcutNotFoundError(id)
      return order
    },

    urls: () => new Set(counts.keys()),

    onUrlReleased(listener) {
      releaseListeners.add(listener)
      return () => {
        releaseListeners.delete(listener)
      }
    },
  }
}
