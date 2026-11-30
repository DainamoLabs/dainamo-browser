import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FixtureResponse {
  readonly body: string | Uint8Array
  readonly type: string
  readonly headers?: Readonly<Record<string, string>>
}

/** A route: an HTML body, or a full response. */
export type FixtureRoute = string | FixtureResponse

export interface RecordedRequest {
  readonly path: string
  readonly headers: IncomingHttpHeaders
}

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
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://fixture').pathname
      requests.push({ path, headers: request.headers })
      const route = routes[path]
      if (route === undefined) {
        response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found')
        return
      }
      const { body, type, headers } =
        typeof route === 'string' ? { body: route, type: 'text/html; charset=utf-8' } : route
      response.writeHead(200, { 'Content-Type': type, ...headers }).end(body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return new FixtureServer(server, `http://127.0.0.1:${port}`, requests)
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
