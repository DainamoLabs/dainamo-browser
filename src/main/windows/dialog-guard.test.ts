import { describe, expect, it } from 'vitest'
import { createDialogGuard, DialogAlreadyOpenError } from './dialog-guard'

describe('dialog guard', () => {
  it('allows one dialog per window at a time, whatever asks for it', async () => {
    const guard = createDialogGuard()
    let close: (path: string | null) => void = () => undefined
    const first = guard.run(
      1,
      () =>
        new Promise<string | null>((resolve) => {
          close = resolve
        }),
    )
    await expect(guard.run(1, () => Promise.resolve('other'))).rejects.toBeInstanceOf(
      DialogAlreadyOpenError,
    )
    // Another window is independent.
    await expect(guard.run(2, () => Promise.resolve('elsewhere'))).resolves.toBe('elsewhere')
    close('/chosen')
    await expect(first).resolves.toBe('/chosen')
    // Closed: the window may open a dialog again, also after one that failed.
    await expect(guard.run(1, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(guard.run(1, () => Promise.resolve(null))).resolves.toBeNull()
  })
})
