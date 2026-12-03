import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface FixtureResponse {
  readonly body: string | Uint8Array
  readonly type: string
  /** The HTTP status; 200 by default. */
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  /** Delays the response, e.g. to observe a page while it is loading. */
  readonly delayMs?: number
  /** Sends the body, then drops the connection before the declared length is reached. */
  readonly truncate?: boolean
  /**
   * Streams `totalBytes` of zeros (declared in Content-Length) in chunks, one every
   * `intervalMs`, instead of `body`: a slow download.
   */
  readonly stream?: {
    readonly totalBytes: number
    readonly chunkBytes: number
    readonly intervalMs: number
  }
}

/** A response: an HTML body, or a full response. */
export type FixtureReply = string | FixtureResponse

/**
 * A route answered from the whole request body (e.g. a model server scripted per request):
 * the reply waits until the body has arrived. A promise that never settles leaves the
 * request hanging until the client gives up.
 */
export interface BodyRoute {
  readonly withBody: (
    body: string,
    request: IncomingMessage,
  ) => FixtureReply | Promise<FixtureReply>
}

/**
 * A route: a fixed response, one computed from the request (e.g. its headers), or one
 * computed from its body.
 */
export type FixtureRoute = FixtureReply | ((request: IncomingMessage) => FixtureReply) | BodyRoute

export interface RecordedRequest {
  readonly path: string
  readonly method: string
  readonly headers: IncomingHttpHeaders
  /**
   * The request body as text (up to 8 MB), complete once the request has ended: read it after
   * the response it led to has arrived.
   */
  readonly body: string
  /** The connection closed before the whole response was sent: the client gave up on it. */
  readonly closedEarly: boolean
}

const MAX_RECORDED_BODY = 8 * 1024 * 1024

/**
 * A local HTTP server standing in for untrusted websites, so e2e tests never depend on the
 * internet. It records every request it receives.
 */
export class FixtureServer {
  private constructor(
    private readonly server: Server,
    readonly origin: string,
    readonly requests: readonly RecordedRequest[],
  ) {}

  static async start(routes: Readonly<Record<string, FixtureRoute>>): Promise<FixtureServer> {
    const requests: RecordedRequest[] = []
    const server = createServer(handler(routes, requests))
    return FixtureServer.listen(server, 'http', requests)
  }

  /** An HTTPS server with a freshly generated self-signed certificate (needs `openssl`). */
  static async startHttps(routes: Readonly<Record<string, FixtureRoute>>): Promise<FixtureServer> {
    const { key, cert } = await selfSignedCertificate()
    const requests: RecordedRequest[] = []
    const server = createHttpsServer({ key, cert }, handler(routes, requests))
    return FixtureServer.listen(server, 'https', requests)
  }

  private static async listen(
    server: Server,
    scheme: 'http' | 'https',
    requests: RecordedRequest[],
  ): Promise<FixtureServer> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return new FixtureServer(server, `${scheme}://127.0.0.1:${port}`, requests)
  }

  url(path: string): string {
    return `${this.origin}${path}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
    })
  }
}

function handler(
  routes: Readonly<Record<string, FixtureRoute>>,
  requests: RecordedRequest[],
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    const path = new URL(request.url ?? '/', 'http://fixture').pathname
    const recorded = {
      path,
      method: request.method ?? 'GET',
      headers: request.headers,
      body: '',
      closedEarly: false,
    }
    requests.push(recorded)
    response.on('close', () => {
      if (!response.writableFinished) recorded.closedEarly = true
    })
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      if (recorded.body.length < MAX_RECORDED_BODY) recorded.body += chunk
    })
    const entry = routes[path]
    if (entry !== undefined && typeof entry === 'object' && 'withBody' in entry) {
      request.on('end', () => {
        void Promise.resolve(entry.withBody(recorded.body, request)).then((reply) => {
          respond(response, reply)
        })
      })
      return
    }
    respond(response, typeof entry === 'function' ? entry(request) : entry)
  }
}

function respond(response: ServerResponse, route: FixtureReply | undefined): void {
  if (route === undefined) {
    response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found')
    return
  }
  const { body, type, headers, delayMs, truncate, stream, status } =
    typeof route === 'string'
      ? {
          body: route,
          type: 'text/html; charset=utf-8',
          headers: {},
          delayMs: 0,
          truncate: false,
          stream: undefined,
          status: 200,
        }
      : route
  if (stream !== undefined) {
    response.writeHead(200, {
      'Content-Type': type,
      'Content-Length': String(stream.totalBytes),
      ...headers,
    })
    let sent = 0
    const timer = setInterval(() => {
      if (response.destroyed) {
        clearInterval(timer)
        return
      }
      const size = Math.min(stream.chunkBytes, stream.totalBytes - sent)
      sent += size
      if (sent >= stream.totalBytes) {
        clearInterval(timer)
        response.end(Buffer.alloc(size))
      } else {
        response.write(Buffer.alloc(size))
      }
    }, stream.intervalMs)
    response.on('close', () => {
      clearInterval(timer)
    })
    return
  }
  if (truncate === true) {
    const length = Buffer.byteLength(body) + 4096
    response.writeHead(200, { 'Content-Type': type, 'Content-Length': String(length) })
    response.write(body)
    setTimeout(() => response.socket?.destroy(), 300)
    return
  }
  const send = () => {
    if (!response.destroyed)
      response.writeHead(status ?? 200, { 'Content-Type': type, ...headers }).end(body)
  }
  if (delayMs === undefined || delayMs === 0) send()
  else setTimeout(send, delayMs)
}

async function selfSignedCertificate(): Promise<{ key: Buffer; cert: Buffer }> {
  const dir = await mkdtemp(join(tmpdir(), 'dainamo-e2e-cert-'))
  try {
    const keyPath = join(dir, 'key.pem')
    const certPath = join(dir, 'cert.pem')
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
      ].concat(['-keyout', keyPath, '-out', certPath]),
      { stdio: 'ignore' },
    )
    return { key: await readFile(keyPath), cert: await readFile(certPath) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
