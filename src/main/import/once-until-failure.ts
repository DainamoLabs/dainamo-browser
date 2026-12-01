/**
 * `create`'s promise, made on the first call and shared by later ones, unless it rejected:
 * then the next call tries again (a failed setup must not disable a feature until the app
 * restarts).
 */
export function onceUntilFailure<T>(create: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null
  return () => {
    pending ??= create().catch((error: unknown) => {
      pending = null
      throw error
    })
    return pending
  }
}
