import { toSandboxSchema, type FromSandbox, type SourcePart } from '../protocol'
import { runImportJob, SourceFailedError, type PartSink, type SandboxIo } from './run-job'

/** The sandbox's end of the port main handed it (a MessagePort; a fake in tests). */
export interface PortLike {
  postMessage(message: FromSandbox): void
  close(): void
  onmessage: ((event: { readonly data: unknown }) => void) | null
}

/** A source being received: its parts, where their bytes go, and how far it got. */
interface Reading {
  readonly source: number
  readonly sinkFor: (part: SourcePart, size: number) => PartSink
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
  /** A part has no sink when its sink could not be made: its bytes are dropped. */
  parts: { readonly size: number; readonly sink: PartSink | null }[] | null
  index: number
  offset: number
  /** Why the source cannot be used (no memory for it, a part it did not expect). */
  failure: { readonly error: unknown } | null
}

/** Main sent something it never sends, or out of turn. */
class UnexpectedMessageError extends Error {
  constructor(what: string) {
    super(`unexpected message from main: ${what}`)
    this.name = 'UnexpectedMessageError'
  }
}

/**
 * Runs the import sandbox's side of the protocol (D-071, D-087) on `port`: one job, the
 * sources it asks for, and pacing by `next`. Anything main would never send ends the
 * session: the port closes, which main sees as the sandbox stopping.
 */
export function serveImportPort(
  port: PortLike,
  run: (job: Parameters<typeof runImportJob>[0], io: SandboxIo) => Promise<void> = runImportJob,
): void {
  let started = false
  let stopped = false
  let waiting: (() => void) | null = null
  let reading: Reading | null = null

  const stop = () => {
    if (stopped) return
    stopped = true
    const current = reading
    reading = null
    if (current !== null) {
      for (const { sink } of current.parts ?? []) sink?.discard()
      current.reject(new UnexpectedMessageError('session stopped'))
    }
    port.onmessage = null
    port.close()
  }

  const io: SandboxIo = {
    send: (message) =>
      new Promise((resolve) => {
        waiting = resolve
        port.postMessage(message)
      }),
    read: (source, again, sinkFor) =>
      new Promise((resolve, reject) => {
        if (reading !== null) {
          reject(new UnexpectedMessageError('two reads at once'))
          return
        }
        reading = {
          source,
          sinkFor,
          resolve,
          reject,
          parts: null,
          index: 0,
          offset: 0,
          failure: null,
        }
        port.postMessage({ type: 'read', source, again })
      }),
  }

  /** Moves past parts that are complete (an empty part needs no chunk). */
  const skipComplete = (current: Reading, parts: NonNullable<Reading['parts']>) => {
    while (current.index < parts.length && current.offset === parts[current.index]?.size) {
      current.index += 1
      current.offset = 0
    }
  }

  const handle = (data: unknown) => {
    const parsed = toSandboxSchema.safeParse(data)
    if (!parsed.success) throw new UnexpectedMessageError('invalid')
    const message = parsed.data
    switch (message.type) {
      case 'job':
        if (started) throw new UnexpectedMessageError('second job')
        started = true
        run(message.job, io).catch(() => {
          // runImportJob reports source problems itself; this is a bug or out of memory.
          // Main sees the port close and reports the import as failed.
          stop()
        })
        return
      case 'next': {
        const resume = waiting
        if (resume === null) throw new UnexpectedMessageError('next')
        waiting = null
        resume()
        return
      }
      case 'source': {
        const current = reading
        if (current?.parts !== null || message.source !== current.source)
          throw new UnexpectedMessageError('source')
        const parts: NonNullable<Reading['parts']> = []
        current.parts = parts
        for (const { part, size } of message.parts) {
          let sink: PartSink | null = null
          if (current.failure === null) {
            try {
              sink = current.sinkFor(part, size)
            } catch (error) {
              // Reported once every byte arrived, so the protocol stays in step.
              current.failure = { error }
            }
          }
          parts.push({ size, sink })
        }
        skipComplete(current, parts)
        return
      }
      case 'chunk': {
        const parts = reading?.parts
        const current = reading
        if (current === null || parts === null || parts === undefined)
          throw new UnexpectedMessageError('chunk')
        const part = parts[current.index]
        // Chunks never span two parts.
        if (part === undefined || current.offset + message.bytes.byteLength > part.size)
          throw new UnexpectedMessageError('chunk size')
        part.sink?.write(message.bytes)
        current.offset += message.bytes.byteLength
        skipComplete(current, parts)
        port.postMessage({ type: 'chunk-received' })
        return
      }
      case 'source-end': {
        const current = reading
        const parts = current?.parts
        if (current === null || parts === null || parts === undefined)
          throw new UnexpectedMessageError('source-end')
        if (current.index !== parts.length) throw new UnexpectedMessageError('missing bytes')
        reading = null
        try {
          if (current.failure !== null) throw current.failure.error
          for (const { sink } of parts) sink?.finish()
        } catch (error) {
          for (const { sink } of parts) sink?.discard()
          current.reject(error)
          return
        }
        current.resolve()
        return
      }
      case 'source-failed': {
        const current = reading
        if (current?.source !== message.source) throw new UnexpectedMessageError('source-failed')
        reading = null
        for (const { sink } of current.parts ?? []) sink?.discard()
        current.reject(new SourceFailedError(message.reason, message.detail))
        return
      }
    }
  }

  port.onmessage = (event) => {
    if (stopped) return
    try {
      handle(event.data)
    } catch {
      // Main never sends anything else: stop rather than guess.
      stop()
    }
  }
}
